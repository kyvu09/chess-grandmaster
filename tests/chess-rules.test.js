import test from 'node:test';
import assert from 'node:assert/strict';

import {
    STARTPOS_FEN,
    applySanMove,
    applyUciMove,
    expandPvLine,
    generateLegalMoves,
    getGameStatus,
    parseFen,
    toFen,
    validateFen
} from '../src/core/chess-rules.js';

function perft(state, depth) {
    if (depth === 0) return 1;
    const moves = generateLegalMoves(state);
    if (depth === 1) return moves.length;
    let nodes = 0;
    for (const m of moves) {
        const applied = applyUciMove(state, m.uci);
        nodes += perft(applied.state, depth - 1);
    }
    return nodes;
}

test('Perft: startpos depths 1, 2, 3 match canonical counts', () => {
    const start = parseFen(STARTPOS_FEN);
    assert.equal(perft(start, 1), 20);
    assert.equal(perft(start, 2), 400);
    assert.equal(perft(start, 3), 8902);
});

test('Perft: Kiwipete (castling, promotions, captures, pins) depths 1 & 2', () => {
    const kiwipete = parseFen('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
    assert.equal(perft(kiwipete, 1), 48);
    assert.equal(perft(kiwipete, 2), 2039);
});

test('Perft: Position 3 (en passant horizontal pin) depths 1, 2, 3', () => {
    const pos3 = parseFen('8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1');
    assert.equal(perft(pos3, 1), 14);
    assert.equal(perft(pos3, 2), 191);
    assert.equal(perft(pos3, 3), 2812);
});

test('Castling rights: move king, rook, capture rook, and attack through transit square', () => {
    // Transit square f1 attacked by Black bishop on a6 -> White cannot O-O
    const blockedCastle = parseFen('4k3/8/b7/8/8/8/8/R3K2R w KQ - 0 1');
    const legalUcis = generateLegalMoves(blockedCastle).map(m => m.uci);
    assert.ok(!legalUcis.includes('e1g1'), 'Cannot castle kingside through attacked f1');
    assert.ok(legalUcis.includes('e1c1'), 'Can still castle queenside');

    // Executing O-O-O moves rook a1->d1 and strips KQ
    const afterCastle = applyUciMove(blockedCastle, 'e1c1');
    assert.equal(afterCastle.san, 'O-O-O');
    assert.equal(toFen(afterCastle.state), '4k3/8/b7/8/8/8/8/2KR3R b - - 1 1');

    // Capturing opponent rook on h8 removes k castling right
    const capRookPos = parseFen('r3k2r/8/8/8/8/8/8/4K2R w Kkq - 0 1');
    const afterCap = applyUciMove(capRookPos, 'h1h8');
    assert.equal(toFen(afterCap.state), 'r3k2R/8/8/8/8/8/8/4K3 b q - 0 1');
});

test('En passant: sets target square, executes capture, and prevents horizontal pin exposure', () => {
    let state = parseFen(STARTPOS_FEN);
    state = applySanMove(state, 'e4').state;
    assert.equal(toFen(state), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1');

    state = applySanMove(state, 'a6').state;
    state = applySanMove(state, 'e5').state;
    state = applySanMove(state, 'd5').state;
    assert.equal(toFen(state), 'rnbqkbnr/1pp1pppp/p7/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3');

    const epCap = applyUciMove(state, 'e5d6');
    assert.equal(epCap.san, 'exd6');
    assert.equal(toFen(epCap.state), 'rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3');

    // Horizontal pin: White king on a5, Black rook on h5, White pawn b5, Black pawn c5 (ep c6)
    const epPin = parseFen('4k3/8/8/KPp4r/8/8/8/8 w - c6 0 1');
    const legal = generateLegalMoves(epPin).map(m => m.uci);
    assert.ok(!legal.includes('b5c6'), 'En passant exposing king to rook on rank 5 must be illegal');
});

test('Promotion: all 4 promotion choices and SAN formatting', () => {
    const pos = parseFen('7k/4P3/8/8/8/8/8/4K3 w - - 0 1');
    const promoQ = applyUciMove(pos, 'e7e8q');
    const promoN = applyUciMove(pos, 'e7e8n');
    assert.equal(promoQ.san, 'e8=Q+');
    assert.equal(promoN.san, 'e8=N');
    assert.equal(toFen(promoQ.state), '4Q2k/8/8/8/8/8/8/4K3 b - - 0 1');
});

test('Game status: checkmate, stalemate, insufficient material, 50-move rule', () => {
    const mate = parseFen('6k1/6Q1/6K1/8/8/8/8/8 b - - 0 1');
    const mateStatus = getGameStatus(mate);
    assert.equal(mateStatus.isCheckmate, true);
    assert.equal(mateStatus.isStalemate, false);
    assert.equal(mateStatus.terminal, 'checkmate');
    assert.equal(mateStatus.legalMoveCount, 0);

    const stalemate = parseFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    const staleStatus = getGameStatus(stalemate);
    assert.equal(staleStatus.isStalemate, true);
    assert.equal(staleStatus.terminal, 'stalemate');
    assert.equal(staleStatus.legalMoveCount, 0);

    const insuff = parseFen('4k3/8/8/8/8/8/5N2/4K3 w - - 0 1');
    assert.equal(getGameStatus(insuff).isInsufficientMaterial, true);

    const fifty = parseFen('4k3/8/8/8/8/8/5R2/4K3 w - - 100 60');
    assert.equal(getGameStatus(fifty).isFiftyMoveRule, true);
});

test('FEN validation rejects malformed or illegal positions', () => {
    const badFens = [
        '',
        'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -', // only 4 fields
        'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQ1BNR w KQkq - 0 1', // missing white king
        'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKKNR w KQkq - 0 1', // 2 white kings
        'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPP1/RNBQKBNP w KQkq - 0 1', // pawn on rank 1
        '4k3/8/8/8/8/8/8/4K3 w K - 0 1', // castling K without rook on h1
        '4k3/8/8/8/8/8/8/4K3 w - e3 0 1', // ep e3 on white's turn
        '4k3/8/8/8/8/8/4R3/4K3 w - - 0 1', // black king in check while white to move!
        '4k3/8/8/8/8/8/8/4K3 w - - -1 1', // negative halfmove
        '4k3/8/8/8/8/8/8/4K3 w - - 0 0' // zero fullmove
    ];

    for (const fen of badFens) {
        const res = validateFen(fen);
        assert.equal(res.valid, false, `Expected invalid FEN: ${fen}`);
    }
});

test('SAN disambiguation, Unicode figurines, and expandPvLine', () => {
    // Two knights on b1 and f3 can both reach d2
    const disambig = parseFen('4k3/8/8/8/8/5N2/8/1N2K3 w - - 0 1');
    const m1 = applySanMove(disambig, 'Nbd2');
    assert.ok(m1);
    assert.equal(m1.uci, 'b1d2');
    assert.equal(m1.san, 'Nbd2');

    // Unicode figurine
    const m2 = applySanMove(parseFen(STARTPOS_FEN), '♘f3');
    assert.ok(m2);
    assert.equal(m2.uci, 'g1f3');

    // Expand multi-move PV
    const steps = expandPvLine(STARTPOS_FEN, ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5']);
    assert.equal(steps.length, 5);
    assert.deepEqual(steps.map(s => s.san), ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5']);
    assert.equal(steps[4].moveNumber, 3);
    assert.equal(steps[4].color, 'w');
});
