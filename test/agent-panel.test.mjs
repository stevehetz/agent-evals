import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_H, DEFAULT_W, MARGIN, MIN_H, MIN_W, clamp_box, default_box, parse_box } from '../lib/agent-panel.mjs';

test('default_box docks in the bottom-right corner', () => {
    assert.deepEqual(default_box(1440, 900), {
        x: 1440 - DEFAULT_W - MARGIN,
        y: 900 - DEFAULT_H - MARGIN,
        w: DEFAULT_W,
        h: DEFAULT_H
    });
});

test('clamp_box keeps the panel on screen and at a usable size', () => {
    // Dragged off the right and bottom edges: pulled back in
    assert.deepEqual(clamp_box({ x: 5000, y: 5000, w: 400, h: 500 }, 1200, 800), {
        x: 1200 - 400 - MARGIN,
        y: 800 - 500 - MARGIN,
        w: 400,
        h: 500
    });
    // Dragged off the top-left: pulled back in
    assert.deepEqual(clamp_box({ x: -300, y: -50, w: 400, h: 500 }, 1200, 800), { x: MARGIN, y: MARGIN, w: 400, h: 500 });
    // Too small: grown to the minimum; too big: shrunk to the viewport
    assert.deepEqual(clamp_box({ x: 100, y: 100, w: 10, h: 10 }, 1200, 800), { x: 100, y: 100, w: MIN_W, h: MIN_H });
    const big = clamp_box({ x: 0, y: 0, w: 9999, h: 9999 }, 1200, 800);
    assert.deepEqual(big, { x: MARGIN, y: MARGIN, w: 1200 - 2 * MARGIN, h: 800 - 2 * MARGIN });
    // A phone: the panel fits the screen even below the minimum size
    const phone = clamp_box(default_box(360, 640), 360, 640);
    assert.equal(phone.w, 360 - 2 * MARGIN);
    assert.ok(phone.x >= 0 && phone.x + phone.w <= 360);
    assert.ok(phone.y >= 0 && phone.y + phone.h <= 640);
});

test('parse_box reads back only a well-formed stored box', () => {
    assert.deepEqual(parse_box('{"x":1,"y":2,"w":3,"h":4}'), { x: 1, y: 2, w: 3, h: 4 });
    assert.equal(parse_box(null), null);
    assert.equal(parse_box('not json'), null);
    assert.equal(parse_box('{"x":1,"y":2,"w":3}'), null);
    assert.equal(parse_box('{"x":"1","y":2,"w":3,"h":4}'), null);
    assert.equal(parse_box('{"x":1,"y":2,"w":3,"h":null}'), null);
});
