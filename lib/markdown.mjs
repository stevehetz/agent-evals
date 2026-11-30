// A small Markdown reader for Claude's replies in the Agent panel (#84): the text becomes plain
// data (blocks and inlines) that components/markdown.tsx renders as React elements, so nothing
// in a reply is ever HTML: a `<script>` in it is shown as the text it is. Links keep only
// http(s) and mailto addresses. Covers what Claude writes in a chat: paragraphs, headings,
// bullet and numbered lists (nested by indent), fenced code, quotes, rules, GFM pipe tables
// (#98: a header row, a `| --- | :-: | --: |` delimiter row giving each column's alignment,
// then body rows; outer pipes optional, `\|` a literal pipe), and inline code, bold, italic,
// strikethrough and links. Tested in test/markdown.test.mjs.

/**
 * @typedef {{ type: 'text', text: string }
 *   | { type: 'code', text: string }
 *   | { type: 'strong' | 'em' | 'del', children: Inline[] }
 *   | { type: 'link', href: string, children: Inline[] }
 *   | { type: 'br' }} Inline
 * @typedef {{ type: 'paragraph', children: Inline[] }
 *   | { type: 'heading', level: number, children: Inline[] }
 *   | { type: 'code', lang: string, text: string }
 *   | { type: 'quote', children: Block[] }
 *   | { type: 'list', ordered: boolean, start: number, items: Block[][] }
 *   | { type: 'table', align: Align[], head: Inline[][], rows: Inline[][][] }
 *   | { type: 'hr' }} Block
 * @typedef {'left' | 'center' | 'right' | null} Align
 */

/** A link's address if it's safe to follow (http, https, mailto), else null. */
export function safe_href(href) {
    const h = String(href || '').trim();
    if (/^https?:\/\/[^\s]+$/i.test(h)) return h;
    if (/^mailto:[^\s]+$/i.test(h)) return h;
    return null;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const HR = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;

/**
 * Markdown text → blocks.
 * @param {string} text
 * @returns {Block[]}
 */
export function parse_markdown(text) {
    return blocks(String(text || '').replace(/\r\n?/g, '\n').split('\n'));
}

/** @param {string[]} lines @returns {Block[]} */
function blocks(lines) {
    /** @type {Block[]} */
    const out = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
            i++;
            continue;
        }
        const fence = line.match(FENCE);
        if (fence) {
            const mark = fence[1];
            const body = [];
            i++;
            while (i < lines.length && !new RegExp(`^ {0,3}${mark[0]}{${mark.length},}\\s*$`).test(lines[i])) {
                body.push(lines[i]);
                i++;
            }
            i++; // the closing fence (or the end: an unclosed fence runs to the end, as while streaming)
            out.push({ type: 'code', lang: fence[2] || '', text: body.join('\n') });
            continue;
        }
        const heading = line.match(HEADING);
        if (heading) {
            out.push({ type: 'heading', level: heading[1].length, children: parse_inline(heading[2]) });
            i++;
            continue;
        }
        if (HR.test(line)) {
            out.push({ type: 'hr' });
            i++;
            continue;
        }
        if (QUOTE.test(line)) {
            const body = [];
            while (i < lines.length && QUOTE.test(lines[i])) {
                body.push(/** @type {RegExpMatchArray} */ (lines[i].match(QUOTE))[1]);
                i++;
            }
            out.push({ type: 'quote', children: blocks(body) });
            continue;
        }
        const item = line.match(ITEM);
        if (item) {
            const [list, next] = read_list(lines, i);
            out.push(list);
            i = next;
            continue;
        }
        const table = read_table(lines, i);
        if (table) {
            out.push(table[0]);
            i = table[1];
            continue;
        }
        // A paragraph: up to a blank line or the start of another block
        const body = [line.trim()];
        i++;
        while (i < lines.length && lines[i].trim() && !starts_block(lines, i)) {
            body.push(lines[i].trim());
            i++;
        }
        out.push({ type: 'paragraph', children: parse_inline(body.join('\n')) });
    }
    return out;
}

/** Whether line `i` starts a block other than a paragraph (a table's start takes two lines). */
function starts_block(lines, i) {
    const line = lines[i];
    return (
        FENCE.test(line) ||
        HEADING.test(line) ||
        HR.test(line) ||
        QUOTE.test(line) ||
        ITEM.test(line) ||
        table_align(lines, i) !== null
    );
}

/**
 * A table row's cells as raw text: split on unescaped pipes (`\|` becomes `|`; other escapes
 * are left for parse_inline), without the optional leading and trailing pipe. `pipes` is how
 * many unescaped pipes the row has.
 * @param {string} line
 * @returns {{ cells: string[], pipes: number }}
 */
function split_row(line) {
    const s = line.trim();
    const cells = [];
    let cell = '';
    let pipes = 0;
    let trailing = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        trailing = false;
        if (c === '\\' && i + 1 < s.length) {
            cell += s[i + 1] === '|' ? '|' : c + s[i + 1];
            i++;
        } else if (c === '|') {
            pipes++;
            trailing = true;
            cells.push(cell);
            cell = '';
        } else cell += c;
    }
    if (!trailing) cells.push(cell);
    if (s.startsWith('|') && cells.length > 1) cells.shift();
    return { cells: cells.map(c => c.trim()), pipes };
}

const DELIMITER_CELL = /^:?-+:?$/;

/**
 * If line `i` is a table's header row (with a pipe) and the next line a delimiter row with as
 * many cells, each column's alignment; else null.
 * @returns {Align[] | null}
 */
function table_align(lines, i) {
    if (lines[i + 1] === undefined) return null;
    const header = split_row(lines[i]);
    const delimiter = split_row(lines[i + 1]);
    if (!header.pipes || !delimiter.pipes) return null;
    if (delimiter.cells.length !== header.cells.length) return null;
    if (!delimiter.cells.every(c => DELIMITER_CELL.test(c))) return null;
    return delimiter.cells.map(c => {
        const left = c.startsWith(':');
        const right = c.endsWith(':');
        return left && right ? 'center' : right ? 'right' : left ? 'left' : null;
    });
}

/**
 * A table starting at line `i`, or null when it isn't one. Its rows run to a blank line or the
 * start of another block (so a table cut off while streaming shows the rows that came), each
 * padded or cut to the header's width. Returns the table and the line after it.
 * @returns {[Block, number] | null}
 */
function read_table(lines, i) {
    const align = table_align(lines, i);
    if (!align) return null;
    const width = align.length;
    /** @param {string} line @returns {Inline[][]} */
    const row = line => {
        const cells = split_row(line).cells.slice(0, width);
        while (cells.length < width) cells.push('');
        return cells.map(c => parse_inline(c));
    };
    const head = row(lines[i]);
    i += 2;
    const rows = [];
    while (i < lines.length && lines[i].trim() && !starts_block(lines, i)) {
        rows.push(row(lines[i]));
        i++;
    }
    return [{ type: 'table', align, head, rows }, i];
}

/**
 * A list starting at line `i`: its items, each the lines indented under it read as blocks
 * (so a deeper item starts a nested list). Returns the list and the line after it.
 * @returns {[Block, number]}
 */
function read_list(lines, i) {
    const first = /** @type {RegExpMatchArray} */ (lines[i].match(ITEM));
    const indent = first[1].length;
    const ordered = /\d/.test(first[2]);
    /** @type {Block[][]} */
    const items = [];
    let body = /** @type {string[] | null} */ (null);
    const close = () => {
        if (body) items.push(blocks(body));
    };
    while (i < lines.length) {
        const line = lines[i];
        const m = line.match(ITEM);
        if (m && m[1].length === indent && /\d/.test(m[2]) === ordered) {
            close();
            body = [m[3]];
            i++;
            continue;
        }
        if (!line.trim()) {
            // A blank line ends the list unless the next line is still part of it
            const next = lines[i + 1];
            if (next === undefined || (lead(next) <= indent && next.match(ITEM)?.[1].length !== indent)) break;
            body?.push('');
            i++;
            continue;
        }
        if (lead(line) > indent) {
            // A nested item or a continuation, relative to this item
            body?.push(line.slice(Math.min(lead(line), indent + 2)));
            i++;
            continue;
        }
        if (m || starts_block(lines, i)) break;
        // A lazy continuation of the item's text
        body?.push(line.trim());
        i++;
    }
    close();
    const start = ordered ? parseInt(first[2], 10) : 1;
    return [{ type: 'list', ordered, start, items }, i];
}

const lead = line => line.length - line.trimStart().length;

/**
 * One line's (or paragraph's) inline Markdown → inlines. A newline is a line break, as in a
 * chat. Unmatched markers stay as text.
 * @param {string} text
 * @returns {Inline[]}
 */
export function parse_inline(text) {
    /** @type {Inline[]} */
    const out = [];
    let plain = '';
    const flush = () => {
        if (plain) out.push({ type: 'text', text: plain });
        plain = '';
    };
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === '\\' && i + 1 < text.length && /[\\`*_~[\]()#>!-]/.test(text[i + 1])) {
            plain += text[i + 1];
            i += 2;
            continue;
        }
        if (c === '\n') {
            flush();
            out.push({ type: 'br' });
            i++;
            continue;
        }
        if (c === '`') {
            const ticks = text.slice(i).match(/^`+/)[0];
            const end = text.indexOf(ticks, i + ticks.length);
            if (end > 0) {
                flush();
                out.push({ type: 'code', text: text.slice(i + ticks.length, end).replace(/^ (.+) $/, '$1') });
                i = end + ticks.length;
                continue;
            }
        }
        if (c === '[') {
            const link = text.slice(i).match(/^\[([^\]]+)\]\(([^)\s]+)\)/);
            if (link) {
                flush();
                const href = safe_href(link[2]);
                const children = parse_inline(link[1]);
                if (href) out.push({ type: 'link', href, children });
                else out.push(...children);
                i += link[0].length;
                continue;
            }
        }
        if (c === 'h' && /^https?:\/\//.test(text.slice(i)) && !/[\w/]$/.test(plain)) {
            const url = text.slice(i).match(/^https?:\/\/[^\s<>()]+/)[0].replace(/[.,;:!?'"]+$/, '');
            flush();
            out.push({ type: 'link', href: url, children: [{ type: 'text', text: url }] });
            i += url.length;
            continue;
        }
        const pair = text.slice(i, i + 2);
        if (pair === '**' || pair === '__' || pair === '~~') {
            const end = text.indexOf(pair, i + 2);
            if (end > i + 2) {
                flush();
                out.push({ type: pair === '~~' ? 'del' : 'strong', children: parse_inline(text.slice(i + 2, end)) });
                i = end + 2;
                continue;
            }
        }
        if (c === '*' || c === '_') {
            // An underscore inside a word (snake_case) isn't emphasis
            const inside = c === '_' && /\w$/.test(plain);
            const end = text.indexOf(c, i + 1);
            if (!inside && end > i + 1 && text[i + 1] !== ' ' && text[end - 1] !== ' ' && !(c === '_' && /\w/.test(text[end + 1] || ''))) {
                flush();
                out.push({ type: 'em', children: parse_inline(text.slice(i + 1, end)) });
                i = end + 1;
                continue;
            }
        }
        plain += c;
        i++;
    }
    flush();
    return out;
}
