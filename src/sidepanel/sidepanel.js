import { STARTPOS_FEN, expandPvLine, getGameStatus, validateFen } from '../core/chess-rules.js';
import { formatScore, normalizeSelectionMode, selectVariationByMode } from '../core/analysis-service.js';
import { BoardView } from './board-view.js';

const SELECTION_MODE_META = {
    very_high: { label: '👑 Very High', cls: 'pv-tag-best', arrowColor: 'rgba(34, 197, 94, 0.88)' },
    high: { label: '⭐ High', cls: 'pv-tag-mid', arrowColor: 'rgba(56, 189, 248, 0.88)' },
    medium: { label: '⚖️ Medium', cls: 'pv-tag-mid', arrowColor: 'rgba(56, 189, 248, 0.88)' },
    low: { label: '📉 Low', cls: 'pv-tag-very-low', arrowColor: 'rgba(245, 158, 11, 0.9)' },
    very_low: { label: '🐢 Very Low', cls: 'pv-tag-very-low', arrowColor: 'rgba(245, 158, 11, 0.92)' }
};

const BUDGET_PRESETS = {
    fast: { movetime: 1000, depth: null },
    balanced: { movetime: 2500, depth: null },
    deep: { movetime: 5000, depth: null },
    depth12: { movetime: null, depth: 12 },
    depth15: { movetime: null, depth: 15 }
};

const SOURCE_LABELS = {
    'move-list-exact': { text: 'Move List Chính xác', cls: 'exact' },
    'session-diff': { text: 'Theo dõi phiên', cls: 'exact' },
    'dom-fallback': { text: 'Suy luận bàn cờ', cls: 'inferred' },
    'manual': { text: 'Thủ công', cls: '' }
};

// DOM References
const engineNameEl = document.getElementById('engine-name');
const enginePillEl = document.getElementById('engine-pill');
const syncBtn = document.getElementById('sync-btn');
const autoSyncCheck = document.getElementById('autosync-check');
const flipBtn = document.getElementById('flip-btn');
const restartBtn = document.getElementById('restart-btn');
const budgetSelect = document.getElementById('budget-select');
const selectionModeSelect = document.getElementById('selection-mode-select');
const stopBtn = document.getElementById('stop-btn');

const previewBanner = document.getElementById('preview-banner');
const previewText = document.getElementById('preview-text');
const resetRootBtn = document.getElementById('reset-root-btn');

const navFirstBtn = document.getElementById('nav-first');
const navPrevBtn = document.getElementById('nav-prev');
const navNextBtn = document.getElementById('nav-next');
const navLastBtn = document.getElementById('nav-last');
const plyIndicator = document.getElementById('ply-indicator');
const turnBadge = document.getElementById('turn-badge');

const fenSourceBadge = document.getElementById('fen-source-badge');
const copyFenBtn = document.getElementById('copy-fen-btn');
const startposBtn = document.getElementById('startpos-btn');
const fenInput = document.getElementById('fen-input');
const analyzeFenBtn = document.getElementById('analyze-fen-btn');
const fenErrorEl = document.getElementById('fen-error');

const searchStatsEl = document.getElementById('search-stats');
const analysisNoticeEl = document.getElementById('analysis-notice');
const variationsListEl = document.getElementById('variations-list');

const boardView = new BoardView({
    boardContainer: document.getElementById('board-grid'),
    arrowSvg: document.getElementById('board-arrow-svg'),
    evalFillEl: document.getElementById('eval-fill'),
    evalTextTopEl: document.getElementById('eval-text-top'),
    evalTextBottomEl: document.getElementById('eval-text-bottom')
});

// Independent UI state (browsing variations never alters the root position or tab game)
const uiState = {
    rootFen: STARTPOS_FEN,
    fenSource: 'manual',
    activeRequestId: null,
    isAnalyzing: false,
    isFinal: false,
    terminal: null,
    partialReason: null,
    legalMoveCount: 20,
    depth: 0,
    variations: [],
    expandedByRank: new Map(),
    selectedRank: 1,
    userPickedRankManually: false,
    currentPly: 0,
    isFlipped: false,
    userManuallyFlipped: false,
    error: null,
    settings: {
        searchMode: 'balanced',
        movetime: 2500,
        depth: null,
        multiPv: 5,
        selectionMode: 'very_high',
        autoSync: true
    }
};

let port = null;
let localReqSeq = 0;

function nextRequestId() {
    localReqSeq++;
    return `sp-${Date.now()}-${localReqSeq}`;
}

function getCurrentBudgetOptions() {
    const preset = BUDGET_PRESETS[uiState.settings.searchMode] || BUDGET_PRESETS.balanced;
    return {
        multiPv: 5,
        movetime: preset.movetime,
        depth: preset.depth,
        selectionMode: normalizeSelectionMode(uiState.settings.selectionMode)
    };
}

function connectPort() {
    port = chrome.runtime.connect({ name: 'sidepanel-analysis' });

    port.onMessage.addListener((msg) => {
        if (!msg || !msg.type) return;

        if (msg.type === 'INIT_STATE') {
            if (msg.settings) {
                applySettingsToUI(msg.settings);
            }
            if (msg.engineStatus) {
                renderEngineStatus(msg.engineStatus);
            }
            if (msg.latestAnalysis && msg.latestAnalysis.fen) {
                setRootPosition(msg.latestAnalysis.fen, msg.latestAnalysis.fenSource || 'manual', msg.latestPosition?.playerColor);
                applyAnalysisSnapshot(msg.latestAnalysis, true);
            } else if (msg.latestPosition && msg.latestPosition.fen) {
                setRootPosition(msg.latestPosition.fen, msg.latestPosition.fenSource || 'manual', msg.latestPosition.playerColor);
                renderAll();
            }
            return;
        }

        if (msg.type === 'ENGINE_STATUS') {
            renderEngineStatus(msg.status);
            return;
        }

        if (msg.type === 'SETTINGS_UPDATED' && msg.settings) {
            applySettingsToUI(msg.settings);
            return;
        }

        if (msg.type === 'SYNCED_POSITION') {
            clearFenError();
            clearNotice();
            setRootPosition(msg.fen, msg.fenSource || 'dom-fallback', msg.playerColor);
            renderAll();
            return;
        }

        if (msg.type === 'SYNC_ERROR') {
            showNotice('warn', msg.message || 'Không đồng bộ được bàn cờ từ tab hiện tại.');
            return;
        }

        if (msg.type === 'ANALYSIS_STARTED') {
            clearFenError();
            uiState.activeRequestId = msg.requestId;
            uiState.isAnalyzing = true;
            uiState.isFinal = false;
            uiState.error = null;
            setRootPosition(msg.fen, msg.fenSource || uiState.fenSource, msg.playerColor);
            renderAll();
            return;
        }

        if (msg.type === 'ENGINE_PROGRESS') {
            if (uiState.activeRequestId && msg.requestId !== uiState.activeRequestId) return;
            uiState.activeRequestId = msg.requestId;
            uiState.isAnalyzing = true;
            uiState.isFinal = false;
            applyAnalysisSnapshot(msg, false);
            return;
        }

        if (msg.type === 'ENGINE_RESPONSE') {
            if (uiState.activeRequestId && msg.requestId !== uiState.activeRequestId) return;
            uiState.activeRequestId = msg.requestId;
            uiState.isAnalyzing = false;
            uiState.isFinal = true;
            applyAnalysisSnapshot(msg, true);
            return;
        }

        if (msg.type === 'ENGINE_ERROR') {
            if (msg.cancelled) {
                if (msg.requestId === uiState.activeRequestId) {
                    uiState.isAnalyzing = false;
                    renderAll();
                }
                return;
            }
            if (uiState.activeRequestId && msg.requestId && msg.requestId !== uiState.activeRequestId) return;
            uiState.isAnalyzing = false;
            uiState.error = msg.message || 'Lỗi phân tích từ Stockfish.';
            if (msg.code === 'INVALID_FEN') {
                showFenError(msg.message);
            } else {
                showNotice('error', msg.message, true);
            }
            renderAll();
        }
    });

    port.onDisconnect.addListener(() => {
        port = null;
        setTimeout(() => {
            if (!port) connectPort();
        }, 500);
    });
}

function sendPortMessage(msg) {
    if (!port) connectPort();
    try {
        port.postMessage(msg);
    } catch {
        connectPort();
        port.postMessage(msg);
    }
}

function applySettingsToUI(settings) {
    const prevMode = normalizeSelectionMode(uiState.settings.selectionMode);
    uiState.settings = { ...uiState.settings, ...settings };
    if (BUDGET_PRESETS[uiState.settings.searchMode]) {
        budgetSelect.value = uiState.settings.searchMode;
    }
    const mode = normalizeSelectionMode(uiState.settings.selectionMode);
    uiState.settings.selectionMode = mode;
    if (selectionModeSelect) {
        selectionModeSelect.value = mode;
    }
    autoSyncCheck.checked = Boolean(uiState.settings.autoSync);

    if (prevMode !== mode && uiState.variations.length > 0) {
        uiState.userPickedRankManually = false;
        const rec = selectVariationByMode(uiState.variations, mode);
        if (rec.selectedRank) {
            uiState.selectedRank = rec.selectedRank;
            uiState.currentPly = 0;
        }
        renderAll();
    }
}

function setRootPosition(fen, fenSource = 'manual', playerColor = null) {
    const checked = validateFen(fen);
    if (!checked.valid) return;

    const fenChanged = checked.fen !== uiState.rootFen;
    uiState.rootFen = checked.fen;
    uiState.fenSource = fenSource;
    fenInput.value = checked.fen;

    if (playerColor && !uiState.userManuallyFlipped) {
        uiState.isFlipped = playerColor === 'b';
    }

    if (fenChanged) {
        uiState.selectedRank = 1;
        uiState.userPickedRankManually = false;
        uiState.currentPly = 0;
        uiState.variations = [];
        uiState.expandedByRank.clear();
        uiState.depth = 0;
        uiState.terminal = null;
        uiState.partialReason = null;
    }
}

function applyAnalysisSnapshot(snapshot, isFinal) {
    if (snapshot.fen && snapshot.fen !== uiState.rootFen) {
        setRootPosition(snapshot.fen, snapshot.fenSource || uiState.fenSource);
    }

    uiState.depth = snapshot.depth || 0;
    uiState.terminal = snapshot.terminal || null;
    uiState.partialReason = snapshot.partialReason || null;
    uiState.legalMoveCount = snapshot.legalMoveCount ?? uiState.legalMoveCount;
    uiState.variations = Array.isArray(snapshot.variations) ? snapshot.variations : [];
    uiState.isFinal = isFinal;
    uiState.error = null;

    // Expand all PV lines to SAN/FEN steps for independent browsing
    uiState.expandedByRank.clear();
    for (const v of uiState.variations) {
        const steps = expandPvLine(uiState.rootFen, v.moves);
        uiState.expandedByRank.set(v.rank, steps);
    }

    const recommended = selectVariationByMode(uiState.variations, uiState.settings.selectionMode);

    // Auto-select recommended variation (#1 in best mode, lowest-evaluated #5 in very_low mode)
    // unless user manually clicked another variation to inspect
    if (uiState.variations.length === 0) {
        uiState.selectedRank = 1;
        uiState.currentPly = 0;
    } else if (!uiState.userPickedRankManually && recommended.selectedRank) {
        uiState.selectedRank = recommended.selectedRank;
        const maxPly = (uiState.expandedByRank.get(uiState.selectedRank) || []).length;
        if (uiState.currentPly > maxPly) {
            uiState.currentPly = maxPly;
        }
    } else {
        const hasSelected = uiState.variations.some(v => v.rank === uiState.selectedRank);
        if (!hasSelected) {
            uiState.selectedRank = recommended.selectedRank || uiState.variations[0].rank;
            uiState.currentPly = 0;
        } else {
            const maxPly = (uiState.expandedByRank.get(uiState.selectedRank) || []).length;
            if (uiState.currentPly > maxPly) {
                uiState.currentPly = maxPly;
            }
        }
    }

    renderAll();
}

function renderEngineStatus(status) {
    if (!status) return;
    if (status.engineName) {
        engineNameEl.textContent = status.engineName;
    }

    const mpv = status.appliedOptions?.MultiPV || 5;
    if (status.state === 'idle') {
        enginePillEl.textContent = `Sẵn sàng • MultiPV ${mpv}`;
        enginePillEl.className = 'pill pill-ready';
    } else if (status.state === 'searching' || status.state === 'stopping') {
        enginePillEl.textContent = `Đang phân tích...`;
        enginePillEl.className = 'pill pill-loading';
    } else if (status.state === 'initializing' || status.state === 'uninitialized') {
        enginePillEl.textContent = 'Đang khởi tạo...';
        enginePillEl.className = 'pill pill-loading';
    } else {
        enginePillEl.textContent = 'Lỗi Engine';
        enginePillEl.className = 'pill pill-error';
    }
}

function getActiveSteps() {
    return uiState.expandedByRank.get(uiState.selectedRank) || [];
}

function getDisplayedState() {
    const steps = getActiveSteps();
    if (uiState.currentPly > 0 && steps[uiState.currentPly - 1]) {
        const currentStep = steps[uiState.currentPly - 1];
        const nextStep = steps[uiState.currentPly] || null;
        return {
            fen: currentStep.fenAfter,
            lastMove: { from: currentStep.from, to: currentStep.to },
            hintMove: nextStep
                ? { from: nextStep.from, to: nextStep.to, color: 'rgba(56, 189, 248, 0.78)' }
                : null,
            currentStep,
            totalPlies: steps.length
        };
    }

    const firstStep = steps[0] || null;
    const modeKey = normalizeSelectionMode(uiState.settings.selectionMode);
    const rec = selectVariationByMode(uiState.variations, modeKey);
    const arrowColor = rec.selectedRank === uiState.selectedRank
        ? (SELECTION_MODE_META[modeKey]?.arrowColor || 'rgba(34, 197, 94, 0.85)')
        : 'rgba(34, 197, 94, 0.85)';
    return {
        fen: uiState.rootFen,
        lastMove: null,
        hintMove: firstStep
            ? {
                from: firstStep.from,
                to: firstStep.to,
                color: arrowColor
            }
            : null,
        currentStep: null,
        totalPlies: steps.length
    };
}

function renderBoardAndNavigation() {
    const view = getDisplayedState();

    boardView.render({
        fen: view.fen,
        isFlipped: uiState.isFlipped,
        lastMove: view.lastMove,
        hintMove: view.hintMove
    });

    const displayedParsed = validateFen(view.fen);
    const rootParsed = validateFen(uiState.rootFen);
    const topVariation = uiState.variations.find(v => v.rank === uiState.selectedRank) || uiState.variations[0] || null;

    boardView.updateEvalBar({
        scoreWhite: topVariation?.scoreWhite || null,
        isFlipped: uiState.isFlipped,
        terminal: uiState.terminal,
        activeColor: rootParsed.valid ? rootParsed.state.turn : 'w'
    });

    // Ply indicator & nav buttons
    if (uiState.currentPly === 0) {
        plyIndicator.textContent = view.totalPlies > 0 ? `Gốc (0/${view.totalPlies})` : 'Gốc';
    } else {
        plyIndicator.textContent = `Ply ${uiState.currentPly}/${view.totalPlies}`;
    }

    navFirstBtn.disabled = uiState.currentPly <= 0;
    navPrevBtn.disabled = uiState.currentPly <= 0;
    navNextBtn.disabled = view.totalPlies === 0 || uiState.currentPly >= view.totalPlies;
    navLastBtn.disabled = view.totalPlies === 0 || uiState.currentPly >= view.totalPlies;

    // Preview banner when browsing inside a PV
    if (uiState.currentPly > 0 && view.currentStep) {
        const moveLabel = view.currentStep.color === 'w'
            ? `${view.currentStep.moveNumber}. ${view.currentStep.san}`
            : `${view.currentStep.moveNumber}... ${view.currentStep.san}`;
        previewText.textContent = `Biến thể #${uiState.selectedRank} • Ply ${uiState.currentPly}/${view.totalPlies} (${moveLabel})`;
        previewBanner.classList.remove('hidden');
    } else {
        previewBanner.classList.add('hidden');
    }

    // Turn / Terminal badge
    if (displayedParsed.valid) {
        const status = getGameStatus(displayedParsed.state);
        if (status.isCheckmate) {
            const winner = displayedParsed.state.turn === 'w' ? 'Đen thắng' : 'Trắng thắng';
            turnBadge.textContent = `Chiếu hết (${winner})`;
            turnBadge.className = 'turn-badge turn-terminal';
        } else if (status.isStalemate) {
            turnBadge.textContent = 'Hòa cờ (Stalemate)';
            turnBadge.className = 'turn-badge turn-terminal';
        } else {
            const sideText = displayedParsed.state.turn === 'w' ? 'Lượt Trắng' : 'Lượt Đen';
            turnBadge.textContent = status.inCheck ? `${sideText} • Chiếu!` : sideText;
            turnBadge.className = `turn-badge ${displayedParsed.state.turn === 'w' ? 'turn-white' : 'turn-black'}`;
        }
    }

    // FEN Source badge
    const srcMeta = SOURCE_LABELS[uiState.fenSource] || SOURCE_LABELS.manual;
    fenSourceBadge.textContent = srcMeta.text;
    fenSourceBadge.className = `source-badge ${srcMeta.cls}`;

    // Stop button visibility
    stopBtn.classList.toggle('hidden', !uiState.isAnalyzing);
}

function getScoreBadgeClass(scoreWhite) {
    if (!scoreWhite) return 'even';
    if (scoreWhite.type === 'mate') {
        return scoreWhite.value >= 0 ? 'mate-win' : 'mate-loss';
    }
    if (scoreWhite.value >= 30) return 'pos';
    if (scoreWhite.value <= -30) return 'neg';
    return 'even';
}

function formatNodes(nodes) {
    if (!Number.isInteger(nodes) || nodes <= 0) return '';
    if (nodes >= 1_000_000) return `${(nodes / 1_000_000).toFixed(1)}M`;
    if (nodes >= 1_000) return `${Math.round(nodes / 1_000)}k`;
    return String(nodes);
}

function renderVariations() {
    // Update stats header
    if (uiState.isAnalyzing) {
        const depthStr = uiState.depth > 0 ? `Depth ${uiState.depth}` : 'Đang khởi chạy';
        searchStatsEl.textContent = `Đang phân tích... (${depthStr})`;
    } else if (uiState.terminal) {
        searchStatsEl.textContent = uiState.terminal === 'checkmate' ? 'Chiếu hết' : 'Hòa pat';
    } else if (uiState.variations.length > 0) {
        const nodesText = formatNodes(uiState.variations[0].nodes);
        searchStatsEl.textContent = `Depth ${uiState.depth}${nodesText ? ` • ${nodesText} nodes` : ''}`;
    } else {
        searchStatsEl.textContent = 'Sẵn sàng';
    }

    // Notice banner for incomplete/partial/terminal states
    if (uiState.error) {
        showNotice('error', uiState.error, true);
    } else if (uiState.terminal === 'checkmate') {
        const parsed = validateFen(uiState.rootFen);
        const winner = parsed.valid && parsed.state.turn === 'w' ? 'Đen' : 'Trắng';
        showNotice('info', `Thế cờ đã chiếu hết — ${winner} thắng. Không còn nước đi hợp lệ.`);
    } else if (uiState.terminal === 'stalemate') {
        showNotice('info', 'Thế cờ hòa pat (Stalemate) — không còn nước đi hợp lệ.');
    } else if (uiState.isAnalyzing) {
        showNotice('info', `Đang tìm kiếm 5 biến thể... (${uiState.variations.length}/5 PV ở depth ${uiState.depth})`);
    } else if (uiState.partialReason === 'FEWER_THAN_5_LEGAL_LINES') {
        showNotice('warn', `Thế cờ này chỉ có ${uiState.legalMoveCount} nước đi hợp lệ (ít hơn 5 biến thể).`);
    } else if (uiState.partialReason === 'STOPPED_EARLY') {
        showNotice('warn', `Phân tích dừng sớm — mới thu được ${uiState.variations.length}/5 biến thể.`);
    } else {
        clearNotice();
    }

    if (uiState.variations.length === 0) {
        if (uiState.isAnalyzing) {
            variationsListEl.innerHTML = `<div class="empty-state">Stockfish đang phân tích thế cờ...</div>`;
        } else if (uiState.terminal) {
            variationsListEl.innerHTML = `<div class="empty-state">Không có biến thể khả dụng ở thế cờ kết thúc.</div>`;
        } else {
            variationsListEl.innerHTML = `<div class="empty-state">Bấm <strong>Đồng bộ Tab</strong> hoặc dán FEN và bấm <strong>Phân tích</strong> để xem tối đa 5 biến thể tốt nhất.</div>`;
        }
        return;
    }

    const frag = document.createDocumentFragment();
    const modeKey = normalizeSelectionMode(uiState.settings.selectionMode);
    const modeMeta = SELECTION_MODE_META[modeKey] || SELECTION_MODE_META.very_high;
    const recommended = selectVariationByMode(uiState.variations, modeKey);
    const isLowHighlight = modeKey === 'low' || modeKey === 'very_low';

    for (const v of uiState.variations) {
        const steps = uiState.expandedByRank.get(v.rank) || [];
        const isSelected = v.rank === uiState.selectedRank;
        const isRecommendedTarget = recommended.selectedRank === v.rank;

        const card = document.createElement('div');
        card.className = `pv-card${isSelected ? ' selected' : ''}${isRecommendedTarget && isLowHighlight ? ' recommended-very-low' : ''}`;
        card.dataset.rank = String(v.rank);

        // Card header
        const head = document.createElement('div');
        head.className = 'pv-card-head';

        const rankSpan = document.createElement('span');
        rankSpan.className = 'pv-rank';
        rankSpan.textContent = `#${v.rank}`;

        const scoreSpan = document.createElement('span');
        scoreSpan.className = `pv-score ${getScoreBadgeClass(v.scoreWhite)}`;
        scoreSpan.textContent = formatScore(v.scoreWhite);
        scoreSpan.title = `Theo Trắng: ${formatScore(v.scoreWhite)} | Theo bên đi (UCI): ${formatScore(v.score)}`;

        head.append(rankSpan, scoreSpan);

        if (isRecommendedTarget) {
            const tag = document.createElement('span');
            tag.className = `pv-tag ${modeMeta.cls}`;
            tag.textContent = modeMeta.label;
            tag.title = `Biến thể được chọn theo mức ${modeMeta.label}`;
            head.appendChild(tag);
        }

        const metaSpan = document.createElement('span');
        metaSpan.className = 'pv-meta';
        const nStr = formatNodes(v.nodes);
        metaSpan.textContent = `d${v.depth}${nStr ? ` • ${nStr}` : ''}`;

        head.appendChild(metaSpan);

        // Clicking card header selects the variation (and jumps to ply 1 if currently at root)
        card.addEventListener('click', (e) => {
            if (e.target.closest('.move-chip')) return;
            uiState.userPickedRankManually = true;
            selectVariation(v.rank, uiState.currentPly === 0 && steps.length > 0 ? 1 : Math.min(uiState.currentPly, steps.length));
        });

        // Moves list (full PV sequence, clickable per ply)
        const movesWrap = document.createElement('div');
        movesWrap.className = 'pv-moves';

        steps.forEach((step, idx) => {
            if (step.color === 'w') {
                const numEl = document.createElement('span');
                numEl.className = 'move-num';
                numEl.textContent = `${step.moveNumber}.`;
                movesWrap.appendChild(numEl);
            } else if (idx === 0) {
                const numEl = document.createElement('span');
                numEl.className = 'move-num';
                numEl.textContent = `${step.moveNumber}...`;
                movesWrap.appendChild(numEl);
            }

            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = `move-chip${isSelected && uiState.currentPly === step.ply ? ' active' : ''}`;
            chip.textContent = step.san;
            chip.title = `UCI: ${step.uci} (Ply ${step.ply})`;
            chip.addEventListener('click', (e) => {
                e.stopPropagation();
                uiState.userPickedRankManually = true;
                selectVariation(v.rank, step.ply);
            });
            movesWrap.appendChild(chip);
        });

        card.append(head, movesWrap);
        frag.appendChild(card);
    }

    variationsListEl.replaceChildren(frag);
}

function renderAll() {
    renderBoardAndNavigation();
    renderVariations();
}

function selectVariation(rank, ply = 0) {
    const steps = uiState.expandedByRank.get(rank) || [];
    uiState.selectedRank = rank;
    uiState.currentPly = Math.max(0, Math.min(ply, steps.length));
    renderAll();
}

function stepPly(delta) {
    const steps = getActiveSteps();
    if (steps.length === 0) return;
    const nextPly = Math.max(0, Math.min(steps.length, uiState.currentPly + delta));
    if (nextPly !== uiState.currentPly) {
        uiState.currentPly = nextPly;
        renderAll();
    }
}

function showFenError(msg) {
    fenErrorEl.textContent = `FEN không hợp lệ: ${msg}`;
    fenErrorEl.classList.remove('hidden');
}

function clearFenError() {
    fenErrorEl.textContent = '';
    fenErrorEl.classList.add('hidden');
}

function showNotice(kind, text, showRetry = false) {
    analysisNoticeEl.className = `notice-banner ${kind}`;
    analysisNoticeEl.replaceChildren();

    const msgSpan = document.createElement('span');
    msgSpan.textContent = text;
    analysisNoticeEl.appendChild(msgSpan);

    if (showRetry) {
        const retryBtn = document.createElement('button');
        retryBtn.className = 'btn btn-xs btn-primary';
        retryBtn.textContent = 'Thử lại';
        retryBtn.addEventListener('click', () => triggerManualAnalysis(uiState.rootFen, uiState.fenSource));
        analysisNoticeEl.appendChild(retryBtn);
    }
    analysisNoticeEl.classList.remove('hidden');
}

function clearNotice() {
    analysisNoticeEl.classList.add('hidden');
    analysisNoticeEl.replaceChildren();
}

function triggerManualAnalysis(fenString, fenSource = 'manual') {
    const checked = validateFen(fenString);
    if (!checked.valid) {
        showFenError(checked.error);
        return;
    }
    clearFenError();
    clearNotice();

    const reqId = nextRequestId();
    uiState.activeRequestId = reqId;
    uiState.isAnalyzing = true;
    uiState.error = null;
    setRootPosition(checked.fen, fenSource);
    renderAll();

    sendPortMessage({
        type: 'ANALYZE_MANUAL_FEN',
        requestId: reqId,
        fen: checked.fen,
        fenSource,
        options: getCurrentBudgetOptions()
    });
}

// --- Event Listeners ---

syncBtn.addEventListener('click', () => {
    clearFenError();
    uiState.userManuallyFlipped = false;
    sendPortMessage({
        type: 'SYNC_ACTIVE_TAB',
        requestId: nextRequestId(),
        analyze: true,
        options: getCurrentBudgetOptions()
    });
});

autoSyncCheck.addEventListener('change', (e) => {
    const autoSync = Boolean(e.target.checked);
    uiState.settings.autoSync = autoSync;
    sendPortMessage({
        type: 'UPDATE_ANALYSIS_SETTINGS',
        settings: { autoSync }
    });
});

flipBtn.addEventListener('click', () => {
    uiState.isFlipped = !uiState.isFlipped;
    uiState.userManuallyFlipped = true;
    renderBoardAndNavigation();
});

restartBtn.addEventListener('click', () => {
    enginePillEl.textContent = 'Đang khởi động lại...';
    enginePillEl.className = 'pill pill-loading';
    sendPortMessage({ type: 'RESTART_ENGINE' });
});

budgetSelect.addEventListener('change', (e) => {
    const searchMode = e.target.value;
    const preset = BUDGET_PRESETS[searchMode] || BUDGET_PRESETS.balanced;
    uiState.settings = { ...uiState.settings, searchMode, ...preset };
    sendPortMessage({
        type: 'UPDATE_ANALYSIS_SETTINGS',
        settings: { searchMode, movetime: preset.movetime, depth: preset.depth }
    });
    // Re-analyze current root position with new budget
    triggerManualAnalysis(uiState.rootFen, uiState.fenSource);
});

if (selectionModeSelect) {
    selectionModeSelect.addEventListener('change', (e) => {
        const selectionMode = normalizeSelectionMode(e.target.value);
        uiState.settings.selectionMode = selectionMode;
        uiState.userPickedRankManually = false;

        sendPortMessage({
            type: 'UPDATE_ANALYSIS_SETTINGS',
            settings: { selectionMode }
        });

        // Immediately switch highlighted variation on already-computed 5 PVs
        if (uiState.variations.length > 0) {
            const rec = selectVariationByMode(uiState.variations, selectionMode);
            if (rec.selectedRank) {
                uiState.selectedRank = rec.selectedRank;
                uiState.currentPly = 0;
            }
            renderAll();
        }
    });
}

stopBtn.addEventListener('click', () => {
    sendPortMessage({
        type: 'CANCEL_ANALYSIS',
        requestId: uiState.activeRequestId
    });
    uiState.isAnalyzing = false;
    renderAll();
});

analyzeFenBtn.addEventListener('click', () => {
    triggerManualAnalysis(fenInput.value, 'manual');
});

fenInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        triggerManualAnalysis(fenInput.value, 'manual');
    }
});

startposBtn.addEventListener('click', () => {
    fenInput.value = STARTPOS_FEN;
    triggerManualAnalysis(STARTPOS_FEN, 'manual');
});

copyFenBtn.addEventListener('click', async () => {
    const view = getDisplayedState();
    try {
        await navigator.clipboard.writeText(view.fen);
        copyFenBtn.textContent = 'Đã copy!';
        setTimeout(() => { copyFenBtn.textContent = 'Copy'; }, 1000);
    } catch {
        fenInput.select();
    }
});

navFirstBtn.addEventListener('click', () => {
    uiState.currentPly = 0;
    renderAll();
});
resetRootBtn.addEventListener('click', () => {
    uiState.currentPly = 0;
    renderAll();
});
navPrevBtn.addEventListener('click', () => stepPly(-1));
navNextBtn.addEventListener('click', () => stepPly(1));
navLastBtn.addEventListener('click', () => {
    const steps = getActiveSteps();
    uiState.currentPly = steps.length;
    renderAll();
});

// Keyboard shortcuts for fast PV inspection
document.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepPly(-1);
    } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepPly(1);
    } else if (e.key === 'Home') {
        e.preventDefault();
        uiState.currentPly = 0;
        renderAll();
    } else if (e.key === 'End') {
        e.preventDefault();
        uiState.currentPly = getActiveSteps().length;
        renderAll();
    } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        uiState.isFlipped = !uiState.isFlipped;
        uiState.userManuallyFlipped = true;
        renderBoardAndNavigation();
    } else if (e.key >= '1' && e.key <= '5') {
        const rank = parseInt(e.key, 10);
        if (uiState.variations.some(v => v.rank === rank)) {
            e.preventDefault();
            uiState.userPickedRankManually = true;
            const steps = uiState.expandedByRank.get(rank) || [];
            selectVariation(rank, uiState.currentPly === 0 && steps.length > 0 ? 1 : Math.min(uiState.currentPly, steps.length));
        }
    }
});

// Initial render + connect to background service worker
fenInput.value = STARTPOS_FEN;
renderAll();
connectPort();
