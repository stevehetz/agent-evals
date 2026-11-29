import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inline, parse_markdown, safe_href } from '../lib/markdown.mjs';

const text = v => ({ t: 'text', v });

test('paragraphs, headings and rules', () => {
    assert.deepEqual(parse_markdown('## Plan\n\nOne line\nand the next\n\n---'), [
        { t: 'h', level: 2, c: [text('Plan')] },
        { t: 'p', c: [text('One line'), { t: 'br' }, text('and the next')] },
        { t: 'hr' }
    ]);
    assert.deepEqual(parse_markdown(''), []);
});

test('fenced code keeps its text as is, and an unclosed fence (still streaming) runs to the end', () => {
    assert.deepEqual(parse_markdown('```ts\nconst a = <b>1</b>;\n**not bold**\n```\nafter'), [
        { t: 'pre', lang: 'ts', v: 'const a = <b>1</b>;\n**not bold**' },
        { t: 'p', c: [text('after')] }
    ]);
    assert.deepEqual(parse_markdown('```\npartial'), [{ t: 'pre', lang: '', v: 'partial' }]);
});

test('lists: bullets, numbers, nesting and items over several lines', () => {
    assert.deepEqual(parse_markdown('- one\n- two\n  - two a\n- three\n  goes on'), [
        {
            t: 'list',
            ordered: false,
            start: 1,
            items: [
                [{ t: 'p', c: [text('one')] }],
                [
                    { t: 'p', c: [text('two')] },
                    { t: 'list', ordered: false, start: 1, items: [[{ t: 'p', c: [text('two a')] }]] }
                ],
                [{ t: 'p', c: [text('three'), { t: 'br' }, text('goes on')] }]
            ]
        }
    ]);
    const [ol] = parse_markdown('3. c\n4. d\n\n5. e');
    assert.equal(ol.t, 'list');
    assert.equal(ol.ordered, true);
    assert.equal(ol.start, 3);
    assert.equal(ol.items.length, 3);
    // A paragraph after a blank line ends the list
    assert.deepEqual(
        parse_markdown('- a\n\nThen this').map(b => b.t),
        ['list', 'p']
    );
});

test('quotes and tables', () => {
    assert.deepEqual(parse_markdown('> quoted\n> more'), [
        { t: 'quote', c: [{ t: 'p', c: [text('quoted'), { t: 'br' }, text('more')] }] }
    ]);
    assert.deepEqual(parse_markdown('| A | B |\n|---|:-:|\n| `x` | y \\| z |'), [
        {
            t: 'table',
            head: [[text('A')], [text('B')]],
            rows: [[[{ t: 'code', v: 'x' }], [text('y | z')]]]
        }
    ]);
});

test('inline: code, bold, italics, strikethrough and escapes', () => {
    assert.deepEqual(inline('Run `npm test` **now**, *please* ~~not~~'), [
        text('Run '),
        { t: 'code', v: 'npm test' },
        text(' '),
        { t: 'strong', c: [text('now')] },
        text(', '),
        { t: 'em', c: [text('please')] },
        text(' '),
        { t: 'del', c: [text('not')] }
    ]);
    // snake_case and a lone star stay as they are
    assert.deepEqual(inline('board_items and 2 * 3'), [text('board_items and 2 * 3')]);
    assert.deepEqual(inline('\\*not em\\*'), [text('*not em*')]);
    assert.deepEqual(inline('`**raw**`'), [{ t: 'code', v: '**raw**' }]);
});

test('links: only http(s) and mailto are kept; bare URLs become links', () => {
    assert.deepEqual(inline('[the PR](https://github.com/a/b/pull/1)'), [
        { t: 'link', href: 'https://github.com/a/b/pull/1', c: [text('the PR')] }
    ]);
    // A javascript: link is just its text
    assert.deepEqual(inline('[click](javascript:alert(1))'), [text('click'), text(')')]);
    assert.deepEqual(inline('see https://example.com/x.'), [
        text('see '),
        { t: 'link', href: 'https://example.com/x', c: [text('https://example.com/x')] },
        text('.')
    ]);
    assert.deepEqual(inline('(https://example.com/a_(b))'), [
        text('('),
        { t: 'link', href: 'https://example.com/a_(b)', c: [text('https://example.com/a_(b)')] },
        text(')')
    ]);
    assert.equal(safe_href('mailto:a@b.c'), 'mailto:a@b.c');
    assert.equal(safe_href('javascript:alert(1)'), null);
    assert.equal(safe_href('data:text/html,x'), null);
    assert.equal(safe_href('/relative'), null);
});

test('raw HTML stays text', () => {
    assert.deepEqual(parse_markdown('<script>alert(1)</script> <b>hi</b>'), [
        { t: 'p', c: [text('<script>alert(1)</script> <b>hi</b>')] }
    ]);
});
