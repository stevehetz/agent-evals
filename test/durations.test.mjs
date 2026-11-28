import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration, short_duration } from '../lib/durations.mjs';

const S = 1000;
const M = 60 * S;
const H = 60 * M;
const D = 24 * H;

test('duration: missing values give a dash', () => {
    assert.equal(duration(null), '–');
    assert.equal(duration(undefined), '–');
    assert.equal(duration(NaN), '–');
    assert.equal(duration(Infinity), '–');
});

test('duration: under a second in ms', () => {
    assert.equal(duration(0), '0 ms');
    assert.equal(duration(250.4), '250 ms');
    assert.equal(duration(999), '999 ms');
});

test('duration: seconds, rounded', () => {
    assert.equal(duration(1000), '1 s');
    assert.equal(duration(45 * S), '45 s');
    assert.equal(duration(59.4 * S), '59 s');
    assert.equal(duration(59.6 * S), '1 min 0 s');
});

test('duration: minutes and seconds', () => {
    assert.equal(duration(3 * M + 5 * S), '3 min 5 s');
    assert.equal(duration(59 * M + 59 * S), '59 min 59 s');
});

test('duration: hours and minutes', () => {
    assert.equal(duration(H), '1 h 0 min');
    assert.equal(duration(H + 5 * M), '1 h 5 min');
    assert.equal(duration(26 * H + 30 * M + 20 * S), '26 h 30 min');
});

test('short_duration: missing values give a dash', () => {
    assert.equal(short_duration(null), '–');
    assert.equal(short_duration(undefined), '–');
    assert.equal(short_duration(NaN), '–');
});

test('short_duration: under a second, seconds and minutes', () => {
    assert.equal(short_duration(0), '0s');
    assert.equal(short_duration(400), '0s');
    assert.equal(short_duration(45 * S), '45s');
    assert.equal(short_duration(60 * S), '1m');
    assert.equal(short_duration(12 * M + 20 * S), '12m');
    assert.equal(short_duration(59 * M), '59m');
});

test('short_duration: hours to a tenth under 10h, whole from 10h', () => {
    assert.equal(short_duration(H), '1h');
    assert.equal(short_duration(1.5 * H), '1.5h');
    assert.equal(short_duration(9.94 * H), '9.9h');
    assert.equal(short_duration(9.96 * H), '10h');
    assert.equal(short_duration(10 * H), '10h');
    assert.equal(short_duration(10.5 * H), '11h');
});

test('short_duration: days from 24h', () => {
    assert.equal(short_duration(23.4 * H), '23h');
    assert.equal(short_duration(23.6 * H), '24h');
    assert.equal(short_duration(24 * H), '1d');
    assert.equal(short_duration(1.5 * D), '1.5d');
});

test('short_duration: days to a tenth under 10d, whole from 10d', () => {
    assert.equal(short_duration(9.94 * D), '9.9d');
    assert.equal(short_duration(9.96 * D), '10d');
    assert.equal(short_duration(10 * D), '10d');
    assert.equal(short_duration(10.5 * D), '11d');
    assert.equal(short_duration(45 * D), '45d');
});
