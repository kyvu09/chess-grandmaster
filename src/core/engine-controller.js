import { getGameStatus, validateFen } from './chess-rules.js';
import { PvAggregator, createTerminalResponse, normalizeSelectionMode } from './analysis-service.js';
import { parseUciLine } from './uci-parser.js';

function clamp(value, min, max) {
    let out = value;
    if (typeof min === 'number') out = Math.max(min, out);
    if (typeof max === 'number') out = Math.min(max, out);
    return out;
}

function makeError(message, code, extra = {}) {
    const err = new Error(message);
    err.code = code;
    Object.assign(err, extra);
    return err;
}

/**
 * UCI Stockfish lifecycle & search state machine.
 * States: uninitialized -> initializing -> idle <-> searching -> stopping -> idle | error
 */
export class EngineController {
    constructor({
        createTransport,
        defaultMultiPv = 5,
        initTimeoutMs = 15000,
        stopTimeoutMs = 3000,
        searchSafetyBufferMs = 6000,
        progressThrottleMs = 150,
        logger = console
    }) {
        if (typeof createTransport !== 'function') {
            throw new Error('EngineController requires a createTransport factory function');
        }

        this.createTransport = createTransport;
        this.defaultMultiPv = Math.max(1, Math.min(5, defaultMultiPv));
        this.initTimeoutMs = initTimeoutMs;
        this.stopTimeoutMs = stopTimeoutMs;
        this.searchSafetyBufferMs = searchSafetyBufferMs;
        this.progressThrottleMs = progressThrottleMs;
        this.logger = logger;

        this.state = 'uninitialized';
        this.transport = null;
        this.engineName = '';
        this.supportedOptions = new Map();
        this.appliedOptions = {};
        this.currentMultiPv = null;
        this.currentSkillLevel = null;

        this._initPromise = null;
        this._initResolve = null;
        this._initReject = null;
        this._initTimer = null;

        this.activeSearch = null;
        this.pendingRequest = null;
        this._stopTimer = null;
        this._lastError = null;
        this._restartCount = 0;
        this._transportGeneration = 0;
    }

    getStatus() {
        return {
            state: this.state,
            engineName: this.engineName,
            appliedOptions: { ...this.appliedOptions },
            supportedOptionNames: Array.from(this.supportedOptions.keys()),
            activeRequestId: this.activeSearch ? this.activeSearch.requestId : null,
            hasPendingRequest: Boolean(this.pendingRequest),
            restartCount: this._restartCount,
            lastError: this._lastError
        };
    }

    init() {
        if (this.state === 'idle' || this.state === 'searching' || this.state === 'stopping') {
            return Promise.resolve(this.getStatus());
        }
        if (this._initPromise) {
            return this._initPromise;
        }

        this.state = 'initializing';
        this._lastError = null;
        this.supportedOptions.clear();
        this.appliedOptions = {};
        this.currentMultiPv = null;
        this.currentSkillLevel = null;

        const gen = ++this._transportGeneration;

        this._initPromise = new Promise((resolve, reject) => {
            this._initResolve = resolve;
            this._initReject = reject;

            try {
                this.transport = this.createTransport();
            } catch (err) {
                this._failInit(makeError(`Failed to create Stockfish Worker: ${err.message}`, 'WORKER_CREATE_FAILED'));
                return;
            }

            this.transport.onMessage((line) => {
                if (gen !== this._transportGeneration) return;
                this._handleEngineLine(line);
            });

            this.transport.onError((err) => {
                if (gen !== this._transportGeneration) return;
                this._handleWorkerError(err);
            });

            this._initTimer = setTimeout(() => {
                if (gen !== this._transportGeneration) return;
                this._failInit(makeError('Stockfish UCI initialization timed out', 'INIT_TIMEOUT'));
            }, this.initTimeoutMs);

            this._send('uci');
        });

        return this._initPromise;
    }

    async restart(reason = 'manual') {
        this._restartCount++;
        this._clearAllTimers();
        this._teardownTransport();

        // Fail active search if any
        if (this.activeSearch) {
            const active = this.activeSearch;
            this.activeSearch = null;
            active.reject(makeError(`Engine restarted (${reason})`, 'ENGINE_RESTARTED', { requestId: active.requestId }));
        }

        if (this._initReject) {
            const rejectInit = this._initReject;
            this._initPromise = null;
            this._initResolve = null;
            this._initReject = null;
            rejectInit(makeError(`Engine restarted during init (${reason})`, 'ENGINE_RESTARTED'));
        }

        this.state = 'uninitialized';
        return this.init();
    }

    dispose() {
        this._clearAllTimers();
        this._teardownTransport();
        if (this.activeSearch) {
            this.activeSearch.reject(makeError('Engine disposed', 'DISPOSED', { requestId: this.activeSearch.requestId }));
            this.activeSearch = null;
        }
        if (this.pendingRequest) {
            this.pendingRequest.reject(makeError('Engine disposed', 'DISPOSED', { requestId: this.pendingRequest.requestId }));
            this.pendingRequest = null;
        }
        this.state = 'uninitialized';
    }

    /**
     * Request analysis for a validated 6-field FEN.
     * Policy: Cancel-previous (latest request supersedes any older in-flight search).
     */
    analyze({
        requestId,
        fen,
        fenSource = 'manual',
        purpose = 'extension-analysis',
        multiPv = this.defaultMultiPv,
        movetime = 2500,
        depth = null,
        skillLevel = 20,
        selectionMode = 'very_high',
        onProgress = null
    }) {
        const reqId = requestId || `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

        // 1. Strict FEN validation before touching engine
        const validated = validateFen(fen);
        if (!validated.valid) {
            return Promise.reject(
                makeError(`Invalid FEN: ${validated.error}`, 'INVALID_FEN', { requestId: reqId })
            );
        }

        const status = getGameStatus(validated.state);
        const normalizedSelectionMode = normalizeSelectionMode(selectionMode);

        // 2. Short-circuit terminal positions (checkmate/stalemate) to avoid Stockfish 2018 no-bestmove hang
        if (status.legalMoveCount === 0) {
            this.cancel(null, 'SUPERSEDED_BY_TERMINAL');
            const terminalResp = createTerminalResponse({
                requestId: reqId,
                fen: validated.fen,
                fenSource,
                purpose,
                selectionMode: normalizedSelectionMode
            });
            return Promise.resolve(terminalResp);
        }

        const clampedMultiPv = Math.max(1, Math.min(5, Number(multiPv) || this.defaultMultiPv));
        const normalizedDepth = Number.isInteger(depth) && depth > 0 ? depth : null;
        const normalizedMovetime = normalizedDepth
            ? null
            : Math.max(100, Math.min(60000, Number(movetime) || 2500));
        const normalizedSkill = Math.max(0, Math.min(20, Number.isInteger(skillLevel) ? skillLevel : 20));

        return new Promise((resolve, reject) => {
            const job = {
                requestId: reqId,
                fen: validated.fen,
                fenSource,
                purpose,
                multiPv: clampedMultiPv,
                movetime: normalizedMovetime,
                depth: normalizedDepth,
                skillLevel: normalizedSkill,
                selectionMode: normalizedSelectionMode,
                onProgress: typeof onProgress === 'function' ? onProgress : null,
                resolve,
                reject
            };

            if (this.state === 'uninitialized' || this.state === 'error') {
                this._setPendingRequest(job);
                this.init().catch((err) => {
                    if (this.pendingRequest === job) {
                        this.pendingRequest = null;
                        job.reject(err);
                    }
                });
                return;
            }

            if (this.state === 'initializing') {
                this._setPendingRequest(job);
                return;
            }

            if (this.state === 'idle') {
                this._startJob(job);
                return;
            }

            if (this.state === 'searching') {
                this._setPendingRequest(job);
                this._requestStopActive('SUPERSEDED');
                return;
            }

            if (this.state === 'stopping') {
                this._setPendingRequest(job);
            }
        });
    }

    cancel(requestId = null, reason = 'CANCELLED') {
        let cancelledAny = false;

        if (this.pendingRequest && (!requestId || this.pendingRequest.requestId === requestId)) {
            const pending = this.pendingRequest;
            this.pendingRequest = null;
            pending.reject(makeError(`Analysis cancelled (${reason})`, 'CANCELLED', { requestId: pending.requestId, reason }));
            cancelledAny = true;
        }

        if (this.activeSearch && (!requestId || this.activeSearch.requestId === requestId)) {
            this._requestStopActive(reason);
            cancelledAny = true;
        }

        return cancelledAny;
    }

    _setPendingRequest(job) {
        if (this.pendingRequest) {
            const oldPending = this.pendingRequest;
            this.pendingRequest = null;
            oldPending.reject(makeError('Analysis superseded by newer request', 'CANCELLED', {
                requestId: oldPending.requestId,
                reason: 'SUPERSEDED'
            }));
        }
        this.pendingRequest = job;
    }

    _requestStopActive(reason) {
        if (!this.activeSearch) return;
        this.activeSearch.cancelled = true;
        this.activeSearch.cancelReason = reason;

        if (this.state === 'searching') {
            this.state = 'stopping';
            this._clearSearchTimer();
            this._send('stop');

            if (this._stopTimer) clearTimeout(this._stopTimer);
            this._stopTimer = setTimeout(() => {
                // Worker failed to emit bestmove after stop -> force restart to recover
                this._recoverFromHungStop();
            }, this.stopTimeoutMs);
        }
    }

    _recoverFromHungStop() {
        this._stopTimer = null;
        const stale = this.activeSearch;
        this.activeSearch = null;
        if (stale) {
            stale.reject(makeError('Engine did not acknowledge stop in time', 'STOP_TIMEOUT', { requestId: stale.requestId }));
        }

        const nextJob = this.pendingRequest;
        this.pendingRequest = null;

        this._teardownTransport();
        this.state = 'uninitialized';
        this._restartCount++;

        if (nextJob) {
            this._setPendingRequest(nextJob);
        }
        this.init().catch((err) => {
            if (this.pendingRequest) {
                const pending = this.pendingRequest;
                this.pendingRequest = null;
                pending.reject(err);
            }
        });
    }

    _startJob(job) {
        this.state = 'searching';

        // Configure dynamic UCI options only when changed & supported
        this._applySpinOptionIfSupported('MultiPV', job.multiPv, 'currentMultiPv');
        this._applySpinOptionIfSupported('Skill Level', job.skillLevel, 'currentSkillLevel');

        const aggregator = new PvAggregator({
            requestId: job.requestId,
            fen: job.fen,
            multiPv: job.multiPv,
            purpose: job.purpose,
            fenSource: job.fenSource,
            selectionMode: job.selectionMode
        });

        const timeoutMs = job.movetime
            ? job.movetime + this.searchSafetyBufferMs
            : Math.max(20000, this.searchSafetyBufferMs * 4);

        const timeoutId = setTimeout(() => {
            if (!this.activeSearch || this.activeSearch.requestId !== job.requestId) return;
            this._handleSearchTimeout(job.requestId);
        }, timeoutMs);

        this.activeSearch = {
            ...job,
            aggregator,
            timeoutId,
            cancelled: false,
            cancelReason: null,
            lastProgressAt: 0,
            lastProgressDepth: 0
        };

        this._send(`position fen ${job.fen}`);
        if (job.depth) {
            this._send(`go depth ${job.depth}`);
        } else {
            this._send(`go movetime ${job.movetime}`);
        }
    }

    _handleSearchTimeout(requestId) {
        if (!this.activeSearch || this.activeSearch.requestId !== requestId) return;
        const timedOut = this.activeSearch;
        this.activeSearch = null;
        this._clearSearchTimer();

        // Try graceful stop & restart worker so no stale search leaks
        const nextJob = this.pendingRequest;
        this.pendingRequest = null;

        this._teardownTransport();
        this.state = 'uninitialized';
        this._restartCount++;

        timedOut.reject(makeError('Engine search timed out', 'SEARCH_TIMEOUT', { requestId }));

        if (nextJob) {
            this._setPendingRequest(nextJob);
            this.init().catch((err) => {
                if (this.pendingRequest === nextJob) {
                    this.pendingRequest = null;
                    nextJob.reject(err);
                }
            });
        }
    }

    _applyInitialOptions() {
        // Apply ONLY options advertised by this Stockfish binary, clamped to reported min/max.
        // Skip fixed-range options (min === max) and redundant defaults (prevents single-thread WASM on_threads deadlock).
        this._applySpinOptionIfSupported('Threads', 1, null, { skipIfDefaultOrFixed: true });
        this._applySpinOptionIfSupported('Hash', 16, null, { skipIfDefaultOrFixed: true });
        this._applySpinOptionIfSupported('MultiPV', this.defaultMultiPv, 'currentMultiPv', { skipIfDefaultOrFixed: true });
        this._applySpinOptionIfSupported('Skill Level', 20, 'currentSkillLevel', { skipIfDefaultOrFixed: true });
        this._applySpinOptionIfSupported('Contempt', 0, null, { skipIfDefaultOrFixed: true });

        const analyseMode = this.supportedOptions.get('UCI_AnalyseMode');
        if (analyseMode && analyseMode.optionType === 'check') {
            if (analyseMode.defaultValue !== true) {
                this._send('setoption name UCI_AnalyseMode value true');
            }
            this.appliedOptions['UCI_AnalyseMode'] = true;
        }

        const analysisContempt = this.supportedOptions.get('Analysis Contempt');
        if (analysisContempt && analysisContempt.optionType === 'combo' && analysisContempt.vars.includes('Off')) {
            if (analysisContempt.defaultValue !== 'Off') {
                this._send('setoption name Analysis Contempt value Off');
            }
            this.appliedOptions['Analysis Contempt'] = 'Off';
        }
    }

    _applySpinOptionIfSupported(name, desiredValue, cacheField = null, { skipIfDefaultOrFixed = false } = {}) {
        const opt = this.supportedOptions.get(name);
        if (!opt || opt.optionType !== 'spin') return;

        const isFixed = typeof opt.min === 'number' && typeof opt.max === 'number' && opt.min === opt.max;
        const clamped = clamp(desiredValue, opt.min, opt.max);

        if (cacheField && this[cacheField] === clamped) return;

        this.appliedOptions[name] = clamped;
        if (cacheField) {
            this[cacheField] = clamped;
        }

        // Fixed options (e.g. Threads min 1 max 1 in single-threaded Stockfish WASM) must never be re-sent
        if (isFixed) return;
        if (skipIfDefaultOrFixed && clamped === opt.defaultValue) return;

        this._send(`setoption name ${name} value ${clamped}`);
    }

    _handleEngineLine(rawLine) {
        const parsed = parseUciLine(rawLine);

        if (this.state === 'initializing') {
            if (parsed.type === 'id' && parsed.field === 'name') {
                this.engineName = parsed.value;
            } else if (parsed.type === 'option') {
                this.supportedOptions.set(parsed.name, parsed);
            } else if (parsed.type === 'uciok') {
                this._applyInitialOptions();
                this._send('isready');
            } else if (parsed.type === 'readyok') {
                if (this._initTimer) {
                    clearTimeout(this._initTimer);
                    this._initTimer = null;
                }
                this.state = 'idle';
                const resolveInit = this._initResolve;
                this._initPromise = null;
                this._initResolve = null;
                this._initReject = null;
                if (resolveInit) resolveInit(this.getStatus());

                if (this.pendingRequest) {
                    const next = this.pendingRequest;
                    this.pendingRequest = null;
                    this._startJob(next);
                }
            }
            return;
        }

        // Only collect info lines for an active, non-cancelled search
        if (parsed.type === 'info') {
            if (this.state !== 'searching' || !this.activeSearch || this.activeSearch.cancelled) {
                return;
            }

            const updated = this.activeSearch.aggregator.ingestInfo(parsed);

            // Defensive fallback if engine ever emits terminal depth 0 without bestmove
            if (parsed.depth === 0 && parsed.score && (!parsed.pv || parsed.pv.length === 0)) {
                this._finishActiveSearch(null);
                return;
            }

            if (updated && this.activeSearch.onProgress) {
                const now = Date.now();
                const currentDepth = this.activeSearch.aggregator.maxDepth;
                const shouldEmit =
                    (now - this.activeSearch.lastProgressAt >= this.progressThrottleMs) ||
                    (currentDepth > this.activeSearch.lastProgressDepth);

                if (shouldEmit) {
                    this.activeSearch.lastProgressAt = now;
                    this.activeSearch.lastProgressDepth = currentDepth;
                    try {
                        const progressSnapshot = this.activeSearch.aggregator.getSnapshot({ isFinal: false });
                        if (progressSnapshot.variations.length > 0) {
                            this.activeSearch.onProgress(progressSnapshot);
                        }
                    } catch (err) {
                        this.logger?.warn?.('onProgress callback failed:', err);
                    }
                }
            }
            return;
        }

        if (parsed.type === 'bestmove') {
            if (this._stopTimer) {
                clearTimeout(this._stopTimer);
                this._stopTimer = null;
            }

            if (this.state === 'stopping' || (this.activeSearch && this.activeSearch.cancelled)) {
                const cancelledJob = this.activeSearch;
                this.activeSearch = null;
                this._clearSearchTimer();
                this.state = 'idle';

                if (cancelledJob) {
                    cancelledJob.reject(makeError(
                        `Analysis cancelled (${cancelledJob.cancelReason || 'CANCELLED'})`,
                        'CANCELLED',
                        { requestId: cancelledJob.requestId, reason: cancelledJob.cancelReason || 'CANCELLED' }
                    ));
                }

                if (this.pendingRequest) {
                    const next = this.pendingRequest;
                    this.pendingRequest = null;
                    this._startJob(next);
                }
                return;
            }

            if (this.state === 'searching' && this.activeSearch) {
                this._finishActiveSearch(parsed.move);
            }
        }
    }

    _finishActiveSearch(bestMove) {
        const finished = this.activeSearch;
        this.activeSearch = null;
        this._clearSearchTimer();
        this.state = 'idle';

        if (!finished) return;

        try {
            const result = finished.aggregator.getSnapshot({ isFinal: true, bestMove });
            finished.resolve(result);
        } catch (err) {
            finished.reject(err);
        }

        if (this.pendingRequest) {
            const next = this.pendingRequest;
            this.pendingRequest = null;
            this._startJob(next);
        }
    }

    _handleWorkerError(err) {
        const message = err?.message || String(err || 'Unknown Stockfish Worker error');
        this._lastError = message;
        this._clearAllTimers();
        this._teardownTransport();

        if (this.state === 'initializing') {
            this._failInit(makeError(message, 'WORKER_ERROR'));
            return;
        }

        this.state = 'error';

        if (this.activeSearch) {
            const failed = this.activeSearch;
            this.activeSearch = null;
            failed.reject(makeError(message, 'WORKER_ERROR', { requestId: failed.requestId }));
        }

        // Automatically recover if there is a pending request waiting
        if (this.pendingRequest) {
            this._restartCount++;
            this.init().catch((initErr) => {
                if (this.pendingRequest) {
                    const pending = this.pendingRequest;
                    this.pendingRequest = null;
                    pending.reject(initErr);
                }
            });
        }
    }

    _failInit(err) {
        if (this._initTimer) {
            clearTimeout(this._initTimer);
            this._initTimer = null;
        }
        this._lastError = err.message;
        this.state = 'error';
        this._teardownTransport();

        const rejectInit = this._initReject;
        this._initPromise = null;
        this._initResolve = null;
        this._initReject = null;
        if (rejectInit) rejectInit(err);
    }

    _send(cmd) {
        if (this.transport) {
            this.transport.postMessage(cmd);
        }
    }

    _clearSearchTimer() {
        if (this.activeSearch && this.activeSearch.timeoutId) {
            clearTimeout(this.activeSearch.timeoutId);
            this.activeSearch.timeoutId = null;
        }
    }

    _clearAllTimers() {
        if (this._initTimer) {
            clearTimeout(this._initTimer);
            this._initTimer = null;
        }
        if (this._stopTimer) {
            clearTimeout(this._stopTimer);
            this._stopTimer = null;
        }
        this._clearSearchTimer();
    }

    _teardownTransport() {
        this._transportGeneration++;
        if (this.transport) {
            try {
                this.transport.terminate();
            } catch {
                // Ignore terminate errors on already dead workers
            }
            this.transport = null;
        }
    }
}
