import { STARTPOS_FEN, validateFen } from '../core/chess-rules.js';
import { normalizeSelectionMode } from '../core/analysis-service.js';
import { buildFullFenFromSnapshot } from '../core/fen-builder.js';

const OFFSCREEN_URL = 'src/offscreen/offscreen.html';
const DEFAULT_ANALYSIS_SETTINGS = {
    searchMode: 'balanced', // 'fast' | 'balanced' | 'deep' | 'depth12' | 'depth15'
    movetime: 2500,
    depth: null,
    multiPv: 5,
    selectionMode: 'very_high', // 'very_high' (#1) | 'high' (#2) | 'medium' (#3) | 'low' (#4) | 'very_low' (#5)
    autoSync: true
};

let creatingOffscreenPromise = null;
let requestCounter = 0;

// Correlate active requests strictly by requestId (replaces single global callback)
const pendingRequests = new Map();
// Per-tab FEN reconstruction session history (for Strategy 2 session-diff)
const tabSessions = new Map();
// Connected Side Panel ports
const sidePanelPorts = new Set();

let latestPosition = {
    fen: STARTPOS_FEN,
    fenSource: 'manual',
    playerColor: 'w',
    tabId: null,
    updatedAt: Date.now()
};
let latestAnalysis = null;
let lastEngineStatus = { state: 'uninitialized', engineName: '', appliedOptions: {} };

function generateRequestId(prefix = 'req') {
    requestCounter++;
    return `${prefix}-${Date.now()}-${requestCounter}`;
}

async function getAnalysisSettings() {
    return new Promise((resolve) => {
        chrome.storage.local.get(['analysisSettings', 'speedMode'], (res) => {
            const raw = { ...DEFAULT_ANALYSIS_SETTINGS, ...(res.analysisSettings || {}) };
            // Graceful migration if user previously saved speedMode='very_low'
            if (!res.analysisSettings?.selectionMode && res.speedMode === 'very_low') {
                raw.selectionMode = 'very_low';
            }
            raw.selectionMode = normalizeSelectionMode(raw.selectionMode);
            resolve(raw);
        });
    });
}

async function saveAnalysisSettings(patch) {
    const current = await getAnalysisSettings();
    const merged = { ...current, ...patch };
    merged.selectionMode = normalizeSelectionMode(merged.selectionMode);
    return new Promise((resolve) => {
        chrome.storage.local.set({ analysisSettings: merged }, () => resolve(merged));
    });
}

async function getSpeedModeConfig() {
    return new Promise((resolve) => {
        chrome.storage.local.get(['speedMode'], (res) => {
            const mode = res.speedMode || 'master';
            let movetime = 1200;
            if (mode === 'gm') movetime = 600;
            else if (mode === 'analysis') movetime = 2500;
            resolve({ speedMode: mode === 'very_low' ? 'master' : mode, movetime });
        });
    });
}

async function ensureOffscreenDocument() {
    const existingContexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT']
    });
    if (existingContexts.length > 0) {
        return;
    }

    if (!creatingOffscreenPromise) {
        creatingOffscreenPromise = chrome.offscreen.createDocument({
            url: OFFSCREEN_URL,
            reasons: ['WORKERS'],
            justification: 'Stockfish WASM Worker for MultiPV=5 Chess Analysis'
        }).finally(() => {
            creatingOffscreenPromise = null;
        });
    }

    await creatingOffscreenPromise;
}

function sendToOffscreen(payload) {
    return new Promise((resolve, reject) => {
        ensureOffscreenDocument()
            .then(() => {
                chrome.runtime.sendMessage({ target: 'offscreen', ...payload }, (response) => {
                    if (chrome.runtime.lastError) {
                        reject(new Error(chrome.runtime.lastError.message));
                        return;
                    }
                    resolve(response);
                });
            })
            .catch(reject);
    });
}

function broadcastToSidePanels(message) {
    for (const port of sidePanelPorts) {
        try {
            port.postMessage(message);
        } catch {
            sidePanelPorts.delete(port);
        }
    }
}

function settlePendingRequest(requestId, responsePayload) {
    const entry = pendingRequests.get(requestId);
    if (!entry) return;
    pendingRequests.delete(requestId);
    if (entry.timeoutId) {
        clearTimeout(entry.timeoutId);
    }
    if (typeof entry.sendResponse === 'function') {
        try {
            entry.sendResponse(responsePayload);
        } catch {
            // Message port may have closed if tab navigated
        }
    }
}

function resolveFenInput({ fen, boardSnapshot, tabId, fenSource = 'manual' }) {
    if (boardSnapshot) {
        const session = tabId != null ? tabSessions.get(tabId) : null;
        const built = buildFullFenFromSnapshot(boardSnapshot, session?.state || null);
        if (built.valid) {
            if (tabId != null) {
                tabSessions.set(tabId, {
                    state: built.state,
                    fen: built.fen,
                    fenSource: built.fenSource,
                    playerColor: boardSnapshot.playerColor || 'w',
                    updatedAt: Date.now()
                });
            }
            return {
                valid: true,
                fen: built.fen,
                fenSource: built.fenSource,
                playerColor: boardSnapshot.playerColor || 'w'
            };
        }
        // Fallback to explicitly provided fen string if snapshot failed
        if (fen) {
            const checked = validateFen(fen);
            if (checked.valid) {
                return {
                    valid: true,
                    fen: checked.fen,
                    fenSource: 'dom-fallback',
                    playerColor: boardSnapshot.playerColor || 'w'
                };
            }
        }
        return { valid: false, error: built.error || 'Invalid board snapshot' };
    }

    const checked = validateFen(fen);
    if (!checked.valid) {
        return { valid: false, error: checked.error };
    }
    return {
        valid: true,
        fen: checked.fen,
        fenSource,
        playerColor: null
    };
}

async function dispatchAnalysis({
    requestId,
    fen,
    fenSource,
    purpose = 'extension-analysis',
    options = {},
    source = 'sidepanel',
    tabId = null,
    playerColor = null,
    sendResponse = null
}) {
    const reqId = requestId || generateRequestId(source);
    const settings = await getAnalysisSettings();

    const multiPv = Math.max(1, Math.min(5, options.multiPv ?? settings.multiPv ?? 5));
    const depth = Number.isInteger(options.depth) && options.depth > 0 ? options.depth : null;
    const movetime = depth ? null : (options.movetime ?? settings.movetime ?? 2500);
    const skillLevel = options.skillLevel ?? 20;
    const selectionMode = normalizeSelectionMode(options.selectionMode ?? settings.selectionMode);

    // Update latest tracked position
    latestPosition = {
        fen,
        fenSource,
        playerColor: playerColor || latestPosition.playerColor || 'w',
        tabId,
        updatedAt: Date.now()
    };

    broadcastToSidePanels({
        type: 'ANALYSIS_STARTED',
        requestId: reqId,
        fen,
        fenSource,
        playerColor: latestPosition.playerColor,
        options: { multiPv, movetime, depth, selectionMode }
    });

    // Background-side safety timeout in case Chrome kills the offscreen document mid-search
    const bgTimeoutMs = depth ? 45000 : (movetime + 12000);
    const timeoutId = setTimeout(() => {
        if (!pendingRequests.has(reqId)) return;
        const errPayload = {
            type: 'ENGINE_ERROR',
            requestId: reqId,
            fen,
            code: 'OFFSCREEN_TIMEOUT',
            message: 'Engine offscreen worker did not respond in time',
            cancelled: false
        };
        settlePendingRequest(reqId, errPayload);
        broadcastToSidePanels(errPayload);
    }, bgTimeoutMs);

    pendingRequests.set(reqId, {
        requestId: reqId,
        source,
        tabId,
        fen,
        fenSource,
        purpose,
        sendResponse,
        timeoutId
    });

    try {
        await sendToOffscreen({
            type: 'ANALYZE_OFFSCREEN',
            requestId: reqId,
            fen,
            fenSource,
            purpose,
            options: { multiPv, movetime, depth, skillLevel, selectionMode }
        });
    } catch (err) {
        const errPayload = {
            type: 'ENGINE_ERROR',
            requestId: reqId,
            fen,
            code: 'OFFSCREEN_DISPATCH_FAILED',
            message: err.message || 'Failed to reach offscreen engine worker',
            cancelled: false
        };
        settlePendingRequest(reqId, errPayload);
        broadcastToSidePanels(errPayload);
    }
}

async function queryActiveTabSnapshot() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (!tab || !tab.id) {
        return { ok: false, error: 'Không tìm thấy tab đang mở' };
    }

    return new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id, { type: 'REQUEST_BOARD_SNAPSHOT' }, (response) => {
            if (chrome.runtime.lastError) {
                resolve({
                    ok: false,
                    error: 'Tab hiện tại không có bàn cờ được hỗ trợ (hãy mở một ván cờ hoặc bàn phân tích trên Chess.com, hoặc dán FEN thủ công).'
                });
                return;
            }
            if (!response || !response.ok || !response.boardSnapshot) {
                resolve({
                    ok: false,
                    error: response?.error || 'Không đọc được bàn cờ trên tab hiện tại'
                });
                return;
            }
            resolve({
                ok: true,
                tabId: tab.id,
                boardSnapshot: response.boardSnapshot
            });
        });
    });
}

async function fetchEngineStatus() {
    try {
        const res = await sendToOffscreen({ type: 'GET_ENGINE_STATUS' });
        if (res && res.status) {
            lastEngineStatus = res.status;
            return res.status;
        }
    } catch {
        // Offscreen not yet initialized
    }
    return lastEngineStatus;
}

// Cleanup tab session when tab closes
chrome.tabs.onRemoved.addListener((tabId) => {
    tabSessions.delete(tabId);
});

// Keep Side Panel synced whenever Popup updates analysisSettings (e.g. 5-tier selectionMode)
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.analysisSettings) return;
    const updated = {
        ...DEFAULT_ANALYSIS_SETTINGS,
        ...(changes.analysisSettings.newValue || {})
    };
    updated.selectionMode = normalizeSelectionMode(updated.selectionMode);
    broadcastToSidePanels({ type: 'SETTINGS_UPDATED', settings: updated });
});

// Side Panel persistent port connection
chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'sidepanel-analysis') return;

    sidePanelPorts.add(port);

    // Push initial state immediately
    Promise.all([getAnalysisSettings(), fetchEngineStatus()]).then(([settings, status]) => {
        try {
            port.postMessage({
                type: 'INIT_STATE',
                settings,
                engineStatus: status,
                latestPosition,
                latestAnalysis
            });
        } catch {
            sidePanelPorts.delete(port);
        }
    });

    port.onDisconnect.addListener(() => {
        sidePanelPorts.delete(port);
    });

    port.onMessage.addListener(async (msg) => {
        if (!msg || !msg.type) return;

        if (msg.type === 'ANALYZE_MANUAL_FEN') {
            const reqId = msg.requestId || generateRequestId('sp');
            const resolved = resolveFenInput({ fen: msg.fen, fenSource: msg.fenSource || 'manual' });
            if (!resolved.valid) {
                port.postMessage({
                    type: 'ENGINE_ERROR',
                    requestId: reqId,
                    fen: msg.fen,
                    code: 'INVALID_FEN',
                    message: resolved.error,
                    cancelled: false
                });
                return;
            }

            await dispatchAnalysis({
                requestId: reqId,
                fen: resolved.fen,
                fenSource: resolved.fenSource,
                purpose: 'extension-analysis',
                options: msg.options || {},
                source: 'sidepanel'
            });
            return;
        }

        if (msg.type === 'SYNC_ACTIVE_TAB') {
            const snapRes = await queryActiveTabSnapshot();
            if (!snapRes.ok) {
                port.postMessage({
                    type: 'SYNC_ERROR',
                    message: snapRes.error
                });
                return;
            }

            const resolved = resolveFenInput({
                boardSnapshot: snapRes.boardSnapshot,
                tabId: snapRes.tabId
            });

            if (!resolved.valid) {
                port.postMessage({
                    type: 'SYNC_ERROR',
                    message: resolved.error
                });
                return;
            }

            port.postMessage({
                type: 'SYNCED_POSITION',
                fen: resolved.fen,
                fenSource: resolved.fenSource,
                playerColor: resolved.playerColor,
                tabId: snapRes.tabId
            });

            if (msg.analyze !== false) {
                await dispatchAnalysis({
                    requestId: msg.requestId || generateRequestId('sync'),
                    fen: resolved.fen,
                    fenSource: resolved.fenSource,
                    purpose: 'extension-analysis',
                    options: msg.options || {},
                    source: 'sidepanel',
                    tabId: snapRes.tabId,
                    playerColor: resolved.playerColor
                });
            }
            return;
        }

        if (msg.type === 'CANCEL_ANALYSIS') {
            try {
                const res = await sendToOffscreen({
                    type: 'CANCEL_ANALYSIS',
                    requestId: msg.requestId || null,
                    reason: 'USER_CANCELLED'
                });
                if (res?.status) {
                    lastEngineStatus = res.status;
                    broadcastToSidePanels({ type: 'ENGINE_STATUS', status: res.status });
                }
            } catch (err) {
                port.postMessage({ type: 'SYNC_ERROR', message: err.message });
            }
            return;
        }

        if (msg.type === 'RESTART_ENGINE') {
            try {
                const res = await sendToOffscreen({
                    type: 'RESTART_ENGINE',
                    reason: 'user_requested'
                });
                if (res?.status) {
                    lastEngineStatus = res.status;
                    broadcastToSidePanels({ type: 'ENGINE_STATUS', status: res.status });
                }
            } catch (err) {
                port.postMessage({ type: 'SYNC_ERROR', message: err.message });
            }
            return;
        }

        if (msg.type === 'UPDATE_ANALYSIS_SETTINGS') {
            const incoming = msg.settings || {};
            const merged = await saveAnalysisSettings(incoming);
            broadcastToSidePanels({ type: 'SETTINGS_UPDATED', settings: merged });
            if (incoming.selectionMode) {
                chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                    if (tabs[0]?.id) {
                        chrome.tabs.sendMessage(tabs[0].id, {
                            type: 'UPDATE_SELECTION_MODE',
                            selectionMode: merged.selectionMode
                        }, () => { void chrome.runtime.lastError; });
                    }
                });
            }
            return;
        }

        if (msg.type === 'GET_ENGINE_STATUS') {
            const status = await fetchEngineStatus();
            port.postMessage({ type: 'ENGINE_STATUS', status });
        }
    });
});

// Unified message handler for Content Script, Popup, and Offscreen Document
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!request || !request.type) return false;

    // Ignore messages explicitly addressed to offscreen
    if (request.target === 'offscreen') return false;

    // 1. Messages coming back from Offscreen Document
    if (request.target === 'background') {
        if (request.type === 'ENGINE_STATUS') {
            if (request.status) {
                lastEngineStatus = request.status;
                broadcastToSidePanels({ type: 'ENGINE_STATUS', status: request.status });
            }
            return false;
        }

        if (request.type === 'ENGINE_PROGRESS') {
            if (pendingRequests.has(request.requestId)) {
                broadcastToSidePanels(request);
            }
            return false;
        }

        if (request.type === 'ENGINE_RESPONSE') {
            latestAnalysis = request;
            settlePendingRequest(request.requestId, request);
            broadcastToSidePanels(request);
            return false;
        }

        if (request.type === 'ENGINE_ERROR') {
            settlePendingRequest(request.requestId, request);
            broadcastToSidePanels(request);
            return false;
        }

        return false;
    }

    // 2. Engine status query from Popup
    if (request.type === 'GET_ENGINE_STATUS') {
        fetchEngineStatus().then((status) => {
            sendResponse({ ok: true, status });
        });
        return true;
    }

    // 3. Board snapshot sync notification from Content Script (for Side Panel auto-sync)
    if (request.type === 'BOARD_SNAPSHOT_CHANGED') {
        const tabId = sender?.tab?.id ?? null;
        const resolved = resolveFenInput({
            boardSnapshot: request.boardSnapshot,
            fen: request.fen,
            tabId
        });
        if (!resolved.valid) return false;

        latestPosition = {
            fen: resolved.fen,
            fenSource: resolved.fenSource,
            playerColor: resolved.playerColor || 'w',
            tabId,
            updatedAt: Date.now()
        };

        if (sidePanelPorts.size > 0) {
            getAnalysisSettings().then((settings) => {
                broadcastToSidePanels({
                    type: 'SYNCED_POSITION',
                    fen: resolved.fen,
                    fenSource: resolved.fenSource,
                    playerColor: resolved.playerColor,
                    tabId
                });
                if (settings.autoSync) {
                    dispatchAnalysis({
                        requestId: generateRequestId('autosync'),
                        fen: resolved.fen,
                        fenSource: resolved.fenSource,
                        purpose: 'extension-analysis',
                        options: {
                            multiPv: settings.multiPv,
                            movetime: settings.movetime,
                            depth: settings.depth,
                            selectionMode: settings.selectionMode
                        },
                        source: 'sidepanel',
                        tabId,
                        playerColor: resolved.playerColor
                    });
                }
            });
        }
        return false;
    }

    // 4. Primary analysis request from Content Script (backward compatible + MultiPV=5)
    if (request.type === 'ANALYZE_BOARD') {
        const tabId = sender?.tab?.id ?? null;
        const reqId = request.requestId || generateRequestId('cs');

        const resolved = resolveFenInput({
            fen: request.fen,
            boardSnapshot: request.boardSnapshot,
            tabId,
            fenSource: request.boardSnapshot ? 'dom-fallback' : 'manual'
        });

        if (!resolved.valid) {
            sendResponse({
                type: 'ENGINE_ERROR',
                requestId: reqId,
                code: 'INVALID_FEN',
                message: resolved.error,
                bestMove: null,
                topMoves: [],
                variations: []
            });
            return false;
        }

        Promise.all([getAnalysisSettings(), getSpeedModeConfig()]).then(([settings, speedCfg]) => {
            const opts = request.options || {};
            const usePanelBudget = sidePanelPorts.size > 0 && settings.autoSync;
            const movetime = opts.depth
                ? null
                : (opts.movetime ?? (usePanelBudget ? settings.movetime : speedCfg.movetime));
            const depth = opts.depth ?? (usePanelBudget ? settings.depth : null);
            const selectionMode = normalizeSelectionMode(opts.selectionMode ?? settings.selectionMode);

            dispatchAnalysis({
                requestId: reqId,
                fen: resolved.fen,
                fenSource: resolved.fenSource,
                purpose: request.purpose || 'extension-analysis',
                options: {
                    multiPv: opts.multiPv ?? 5,
                    movetime,
                    depth,
                    skillLevel: 20,
                    selectionMode
                },
                source: 'content',
                tabId,
                playerColor: resolved.playerColor,
                sendResponse
            });
        });

        return true; // Keep message port open until ENGINE_RESPONSE/ENGINE_ERROR settles
    }

    return false;
});
