import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse_inline, parse_markdown, safe_href } from '../lib/markdown.mjs';

const text = t => ({ type: 'text', text: t });

test('parse_markdown: paragraphs, headings, rules and line breaks', () => {
    assert.deepEqual(parse_markdown('# Plan\n\nFirst line\nsecond line\n\n---\nDone.'), [
        { type: 'heading', level: 1, children: [text('Plan')] },
        { type: 'paragraph', children: [text('First line'), { type: 'br' }, text('second line')] },
        { type: 'hr' },
        { type: 'paragraph', children: [text('Done.')] }
    ]);
    assert.deepEqual(parse_markdown(''), []);
});

test('parse_markdown: a closing run of # counts only after a space', () => {
    assert.deepEqual(parse_markdown('## Using C#'), [{ type: 'heading', level: 2, children: [text('Using C#')] }]);
    assert.deepEqual(parse_markdown('# F#'), [{ type: 'heading', level: 1, children: [text('F#')] }]);
    assert.deepEqual(parse_markdown('## Plan ##'), [{ type: 'heading', level: 2, children: [text('Plan')] }]);
});

test('parse_markdown: bullet and numbered lists, nested by indent', () => {
    const [list] = parse_markdown('- one\n- two\n  - two a\n- three');
    assert.equal(list.type, 'list');
    assert.equal(list.ordered, false);
    assert.equal(list.items.length, 3);
    assert.deepEqual(list.items[0], [{ type: 'paragraph', children: [text('one')] }]);
    assert.equal(list.items[1][1].type, 'list');
    assert.deepEqual(list.items[1][1].items, [[{ type: 'paragraph', children: [text('two a')] }]]);

    const [ol] = parse_markdown('3. c\n4. d');
    assert.equal(ol.ordered, true);
    assert.equal(ol.start, 3);
    assert.equal(ol.items.length, 2);

    // A blank line between items keeps one list; text after one ends it
    const blocks = parse_markdown('- a\n\n- b\n\nAfter');
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0].items.length, 2);
    assert.equal(blocks[1].type, 'paragraph');
});

test('parse_markdown: fenced code keeps its text as is, even unclosed while streaming', () => {
    assert.deepEqual(parse_markdown('```js\nconst a = `<b>`;\n  **not bold**\n```\nAfter'), [
        { type: 'code', lang: 'js', text: 'const a = `<b>`;\n  **not bold**' },
        { type: 'paragraph', children: [text('After')] }
    ]);
    assert.deepEqual(parse_markdown('```\nhalf'), [{ type: 'code', lang: '', text: 'half' }]);
});

test('parse_markdown: quotes', () => {
    assert.deepEqual(parse_markdown('> quoted\n> more'), [
        { type: 'quote', children: [{ type: 'paragraph', children: [text('quoted'), { type: 'br' }, text('more')] }] }
    ]);
});

test('parse_inline: code, bold, italic, strikethrough and links', () => {
    assert.deepEqual(parse_inline('Use `npm test` **now**, *please* ~~not~~'), [
        text('Use '),
        { type: 'code', text: 'npm test' },
        text(' '),
        { type: 'strong', children: [text('now')] },
        text(', '),
        { type: 'em', children: [text('please')] },
        text(' '),
        { type: 'del', children: [text('not')] }
    ]);
    assert.deepEqual(parse_inline('See [the issue](https://github.com/a/b/issues/1).'), [
        text('See '),
        { type: 'link', href: 'https://github.com/a/b/issues/1', children: [text('the issue')] },
        text('.')
    ]);
    // A bare address is a link, without the sentence's full stop
    assert.deepEqual(parse_inline('At https://x.dev/a.'), [
        text('At '),
        { type: 'link', href: 'https://x.dev/a', children: [text('https://x.dev/a')] },
        text('.')
    ]);
    // snake_case and unmatched markers stay text
    assert.deepEqual(parse_inline('board_items and 2 * 3'), [text('board_items and 2 * 3')]);
    assert.deepEqual(parse_inline('\\*literal\\*'), [text('*literal*')]);
});

test('no raw HTML: tags stay text, and only http(s) and mailto links are kept', () => {
    const blocks = parse_markdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
    assert.deepEqual(blocks, [
        { type: 'paragraph', children: [text('<script>alert(1)</script>')] },
        { type: 'paragraph', children: [text('<img src=x onerror=alert(1)>')] }
    ]);
    // Nothing in the result is markup: every leaf is a string to render as text
    const leaves = [];
    const walk = n => {
        if (Array.isArray(n)) return n.forEach(walk);
        if (n && typeof n === 'object') {
            if (typeof n.text === 'string') leaves.push(n.text);
            Object.values(n).forEach(walk);
        }
    };
    walk(blocks);
    assert.ok(leaves.every(l => typeof l === 'string'));

    assert.ok(!JSON.stringify(parse_inline('[click](javascript:alert(1))')).includes('"link"'));
    const bad = parse_inline('[click](javascript:alert)');
    assert.deepEqual(bad, [text('click')]);
    assert.ok(!JSON.stringify(parse_inline('[x](data:text/html,hi)')).includes('"link"'));
    assert.equal(safe_href('https://a.dev/x'), 'https://a.dev/x');
    assert.equal(safe_href('mailto:me@a.dev'), 'mailto:me@a.dev');
    assert.equal(safe_href('javascript:alert(1)'), null);
    assert.equal(safe_href('JAVASCRIPT:alert(1)'), null);
    assert.equal(safe_href('/relative'), null);
    assert.equal(safe_href(''), null);
});

const cell = t => (t ? [text(t)] : []);

test('parse_markdown: a GFM table, with its header, rows and alignment (#98)', () => {
    assert.deepEqual(parse_markdown('| Repo | Open | Status |\n| :--- | --: | :-: |\n| invokedb | 3 | ok |\n| console | 12 | busy |'), [
        {
            type: 'table',
            align: ['left', 'right', 'center'],
            head: [cell('Repo'), cell('Open'), cell('Status')],
            rows: [
                [cell('invokedb'), cell('3'), cell('ok')],
                [cell('console'), cell('12'), cell('busy')]
            ]
        }
    ]);
    // No colon is no alignment
    assert.deepEqual(parse_markdown('| a | b |\n|---|---|')[0].align, [null, null]);
});

test('parse_markdown: a table without outer pipes, after a paragraph, then more text', () => {
    assert.deepEqual(parse_markdown('Issues:\na | b\n--- | ---\n1 | 2\n\nDone.'), [
        { type: 'paragraph', children: [text('Issues:')] },
        { type: 'table', align: [null, null], head: [cell('a'), cell('b')], rows: [[cell('1'), cell('2')]] },
        { type: 'paragraph', children: [text('Done.')] }
    ]);
});

test('parse_markdown: an escaped pipe in a cell, and inline Markdown in cells', () => {
    const [table] = parse_markdown('| Expr | Note |\n| --- | --- |\n| `a \\| b` | **bold** and [link](https://a.dev) |');
    assert.deepEqual(table.rows, [
        [
            [{ type: 'code', text: 'a | b' }],
            [{ type: 'strong', children: [text('bold')] }, text(' and '), { type: 'link', href: 'https://a.dev', children: [text('link')] }]
        ]
    ]);
});

test('parse_markdown: table rows are padded or cut to the header width', () => {
    const [table] = parse_markdown('| a | b | c |\n| - | - | - |\n| 1 |\n| 1 | 2 | 3 | 4 |');
    assert.deepEqual(table.rows, [
        [cell('1'), [], []],
        [cell('1'), cell('2'), cell('3')]
    ]);
});

test('parse_markdown: a header row without a valid delimiter row stays a paragraph', () => {
    assert.deepEqual(parse_markdown('| a | b |\n| 1 | 2 |'), [
        { type: 'paragraph', children: [text('| a | b |'), { type: 'br' }, text('| 1 | 2 |')] }
    ]);
    // A delimiter row with another number of cells isn't one
    assert.equal(parse_markdown('| a | b |\n| --- |')[0].type, 'paragraph');
    assert.equal(parse_markdown('| a |')[0].type, 'paragraph');
});

test('parse_markdown: a table cut off mid-stream shows the rows that came', () => {
    assert.deepEqual(parse_markdown('| a | b |\n| --- | --- |'), [
        { type: 'table', align: [null, null], head: [cell('a'), cell('b')], rows: [] }
    ]);
    assert.deepEqual(parse_markdown('| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3'), [
        {
            type: 'table',
            align: [null, null],
            head: [cell('a'), cell('b')],
            rows: [
                [cell('1'), cell('2')],
                [cell('3'), []]
            ]
        }
    ]);
});

test('parse_markdown: a <script> in a table cell stays text', () => {
    const [table] = parse_markdown('| x |\n| --- |\n| <script>alert(1)</script> |');
    assert.deepEqual(table.rows, [[cell('<script>alert(1)</script>')]]);
});
