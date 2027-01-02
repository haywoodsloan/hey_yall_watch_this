// Who gets the cleanup of friends' voices (voice-cleanup.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {MOST, VoiceCleanup, plan} from '../../../web/js/voice-cleanup.js';

const USUAL = {gate: false, denoise: true};
const voice = (id, more = {}) => ({id, muted: false, level: 1, own: null, ...more});
const cancelled = (got) => [...got].filter(([, each]) => each.denoise).map(([id]) => id);
const limited = (got) => [...got].filter(([, each]) => each.limited).map(([id]) => id);

test('the first four in join order are noise cancelled, and the rest are told why', () => {
	const got = plan([6, 2, 5, 1, 4, 3].map((id) => voice(id)), USUAL);
	assert.equal(MOST, 4);
	assert.deepEqual(cancelled(got).sort(), [1, 2, 3, 4]);
	assert.deepEqual(limited(got).sort(), [5, 6]);
});

test('voices with settings of their own come first', () => {
	const own = {gate: true, denoise: true};
	const got = plan([voice(1), voice(2), voice(3), voice(4), voice(9, {own})], USUAL);
	assert.deepEqual(cancelled(got).sort(), [1, 2, 3, 9]);
	assert.deepEqual(got.get(9), {gate: true, denoise: true, limited: false});
	assert.deepEqual(limited(got), [4]);
});

test('a muted voice, one at 0%, and one that does not ask take no place', () => {
	const got = plan([voice(1, {muted: true}), voice(2, {level: 0}),
		voice(3, {own: {gate: false, denoise: false}}), voice(4), voice(5), voice(6), voice(7)],
	USUAL);
	assert.deepEqual(cancelled(got).sort(), [4, 5, 6, 7]);
	assert.deepEqual(limited(got), []);
});

test('a freed place goes to the next, and own settings beat the usual switches', () => {
	const all = [1, 2, 3, 4, 5].map((id) => voice(id));
	assert.deepEqual(limited(plan(all, USUAL)), [5]);
	assert.deepEqual(cancelled(plan(all.slice(1), USUAL)).sort(), [2, 3, 4, 5]);
	const off = plan([voice(1, {own: {gate: true, denoise: false}})], USUAL);
	assert.deepEqual(off.get(1), {gate: true, denoise: false, limited: false});
	const none = plan([voice(1)], {gate: true, denoise: false});
	assert.deepEqual(none.get(1), {gate: true, denoise: false, limited: false});
});

test('a choice made before the card wins over what was remembered', () => {
	const cleanup = new VoiceCleanup();
	const stored = {gate: true, denoise: false}, chosen = {gate: false, denoise: true};
	assert.equal(cleanup.known(1, stored), undefined);
	assert.deepEqual(cleanup.own(1), stored);
	cleanup.choose(2, chosen);
	assert.deepEqual(cleanup.known(2, stored), chosen);
	cleanup.choose(3, null);
	assert.equal(cleanup.known(3, stored), null, 'gone back to the usual');
	cleanup.keep([1, 3]);
	assert.equal(cleanup.own(2), null);
	cleanup.drop(1);
	assert.equal(cleanup.own(1), null);
	cleanup.clear();
	assert.equal(cleanup.held.size, 0);
});
