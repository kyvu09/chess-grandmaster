import {
    STARTPOS_FEN,
    applySanMove,
    applyUciMove,
    generateLegalMoves,
    gridMatchesState,
    parseFen,
    toFen,
    validateFen
} from './chess-rules.js';

function isValidGrid(grid) {
    if (!Array.isArray(grid) || grid.length !== 8) return false;
    let hasWhiteKing = false;
    let hasBlackKing = false;
    for (let r = 0; r < 8; r++) {
        if (!Array.isArray(grid[r]) || grid[r].length !== 8) return false;
        for (let c = 0; c < 8; c++) {
            const p = grid[r][c];
            if (p === 'K') hasWhiteKing = true;
            if (p === 'k') hasBlackKing = true;
        }
    }
    return hasWhiteKing && hasBlackKing;
}

function replayMoveListToGrid(moveTokens, grid, selectedPlyIndex = null, startFen = STARTPOS_FEN) {
    if (!Array.isArray(moveTokens) || moveTokens.length === 0) return null;

    let state;
    try {
        state = parseFen(startFen);
    } catch {
        return null;
    }

    const states = [state]; // index 0 = before move 1; index k = after k plies

    for (let i = 0; i < moveTokens.length; i++) {
        const applied = applySanMove(state, moveTokens[i]);
        if (!applied) {
            break;
        }
        state = applied.state;
        states.push(state);
    }

    // 1. If a specific selected ply is indicated (e.g. reviewing an earlier move), check it first
    if (Number.isInteger(selectedPlyIndex)) {
        const candidateIdx = selectedPlyIndex + 1; // 0-based move token index -> state after that move
        if (candidateIdx >= 0 && candidateIdx < states.length) {
            if (!grid || gridMatchesState(grid, states[candidateIdx])) {
                return {
                    state: states[candidateIdx],
                    fen: toFen(states[candidateIdx]),
                    plyCount: candidateIdx
                };
            }
        }
    }

    // 2. Check the latest state from the move list
    const latestIdx = states.length - 1;
    if (!grid || gridMatchesState(grid, states[latestIdx])) {
        return {
            state: states[latestIdx],
            fen: toFen(states[latestIdx]),
            plyCount: latestIdx
        };
    }

    // 3. Scan backwards in case user stepped back on the board without a detected selected class
    if (grid) {
        for (let idx = states.length - 2; idx >= 0; idx--) {
            if (gridMatchesState(grid, states[idx])) {
                return {
                    state: states[idx],
                    fen: toFen(states[idx]),
                    plyCount: idx
                };
            }
        }
    }

    return null;
}

function trySessionDiff(previousState, grid) {
    if (!previousState || !isValidGrid(grid)) return null;

    if (gridMatchesState(grid, previousState)) {
        return { state: previousState, fen: toFen(previousState), unchanged: true };
    }

    // Try 1-ply transition from previousState
    const legal1 = generateLegalMoves(previousState);
    const matches1 = [];
    for (let i = 0; i < legal1.length; i++) {
        const res = applyUciMove(previousState, legal1[i].uci);
        if (res && gridMatchesState(grid, res.state)) {
            matches1.push(res.state);
        }
    }
    if (matches1.length === 1) {
        return { state: matches1[0], fen: toFen(matches1[0]), unchanged: false };
    }

    // Try 2-ply transition (e.g., player moved and opponent replied between snapshots)
    if (matches1.length === 0) {
        const matches2 = [];
        for (let i = 0; i < legal1.length; i++) {
            const res1 = applyUciMove(previousState, legal1[i].uci);
            if (!res1) continue;
            const legal2 = generateLegalMoves(res1.state);
            for (let j = 0; j < legal2.length; j++) {
                const res2 = applyUciMove(res1.state, legal2[j].uci);
                if (res2 && gridMatchesState(grid, res2.state)) {
                    matches2.push(res2.state);
                    if (matches2.length > 1) break;
                }
            }
            if (matches2.length > 1) break;
        }
        if (matches2.length === 1) {
            return { state: matches2[0], fen: toFen(matches2[0]), unchanged: false };
        }
    }

    return null;
}

function buildFallbackFenFromGrid(grid, domTurn = 'w') {
    if (!isValidGrid(grid)) return null;

    const rows = [];
    for (let r = 0; r < 8; r++) {
        let empty = 0;
        let rowStr = '';
        for (let c = 0; c < 8; c++) {
            const piece = grid[r][c];
            if (piece) {
                if (empty > 0) {
                    rowStr += String(empty);
                    empty = 0;
                }
                rowStr += piece;
            } else {
                empty++;
            }
        }
        if (empty > 0) rowStr += String(empty);
        rows.push(rowStr);
    }

    // Infer plausible castling rights only when King and Rook occupy home squares
    // grid[7] = rank 1 (White home), grid[0] = rank 8 (Black home), col 0=a, 4=e, 7=h
    let castling = '';
    if (grid[7][4] === 'K') {
        if (grid[7][7] === 'R') castling += 'K';
        if (grid[7][0] === 'R') castling += 'Q';
    }
    if (grid[0][4] === 'k') {
        if (grid[0][7] === 'r') castling += 'k';
        if (grid[0][0] === 'r') castling += 'q';
    }
    if (!castling) castling = '-';

    const turn = domTurn === 'b' ? 'b' : 'w';
    const candidateFen = `${rows.join('/')} ${turn} ${castling} - 0 1`;
    const checked = validateFen(candidateFen);
    if (checked.valid) {
        return { fen: checked.fen, state: checked.state };
    }

    // If inferred turn caused inactive king in check, try the opposite turn as fallback
    const altTurn = turn === 'w' ? 'b' : 'w';
    const altFen = `${rows.join('/')} ${altTurn} ${castling} - 0 1`;
    const altChecked = validateFen(altFen);
    if (altChecked.valid) {
        return { fen: altChecked.fen, state: altChecked.state };
    }

    return null;
}

/**
 * Reconstructs a validated 6-field FEN from a DOM board snapshot using 3-tier priority:
 * 1. Exact replay from SAN move list (move-list-exact)
 * 2. 1-ply / 2-ply legal transition from previous session state (session-diff)
 * 3. Static DOM piece grid with plausible castling inference (dom-fallback)
 */
export function buildFullFenFromSnapshot(snapshot, previousState = null) {
    if (!snapshot || typeof snapshot !== 'object') {
        return { valid: false, error: 'Missing board snapshot' };
    }

    const { grid, moveTokens, selectedPlyIndex = null, domTurn = 'w', fallbackFen = null } = snapshot;
    const hasGrid = isValidGrid(grid);

    // Strategy 0: Exact startpos check when move list is empty and board is standard startpos
    if (hasGrid && (!Array.isArray(moveTokens) || moveTokens.length === 0)) {
        const startState = parseFen(STARTPOS_FEN);
        if (gridMatchesState(grid, startState) && domTurn === 'w') {
            return {
                valid: true,
                fen: STARTPOS_FEN,
                state: startState,
                fenSource: 'move-list-exact'
            };
        }
    }

    // Strategy 1: Exact move-list replay from startpos
    if (Array.isArray(moveTokens) && moveTokens.length > 0) {
        const replayed = replayMoveListToGrid(moveTokens, hasGrid ? grid : null, selectedPlyIndex);
        if (replayed) {
            return {
                valid: true,
                fen: replayed.fen,
                state: replayed.state,
                fenSource: 'move-list-exact',
                plyCount: replayed.plyCount
            };
        }
    }

    // Strategy 2: In-session legal move diff from previous state
    if (hasGrid && previousState) {
        const diffed = trySessionDiff(previousState, grid);
        if (diffed) {
            return {
                valid: true,
                fen: diffed.fen,
                state: diffed.state,
                fenSource: 'session-diff'
            };
        }
    }

    // Strategy 3: Static DOM grid + inferred castling rights
    if (hasGrid) {
        const fallback = buildFallbackFenFromGrid(grid, domTurn);
        if (fallback) {
            return {
                valid: true,
                fen: fallback.fen,
                state: fallback.state,
                fenSource: 'dom-fallback'
            };
        }
    }

    // Last resort: validate fallbackFen string if supplied
    if (typeof fallbackFen === 'string' && fallbackFen.trim()) {
        const checked = validateFen(fallbackFen);
        if (checked.valid) {
            return {
                valid: true,
                fen: checked.fen,
                state: checked.state,
                fenSource: 'dom-fallback'
            };
        }
    }

    return {
        valid: false,
        error: 'Unable to construct a valid FEN from the board snapshot'
    };
}
