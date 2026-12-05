import { isKingInCheck, validateFen } from '../core/chess-rules.js';

const FILES = 'abcdefgh';

// Clean inline SVG vector pieces (no external images, 100% MV3 CSP compliant)
const PIECE_SVGS = {
    K: `<svg viewBox="0 0 45 45" class="piece-svg"><g fill="#fff" stroke="#18181b" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M22.5 11.63V6M20 8h5"/><path d="M22.5 25s4.5-7.5 3-10.5c0 0-1-2.5-3-2.5s-3 2.5-3 2.5c-1.5 3 3 10.5 3 10.5"/><path d="M11.5 37c5.5 3.5 15.5 3.5 21 0v-7s9-4.5 6-10.5c-4-6.5-13.5-3.5-16 4V27v-3.5c-3.5-7.5-13-10.5-16-4-3 6 5 10 5 10V37z"/><path d="M11.5 30c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0" fill="none"/></g></svg>`,
    Q: `<svg viewBox="0 0 45 45" class="piece-svg"><g fill="#fff" stroke="#18181b" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="12" r="2.5"/><circle cx="14" cy="9" r="2.5"/><circle cx="22.5" cy="8" r="2.5"/><circle cx="31" cy="9" r="2.5"/><circle cx="39" cy="12" r="2.5"/><path d="M9 26c8.5-1.5 21-1.5 27 0l2-12-7 11V11l-5.5 13.5-3-15-3 15-5.5-14V25L7 14l2 12z"/><path d="M9 26c0 2 1.5 2 2.5 4 1 1.5 1 1 .5 3.5-1.5 1-1.5 2.5-1.5 2.5-1.5 1.5.5 2.5.5 2.5 6.5 1 16.5 1 23 0 0 0 1.5-1 0-2.5 0 0 .5-1.5-1-2.5-.5-2.5-.5-2 .5-3.5 1-2 2.5-2 2.5-4-8.5-1.5-18.5-1.5-27 0z"/><path d="M11.5 30c3.5-1 18.5-1 22 0M12 33.5c6-1 15-1 21 0" fill="none"/></g></svg>`,
    R: `<svg viewBox="0 0 45 45" class="piece-svg"><g fill="#fff" stroke="#18181b" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 39h27v-3H9v3zM12 36v-4h21v4H12zM11 14V9h4v2h5V9h5v2h5V9h4v5"/><path d="M34 14l-3 3H14l-3-3"/><path d="M31 17v12.5H14V17"/><path d="M31 29.5l1.5 2.5h-20l1.5-2.5"/><path d="M11 14h23" fill="none"/></g></svg>`,
    B: `<svg viewBox="0 0 45 45" class="piece-svg"><g fill="#fff" stroke="#18181b" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 36c3.39-.97 10.11.43 13.5-2 3.39 2.43 10.11 1.03 13.5 2 0 0 1.65.54 3 2-.68.97-1.65.99-3 .5-3.39-.97-10.11.46-13.5-1-3.39 1.46-10.11.03-13.5 1-1.354.49-2.323.47-3-.5 1.354-1.94 3-2 3-2z"/><path d="M15 32c2.5 2.5 12.5 2.5 15 0 .5-1.5 0-2 0-2 0-2.5-2.5-4-2.5-4 5.5-1.5 6-11.5-5-15.5-11 4-10.5 14-5 15.5 0 0-2.5 1.5-2.5 4 0 0-.5.5 0 2z"/><circle cx="22.5" cy="8" r="2.5"/><path d="M17.5 26h10M15 30h15m-7.5-14.5v5M20 18h5" fill="none"/></g></svg>`,
    N: `<svg viewBox="0 0 45 45" class="piece-svg"><g fill="#fff" stroke="#18181b" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10c10.5 1 16.5 8 16 29H15c0-9 10-6.5 8-21"/><path d="M24 18c.38 2.91-5.55 7.37-8 9-3 2-2.82 4.34-5 4-1.042-.94 1.41-3.04 0-3-1 0 .19 1.23-1 2-1 0-4.003 1-4-4 0-2 6-12 6-12s1.89-1.9 2-3.5c-.73-.994-.5-2-.5-3 1-1 3 2.5 3 2.5h2s.78-1.992 2.5-3c1 0 1 3 1 3"/><circle cx="15" cy="15.5" r="1" fill="#18181b"/><path d="M9.5 25.5a.5.5 0 1 1-1 0 .5.5 0 1 1 1 0z" fill="#18181b"/></g></svg>`,
    P: `<svg viewBox="0 0 45 45" class="piece-svg"><path d="M22.5 9c-2.21 0-4 1.79-4 4 0 .89.29 1.71.78 2.38C17.33 16.5 16 18.59 16 21c0 2.03.94 3.84 2.41 5.03-3 1.06-7.41 5.55-7.41 13.47h23c0-7.92-4.41-12.41-7.41-13.47 1.47-1.19 2.41-3 2.41-5.03 0-2.41-1.33-4.5-3.28-5.62.49-.67.78-1.49.78-2.38 0-2.21-1.79-4-4-4z" fill="#fff" stroke="#18181b" stroke-width="1.6" stroke-linecap="round"/></svg>`,
    k: `<svg viewBox="0 0 45 45" class="piece-svg"><g fill="#1c1c21" stroke="#09090b" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22.5 11.63V6M20 8h5" stroke="#1c1c21" stroke-width="2"/><path d="M22.5 25s4.5-7.5 3-10.5c0 0-1-2.5-3-2.5s-3 2.5-3 2.5c-1.5 3 3 10.5 3 10.5"/><path d="M11.5 37c5.5 3.5 15.5 3.5 21 0v-7s9-4.5 6-10.5c-4-6.5-13.5-3.5-16 4V27v-3.5c-3.5-7.5-13-10.5-16-4-3 6 5 10 5 10V37z"/><path d="M11.5 30c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0" fill="none" stroke="#e4e4e7" stroke-width="1.2"/></g></svg>`,
    q: `<svg viewBox="0 0 45 45" class="piece-svg"><g fill="#1c1c21" stroke="#09090b" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="12" r="2.5"/><circle cx="14" cy="9" r="2.5"/><circle cx="22.5" cy="8" r="2.5"/><circle cx="31" cy="9" r="2.5"/><circle cx="39" cy="12" r="2.5"/><path d="M9 26c8.5-1.5 21-1.5 27 0l2.5-12.5L31 25l-.3-14.1-5.2 13.6-3-14.5-3 14.5-5.2-13.6L14 25 6.5 13.5 9 26z"/><path d="M9 26c0 2 1.5 2 2.5 4 1 1.5 1 1 .5 3.5-1.5 1-1.5 2.5-1.5 2.5-1.5 1.5.5 2.5.5 2.5 6.5 1 16.5 1 23 0 0 0 1.5-1 0-2.5 0 0 .5-1.5-1-2.5-.5-2.5-.5-2 .5-3.5 1-2 2.5-2 2.5-4-8.5-1.5-18.5-1.5-27 0z"/><path d="M11.5 30c3.5-1 18.5-1 22 0M12 33.5c6-1 15-1 21 0" fill="none" stroke="#e4e4e7" stroke-width="1.2"/></g></svg>`,
    r: `<svg viewBox="0 0 45 45" class="piece-svg"><g fill="#1c1c21" stroke="#09090b" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 39h27v-3H9v3zM12.5 32l1.5-2.5h17l1.5 2.5h-20zM12 36v-4h21v4H12z"/><path d="M14 29.5v-13h17v13H14zM14 16.5L11 14h23l-3 2.5H14zM11 14V9h4v2h5V9h5v2h5V9h4v5H11z"/><path d="M12 35.5h21M13 31.5h19M14 29.5h17M14 16.5h17M11 14h23" fill="none" stroke="#e4e4e7" stroke-width="1.1"/></g></svg>`,
    b: `<svg viewBox="0 0 45 45" class="piece-svg"><g fill="#1c1c21" stroke="#09090b" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 36c3.39-.97 10.11.43 13.5-2 3.39 2.43 10.11 1.03 13.5 2 0 0 1.65.54 3 2-.68.97-1.65.99-3 .5-3.39-.97-10.11.46-13.5-1-3.39 1.46-10.11.03-13.5 1-1.354.49-2.323.47-3-.5 1.354-1.94 3-2 3-2z"/><path d="M15 32c2.5 2.5 12.5 2.5 15 0 .5-1.5 0-2 0-2 0-2.5-2.5-4-2.5-4 5.5-1.5 6-11.5-5-15.5-11 4-10.5 14-5 15.5 0 0-2.5 1.5-2.5 4 0 0-.5.5 0 2z"/><circle cx="22.5" cy="8" r="2.5"/><path d="M17.5 26h10M15 30h15m-7.5-14.5v5M20 18h5" fill="none" stroke="#e4e4e7" stroke-width="1.2"/></g></svg>`,
    n: `<svg viewBox="0 0 45 45" class="piece-svg"><g fill="#1c1c21" stroke="#09090b" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10c10.5 1 16.5 8 16 29H15c0-9 10-6.5 8-21"/><path d="M24 18c.38 2.91-5.55 7.37-8 9-3 2-2.82 4.34-5 4-1.042-.94 1.41-3.04 0-3-1 0 .19 1.23-1 2-1 0-4.003 1-4-4 0-2 6-12 6-12s1.89-1.9 2-3.5c-.73-.994-.5-2-.5-3 1-1 3 2.5 3 2.5h2s.78-1.992 2.5-3c1 0 1 3 1 3"/><circle cx="15" cy="15.5" r="1.1" fill="#e4e4e7" stroke="none"/><path d="M24.55 10.4l-.45 1.45.5.15c3.15 1 5.65 2.49 7.9 6.75S35.75 29.06 35.25 39l-.05.5h2.25l.05-.5c.5-10.06-.88-16.85-3.25-21.34-2.37-4.49-5.79-6.64-9.19-7.16l-.51-.1z" fill="#e4e4e7" stroke="none"/></g></svg>`,
    p: `<svg viewBox="0 0 45 45" class="piece-svg"><path d="M22.5 9c-2.21 0-4 1.79-4 4 0 .89.29 1.71.78 2.38C17.33 16.5 16 18.59 16 21c0 2.03.94 3.84 2.41 5.03-3 1.06-7.41 5.55-7.41 13.47h23c0-7.92-4.41-12.41-7.41-13.47 1.47-1.19 2.41-3 2.41-5.03 0-2.41-1.33-4.5-3.28-5.62.49-.67.78-1.49.78-2.38 0-2.21-1.79-4-4-4z" fill="#1c1c21" stroke="#09090b" stroke-width="1.5" stroke-linecap="round"/></svg>`
};

function squareToViewCoords(sq, isFlipped) {
    if (!sq || sq.length < 2) return null;
    const f = sq.charCodeAt(0) - 97; // 0..7
    const r = parseInt(sq[1], 10) - 1; // 0..7
    if (f < 0 || f > 7 || r < 0 || r > 7) return null;
    if (!isFlipped) {
        return { x: f + 0.5, y: (7 - r) + 0.5 };
    }
    return { x: (7 - f) + 0.5, y: r + 0.5 };
}

export class BoardView {
    constructor({ boardContainer, arrowSvg, evalFillEl, evalTextTopEl, evalTextBottomEl }) {
        this.boardContainer = boardContainer;
        this.arrowSvg = arrowSvg;
        this.evalFillEl = evalFillEl;
        this.evalTextTopEl = evalTextTopEl;
        this.evalTextBottomEl = evalTextBottomEl;
    }

    render({ fen, isFlipped = false, lastMove = null, hintMove = null }) {
        const checked = validateFen(fen);
        if (!checked.valid) return;

        const { board, turn } = checked.state;
        const inCheck = isKingInCheck(board, turn);
        const kingChar = turn === 'w' ? 'K' : 'k';

        const frag = document.createDocumentFragment();

        for (let visualRow = 0; visualRow < 8; visualRow++) {
            const rank = isFlipped ? visualRow : 7 - visualRow;
            for (let visualCol = 0; visualCol < 8; visualCol++) {
                const file = isFlipped ? 7 - visualCol : visualCol;
                const sqIdx = rank * 8 + file;
                const sqName = FILES[file] + String(rank + 1);
                const isLight = (rank + file) % 2 === 1;
                const piece = board[sqIdx];

                const sqEl = document.createElement('div');
                sqEl.className = `sq ${isLight ? 'sq-light' : 'sq-dark'}`;
                sqEl.dataset.square = sqName;

                if (lastMove && lastMove.from === sqName) sqEl.classList.add('sq-from');
                if (lastMove && lastMove.to === sqName) sqEl.classList.add('sq-to');
                if (inCheck && piece === kingChar) sqEl.classList.add('sq-check');

                if (visualCol === 0) {
                    const rankLabel = document.createElement('span');
                    rankLabel.className = 'coord coord-rank';
                    rankLabel.textContent = String(rank + 1);
                    sqEl.appendChild(rankLabel);
                }

                if (visualRow === 7) {
                    const fileLabel = document.createElement('span');
                    fileLabel.className = 'coord coord-file';
                    fileLabel.textContent = FILES[file];
                    sqEl.appendChild(fileLabel);
                }

                if (piece && PIECE_SVGS[piece]) {
                    const pieceWrap = document.createElement('div');
                    pieceWrap.className = 'piece-wrap';
                    pieceWrap.innerHTML = PIECE_SVGS[piece];
                    sqEl.appendChild(pieceWrap);
                }

                frag.appendChild(sqEl);
            }
        }

        this.boardContainer.replaceChildren(frag);
        this._renderArrow(hintMove, isFlipped);
    }

    _renderArrow(hintMove, isFlipped) {
        if (!this.arrowSvg) return;
        this.arrowSvg.innerHTML = '';
        if (!hintMove || !hintMove.from || !hintMove.to) return;

        const from = squareToViewCoords(hintMove.from, isFlipped);
        const to = squareToViewCoords(hintMove.to, isFlipped);
        if (!from || !to) return;

        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const len = Math.hypot(dx, dy);
        if (len < 0.01) return;

        // Shorten arrow tip so arrowhead lands cleanly inside destination square
        const ux = dx / len;
        const uy = dy / len;
        const startX = from.x + ux * 0.18;
        const startY = from.y + uy * 0.18;
        const endX = to.x - ux * 0.28;
        const endY = to.y - uy * 0.28;

        const svgNs = 'http://www.w3.org/2000/svg';

        const defs = document.createElementNS(svgNs, 'defs');
        const marker = document.createElementNS(svgNs, 'marker');
        marker.setAttribute('id', 'pv-arrowhead');
        marker.setAttribute('markerWidth', '3.6');
        marker.setAttribute('markerHeight', '3.6');
        marker.setAttribute('refX', '1.8');
        marker.setAttribute('refY', '1.8');
        marker.setAttribute('orient', 'auto');

        const poly = document.createElementNS(svgNs, 'polygon');
        poly.setAttribute('points', '0 0.3, 3.3 1.8, 0 3.3');
        poly.setAttribute('fill', hintMove.color || 'rgba(34, 197, 94, 0.85)');
        marker.appendChild(poly);
        defs.appendChild(marker);
        this.arrowSvg.appendChild(defs);

        const line = document.createElementNS(svgNs, 'line');
        line.setAttribute('x1', startX.toFixed(3));
        line.setAttribute('y1', startY.toFixed(3));
        line.setAttribute('x2', endX.toFixed(3));
        line.setAttribute('y2', endY.toFixed(3));
        line.setAttribute('stroke', hintMove.color || 'rgba(34, 197, 94, 0.85)');
        line.setAttribute('stroke-width', '0.16');
        line.setAttribute('stroke-linecap', 'round');
        line.setAttribute('marker-end', 'url(#pv-arrowhead)');
        this.arrowSvg.appendChild(line);
    }

    updateEvalBar({ scoreWhite, isFlipped = false, terminal = null, activeColor = 'w' }) {
        if (!this.evalFillEl) return;

        let whitePct = 50;
        let label = '0.0';
        let whiteAdvantage = true;

        if (terminal === 'checkmate') {
            // Side to move is checkmated
            whitePct = activeColor === 'w' ? 0 : 100;
            whiteAdvantage = activeColor === 'b';
            label = activeColor === 'b' ? '1-0' : '0-1';
        } else if (terminal === 'stalemate') {
            whitePct = 50;
            label = '½-½';
        } else if (scoreWhite) {
            if (scoreWhite.type === 'mate') {
                if (scoreWhite.value > 0) {
                    whitePct = 100;
                    whiteAdvantage = true;
                    label = `M${scoreWhite.value}`;
                } else if (scoreWhite.value < 0) {
                    whitePct = 0;
                    whiteAdvantage = false;
                    label = `M${Math.abs(scoreWhite.value)}`;
                } else {
                    whitePct = activeColor === 'w' ? 0 : 100;
                    whiteAdvantage = activeColor === 'b';
                    label = '#';
                }
            } else {
                const cp = scoreWhite.value;
                const sigmoid = 2 / (1 + Math.exp(-0.0038 * cp)) - 1;
                whitePct = Math.max(4, Math.min(96, 50 + 50 * sigmoid));
                whiteAdvantage = cp >= 0;
                const pawns = Math.abs(cp) / 100;
                label = pawns >= 10 ? pawns.toFixed(0) : pawns.toFixed(1);
                if (cp > 0) label = `+${label}`;
                else if (cp < 0) label = `-${label}`;
                else label = '0.0';
            }
        }

        // White bar anchors at bottom when not flipped, top when flipped
        if (isFlipped) {
            this.evalFillEl.style.top = '0';
            this.evalFillEl.style.bottom = 'auto';
        } else {
            this.evalFillEl.style.top = 'auto';
            this.evalFillEl.style.bottom = '0';
        }
        this.evalFillEl.style.height = `${whitePct.toFixed(1)}%`;

        const showOnBottom = isFlipped ? !whiteAdvantage : whiteAdvantage;
        if (this.evalTextBottomEl && this.evalTextTopEl) {
            this.evalTextBottomEl.textContent = showOnBottom ? label : '';
            this.evalTextTopEl.textContent = showOnBottom ? '' : label;
        }
    }
}
