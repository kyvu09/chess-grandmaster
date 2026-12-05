import { EngineController } from '../core/engine-controller.js';

const STOCKFISH_WORKER_PATH = '../lib/stockfish/stockfish.js';

function createBrowserWorkerTransport() {
    const worker = new Worker(STOCKFISH_WORKER_PATH);
    return {
        postMessage(cmd) {
            worker.postMessage(cmd);
        },
        terminate() {
            worker.terminate();
        },
        onMessage(cb) {
            worker.onmessage = (event) => {
                if (typeof event.data === 'string') {
                    cb(event.data);
                }
            };
        },
        onError(cb) {
            worker.onerror = (event) => {
                const msg = event?.message || 'Stockfish Worker runtime error';
                cb(new Error(msg));
            };
        }
    };
}

function sendToBackground(message) {
    try {
        chrome.runtime.sendMessage({ target: 'background', ...message }, () => {
            // Suppress benign "Receiving end does not exist" if SW is waking up
            void chrome.runtime.lastError;
        });
    } catch (err) {
        console.warn('Offscreen: Failed to send message to background:', err);
    }
}

const controller = new EngineController({
    createTransport: createBrowserWorkerTransport,
    defaultMultiPv: 5,
    initTimeoutMs: 15000,
    stopTimeoutMs: 3000,
    searchSafetyBufferMs: 6000,
    progressThrottleMs: 150
});

// Auto-initialize Stockfish WASM worker on offscreen load
controller.init()
    .then((status) => {
        console.log('Offscreen: Stockfish ready:', status.engineName, status.appliedOptions);
        sendToBackground({ type: 'ENGINE_STATUS', status });
    })
    .catch((err) => {
        console.error('Offscreen: Stockfish init failed:', err);
        sendToBackground({
            type: 'ENGINE_STATUS',
            status: controller.getStatus()
        });
    });

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!request || request.target !== 'offscreen') {
        return false;
    }

    if (request.type === 'GET_ENGINE_STATUS') {
        sendResponse({ ok: true, status: controller.getStatus() });
        return false;
    }

    if (request.type === 'INIT_ENGINE') {
        controller.init()
            .then((status) => {
                sendToBackground({ type: 'ENGINE_STATUS', status });
                sendResponse({ ok: true, status });
            })
            .catch((err) => {
                sendResponse({ ok: false, error: err.message, status: controller.getStatus() });
            });
        return true;
    }

    if (request.type === 'RESTART_ENGINE') {
        controller.restart(request.reason || 'manual')
            .then((status) => {
                sendToBackground({ type: 'ENGINE_STATUS', status });
                sendResponse({ ok: true, status });
            })
            .catch((err) => {
                sendResponse({ ok: false, error: err.message, status: controller.getStatus() });
            });
        return true;
    }

    if (request.type === 'CANCEL_ANALYSIS') {
        const cancelled = controller.cancel(request.requestId || null, request.reason || 'CANCELLED');
        sendResponse({ ok: true, cancelled, status: controller.getStatus() });
        return false;
    }

    if (request.type === 'ANALYZE_OFFSCREEN') {
        const requestId = request.requestId || `req-${Date.now()}`;
        const options = request.options || {};

        // Acknowledge acceptance immediately so background doesn't hold an open message port
        sendResponse({ accepted: true, requestId });

        controller.analyze({
            requestId,
            fen: request.fen,
            fenSource: request.fenSource || 'manual',
            purpose: request.purpose || 'extension-analysis',
            multiPv: options.multiPv ?? 5,
            movetime: options.movetime ?? 2500,
            depth: options.depth ?? null,
            skillLevel: options.skillLevel ?? 20,
            selectionMode: options.selectionMode || 'very_high',
            onProgress: (snapshot) => {
                sendToBackground(snapshot);
            }
        }).then((result) => {
            sendToBackground(result);
        }).catch((err) => {
            sendToBackground({
                type: 'ENGINE_ERROR',
                requestId,
                fen: request.fen,
                code: err.code || 'ENGINE_ERROR',
                message: err.message || 'Unknown analysis error',
                cancelled: err.code === 'CANCELLED'
            });
        });

        return false;
    }

    return false;
});
