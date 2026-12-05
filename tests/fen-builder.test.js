import test from 'node:test';
import assert from 'node:assert/strict';

import {
    STARTPOS_FEN,
    applySanMove,
    boardToGrid,
    parseFen
} from '../src/core/chess-rules.js';
import { buildFullFenFromSnapshot } from '../src/core/fen-builder.js';

function playSanSequence(moves, startFen = STARTPOS_FEN) {
    let state = parseFen(startFen);
    for (const san of moves) {
        const res = applySanMove(state, san);
        assert.ok(res, `Failed to apply SAN ${san}`);
        state = res.state;
    }
    return state;
}

test('Strategy 1 (move-list-exact): reconstructs exact castling, en passant, halfmove, and fullmove', () => {
    const moves = ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6', 'Be2', 'e5'];
    const expectedState = playSanSequence(moves);
    const grid = boardToGrid(expectedState.board);

    const res = buildFullFenFromSnapshot({
        grid,
        moveTokens: moves,
        domTurn: 'w',
        playerColor: 'w'
    });

    assert.equal(res.valid, true);
    assert.equal(res.fenSource, 'move-list-exact');
    assert.equal(
        res.fen,
        'rnbqkb1r/1p3ppp/p2p1n2/4p3/3NP3/2N5/PPP1BPPP/R1BQK2R w KQkq e6 0 7'
    );
});

test('Strategy 1 (move-list-exact): revokes castling rights after O-O and O-O-O', () => {
    const moves = ['e4', 'd5', 'Nf3', 'Nc6', 'Bb5', 'Bg4', 'O-O', 'Qd7', 'd3', 'O-O-O'];
    const expectedState = playSanSequence(moves);
    const grid = boardToGrid(expectedState.board);

    const res = buildFullFenFromSnapshot({
        grid,
        moveTokens: moves,
        domTurn: 'w',
        playerColor: 'w'
    });

    assert.equal(res.valid, true);
    assert.equal(res.fenSource, 'move-list-exact');
    const parts = res.fen.split(' ');
    assert.equal(parts[1], 'w');
    assert.equal(parts[2], '-'); // Both sides castled
    assert.equal(parts[3], '-');
    assert.equal(parts[4], '1'); // Halfmove incremented after O-O-O
    assert.equal(parts[5], '6'); // Fullmove 6 after Black's 5th move
});

test('Strategy 1: respects selectedPlyIndex when reviewing an earlier move on the board', () => {
    const moves = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6'];
    // User clicked back to ply index 1 (after 1... e5)
    const stateAtPly2 = playSanSequence(['e4', 'e5']);
    const grid = boardToGrid(stateAtPly2.board);

    const res = buildFullFenFromSnapshot({
        grid,
        moveTokens: moves,
        selectedPlyIndex: 1,
        domTurn: 'w',
        playerColor: 'w'
    });

    assert.equal(res.valid, true);
    assert.equal(res.fenSource, 'move-list-exact');
    assert.equal(res.fen, 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2');
});

test('Strategy 1: handles Unicode figurine tokens from Chess.com DOM', () => {
    const rawTokens = ['e4', 'e5', '♘f3', '♘c6', '♗b5'];
    const expected = playSanSequence(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5']);

    const res = buildFullFenFromSnapshot({
        grid: boardToGrid(expected.board),
        moveTokens: rawTokens,
        domTurn: 'b'
    });

    assert.equal(res.valid, true);
    assert.equal(res.fenSource, 'move-list-exact');
    assert.equal(res.fen.split(' ')[1], 'b');
    assert.equal(res.fen.split(' ')[5], '3');
});

test('Strategy 2 (session-diff): tracks 1-ply and 2-ply transitions when move list is absent', () => {
    const customStart = parseFen('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 10');
    const afterWhiteMove = playSanSequence(['e4'], 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 10');

    const res1 = buildFullFenFromSnapshot(
        { grid: boardToGrid(afterWhiteMove.board), moveTokens: [], domTurn: 'b' },
        customStart
    );
    assert.equal(res1.valid, true);
    assert.equal(res1.fenSource, 'session-diff');
    assert.equal(res1.fen, 'r3k2r/pppppppp/8/8/4P3/8/PPPP1PPP/R3K2R b KQkq e3 0 10');

    // Now jump 2 plies (Black plays O-O-O, White plays O-O)
    const afterTwoPlies = playSanSequence(['O-O-O', 'O-O'], res1.fen);
    const res2 = buildFullFenFromSnapshot(
        { grid: boardToGrid(afterTwoPlies.board), moveTokens: [], domTurn: 'b' },
        res1.state
    );
    assert.equal(res2.valid, true);
    assert.equal(res2.fenSource, 'session-diff');
    assert.equal(res2.fen.split(' ')[2], '-');
    assert.equal(res2.fen.split(' ')[4], '2');
    assert.equal(res2.fen.split(' ')[5], '11');
});

test('Strategy 3 (dom-fallback): infers plausible castling rights only for home-square king/rook', () => {
    // White King on e1 & Rook on h1 (a1 missing); Black King moved to f8
    const custom = parseFen('r4k1r/8/8/8/8/8/8/4K2R w K - 0 1');
    const res = buildFullFenFromSnapshot({
        grid: boardToGrid(custom.board),
        moveTokens: [],
        domTurn: 'w'
    });

    assert.equal(res.valid, true);
    assert.equal(res.fenSource, 'dom-fallback');
    assert.equal(res.fen, 'r4k1r/8/8/8/8/8/8/4K2R w K - 0 1');
});
