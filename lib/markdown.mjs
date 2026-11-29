// Markdown for Claude's replies in the Agent panel (#80): a small parser to a plain tree that
// components/markdown.tsx renders as React elements. It never makes HTML: raw HTML in a reply
// stays text (React escapes it), and a link is kept only for http(s) and mailto addresses.
// Covers what Claude writes in chat: paragraphs, headings, lists (nested), fenced code,
// quotes, rules, tables, and inline code, bold, italics, links and bare URLs. Tested in
// test/markdown.test.mjs.

/**
 * @typedef {{ t: 'text', v: string } | { t: 'br' } | { t: 'code', v: string }
 *   | { t: 'strong' | 'em' | 'del', c: Inline[] } | { t: 'link', href: string, c: Inline[] }} Inline
 * @typedef {{ t: 'p', c: Inline[] } | { t: 'h', level: number, c: Inline[] } | { t: 'pre', lang: string, v: string }
 *   | { t: 'list', ordered: boolean, start: number, items: Block[][] } | { t: 'quote', c: Block[] } | { t: 'hr' }
 *   | { t: 'table', head: Inline[][], rows: Inline[][][] }} Block
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(\s+|$)/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** A link address the panel will follow: http(s) or mailto, nothing else (no javascript:). */
export function safe_href(href) {
    const h = String(href || '').trim();
    return /^(https?:\/\/|mailto:)[^\s]+$/i.test(h) ? h : null;
}

/** A table row's cells (outer pipes optional, `\|` a literal pipe). */
function cells(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    return s.split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
}

const starts_block = line =>
    FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line);

/**
 * A reply's Markdown as blocks.
 * @param {string} text
 * @returns {Block[]}
 */
export function parse_markdown(text) {
    return blocks(String(text || '').replace(/\r\n?/g, '\n').split('\n'), 0);
}

/** @returns {Block[]} */
function blocks(lines, depth) {
    /** @type {Block[]} */
    const out = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
            i++;
            continue;
        }
        const fence = FENCE.exec(line);
        if (fence) {
            const mark = fence[1];
            const body = [];
            i++;
            while (i < lines.length && !new RegExp(`^ {0,3}${mark[0]}{${mark.length},}\\s*$`).test(lines[i])) {
                body.push(lines[i]);
                i++;
            }
            i++; // the closing fence (or the end, while it streams)
            out.push({ t: 'pre', lang: fence[2] || '', v: body.join('\n') });
            continue;
        }
        const heading = HEADING.exec(line);
        if (heading) {
            out.push({ t: 'h', level: heading[1].length, c: inline(heading[2]) });
            i++;
            continue;
        }
        if (RULE.test(line)) {
            out.push({ t: 'hr' });
            i++;
            continue;
        }
        if (QUOTE.test(line)) {
            const body = [];
            while (i < lines.length && QUOTE.test(lines[i])) body.push(lines[i++].replace(QUOTE, ''));
            out.push({ t: 'quote', c: depth < 8 ? blocks(body, depth + 1) : [{ t: 'p', c: inline(body.join('\n')) }] });
            continue;
        }
        const item = ITEM.exec(line);
        if (item) {
            i = list(lines, i, depth, out);
            continue;
        }
        if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
            const head = cells(line).map(inline);
            const rows = [];
            i += 2;
            while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(cells(lines[i++]).map(inline));
            out.push({ t: 'table', head, rows });
            continue;
        }
        const para = [];
        while (i < lines.length && lines[i].trim() && (para.length === 0 || !starts_block(lines[i]))) {
            para.push(lines[i].trim());
            i++;
        }
        out.push({ t: 'p', c: inline(para.join('\n')) });
    }
    return out;
}

/** Reads a list starting at `start` into `out`; returns the line after it. */
function list(lines, start, depth, out) {
    const first = /** @type {RegExpExecArray} */ (ITEM.exec(lines[start]));
    const ordered = /\d/.test(first[2]);
    const indent = first[1].length;
    /** @type {string[][]} */
    const items = [];
    let i = start;
    while (i < lines.length) {
        const m = ITEM.exec(lines[i]);
        if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) break;
        const offset = m[0].length;
        const body = [lines[i].slice(offset)];
        i++;
        while (i < lines.length) {
            const l = lines[i];
            if (!l.trim()) {
                // A blank line ends the list unless the item goes on, indented, after it
                const next = lines[i + 1];
                if (next !== undefined && next.trim() && /^\s+/.test(next) && next.search(/\S/) > indent) {
                    body.push('');
                    i++;
                    continue;
                }
                if (next !== undefined && ITEM.test(next) && ITEM.exec(next)?.[1].length === indent) {
                    i++;
                    break;
                }
                break;
            }
            const sub = ITEM.exec(l);
            const lead = l.search(/\S/);
            if (sub && sub[1].length <= indent) break;
            if (lead > indent) body.push(l.slice(Math.min(lead, offset)));
            else if (starts_block(l)) break;
            else body.push(l); // a lazy continuation line
            i++;
        }
        items.push(body);
    }
    out.push({
        t: 'list',
        ordered,
        start: ordered ? parseInt(first[2], 10) : 1,
        items: items.map(b => (depth < 8 ? blocks(b, depth + 1) : [{ t: 'p', c: inline(b.join('\n')) }]))
    });
    return i;
}

/**
 * A line's (or a paragraph's) inline Markdown: code spans first, then links, bare URLs,
 * bold, italics and strikethrough; `\` escapes punctuation; a line break stays one.
 * @param {string} s
 * @returns {Inline[]}
 */
export function inline(s) {
    /** @type {Inline[]} */
    const out = [];
    let buf = '';
    const flush = () => {
        if (buf) out.push({ t: 'text', v: buf });
        buf = '';
    };
    let i = 0;
    while (i < s.length) {
        const ch = s[i];
        if (ch === '\\' && i + 1 < s.length && /[!-/:-@[-`{-~]/.test(s[i + 1])) {
            buf += s[i + 1];
            i += 2;
            continue;
        }
        if (ch === '\n') {
            flush();
            out.push({ t: 'br' });
            i++;
            continue;
        }
        if (ch === '`') {
            const run = /^`+/.exec(s.slice(i))[0];
            const end = s.indexOf(run, i + run.length);
            if (end > 0) {
                flush();
                out.push({ t: 'code', v: s.slice(i + run.length, end).replace(/\n/g, ' ') });
                i = end + run.length;
                continue;
            }
            buf += run;
            i += run.length;
            continue;
        }
        if (ch === '[') {
            const close = matching(s, i);
            if (close > 0 && s[close + 1] === '(') {
                const end = s.indexOf(')', close + 2);
                if (end > 0) {
                    const href = safe_href(s.slice(close + 2, end).split(/\s+/)[0]);
                    const label = inline(s.slice(i + 1, close));
                    flush();
                    if (href) out.push({ t: 'link', href, c: label });
                    else out.push(...label);
                    i = end + 1;
                    continue;
                }
            }
        }
        if ((ch === 'h' || ch === 'H') && /^https?:\/\//i.test(s.slice(i, i + 8)) && !/[\w/]/.test(s[i - 1] || ' ')) {
            const m = /^https?:\/\/[^\s<>]+/i.exec(s.slice(i));
            if (m) {
                let url = m[0].replace(/[.,;:!?'"]+$/, '');
                // a closing parenthesis that isn't the URL's own
                while (url.endsWith(')') && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) {
                    url = url.slice(0, -1);
                }
                flush();
                out.push({ t: 'link', href: url, c: [{ t: 'text', v: url }] });
                i += url.length;
                continue;
            }
        }
        const pair = s.startsWith('**', i) ? '**' : s.startsWith('__', i) ? '__' : s.startsWith('~~', i) ? '~~' : null;
        if (pair && s[i + 2] && !/\s/.test(s[i + 2])) {
            const end = s.indexOf(pair, i + 2);
            if (end > i + 2 && !/\s/.test(s[end - 1])) {
                flush();
                out.push({ t: pair === '~~' ? 'del' : 'strong', c: inline(s.slice(i + 2, end)) });
                i = end + 2;
                continue;
            }
        }
        // *italics*, and _italics_ only as a whole word (never inside snake_case)
        if ((ch === '*' || (ch === '_' && !/\w/.test(s[i - 1] || ' '))) && s[i + 1] && !/\s/.test(s[i + 1])) {
            let end = s.indexOf(ch, i + 1);
            while (end > 0 && (/\s/.test(s[end - 1]) || (ch === '_' && /\w/.test(s[end + 1] || ' ')))) {
                end = s.indexOf(ch, end + 1);
            }
            if (end > i + 1) {
                flush();
                out.push({ t: 'em', c: inline(s.slice(i + 1, end)) });
                i = end + 1;
                continue;
            }
        }
        buf += ch;
        i++;
    }
    flush();
    return out;
}

/** The `]` closing the `[` at `open`, nested brackets counted; -1 when there's none. */
function matching(s, open) {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
        if (s[i] === '\\') i++;
        else if (s[i] === '[') depth++;
        else if (s[i] === ']' && --depth === 0) return i;
    }
    return -1;
}
