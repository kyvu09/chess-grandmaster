import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import { STARTPOS_FEN, applyUciMove, parseFen } from '../src/core/chess-rules.js';
import { scoreToComparableValue } from '../src/core/analysis-service.js';
import { EngineController } from '../src/core/engine-controller.js';

const require = createRequire(import.meta.url);
const SF_DIR = path.resolve('src/lib/stockfish');
const SF_CODE = fs.readFileSync(path.join(SF_DIR, 'stockfish.js'), 'utf8');

/**
 * Runs the real bundled src/lib/stockfish/stockfish.js + stockfish.wasm
 * inside a Node VM Worker harness matching browser Web Worker async postMessage semantics.
 */
function createRealStockfishTransport() {
    let messageHandler = null;
    let errorHandler = null;
    let terminated = false;
    const timers = new Set();
    const intervals = new Set();

    const ctx = {
        console,
        setTimeout(fn, ms, ...args) {
            if (terminated) return 0;
            const id = setTimeout(() => {
                timers.delete(id);
                if (!terminated) fn(...args);
            }, ms);
            timers.add(id);
            return id;
        },
        clearTimeout(id) {
            timers.delete(id);
            clearTimeout(id);
        },
        setInterval(fn, ms, ...args) {
            if (terminated) return 0;
            const id = setInterval(() => {
                if (!terminated) fn(...args);
            }, ms);
            intervals.add(id);
            return id;
        },
        clearInterval(id) {
            intervals.delete(id);
            clearInterval(id);
        },
        performance,
        process,
        Buffer,
        require,
        __dirname: SF_DIR,
        __filename: path.join(SF_DIR, 'stockfish.js'),
        URL,
        TextDecoder,
        TextEncoder,
        WebAssembly,
        Uint8Array,
        Int8Array,
        Uint16Array,
        Int16Array,
        Uint32Array,
        Int32Array,
        Float32Array,
        Float64Array,
        ArrayBuffer,
        DataView,
        postMessage(msg) {
            if (terminated) return;
            setImmediate(() => {
                if (!terminated && messageHandler && typeof msg === 'string') {
                    messageHandler(msg);
                }
            });
        },
        close() {
            terminated = true;
            for (const id of timers) clearTimeout(id);
            for (const id of intervals) clearInterval(id);
            timers.clear();
            intervals.clear();
        }
    };
    ctx.self = ctx;
    ctx.global = ctx;

    vm.runInNewContext(SF_CODE, ctx);

    return {
        postMessage(cmd) {
            if (terminated) return;
            setImmediate(() => {
                if (terminated) return;
                try {
                    ctx.onmessage({ data: cmd });
                } catch (err) {
                    if (errorHandler) errorHandler(err);
                }
            });
        },
        terminate() {
            ctx.close();
        },
        onMessage(cb) {
            messageHandler = cb;
        },
        onError(cb) {
            errorHandler = cb;
        }
    };
}

/**
 * Deterministic mock transport for testing state machine edge cases
 * (stop handshake, stray info filtering, worker crashes, timeouts).
 */
function createMockTransport() {
    const sent = [];
    let msgCb = null;
    let errCb = null;
    let terminated = false;

    const api = {
        sent,
        isTerminated: () => terminated,
        emit(line) {
            if (!terminated && msgCb) msgCb(line);
        },
        emitError(err) {
            if (!terminated && errCb) errCb(err);
        },
        transport: {
            postMessage(cmd) {
                sent.push(cmd);
                if (cmd === 'uci') {
                    setImmediate(() => {
                        api.emit('id name MockFish 1.0');
                        api.emit('option name Threads type spin default 1 min 1 max 1');
                        api.emit('option name Hash type spin default 16 min 16 max 16');
                        api.emit('option name MultiPV type spin default 1 min 1 max 500');
                        api.emit('option name Skill Level type spin default 20 min 0 max 20');
                        api.emit('option name UCI_AnalyseMode type check default false');
                        api.emit('uciok');
                    });
                } else if (cmd === 'isready') {
                    setImmediate(() => api.emit('readyok'));
                }
            },
            terminate() {
                terminated = true;
            },
            onMessage(cb) { msgCb = cb; },
            onError(cb) { errCb = cb; }
        }
    };
    return api;
}

test('Mock EngineController: strict stop -> bestmove handshake with zero stray PV leakage', async () => {
    const mock = createMockTransport();
    const controller = new EngineController({
        createTransport: () => mock.transport,
        defaultMultiPv: 5
    });

    await controller.init();
    assert.equal(controller.state, 'idle');
    // Fixed options (min === max) are recorded as applied but NOT sent via setoption
    assert.ok(!mock.sent.some(cmd => cmd.startsWith('setoption name Threads')));
    assert.ok(!mock.sent.some(cmd => cmd.startsWith('setoption name Hash')));
    assert.equal(controller.appliedOptions.Threads, 1);
    assert.equal(controller.appliedOptions.Hash, 16);
    assert.ok(mock.sent.includes('setoption name MultiPV value 5'));

    const fen1 = STARTPOS_FEN;
    const fen2 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';

    const p1 = controller.analyze({ requestId: 'req-1', fen: fen1, movetime: 2000 });
    assert.equal(controller.state, 'searching');
    mock.emit('info depth 5 multipv 1 score cp 40 nodes 1000 pv e2e4 e7e5');

    // Request 2 arrives while Request 1 is still searching
    const p2 = controller.analyze({ requestId: 'req-2', fen: fen2, movetime: 2000 });
    assert.equal(controller.state, 'stopping');
    assert.ok(mock.sent.includes('stop'));
    // Must NOT send fen2 before req-1's bestmove arrives!
    assert.ok(!mock.sent.includes(`position fen ${fen2}`));

    // Stray info line from req-1 during stopping must be ignored
    mock.emit('info depth 6 multipv 1 score cp 999 nodes 1500 pv a2a3 a7a6');
    // Now req-1 finishes stopping
    mock.emit('bestmove e2e4');

    await assert.rejects(p1, (err) => err.code === 'CANCELLED' && err.requestId === 'req-1');

    // Now req-2 should have started cleanly!
    assert.equal(controller.state, 'searching');
    assert.ok(mock.sent.includes(`position fen ${fen2}`));

    mock.emit('info depth 8 multipv 1 score cp -30 nodes 4000 pv c7c5 g1f3 d7d6');
    mock.emit('bestmove c7c5');

    const res2 = await p2;
    assert.equal(res2.requestId, 'req-2');
    assert.equal(res2.fen, fen2);
    assert.equal(res2.bestMove, 'c7c5');
    assert.deepEqual(res2.variations[0].moves, ['c7c5', 'g1f3', 'd7d6']);
    assert.equal(controller.state, 'idle');
});

test('Mock EngineController: recovers automatically after Worker error', async () => {
    const mocks = [];
    const controller = new EngineController({
        createTransport: () => {
            const m = createMockTransport();
            mocks.push(m);
            return m.transport;
        }
    });

    await controller.init();
    const pFail = controller.analyze({ requestId: 'req-crash', fen: STARTPOS_FEN, movetime: 2000 });
    mocks[0].emitError(new Error('Simulated WASM crash'));
    await assert.rejects(pFail, (err) => err.code === 'WORKER_ERROR');
    assert.equal(controller.state, 'error');

    // Next request automatically spawns a fresh worker and completes
    const pRecover = controller.analyze({ requestId: 'req-ok', fen: STARTPOS_FEN, movetime: 2000 });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(mocks.length, 2);
    mocks[1].emit('info depth 6 multipv 1 score cp 35 nodes 1200 pv d2d4 d7d5');
    mocks[1].emit('bestmove d2d4');

    const res = await pRecover;
    assert.equal(res.requestId, 'req-ok');
    assert.equal(res.bestMove, 'd2d4');
});

test('Real Stockfish WASM Integration: MultiPV=5 across opening, mate, special moves, <5 PVs, terminal & rapid cancel', async () => {
    const controller = new EngineController({
        createTransport: createRealStockfishTransport,
        defaultMultiPv: 5,
        initTimeoutMs: 15000,
        stopTimeoutMs: 3000
    });

    try {
        // 1. Verify UCI negotiation & clamped option limits for bundled Stockfish 2018-11-29
        const status = await controller.init();
        assert.match(status.engineName, /Stockfish/i);
        assert.equal(status.appliedOptions.Threads, 1);
        assert.equal(status.appliedOptions.Hash, 16);
        assert.equal(status.appliedOptions.MultiPV, 5);
        assert.equal(status.appliedOptions['Skill Level'], 20);
        assert.equal(status.appliedOptions['UCI_AnalyseMode'], true);

        // 2. Opening position: returns 5 distinct variations with full PV moves & SAN
        const t0 = Date.now();
        const progressEvents = [];
        const openRes = await controller.analyze({
            requestId: 'real-open',
            fen: STARTPOS_FEN,
            movetime: 600,
            onProgress: (snap) => progressEvents.push(snap)
        });
        const elapsedMs = Date.now() - t0;

        assert.equal(openRes.requestId, 'real-open');
        assert.equal(openRes.variations.length, 5);
        assert.ok(openRes.depth >= 4, `Expected depth >= 4, got ${openRes.depth}`);
        assert.ok(openRes.variations[0].moves.length >= 2, 'Should capture full multi-move PV');
        assert.equal(openRes.variations[0].moves.length, openRes.variations[0].sanMoves.length);
        assert.equal(openRes.variations[0].score.type, 'cp');
        assert.equal(new Set(openRes.variations.map(v => v.moves[0])).size, 5);
        assert.ok(elapsedMs < 5000, `Response took too long: ${elapsedMs}ms`);

        // 3. Forced Mate-in-1: score must stay type 'mate' (not coerced to cp!)
        const mate1Fen = '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1';
        const mateRes = await controller.analyze({
            requestId: 'real-mate1',
            fen: mate1Fen,
            depth: 6
        });
        assert.equal(mateRes.bestMove, 'e1e8');
        assert.equal(mateRes.variations[0].score.type, 'mate');
        assert.equal(mateRes.variations[0].score.value, 1);
        assert.equal(mateRes.variations[0].sanMoves[0], 'Re8#');

        // 4. Promotion position: White pawn on e7 promotes cleanly
        const promoFen = '7k/4P3/8/8/8/8/5K2/8 w - - 0 1';
        const promoRes = await controller.analyze({
            requestId: 'real-promo',
            fen: promoFen,
            depth: 6
        });
        assert.ok(promoRes.bestMove.startsWith('e7e8'), `Expected promotion move, got ${promoRes.bestMove}`);
        assert.ok(promoRes.variations.length === 5);

        // 5. Fewer than 5 legal moves (Black king on h8 checked by Queen on f6 -> exactly 2 legal moves: Kg8, Kh7)
        const fewFen = '7k/8/5Q2/8/8/8/8/K7 b - - 0 1';
        const fewRes = await controller.analyze({
            requestId: 'real-few',
            fen: fewFen,
            depth: 6
        });
        assert.equal(fewRes.legalMoveCount, 2);
        assert.equal(fewRes.variations.length, 2);
        assert.ok(['h8g8', 'h8h7'].includes(fewRes.bestMove));
        assert.equal(fewRes.partialReason, 'FEWER_THAN_5_LEGAL_LINES');

        // 6. Terminal positions (Checkmate & Stalemate): instant response without hanging Stockfish 2018!
        const checkmateFen = '6k1/6Q1/6K1/8/8/8/8/8 b - - 0 1';
        const staleFen = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';

        const cmRes = await controller.analyze({ requestId: 'real-cm', fen: checkmateFen, depth: 6 });
        assert.equal(cmRes.terminal, 'checkmate');
        assert.equal(cmRes.variations.length, 0);
        assert.equal(cmRes.bestMove, null);

        const stRes = await controller.analyze({ requestId: 'real-st', fen: staleFen, depth: 6 });
        assert.equal(stRes.terminal, 'stalemate');
        assert.equal(stRes.variations.length, 0);
        assert.equal(stRes.bestMove, null);

        // 7. Invalid FEN rejected immediately
        await assert.rejects(
            controller.analyze({ requestId: 'real-bad', fen: '8/8/8/8/8/8/8/8 w - - 0 1' }),
            (err) => err.code === 'INVALID_FEN'
        );

        // 8. Very Low mode on real Stockfish WASM: returns 5 ranked moves and always selects #5 (lowest score)
        const vlRes = await controller.analyze({
            requestId: 'real-very-low',
            fen: STARTPOS_FEN,
            movetime: 600,
            selectionMode: 'very_low'
        });
        assert.equal(vlRes.variations.length, 5);
        assert.equal(vlRes.selectionMode, 'very_low');
        assert.equal(vlRes.selectedRank, 5);
        assert.equal(vlRes.selectedMove, vlRes.variations[4].moves[0]);
        assert.equal(vlRes.bestMove, vlRes.variations[0].moves[0]);
        const selectedVal = scoreToComparableValue(vlRes.variations[4].score);
        for (let i = 0; i < 4; i++) {
            assert.ok(
                selectedVal <= scoreToComparableValue(vlRes.variations[i].score),
                `Expected rank #5 (${selectedVal}) <= rank #${i + 1} (${scoreToComparableValue(vlRes.variations[i].score)})`
            );
        }

        // 9. Rapid back-to-back requests: cancel old, zero PV mixing on final result
        const fenA = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
        const fenB = 'rnbqkb1r/pp2pppp/3p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R b KQkq - 0 5';
        const fenC = 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1'; // Kiwipete (castling/middlegame)

        const rA = controller.analyze({ requestId: 'rapid-A', fen: fenA, movetime: 2500 });
        const rB = controller.analyze({ requestId: 'rapid-B', fen: fenB, movetime: 2500 });
        const rC = controller.analyze({ requestId: 'rapid-C', fen: fenC, movetime: 600 });

        const [, , resC] = await Promise.all([
            assert.rejects(rA, (err) => err.code === 'CANCELLED'),
            assert.rejects(rB, (err) => err.code === 'CANCELLED'),
            rC
        ]);
        assert.equal(resC.requestId, 'rapid-C');
        assert.equal(resC.fen, fenC);
        assert.equal(resC.variations.length, 5);

        // Verify EVERY returned move in resC is strictly legal from fenC (zero leakage from fenA/fenB)
        const stateC = parseFen(fenC);
        for (const v of resC.variations) {
            let cur = stateC;
            for (const uci of v.moves) {
                const applied = applyUciMove(cur, uci);
                assert.ok(applied, `Illegal leaked move ${uci} in variation #${v.rank} for Kiwipete`);
                cur = applied.state;
            }
        }
    } finally {
        controller.dispose();
    }
});
