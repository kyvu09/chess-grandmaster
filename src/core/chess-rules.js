export const STARTPOS_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const FILES = 'abcdefgh';
const PIECE_CHARS = new Set(['P', 'N', 'B', 'R', 'Q', 'K', 'p', 'n', 'b', 'r', 'q', 'k']);
const PROMO_CHARS = ['q', 'r', 'b', 'n'];

const UNICODE_FIGURINE_MAP = {
    '♔': 'K', '♕': 'Q', '♖': 'R', '♗': 'B', '♘': 'N', '♙': '',
    '♚': 'K', '♛': 'Q', '♜': 'R', '♝': 'B', '♞': 'N', '♟': ''
};

const KNIGHT_DELTAS = [
    [-2, -1], [-2, 1], [-1, -2], [-1, 2],
    [1, -2], [1, 2], [2, -1], [2, 1]
];
const KING_DELTAS = [
    [-1, -1], [-1, 0], [-1, 1], [0, -1],
    [0, 1], [1, -1], [1, 0], [1, 1]
];
const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

export function squareToIndex(sq) {
    if (typeof sq !== 'string' || sq.length !== 2) return -1;
    const file = sq.charCodeAt(0) - 97; // a=0..h=7
    const rank = sq.charCodeAt(1) - 49; // 1=0..8=7
    if (file < 0 || file > 7 || rank < 0 || rank > 7) return -1;
    return rank * 8 + file;
}

export function indexToSquare(idx) {
    if (idx < 0 || idx > 63) return null;
    const file = idx & 7;
    const rank = idx >> 3;
    return FILES[file] + String(rank + 1);
}

export function pieceColor(piece) {
    if (!piece) return null;
    return piece === piece.toUpperCase() ? 'w' : 'b';
}

export function pieceType(piece) {
    if (!piece) return null;
    return piece.toLowerCase();
}

export function oppositeColor(color) {
    return color === 'w' ? 'b' : 'w';
}

export function cloneState(state) {
    return {
        board: state.board.slice(),
        turn: state.turn,
        castling: { ...state.castling },
        epSquare: state.epSquare,
        halfmove: state.halfmove,
        fullmove: state.fullmove
    };
}

export function findKingSquare(board, color) {
    const target = color === 'w' ? 'K' : 'k';
    for (let i = 0; i < 64; i++) {
        if (board[i] === target) return i;
    }
    return -1;
}

export function isSquareAttacked(board, sq, byColor) {
    const targetFile = sq & 7;
    const targetRank = sq >> 3;

    // 1. Pawn attacks
    const pawnChar = byColor === 'w' ? 'P' : 'p';
    const pawnRank = byColor === 'w' ? targetRank - 1 : targetRank + 1;
    if (pawnRank >= 0 && pawnRank <= 7) {
        if (targetFile > 0 && board[pawnRank * 8 + (targetFile - 1)] === pawnChar) return true;
        if (targetFile < 7 && board[pawnRank * 8 + (targetFile + 1)] === pawnChar) return true;
    }

    // 2. Knight attacks
    const knightChar = byColor === 'w' ? 'N' : 'n';
    for (let i = 0; i < KNIGHT_DELTAS.length; i++) {
        const r = targetRank + KNIGHT_DELTAS[i][0];
        const f = targetFile + KNIGHT_DELTAS[i][1];
        if (r >= 0 && r <= 7 && f >= 0 && f <= 7 && board[r * 8 + f] === knightChar) {
            return true;
        }
    }

    // 3. King attacks
    const kingChar = byColor === 'w' ? 'K' : 'k';
    for (let i = 0; i < KING_DELTAS.length; i++) {
        const r = targetRank + KING_DELTAS[i][0];
        const f = targetFile + KING_DELTAS[i][1];
        if (r >= 0 && r <= 7 && f >= 0 && f <= 7 && board[r * 8 + f] === kingChar) {
            return true;
        }
    }

    // 4. Diagonal sliders (Bishop / Queen)
    const bishopChar = byColor === 'w' ? 'B' : 'b';
    const queenChar = byColor === 'w' ? 'Q' : 'q';
    for (let d = 0; d < BISHOP_DIRS.length; d++) {
        const dr = BISHOP_DIRS[d][0];
        const df = BISHOP_DIRS[d][1];
        let r = targetRank + dr;
        let f = targetFile + df;
        while (r >= 0 && r <= 7 && f >= 0 && f <= 7) {
            const p = board[r * 8 + f];
            if (p) {
                if (p === bishopChar || p === queenChar) return true;
                break;
            }
            r += dr;
            f += df;
        }
    }

    // 5. Orthogonal sliders (Rook / Queen)
    const rookChar = byColor === 'w' ? 'R' : 'r';
    for (let d = 0; d < ROOK_DIRS.length; d++) {
        const dr = ROOK_DIRS[d][0];
        const df = ROOK_DIRS[d][1];
        let r = targetRank + dr;
        let f = targetFile + df;
        while (r >= 0 && r <= 7 && f >= 0 && f <= 7) {
            const p = board[r * 8 + f];
            if (p) {
                if (p === rookChar || p === queenChar) return true;
                break;
            }
            r += dr;
            f += df;
        }
    }

    return false;
}

export function isKingInCheck(board, color) {
    const kingSq = findKingSquare(board, color);
    if (kingSq === -1) return false;
    return isSquareAttacked(board, kingSq, oppositeColor(color));
}

export function validateFen(fen) {
    if (typeof fen !== 'string') {
        return { valid: false, error: 'FEN must be a string' };
    }
    const trimmed = fen.trim();
    if (!trimmed) {
        return { valid: false, error: 'FEN is empty' };
    }

    const parts = trimmed.split(/\s+/);
    if (parts.length !== 6) {
        return { valid: false, error: `FEN must have 6 space-separated fields (got ${parts.length})` };
    }

    const [placement, activeColor, castlingStr, epStr, halfmoveStr, fullmoveStr] = parts;

    // 1. Placement
    const ranks = placement.split('/');
    if (ranks.length !== 8) {
        return { valid: false, error: `Piece placement must have 8 ranks (got ${ranks.length})` };
    }

    const board = new Array(64).fill(null);
    let whiteKings = 0;
    let blackKings = 0;

    for (let row = 0; row < 8; row++) {
        const rankStr = ranks[row];
        const rankIdx = 7 - row; // row 0 is rank 8 (idx 7)
        let file = 0;
        let prevWasDigit = false;

        for (let i = 0; i < rankStr.length; i++) {
            const ch = rankStr[i];
            if (ch >= '1' && ch <= '8') {
                if (prevWasDigit) {
                    return { valid: false, error: `Adjacent digits in rank ${rankIdx + 1}` };
                }
                file += parseInt(ch, 10);
                prevWasDigit = true;
            } else if (PIECE_CHARS.has(ch)) {
                if (file > 7) {
                    return { valid: false, error: `Too many squares in rank ${rankIdx + 1}` };
                }
                if ((ch === 'P' || ch === 'p') && (rankIdx === 0 || rankIdx === 7)) {
                    return { valid: false, error: `Pawn cannot be placed on rank ${rankIdx + 1}` };
                }
                if (ch === 'K') whiteKings++;
                if (ch === 'k') blackKings++;
                board[rankIdx * 8 + file] = ch;
                file++;
                prevWasDigit = false;
            } else {
                return { valid: false, error: `Invalid character '${ch}' in placement` };
            }
        }

        if (file !== 8) {
            return { valid: false, error: `Rank ${rankIdx + 1} does not sum to 8 squares (got ${file})` };
        }
    }

    if (whiteKings !== 1 || blackKings !== 1) {
        return { valid: false, error: `Invalid king count (White: ${whiteKings}, Black: ${blackKings})` };
    }

    // 2. Active color
    if (activeColor !== 'w' && activeColor !== 'b') {
        return { valid: false, error: `Invalid active color '${activeColor}'` };
    }

    // 3. Castling rights
    const castling = { K: false, Q: false, k: false, q: false };
    if (castlingStr !== '-') {
        if (!/^[KQkq]{1,4}$/.test(castlingStr)) {
            return { valid: false, error: `Invalid castling rights '${castlingStr}'` };
        }
        const seen = new Set();
        for (const ch of castlingStr) {
            if (seen.has(ch)) {
                return { valid: false, error: `Duplicate castling flag '${ch}'` };
            }
            seen.add(ch);
            castling[ch] = true;
        }
        // Verify king/rook presence for standard chess castling flags
        if (castling.K && (board[4] !== 'K' || board[7] !== 'R')) {
            return { valid: false, error: 'Castling right K requires White King on e1 and Rook on h1' };
        }
        if (castling.Q && (board[4] !== 'K' || board[0] !== 'R')) {
            return { valid: false, error: 'Castling right Q requires White King on e1 and Rook on a1' };
        }
        if (castling.k && (board[60] !== 'k' || board[63] !== 'r')) {
            return { valid: false, error: 'Castling right k requires Black King on e8 and Rook on h8' };
        }
        if (castling.q && (board[60] !== 'k' || board[56] !== 'r')) {
            return { valid: false, error: 'Castling right q requires Black King on e8 and Rook on a8' };
        }
    }

    // 4. En passant target square
    let epSquare = null;
    if (epStr !== '-') {
        if (!/^[a-h][36]$/.test(epStr)) {
            return { valid: false, error: `Invalid en passant square '${epStr}'` };
        }
        const expectedRank = activeColor === 'w' ? '6' : '3';
        if (epStr[1] !== expectedRank) {
            return { valid: false, error: `En passant square '${epStr}' does not match side to move '${activeColor}'` };
        }
        epSquare = squareToIndex(epStr);
        if (board[epSquare] !== null) {
            return { valid: false, error: `En passant target square '${epStr}' must be empty` };
        }
        const epFile = epSquare & 7;
        const pushedPawnRank = activeColor === 'w' ? 4 : 3; // rank 5 (idx 4) for black pawn, rank 4 (idx 3) for white pawn
        const expectedPawn = activeColor === 'w' ? 'p' : 'P';
        if (board[pushedPawnRank * 8 + epFile] !== expectedPawn) {
            return { valid: false, error: `En passant square '${epStr}' has no double-pushed pawn beside it` };
        }
    }

    // 5. Halfmove clock & fullmove number
    if (!/^\d+$/.test(halfmoveStr)) {
        return { valid: false, error: `Invalid halfmove clock '${halfmoveStr}'` };
    }
    if (!/^[1-9]\d*$/.test(fullmoveStr)) {
        return { valid: false, error: `Invalid fullmove number '${fullmoveStr}'` };
    }

    const halfmove = parseInt(halfmoveStr, 10);
    const fullmove = parseInt(fullmoveStr, 10);

    // 6. Side NOT to move cannot be in check
    const inactiveColor = oppositeColor(activeColor);
    if (isKingInCheck(board, inactiveColor)) {
        return { valid: false, error: `Illegal position: inactive side (${inactiveColor}) king is in check` };
    }

    const state = {
        board,
        turn: activeColor,
        castling,
        epSquare,
        halfmove,
        fullmove
    };

    return { valid: true, state, fen: toFen(state) };
}

export function parseFen(fen) {
    const res = validateFen(fen);
    if (!res.valid) {
        throw new Error(res.error);
    }
    return res.state;
}

export function toFen(state) {
    const ranks = [];
    for (let rank = 7; rank >= 0; rank--) {
        let str = '';
        let empty = 0;
        for (let file = 0; file < 8; file++) {
            const p = state.board[rank * 8 + file];
            if (p) {
                if (empty > 0) {
                    str += String(empty);
                    empty = 0;
                }
                str += p;
            } else {
                empty++;
            }
        }
        if (empty > 0) str += String(empty);
        ranks.push(str);
    }

    let castlingStr = '';
    if (state.castling.K) castlingStr += 'K';
    if (state.castling.Q) castlingStr += 'Q';
    if (state.castling.k) castlingStr += 'k';
    if (state.castling.q) castlingStr += 'q';
    if (!castlingStr) castlingStr = '-';

    const epStr = state.epSquare !== null ? indexToSquare(state.epSquare) : '-';

    return `${ranks.join('/')} ${state.turn} ${castlingStr} ${epStr} ${state.halfmove} ${state.fullmove}`;
}

export function boardToGrid(board) {
    // Convert internal rank 0..7 (1..8) board to DOM-style grid[0..7][0..7] where row 0 = rank 8
    const grid = [];
    for (let row = 0; row < 8; row++) {
        const rank = 7 - row;
        const rArr = [];
        for (let file = 0; file < 8; file++) {
            rArr.push(board[rank * 8 + file]);
        }
        grid.push(rArr);
    }
    return grid;
}

export function gridMatchesState(grid, state) {
    if (!Array.isArray(grid) || grid.length !== 8 || !state || !state.board) return false;
    for (let row = 0; row < 8; row++) {
        if (!Array.isArray(grid[row]) || grid[row].length !== 8) return false;
        const rank = 7 - row;
        for (let file = 0; file < 8; file++) {
            const domPiece = grid[row][file] || null;
            const statePiece = state.board[rank * 8 + file] || null;
            if (domPiece !== statePiece) return false;
        }
    }
    return true;
}

function applyMoveRaw(state, move) {
    const next = cloneState(state);
    const { board } = next;
    const movingPiece = board[move.from];
    const movingType = pieceType(movingPiece);
    const movingColor = state.turn;
    const enemyColor = oppositeColor(movingColor);

    const captured = move.isEnPassant
        ? (movingColor === 'w' ? 'p' : 'P')
        : board[move.to];

    board[move.from] = null;

    if (move.isEnPassant) {
        const capturedSq = movingColor === 'w' ? move.to - 8 : move.to + 8;
        board[capturedSq] = null;
    }

    if (move.promotion) {
        board[move.to] = movingColor === 'w' ? move.promotion.toUpperCase() : move.promotion.toLowerCase();
    } else {
        board[move.to] = movingPiece;
    }

    if (move.isCastle === 'K') {
        board[7] = null;
        board[5] = 'R';
    } else if (move.isCastle === 'Q') {
        board[0] = null;
        board[3] = 'R';
    } else if (move.isCastle === 'k') {
        board[63] = null;
        board[61] = 'r';
    } else if (move.isCastle === 'q') {
        board[56] = null;
        board[59] = 'r';
    }

    // Update castling rights
    if (move.from === 4) { next.castling.K = false; next.castling.Q = false; }
    if (move.from === 60) { next.castling.k = false; next.castling.q = false; }
    if (move.from === 0 || move.to === 0) next.castling.Q = false;
    if (move.from === 7 || move.to === 7) next.castling.K = false;
    if (move.from === 56 || move.to === 56) next.castling.q = false;
    if (move.from === 63 || move.to === 63) next.castling.k = false;

    // Update en passant square
    const fromRank = move.from >> 3;
    const toRank = move.to >> 3;
    if (movingType === 'p' && Math.abs(toRank - fromRank) === 2) {
        next.epSquare = ((fromRank + toRank) >> 1) * 8 + (move.from & 7);
    } else {
        next.epSquare = null;
    }

    // Update clocks
    if (movingType === 'p' || captured) {
        next.halfmove = 0;
    } else {
        next.halfmove = state.halfmove + 1;
    }

    next.turn = enemyColor;
    if (movingColor === 'b') {
        next.fullmove = state.fullmove + 1;
    }

    return next;
}

function generatePseudoLegalMoves(state) {
    const moves = [];
    const { board, turn, castling, epSquare } = state;
    const enemy = oppositeColor(turn);

    for (let sq = 0; sq < 64; sq++) {
        const piece = board[sq];
        if (!piece || pieceColor(piece) !== turn) continue;

        const type = pieceType(piece);
        const file = sq & 7;
        const rank = sq >> 3;

        if (type === 'p') {
            const dir = turn === 'w' ? 1 : -1;
            const startRank = turn === 'w' ? 1 : 6;
            const promoRank = turn === 'w' ? 7 : 0;

            // Single push
            const oneRank = rank + dir;
            if (oneRank >= 0 && oneRank <= 7) {
                const oneSq = oneRank * 8 + file;
                if (board[oneSq] === null) {
                    if (oneRank === promoRank) {
                        for (const promo of PROMO_CHARS) {
                            moves.push({ from: sq, to: oneSq, piece, promotion: promo, captured: null });
                        }
                    } else {
                        moves.push({ from: sq, to: oneSq, piece, promotion: null, captured: null });
                        // Double push
                        if (rank === startRank) {
                            const twoSq = (rank + 2 * dir) * 8 + file;
                            if (board[twoSq] === null) {
                                moves.push({ from: sq, to: twoSq, piece, promotion: null, captured: null });
                            }
                        }
                    }
                }

                // Diagonal captures & en passant
                for (const df of [-1, 1]) {
                    const cf = file + df;
                    if (cf < 0 || cf > 7) continue;
                    const capSq = oneRank * 8 + cf;
                    const target = board[capSq];
                    if (target && pieceColor(target) === enemy) {
                        if (oneRank === promoRank) {
                            for (const promo of PROMO_CHARS) {
                                moves.push({ from: sq, to: capSq, piece, promotion: promo, captured: target });
                            }
                        } else {
                            moves.push({ from: sq, to: capSq, piece, promotion: null, captured: target });
                        }
                    } else if (epSquare !== null && capSq === epSquare) {
                        moves.push({
                            from: sq,
                            to: capSq,
                            piece,
                            promotion: null,
                            captured: turn === 'w' ? 'p' : 'P',
                            isEnPassant: true
                        });
                    }
                }
            }
        } else if (type === 'n') {
            for (const [dr, df] of KNIGHT_DELTAS) {
                const r = rank + dr;
                const f = file + df;
                if (r < 0 || r > 7 || f < 0 || f > 7) continue;
                const to = r * 8 + f;
                const target = board[to];
                if (!target || pieceColor(target) === enemy) {
                    moves.push({ from: sq, to, piece, promotion: null, captured: target });
                }
            }
        } else if (type === 'b' || type === 'r' || type === 'q') {
            const dirs = type === 'b' ? BISHOP_DIRS : type === 'r' ? ROOK_DIRS : [...BISHOP_DIRS, ...ROOK_DIRS];
            for (const [dr, df] of dirs) {
                let r = rank + dr;
                let f = file + df;
                while (r >= 0 && r <= 7 && f >= 0 && f <= 7) {
                    const to = r * 8 + f;
                    const target = board[to];
                    if (!target) {
                        moves.push({ from: sq, to, piece, promotion: null, captured: null });
                    } else {
                        if (pieceColor(target) === enemy) {
                            moves.push({ from: sq, to, piece, promotion: null, captured: target });
                        }
                        break;
                    }
                    r += dr;
                    f += df;
                }
            }
        } else if (type === 'k') {
            for (const [dr, df] of KING_DELTAS) {
                const r = rank + dr;
                const f = file + df;
                if (r < 0 || r > 7 || f < 0 || f > 7) continue;
                const to = r * 8 + f;
                const target = board[to];
                if (!target || pieceColor(target) === enemy) {
                    moves.push({ from: sq, to, piece, promotion: null, captured: target });
                }
            }

            // Castling
            if (turn === 'w' && sq === 4) {
                if (castling.K && board[7] === 'R' && board[5] === null && board[6] === null) {
                    if (!isSquareAttacked(board, 4, 'b') &&
                        !isSquareAttacked(board, 5, 'b') &&
                        !isSquareAttacked(board, 6, 'b')) {
                        moves.push({ from: 4, to: 6, piece, promotion: null, captured: null, isCastle: 'K' });
                    }
                }
                if (castling.Q && board[0] === 'R' && board[1] === null && board[2] === null && board[3] === null) {
                    if (!isSquareAttacked(board, 4, 'b') &&
                        !isSquareAttacked(board, 3, 'b') &&
                        !isSquareAttacked(board, 2, 'b')) {
                        moves.push({ from: 4, to: 2, piece, promotion: null, captured: null, isCastle: 'Q' });
                    }
                }
            } else if (turn === 'b' && sq === 60) {
                if (castling.k && board[63] === 'r' && board[61] === null && board[62] === null) {
                    if (!isSquareAttacked(board, 60, 'w') &&
                        !isSquareAttacked(board, 61, 'w') &&
                        !isSquareAttacked(board, 62, 'w')) {
                        moves.push({ from: 60, to: 62, piece, promotion: null, captured: null, isCastle: 'k' });
                    }
                }
                if (castling.q && board[56] === 'r' && board[57] === null && board[58] === null && board[59] === null) {
                    if (!isSquareAttacked(board, 60, 'w') &&
                        !isSquareAttacked(board, 59, 'w') &&
                        !isSquareAttacked(board, 58, 'w')) {
                        moves.push({ from: 60, to: 58, piece, promotion: null, captured: null, isCastle: 'q' });
                    }
                }
            }
        }
    }

    return moves;
}

export function generateLegalMoves(state) {
    const pseudo = generatePseudoLegalMoves(state);
    const legal = [];
    for (let i = 0; i < pseudo.length; i++) {
        const move = pseudo[i];
        const nextState = applyMoveRaw(state, move);
        if (!isKingInCheck(nextState.board, state.turn)) {
            move.uci = indexToSquare(move.from) + indexToSquare(move.to) + (move.promotion || '');
            legal.push(move);
        }
    }
    return legal;
}

export function moveToSan(state, move, precomputedLegalMoves = null) {
    const legalMoves = precomputedLegalMoves || generateLegalMoves(state);
    const nextState = applyMoveRaw(state, move);
    const enemyInCheck = isKingInCheck(nextState.board, nextState.turn);
    let checkSuffix = '';
    if (enemyInCheck) {
        const enemyReplies = generateLegalMoves(nextState);
        checkSuffix = enemyReplies.length === 0 ? '#' : '+';
    }

    if (move.isCastle === 'K' || move.isCastle === 'k') {
        return 'O-O' + checkSuffix;
    }
    if (move.isCastle === 'Q' || move.isCastle === 'q') {
        return 'O-O-O' + checkSuffix;
    }

    const type = pieceType(move.piece);
    const fromSq = indexToSquare(move.from);
    const toSq = indexToSquare(move.to);
    const isCapture = Boolean(move.captured || move.isEnPassant);

    if (type === 'p') {
        let san = isCapture ? `${fromSq[0]}x${toSq}` : toSq;
        if (move.promotion) {
            san += '=' + move.promotion.toUpperCase();
        }
        return san + checkSuffix;
    }

    const pieceLetter = type.toUpperCase();
    const ambiguous = legalMoves.filter(m =>
        m.from !== move.from &&
        m.to === move.to &&
        pieceType(m.piece) === type
    );

    let disambig = '';
    if (ambiguous.length > 0) {
        const sameFile = ambiguous.some(m => (m.from & 7) === (move.from & 7));
        const sameRank = ambiguous.some(m => (m.from >> 3) === (move.from >> 3));
        if (!sameFile) {
            disambig = fromSq[0];
        } else if (!sameRank) {
            disambig = fromSq[1];
        } else {
            disambig = fromSq;
        }
    }

    return `${pieceLetter}${disambig}${isCapture ? 'x' : ''}${toSq}${checkSuffix}`;
}

export function applyUciMove(state, uci) {
    if (typeof uci !== 'string') return null;
    const cleaned = uci.trim().toLowerCase();
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(cleaned)) return null;

    const legalMoves = generateLegalMoves(state);
    const found = legalMoves.find(m => m.uci === cleaned);
    if (!found) return null;

    const nextState = applyMoveRaw(state, found);
    const san = moveToSan(state, found, legalMoves);

    return {
        state: nextState,
        move: found,
        uci: found.uci,
        san,
        from: cleaned.slice(0, 2),
        to: cleaned.slice(2, 4),
        promotion: found.promotion
    };
}

function normalizeSanInput(rawSan) {
    if (typeof rawSan !== 'string') return '';
    let s = rawSan.trim();
    // Replace Unicode chess figurines with standard SAN letters
    let replaced = '';
    for (const ch of s) {
        replaced += Object.prototype.hasOwnProperty.call(UNICODE_FIGURINE_MAP, ch)
            ? UNICODE_FIGURINE_MAP[ch]
            : ch;
    }
    s = replaced
        .replace(/\s+/g, '')
        .replace(/e\.p\.$/i, '')
        .replace(/[!?]+$/g, '')
        .replace(/[+#]+$/g, '')
        .replace(/0-0-0/g, 'O-O-O')
        .replace(/0-0/g, 'O-O')
        .replace(/o-o-o/gi, 'O-O-O')
        .replace(/o-o/gi, 'O-O');
    return s;
}

export function applySanMove(state, rawSan) {
    const san = normalizeSanInput(rawSan);
    if (!san) return null;

    const legalMoves = generateLegalMoves(state);

    if (san === 'O-O') {
        const move = legalMoves.find(m => m.isCastle === 'K' || m.isCastle === 'k');
        if (!move) return null;
        return {
            state: applyMoveRaw(state, move),
            move,
            uci: move.uci,
            san: moveToSan(state, move, legalMoves)
        };
    }

    if (san === 'O-O-O') {
        const move = legalMoves.find(m => m.isCastle === 'Q' || m.isCastle === 'q');
        if (!move) return null;
        return {
            state: applyMoveRaw(state, move),
            move,
            uci: move.uci,
            san: moveToSan(state, move, legalMoves)
        };
    }

    // Standard SAN: [KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=?[QRBN])?
    const match = san.match(/^([KQRBN])?([a-h])?([1-8])?(x)?([a-h][1-8])(?:=?([QRBNqrbn]))?$/);
    if (!match) return null;

    const reqPiece = match[1] ? match[1].toLowerCase() : 'p';
    const reqFromFile = match[2] ? match[2].charCodeAt(0) - 97 : null;
    const reqFromRank = match[3] ? match[3].charCodeAt(0) - 49 : null;
    const reqTo = squareToIndex(match[5]);
    const reqPromo = match[6] ? match[6].toLowerCase() : null;

    const candidates = legalMoves.filter(m => {
        if (pieceType(m.piece) !== reqPiece) return false;
        if (m.to !== reqTo) return false;
        if (reqFromFile !== null && (m.from & 7) !== reqFromFile) return false;
        if (reqFromRank !== null && (m.from >> 3) !== reqFromRank) return false;
        if ((m.promotion || null) !== reqPromo) return false;
        return true;
    });

    if (candidates.length !== 1) return null;

    const move = candidates[0];
    return {
        state: applyMoveRaw(state, move),
        move,
        uci: move.uci,
        san: moveToSan(state, move, legalMoves)
    };
}

export function isInsufficientMaterial(board) {
    const pieces = [];
    for (let i = 0; i < 64; i++) {
        const p = board[i];
        if (!p || p === 'K' || p === 'k') continue;
        pieces.push({ p, type: pieceType(p), color: pieceColor(p), sqColor: ((i >> 3) + (i & 7)) & 1 });
    }
    if (pieces.length === 0) return true; // K vs K
    if (pieces.length === 1 && (pieces[0].type === 'n' || pieces[0].type === 'b')) return true; // K+B/N vs K
    if (pieces.length === 2 &&
        pieces[0].type === 'b' && pieces[1].type === 'b' &&
        pieces[0].color !== pieces[1].color &&
        pieces[0].sqColor === pieces[1].sqColor) {
        return true; // K+B vs K+B on same colored squares
    }
    return false;
}

export function getGameStatus(state) {
    const legalMoves = generateLegalMoves(state);
    const inCheck = isKingInCheck(state.board, state.turn);
    const isCheckmate = legalMoves.length === 0 && inCheck;
    const isStalemate = legalMoves.length === 0 && !inCheck;
    const insufficient = isInsufficientMaterial(state.board);
    const fiftyMove = state.halfmove >= 100;

    let terminal = null;
    if (isCheckmate) terminal = 'checkmate';
    else if (isStalemate) terminal = 'stalemate';

    return {
        inCheck,
        isCheckmate,
        isStalemate,
        isInsufficientMaterial: insufficient,
        isFiftyMoveRule: fiftyMove,
        legalMoveCount: legalMoves.length,
        terminal
    };
}

export function expandPvLine(rootFen, uciMoves) {
    const validated = validateFen(rootFen);
    if (!validated.valid || !Array.isArray(uciMoves)) {
        return [];
    }

    let currentState = validated.state;
    const steps = [];

    for (let i = 0; i < uciMoves.length; i++) {
        const color = currentState.turn;
        const moveNumber = currentState.fullmove;
        const applied = applyUciMove(currentState, uciMoves[i]);
        if (!applied) break;

        currentState = applied.state;
        steps.push({
            ply: i + 1,
            uci: applied.uci,
            san: applied.san,
            from: applied.from,
            to: applied.to,
            promotion: applied.promotion,
            moveNumber,
            color,
            fenAfter: toFen(currentState)
        });
    }

    return steps;
}
