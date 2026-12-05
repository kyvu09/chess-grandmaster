import test from 'node:test';
import assert from 'node:assert/strict';

import { STARTPOS_FEN } from '../src/core/chess-rules.js';
import { parseUciLine } from '../src/core/uci-parser.js';
import {
    PvAggregator,
    formatScore,
    normalizeScoreToWhite,
    scoreToComparableValue,
    selectVariationByMode
} from '../src/core/analysis-service.js';

test('parseUciLine parses full PV move sequences, scores, bounds, nodes, and options', () => {
    const infoLine = parseUciLine(
        'info depth 18 seldepth 24 multipv 2 score cp 20 nodes 120000 nps 540000 time 222 pv d2d4 d7d5 c2c4 e7e6'
    );
    assert.equal(infoLine.type, 'info');
    assert.equal(infoLine.depth, 18);
    assert.equal(infoLine.seldepth, 24);
    assert.equal(infoLine.multipv, 2);
    assert.deepEqual(infoLine.score, { type: 'cp', value: 20 });
    assert.equal(infoLine.bound, null);
    assert.equal(infoLine.nodes, 120000);
    assert.deepEqual(infoLine.pv, ['d2d4', 'd7d5', 'c2c4', 'e7e6']);

    const mateLine = parseUciLine('info depth 10 multipv 1 score mate -3 nodes 9000 pv e7e8q g8h7');
    assert.deepEqual(mateLine.score, { type: 'mate', value: -3 });
    assert.deepEqual(mateLine.pv, ['e7e8q', 'g8h7']);

    const boundLine = parseUciLine('info depth 12 multipv 3 score cp -10 upperbound nodes 5000 pv e2e3 d7d5');
    assert.equal(boundLine.bound, 'upperbound');

    const spinOpt = parseUciLine('option name MultiPV type spin default 1 min 1 max 500');
    assert.deepEqual(spinOpt, {
        type: 'option',
        name: 'MultiPV',
        optionType: 'spin',
        defaultValue: 1,
        min: 1,
        max: 500,
        vars: []
    });

    const comboOpt = parseUciLine('option name Analysis Contempt type combo default Both var Both var Off var White var Black');
    assert.equal(comboOpt.name, 'Analysis Contempt');
    assert.equal(comboOpt.defaultValue, 'Both');
    assert.deepEqual(comboOpt.vars, ['Both', 'Off', 'White', 'Black']);

    assert.deepEqual(parseUciLine('bestmove e2e4 ponder e7e5'), {
        type: 'bestmove',
        move: 'e2e4',
        ponder: 'e7e5',
        raw: 'bestmove e2e4 ponder e7e5'
    });

    assert.equal(parseUciLine('bestmove (none)').move, null);
});

test('PvAggregator preserves full exact PV over later upperbound line and handles mixed depths', () => {
    const agg = new PvAggregator({
        requestId: 'req-mixed',
        fen: STARTPOS_FEN,
        multiPv: 5
    });

    const lines = [
        // Complete depth 4 exact snapshot
        'info depth 4 seldepth 4 multipv 1 score cp 106 nodes 1299 pv e2e4 e7e6 d2d4 b7b6',
        'info depth 4 seldepth 4 multipv 2 score cp 9 nodes 1299 pv d2d4 d7d5 e2e3 e7e6',
        'info depth 4 seldepth 4 multipv 3 score cp 3 nodes 1299 pv e2e3 e7e6 d1f3 c7c6',
        'info depth 4 seldepth 4 multipv 4 score cp -20 nodes 1299 pv g1f3 d7d5 e2e3 e7e6',
        'info depth 4 seldepth 4 multipv 5 score cp -40 nodes 1299 pv d2d3 d7d5 e2e4 e7e5',
        // Interrupted depth 5 snapshot (rank 3 is upperbound, ranks 4-5 re-emitted at depth 4)
        'info depth 5 seldepth 5 multipv 1 score cp 47 nodes 1913 pv e2e4 d7d5 d1f3 c7c6 d2d4 d5e4 f3e4',
        'info depth 5 seldepth 5 multipv 2 score cp 19 nodes 1913 pv d2d4 d7d5 e2e3 e7e6',
        'info depth 5 seldepth 5 multipv 3 score cp -10 upperbound nodes 1913 pv e2e3 d7d5',
        'info depth 4 seldepth 4 multipv 4 score cp -20 nodes 1913 pv g1f3 d7d5 e2e3 e7e6',
        'info depth 4 seldepth 4 multipv 5 score cp -40 nodes 1913 pv d2d3 d7d5 e2e4 e7e5'
    ];

    for (const line of lines) {
        agg.ingestInfo(parseUciLine(line));
    }

    const res = agg.getSnapshot({ isFinal: true, bestMove: 'e2e4' });
    assert.equal(res.requestId, 'req-mixed');
    assert.equal(res.variations.length, 5);
    assert.equal(res.bestMove, 'e2e4');
    assert.equal(res.depth, 5);

    // Rank 1 has full 7-move PV from depth 5
    assert.deepEqual(res.variations[0].moves, ['e2e4', 'd7d5', 'd1f3', 'c7c6', 'd2d4', 'd5e4', 'f3e4']);
    assert.deepEqual(res.variations[0].sanMoves, ['e4', 'd5', 'Qf3', 'c6', 'd4', 'dxe4', 'Qxe4']);

    // Rank 3 preserved the exact 4-move PV from depth 4 instead of truncated upperbound at depth 5
    assert.equal(res.variations[2].depth, 4);
    assert.equal(res.variations[2].bound, null);
    assert.deepEqual(res.variations[2].moves, ['e2e3', 'e7e6', 'd1f3', 'c7c6']);

    // All 5 first moves are unique
    const firstMoves = new Set(res.variations.map(v => v.moves[0]));
    assert.equal(firstMoves.size, 5);
});

test('PvAggregator deduplicates root moves when rank swaps occur mid-iteration', () => {
    const agg = new PvAggregator({
        requestId: 'req-swap',
        fen: STARTPOS_FEN,
        multiPv: 5
    });

    // Depth 3: #1 e2e4, #2 e2e3, #3 d2d4, #4 g1f3, #5 b1c3
    agg.ingestInfo(parseUciLine('info depth 3 multipv 1 score cp 50 nodes 500 pv e2e4 e7e5'));
    agg.ingestInfo(parseUciLine('info depth 3 multipv 2 score cp 40 nodes 500 pv e2e3 e7e5'));
    agg.ingestInfo(parseUciLine('info depth 3 multipv 3 score cp 35 nodes 500 pv d2d4 d7d5'));
    agg.ingestInfo(parseUciLine('info depth 3 multipv 4 score cp 30 nodes 500 pv g1f3 d7d5'));
    agg.ingestInfo(parseUciLine('info depth 3 multipv 5 score cp 20 nodes 500 pv b1c3 d7d5'));

    // Depth 4 stops after rank 2: d2d4 jumped to #2, so latestExactByRank[2] and [3] both have d2d4!
    agg.ingestInfo(parseUciLine('info depth 4 multipv 1 score cp 55 nodes 900 pv e2e4 c7c5'));
    agg.ingestInfo(parseUciLine('info depth 4 multipv 2 score cp 45 nodes 900 pv d2d4 d7d5 c2c4'));

    const res = agg.getSnapshot({ isFinal: true, bestMove: 'e2e4' });
    assert.equal(res.variations.length, 5);
    const roots = res.variations.map(v => v.moves[0]);
    assert.equal(new Set(roots).size, 5, 'Should have 5 distinct first moves after backfill');
    assert.ok(roots.includes('e2e3'), 'Should backfill e2e3 from depth 3');
});

test('PvAggregator normalizes scores to White when Black is to move and keeps mate distinct', () => {
    const blackToMoveFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
    const agg = new PvAggregator({
        requestId: 'req-black',
        fen: blackToMoveFen,
        multiPv: 5
    });

    agg.ingestInfo(parseUciLine('info depth 10 multipv 1 score mate 2 nodes 5000 pv c7c5 g1f3'));
    agg.ingestInfo(parseUciLine('info depth 10 multipv 2 score cp -45 nodes 5000 pv e7e5 g1f3'));

    const res = agg.getSnapshot({ isFinal: true, bestMove: 'c7c5' });
    // Mate +2 for Black -> rank #1, White normalized is mate -2
    assert.deepEqual(res.variations[0].score, { type: 'mate', value: 2 });
    assert.deepEqual(res.variations[0].scoreWhite, { type: 'mate', value: -2 });
    assert.equal(formatScore(res.variations[0].scoreWhite), '-M2');

    // Raw UCI score is side-to-move (-45 for Black) -> rank #2, White normalized is +45
    assert.deepEqual(res.variations[1].score, { type: 'cp', value: -45 });
    assert.deepEqual(res.variations[1].scoreWhite, { type: 'cp', value: 45 });
    assert.deepEqual(normalizeScoreToWhite({ type: 'cp', value: 0 }, 'b'), { type: 'cp', value: 0 });
});

test('PvAggregator flags FEWER_THAN_5_LEGAL_LINES when position has fewer than 5 legal moves', () => {
    // Black king on h8 checked by White queen on f6 -> exactly 2 legal moves: Kg8 and Kh7
    const twoMoveFen = '7k/8/5Q2/8/8/8/8/K7 b - - 0 1';
    const agg = new PvAggregator({
        requestId: 'req-two-moves',
        fen: twoMoveFen,
        multiPv: 5
    });

    agg.ingestInfo(parseUciLine('info depth 8 multipv 1 score mate -3 nodes 400 pv h8g8'));
    agg.ingestInfo(parseUciLine('info depth 8 multipv 2 score mate -2 nodes 400 pv h8h7'));
    const res = agg.getSnapshot({ isFinal: true, bestMove: 'h8g8' });

    assert.equal(res.legalMoveCount, 2);
    assert.equal(res.variations.length, 2);
    assert.equal(res.partialReason, 'FEWER_THAN_5_LEGAL_LINES');
});

test('scoreToComparableValue orders mate and centipawn scores strictly from best to worst', () => {
    const ordered = [
        { type: 'mate', value: 1 },
        { type: 'mate', value: 3 },
        { type: 'cp', value: 250 },
        { type: 'cp', value: 0 },
        { type: 'cp', value: -180 },
        { type: 'mate', value: -5 },
        { type: 'mate', value: -1 },
        { type: 'mate', value: 0 }
    ];

    for (let i = 0; i < ordered.length - 1; i++) {
        assert.ok(
            scoreToComparableValue(ordered[i]) > scoreToComparableValue(ordered[i + 1]),
            `Expected ${JSON.stringify(ordered[i])} > ${JSON.stringify(ordered[i + 1])}`
        );
    }
});

test('PvAggregator ranks 5 moves best-to-worst and very_low always picks the lowest-evaluated move', () => {
    const agg = new PvAggregator({
        requestId: 'req-very-low',
        fen: STARTPOS_FEN,
        multiPv: 5,
        selectionMode: 'very_low'
    });

    // Intentionally feed scores out of order across mixed depths
    agg.ingestInfo(parseUciLine('info depth 10 multipv 1 score cp 25 nodes 10000 pv d2d4 d7d5'));
    agg.ingestInfo(parseUciLine('info depth 10 multipv 2 score cp 45 nodes 10000 pv e2e4 e7e5'));
    agg.ingestInfo(parseUciLine('info depth 9 multipv 3 score cp -35 nodes 10000 pv a2a3 d7d5'));
    agg.ingestInfo(parseUciLine('info depth 9 multipv 4 score cp 10 nodes 10000 pv g1f3 d7d5'));
    agg.ingestInfo(parseUciLine('info depth 9 multipv 5 score cp -5 nodes 10000 pv c2c4 e7e5'));

    const res = agg.getSnapshot({ isFinal: true, bestMove: 'e2e4' });
    assert.equal(res.variations.length, 5);
    assert.deepEqual(
        res.variations.map(v => v.moves[0]),
        ['e2e4', 'd2d4', 'g1f3', 'c2c4', 'a2a3']
    );
    assert.equal(res.bestMove, 'e2e4');
    assert.equal(res.selectionMode, 'very_low');
    assert.equal(res.selectedRank, 5);
    assert.equal(res.selectedMove, 'a2a3');

    // Verify all 5 tiers map strictly to ranks #1..#5 (plus legacy 'best' alias -> #1)
    assert.equal(selectVariationByMode(res.variations, 'very_high').selectedMove, 'e2e4');
    assert.equal(selectVariationByMode(res.variations, 'best').selectedMove, 'e2e4');
    assert.equal(selectVariationByMode(res.variations, 'high').selectedMove, 'd2d4');
    assert.equal(selectVariationByMode(res.variations, 'medium').selectedMove, 'g1f3');
    assert.equal(selectVariationByMode(res.variations, 'low').selectedMove, 'c2c4');
    assert.equal(selectVariationByMode(res.variations, 'very_low').selectedMove, 'a2a3');
});

test('5-tier selection clamps safely on Black turn when fewer than 5 legal moves exist', () => {
    // Black to move: higher UCI cp is better for Black; lower UCI cp (or faster negative mate) is worse for Black
    const twoMoveFen = '7k/8/5Q2/8/8/8/8/K7 b - - 0 1';
    const agg = new PvAggregator({
        requestId: 'req-vl-black',
        fen: twoMoveFen,
        multiPv: 5,
        selectionMode: 'very_low'
    });

    // mate -2 (gets mated in 2) is WORSE than mate -5 (survives 5 moves)
    agg.ingestInfo(parseUciLine('info depth 8 multipv 1 score mate -5 nodes 400 pv h8g8'));
    agg.ingestInfo(parseUciLine('info depth 8 multipv 2 score mate -2 nodes 400 pv h8h7'));

    const res = agg.getSnapshot({ isFinal: true, bestMove: 'h8g8' });
    assert.equal(res.variations.length, 2);
    assert.equal(res.bestMove, 'h8g8');
    assert.equal(res.selectedRank, 2);
    assert.equal(res.selectedMove, 'h8h7');

    // Only 2 legal moves -> very_high=#1, high/medium/low/very_low clamp to #2
    assert.equal(selectVariationByMode(res.variations, 'very_high').selectedRank, 1);
    assert.equal(selectVariationByMode(res.variations, 'high').selectedRank, 2);
    assert.equal(selectVariationByMode(res.variations, 'medium').selectedRank, 2);
    assert.equal(selectVariationByMode(res.variations, 'low').selectedRank, 2);
    assert.equal(selectVariationByMode(res.variations, 'very_low').selectedRank, 2);
});
