import assert from 'node:assert/strict';
import {test} from 'node:test';

import {FALL_MS, LOUD_DB, QUIET_DB, fillFor, settle} from '../../../web/js/ui/level.js';

// The RMS, 0 to 1 of full scale, of a sound `db` decibels below full scale.
const rms = (db) => 10 ** (db / 20);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9,
	`${actual} is not ${expected}`);

test('silence, and anything that is not a loudness, draws an empty icon', () => {
	for (const nothing of [0, -1, NaN, undefined, null]) assert.equal(fillFor(nothing), 0);
});

test('the icon is empty at the quiet floor and below it, and full at loud and above it', () => {
	assert.equal(fillFor(rms(QUIET_DB)), 0);
	assert.equal(fillFor(rms(QUIET_DB - 20)), 0);
	near(fillFor(rms(LOUD_DB)), 1);
	assert.equal(fillFor(rms(LOUD_DB + 6)), 1);
	assert.equal(fillFor(1), 1);
});

test('between them the fill rises evenly with the decibels', () => {
	near(fillFor(rms((QUIET_DB + LOUD_DB) / 2)), 0.5);
	near(fillFor(rms(QUIET_DB + (LOUD_DB - QUIET_DB) / 4)), 0.25);
	let last = 0;
	for (let db = QUIET_DB; db <= LOUD_DB; db += 2) {
		const fill = fillFor(rms(db));
		assert.ok(fill >= last, `louder at ${db} dB is never emptier`);
		last = fill;
	}
});

test('someone talking at a usual level fills most of the icon, not all of it', () => {
	const talking = fillFor(rms(-20));
	assert.ok(talking > 0.6 && talking < 0.9, String(talking));
});

test('a louder sound shows at once', () => {
	assert.equal(settle(0, 0.8, 16), 0.8);
	assert.equal(settle(0.3, 0.9, 0), 0.9);
});

test('a quieter sound empties the icon gradually, a full one over FALL_MS', () => {
	near(settle(1, 0, FALL_MS / 2), 0.5);
	near(settle(1, 0, FALL_MS / 4), 0.75);
	assert.equal(settle(1, 0, FALL_MS), 0);
	assert.equal(settle(1, 0, FALL_MS * 10), 0);
});

test('the fill never falls below what the sound asks for, nor rises as it falls', () => {
	assert.equal(settle(1, 0.7, FALL_MS), 0.7);
	// A clock that stepped back leaves the fill where it was.
	assert.equal(settle(0.5, 0.2, -40), 0.5);
});
