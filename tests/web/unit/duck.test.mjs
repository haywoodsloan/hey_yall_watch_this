// When a friend's talking turns screen sound down (duck.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {Duck} from '../../../web/js/duck.js';
import {SOUND_DB} from '../../../web/js/muted-talk.js';

const LOUD = 10 ** (SOUND_DB / 20), QUIET = LOUD * 0.99;
const ana = (loudness) => [{id: 1, loudness}];

// Hears `levels`, one every `gap` ms from `from`; the answer at each.
const hear = (duck, levels, {from = 0, gap = 50} = {}) =>
	levels.map((level, at) => duck.hear(ana(level), from + at * gap));

test('three loud ticks in 0.3 s are talking, two are not, and quiet ones never', () => {
	assert.deepEqual(hear(new Duck(), [LOUD, LOUD, LOUD]), [false, false, true]);
	assert.deepEqual(hear(new Duck(), [LOUD, LOUD, 0, 0]), [false, false, false, false]);
	assert.deepEqual(hear(new Duck(), [QUIET, QUIET, QUIET, QUIET]), [false, false, false, false]);
});

test('ticks bunched by a queue count once each 40 ms, so a click is not talking', () => {
	assert.deepEqual(hear(new Duck(), [1, 1, 1, 1, 1], {gap: 5}),
		[false, false, false, false, false]);
	assert.deepEqual(hear(new Duck(), [1, 1, 1], {gap: 39}), [false, false, false]);
	assert.deepEqual(hear(new Duck(), [1, 1, 1], {gap: 40}), [false, false, true]);
});

test('the three must come within 300 ms', () => {
	assert.deepEqual(hear(new Duck(), [1, 1, 1], {gap: 149}), [false, false, true]);
	assert.deepEqual(hear(new Duck(), [1, 1, 1], {gap: 150}), [false, false, false]);
});

test('screens stay down until 1 s with no talking, through gaps of 0.5 s', () => {
	const duck = new Duck();
	assert.equal(hear(duck, [1, 1, 1]).at(-1), true);
	assert.equal(duck.hear(ana(0), 1099), true);
	assert.equal(duck.hear(ana(0), 1100), false);
	const words = new Duck();
	hear(words, [1, 1, 1]);
	for (let at = 150; at < 600; at += 50) assert.equal(words.hear(ana(0), at), true);
	assert.equal(hear(words, [1, 1, 1], {from: 600}).at(-1), true);
	assert.equal(words.hear(ana(0), 1699), true);
});

test('loud ticks of two friends are not added together, and one gone is forgotten', () => {
	const duck = new Duck();
	assert.equal(duck.hear([{id: 1, loudness: 1}, {id: 2, loudness: 0}], 0), false);
	assert.equal(duck.hear([{id: 1, loudness: 0}, {id: 2, loudness: 1}], 50), false);
	assert.equal(duck.hear([{id: 1, loudness: 1}, {id: 2, loudness: 0}], 100), false);
	duck.hear([], 150);
	assert.equal(duck.hear(ana(1), 200), false, 'what was heard before it went is gone');
	duck.reset();
	assert.equal(hear(duck, [1, 1, 1]).at(-1), true);
	duck.reset();
	assert.equal(duck.hear(ana(0), 150), false);
});
