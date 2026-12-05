const UCI_MOVE_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

export function isValidUciMoveToken(token) {
    return typeof token === 'string' && UCI_MOVE_RE.test(token);
}

export function parseUciOptionLine(line) {
    // Example:
    // option name MultiPV type spin default 1 min 1 max 500
    // option name Analysis Contempt type combo default Both var Both var Off var White var Black
    const match = line.match(/^option\s+name\s+(.+?)\s+type\s+(check|spin|combo|button|string)(.*)$/);
    if (!match) return null;

    const name = match[1].trim();
    const optionType = match[2];
    const rest = match[3].trim();

    const result = {
        type: 'option',
        name,
        optionType,
        defaultValue: null,
        min: null,
        max: null,
        vars: []
    };

    if (!rest) return result;

    if (optionType === 'spin') {
        const defMatch = rest.match(/\bdefault\s+(-?\d+)/);
        const minMatch = rest.match(/\bmin\s+(-?\d+)/);
        const maxMatch = rest.match(/\bmax\s+(-?\d+)/);
        if (defMatch) result.defaultValue = parseInt(defMatch[1], 10);
        if (minMatch) result.min = parseInt(minMatch[1], 10);
        if (maxMatch) result.max = parseInt(maxMatch[1], 10);
    } else if (optionType === 'check') {
        const defMatch = rest.match(/\bdefault\s+(true|false)\b/);
        if (defMatch) result.defaultValue = defMatch[1] === 'true';
    } else if (optionType === 'combo') {
        const defMatch = rest.match(/\bdefault\s+(.+?)(?=\s+var\b|$)/);
        if (defMatch) result.defaultValue = defMatch[1].trim();
        const varRegex = /\bvar\s+(.+?)(?=\s+var\b|$)/g;
        let vm;
        while ((vm = varRegex.exec(rest)) !== null) {
            result.vars.push(vm[1].trim());
        }
    } else if (optionType === 'string') {
        const defMatch = rest.match(/\bdefault\s+(.*)$/);
        if (defMatch) result.defaultValue = defMatch[1].trim();
    }

    return result;
}

export function parseBestMoveLine(line) {
    const tokens = line.trim().split(/\s+/);
    if (tokens[0] !== 'bestmove') return null;

    const rawMove = tokens[1] || null;
    const move = (!rawMove || rawMove === '(none)' || rawMove === '0000') ? null : rawMove;

    let ponder = null;
    const ponderIdx = tokens.indexOf('ponder');
    if (ponderIdx !== -1 && tokens[ponderIdx + 1]) {
        const rawPonder = tokens[ponderIdx + 1];
        if (rawPonder !== '(none)' && rawPonder !== '0000') {
            ponder = rawPonder;
        }
    }

    return {
        type: 'bestmove',
        move,
        ponder,
        raw: line
    };
}

export function parseInfoLine(line) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('info ')) return null;

    // Ignore free-form "info string ..." messages
    if (trimmed.startsWith('info string ')) {
        return {
            type: 'info_string',
            text: trimmed.slice('info string '.length),
            raw: line
        };
    }

    const tokens = trimmed.split(/\s+/);
    const parsed = {
        type: 'info',
        depth: null,
        seldepth: null,
        multipv: null,
        score: null,
        bound: null,
        nodes: null,
        nps: null,
        time: null,
        tbhits: null,
        currmove: null,
        pv: [],
        raw: line
    };

    for (let i = 1; i < tokens.length; i++) {
        const tok = tokens[i];
        switch (tok) {
            case 'depth':
                if (i + 1 < tokens.length) {
                    const val = parseInt(tokens[++i], 10);
                    if (!Number.isNaN(val)) parsed.depth = val;
                }
                break;
            case 'seldepth':
                if (i + 1 < tokens.length) {
                    const val = parseInt(tokens[++i], 10);
                    if (!Number.isNaN(val)) parsed.seldepth = val;
                }
                break;
            case 'multipv':
                if (i + 1 < tokens.length) {
                    const val = parseInt(tokens[++i], 10);
                    if (!Number.isNaN(val)) parsed.multipv = val;
                }
                break;
            case 'nodes':
                if (i + 1 < tokens.length) {
                    const val = parseInt(tokens[++i], 10);
                    if (!Number.isNaN(val)) parsed.nodes = val;
                }
                break;
            case 'nps':
                if (i + 1 < tokens.length) {
                    const val = parseInt(tokens[++i], 10);
                    if (!Number.isNaN(val)) parsed.nps = val;
                }
                break;
            case 'time':
                if (i + 1 < tokens.length) {
                    const val = parseInt(tokens[++i], 10);
                    if (!Number.isNaN(val)) parsed.time = val;
                }
                break;
            case 'tbhits':
                if (i + 1 < tokens.length) {
                    const val = parseInt(tokens[++i], 10);
                    if (!Number.isNaN(val)) parsed.tbhits = val;
                }
                break;
            case 'currmove':
                if (i + 1 < tokens.length) {
                    parsed.currmove = tokens[++i];
                }
                break;
            case 'score': {
                const scoreType = tokens[i + 1];
                const scoreVal = parseInt(tokens[i + 2], 10);
                if ((scoreType === 'cp' || scoreType === 'mate') && !Number.isNaN(scoreVal)) {
                    parsed.score = { type: scoreType, value: scoreVal };
                    i += 2;
                    if (tokens[i + 1] === 'lowerbound' || tokens[i + 1] === 'upperbound') {
                        parsed.bound = tokens[++i];
                    }
                }
                break;
            }
            case 'pv': {
                // Collect ALL valid UCI moves following "pv"
                const moves = [];
                for (let j = i + 1; j < tokens.length; j++) {
                    if (isValidUciMoveToken(tokens[j])) {
                        moves.push(tokens[j]);
                    } else {
                        break;
                    }
                }
                parsed.pv = moves;
                i = tokens.length; // pv is the trailing field in UCI info lines
                break;
            }
            default:
                break;
        }
    }

    return parsed;
}

export function parseUciLine(rawLine) {
    if (typeof rawLine !== 'string') return { type: 'unknown', raw: rawLine };
    const line = rawLine.trim();
    if (!line) return { type: 'empty', raw: rawLine };

    if (line === 'uciok') return { type: 'uciok' };
    if (line === 'readyok') return { type: 'readyok' };

    if (line.startsWith('id ')) {
        const match = line.match(/^id\s+(name|author)\s+(.*)$/);
        if (match) {
            return { type: 'id', field: match[1], value: match[2].trim() };
        }
    }

    if (line.startsWith('option ')) {
        return parseUciOptionLine(line) || { type: 'unknown', raw: line };
    }

    if (line.startsWith('bestmove')) {
        return parseBestMoveLine(line) || { type: 'unknown', raw: line };
    }

    if (line.startsWith('info ')) {
        return parseInfoLine(line) || { type: 'unknown', raw: line };
    }

    return { type: 'unknown', raw: line };
}
