import { expandPvLine, getGameStatus, validateFen } from './chess-rules.js';

export function normalizeScoreToWhite(score, activeColor) {
    if (!score || (score.type !== 'cp' && score.type !== 'mate')) return null;
    if (activeColor === 'b') {
        return {
            type: score.type,
            value: score.value === 0 ? 0 : -score.value
        };
    }
    return {
        type: score.type,
        value: score.value
    };
}

export function formatScore(score) {
    if (!score) return '—';
    if (score.type === 'mate') {
        if (score.value === 0) return '#';
        return score.value > 0 ? `M${score.value}` : `-M${Math.abs(score.value)}`;
    }
    const pawns = score.value / 100;
    const sign = pawns > 0 ? '+' : '';
    return `${sign}${pawns.toFixed(2)}`;
}

/**
 * Converts a UCI side-to-move score into a monotonic number for best-to-worst ranking:
 * mate +1 > mate +2 > ... > cp +500 > cp 0 > cp -500 > ... > mate -2 > mate -1 > mate 0
 */
export function scoreToComparableValue(score) {
    if (!score || (score.type !== 'cp' && score.type !== 'mate')) {
        return -Infinity;
    }
    if (score.type === 'mate') {
        if (score.value > 0) {
            return 1_000_000 - score.value;
        }
        if (score.value < 0) {
            return -1_000_000 + Math.abs(score.value);
        }
        return -1_000_000;
    }
    return score.value;
}

export function compareVariationsDesc(a, b) {
    const scoreDiff = scoreToComparableValue(b.score) - scoreToComparableValue(a.score);
    if (scoreDiff !== 0) return scoreDiff;
    const depthDiff = (b.depth || 0) - (a.depth || 0);
    if (depthDiff !== 0) return depthDiff;
    return (a.rank || 0) - (b.rank || 0);
}

export const SELECTION_MODE_RANK_INDEX = {
    very_high: 0, // #1 best evaluated
    high: 1,      // #2
    medium: 2,    // #3
    low: 3,       // #4
    very_low: 4   // #5 lowest evaluated among top 5
};

export function normalizeSelectionMode(mode) {
    if (mode === 'best') return 'very_high';
    if (typeof mode === 'string' && Object.prototype.hasOwnProperty.call(SELECTION_MODE_RANK_INDEX, mode)) {
        return mode;
    }
    return 'very_high';
}

/**
 * Selects one move/variation from ranked top-5 variations according to the 5-tier mode:
 * - 'very_high' (or legacy 'best'): rank #1 (highest evaluated)
 * - 'high': rank #2
 * - 'medium': rank #3
 * - 'low': rank #4
 * - 'very_low': rank #5 (lowest evaluated among the 5 returned moves, or lowest available if <5)
 */
export function selectVariationByMode(variations, selectionMode = 'very_high') {
    const normalizedMode = normalizeSelectionMode(selectionMode);
    if (!Array.isArray(variations) || variations.length === 0) {
        return {
            selectionMode: normalizedMode,
            selectedVariation: null,
            selectedRank: null,
            selectedMove: null
        };
    }

    const targetIndex = SELECTION_MODE_RANK_INDEX[normalizedMode];
    const clampedIndex = Math.min(targetIndex, variations.length - 1);
    const selectedVariation = variations[clampedIndex];

    return {
        selectionMode: normalizedMode,
        selectedVariation,
        selectedRank: selectedVariation.rank,
        selectedMove: selectedVariation.moves?.[0] || null
    };
}

/**
 * Aggregates UCI info lines strictly scoped to a single search requestId & FEN.
 * Prevents cross-request PV leakage, preserves exact PVs over truncated bound lines,
 * and handles mixed-depth snapshots when a MultiPV search stops mid-iteration.
 */
export class PvAggregator {
    constructor({
        requestId,
        fen,
        multiPv = 5,
        purpose = 'extension-analysis',
        fenSource = 'manual',
        selectionMode = 'very_high'
    }) {
        const checked = validateFen(fen);
        if (!checked.valid) {
            throw new Error(`Invalid FEN in PvAggregator: ${checked.error}`);
        }

        this.requestId = requestId;
        this.fen = checked.fen;
        this.state = checked.state;
        this.activeColor = checked.state.turn;
        this.multiPv = Math.max(1, Math.min(5, Number(multiPv) || 5));
        this.purpose = purpose;
        this.fenSource = fenSource;
        this.selectionMode = normalizeSelectionMode(selectionMode);

        const status = getGameStatus(checked.state);
        this.legalMoveCount = status.legalMoveCount;
        this.terminal = status.terminal;
        this.inCheck = status.inCheck;

        // Per-request state (never shared globally)
        this.byDepth = new Map();          // depth -> Map(rank -> entry)
        this.latestExactByRank = new Map();// rank -> latest exact entry
        this.latestAnyByRank = new Map();  // rank -> latest entry (including bound)
        this.maxDepth = 0;
        this.latestNodes = 0;
        this.terminalScore = null;
        this.infoCount = 0;
    }

    ingestInfo(info) {
        if (!info || info.type !== 'info') return false;

        // Handle terminal notification: "info depth 0 score cp 0" or "score mate 0"
        if (info.depth === 0 && info.score && (!info.pv || info.pv.length === 0)) {
            this.terminalScore = { ...info.score };
            return true;
        }

        if (!Array.isArray(info.pv) || info.pv.length === 0) {
            return false;
        }

        const depth = Number.isInteger(info.depth) ? info.depth : 0;
        if (depth <= 0) return false;

        const rank = Number.isInteger(info.multipv) ? info.multipv : 1;
        if (rank < 1 || rank > this.multiPv) return false;

        const entry = {
            rank,
            depth,
            seldepth: Number.isInteger(info.seldepth) ? info.seldepth : null,
            score: info.score ? { type: info.score.type, value: info.score.value } : null,
            bound: info.bound || null,
            nodes: Number.isInteger(info.nodes) ? info.nodes : null,
            nps: Number.isInteger(info.nps) ? info.nps : null,
            time: Number.isInteger(info.time) ? info.time : null,
            moves: info.pv.slice()
        };

        this.infoCount++;
        if (depth > this.maxDepth) this.maxDepth = depth;
        if (entry.nodes !== null && entry.nodes > this.latestNodes) {
            this.latestNodes = entry.nodes;
        }

        // Store in byDepth map, never letting a bound line overwrite an exact line at same (depth, rank)
        let depthMap = this.byDepth.get(depth);
        if (!depthMap) {
            depthMap = new Map();
            this.byDepth.set(depth, depthMap);
        }
        const existingAtDepth = depthMap.get(rank);
        if (!existingAtDepth || existingAtDepth.bound !== null || entry.bound === null) {
            depthMap.set(rank, entry);
        }

        // Track latest by rank
        const prevAny = this.latestAnyByRank.get(rank);
        if (!prevAny || entry.depth > prevAny.depth || (entry.depth === prevAny.depth && (prevAny.bound !== null || entry.bound === null))) {
            this.latestAnyByRank.set(rank, entry);
        }

        if (entry.bound === null) {
            const prevExact = this.latestExactByRank.get(rank);
            if (!prevExact || entry.depth >= prevExact.depth) {
                this.latestExactByRank.set(rank, entry);
            }
        }

        return true;
    }

    _selectRawVariations(bestMove = null) {
        const targetCount = Math.min(this.multiPv, this.legalMoveCount);
        if (targetCount === 0) return [];

        const selected = [];
        const usedFirstMoves = new Set();

        const tryAdd = (entry) => {
            if (!entry || !entry.moves || entry.moves.length === 0) return false;
            const firstMove = entry.moves[0];
            if (usedFirstMoves.has(firstMove)) return false;
            usedFirstMoves.add(firstMove);
            selected.push(entry);
            return true;
        };

        // Pass 1: Take preferred entry per rank (exact preferred over bound)
        for (let r = 1; r <= this.multiPv; r++) {
            const preferred = this.latestExactByRank.get(r) || this.latestAnyByRank.get(r);
            if (preferred) {
                tryAdd(preferred);
            }
        }

        // Pass 2: If a rank swap caused duplicate first moves across mixed depths,
        // backfill distinct root moves from deepest historical exact depth downwards.
        if (selected.length < targetCount && this.byDepth.size > 0) {
            const depthsDesc = Array.from(this.byDepth.keys()).sort((a, b) => b - a);
            for (const d of depthsDesc) {
                if (selected.length >= targetCount) break;
                const dMap = this.byDepth.get(d);
                for (let r = 1; r <= this.multiPv; r++) {
                    if (selected.length >= targetCount) break;
                    const candidate = dMap.get(r);
                    if (candidate && candidate.bound === null) {
                        tryAdd(candidate);
                    }
                }
            }
            // Also allow bound entries as final backfill if still short
            for (const d of depthsDesc) {
                if (selected.length >= targetCount) break;
                const dMap = this.byDepth.get(d);
                for (let r = 1; r <= this.multiPv; r++) {
                    if (selected.length >= targetCount) break;
                    const candidate = dMap.get(r);
                    if (candidate) {
                        tryAdd(candidate);
                    }
                }
            }
        }

        // Ensure bestMove is present if engine returned one before emitting an info line
        if (bestMove) {
            const bestIdx = selected.findIndex(v => v.moves[0] === bestMove);
            if (bestIdx === -1) {
                selected.unshift({
                    rank: 1,
                    depth: this.maxDepth,
                    seldepth: null,
                    score: null,
                    bound: null,
                    nodes: this.latestNodes || null,
                    nps: null,
                    time: null,
                    moves: [bestMove]
                });
            }
        }

        const limited = selected.slice(0, targetCount);

        // Sort strictly from best evaluation (#1) to lowest evaluation (#N) so rank #5 is guaranteed
        // to be the weakest evaluated candidate among the 5 returned moves.
        limited.sort((a, b) => {
            const cmp = compareVariationsDesc(a, b);
            if (cmp !== 0) return cmp;
            if (bestMove) {
                if (a.moves[0] === bestMove) return -1;
                if (b.moves[0] === bestMove) return 1;
            }
            return 0;
        });

        return limited;
    }

    getSnapshot({ isFinal = false, bestMove = null } = {}) {
        const rawVariations = this._selectRawVariations(isFinal ? bestMove : null);
        const variations = [];

        for (let i = 0; i < rawVariations.length; i++) {
            const entry = rawVariations[i];
            const expanded = expandPvLine(this.fen, entry.moves);
            // Only keep legal moves verified against rootFen
            if (expanded.length === 0) continue;

            const legalUciMoves = expanded.map(step => step.uci);
            const sanMoves = expanded.map(step => step.san);

            variations.push({
                rank: variations.length + 1,
                score: entry.score ? { ...entry.score } : null,
                scoreWhite: normalizeScoreToWhite(entry.score, this.activeColor),
                bound: entry.bound || null,
                depth: entry.depth,
                seldepth: entry.seldepth,
                nodes: entry.nodes,
                moves: legalUciMoves,
                sanMoves
            });
        }

        const resolvedBestMove = variations[0]?.moves[0] || (isFinal ? bestMove : null) || null;
        const selection = selectVariationByMode(variations, this.selectionMode);

        const summaryDepth = variations.length > 0
            ? Math.max(...variations.map(v => v.depth || 0))
            : this.maxDepth;

        let partialReason = null;
        if (this.terminal) {
            partialReason = 'TERMINAL_POSITION';
        } else if (this.legalMoveCount < this.multiPv) {
            partialReason = 'FEWER_THAN_5_LEGAL_LINES';
        } else if (isFinal && variations.length < this.multiPv) {
            partialReason = 'STOPPED_EARLY';
        }

        return {
            type: isFinal ? 'ENGINE_RESPONSE' : 'ENGINE_PROGRESS',
            requestId: this.requestId,
            fen: this.fen,
            fenSource: this.fenSource,
            purpose: this.purpose,
            depth: summaryDepth,
            scorePerspective: 'side-to-move',
            isFinal,
            terminal: this.terminal,
            inCheck: this.inCheck,
            partialReason,
            legalMoveCount: this.legalMoveCount,
            terminalScore: this.terminalScore,
            selectionMode: selection.selectionMode,
            selectedRank: selection.selectedRank,
            selectedMove: selection.selectedMove,
            variations,
            bestMove: resolvedBestMove,
            topMoves: variations.map(v => v.moves[0])
        };
    }
}

export function createTerminalResponse({
    requestId,
    fen,
    fenSource = 'manual',
    purpose = 'extension-analysis',
    selectionMode = 'very_high'
}) {
    const checked = validateFen(fen);
    if (!checked.valid) {
        throw new Error(`Invalid FEN: ${checked.error}`);
    }
    const status = getGameStatus(checked.state);
    const terminalScore = status.isCheckmate
        ? { type: 'mate', value: 0 }
        : { type: 'cp', value: 0 };

    return {
        type: 'ENGINE_RESPONSE',
        requestId,
        fen: checked.fen,
        fenSource,
        purpose,
        depth: 0,
        scorePerspective: 'side-to-move',
        isFinal: true,
        terminal: status.terminal,
        inCheck: status.inCheck,
        partialReason: 'TERMINAL_POSITION',
        legalMoveCount: 0,
        terminalScore,
        selectionMode: normalizeSelectionMode(selectionMode),
        selectedRank: null,
        selectedMove: null,
        variations: [],
        bestMove: null,
        topMoves: []
    };
}
