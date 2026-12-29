// The terms of the cough evaluation (tools/cough/evaluate.mjs), on made stretches.

import assert from 'node:assert/strict';
import {test} from 'node:test';

const {caught, falseMutes, leaks} = await import('../../../tools/cough/evaluate.mjs');

// Stretches given as runs: [count, value].
const runs = (...pairs) => pairs.flatMap(([count, value]) => Array(count).fill(value));

test('a clip is caught with more than half of its active stretches muted', () => {
	const on = runs([10, false], [10, true], [10, false], [10, true]);
	assert.equal(caught(on, runs([10, 0], [10, 1], [20, 0])), false, 'half is not more than half');
	assert.equal(caught(on, runs([10, 0], [10, 1], [10, 0], [1, 1], [9, 0])), true);
});

test('false mutes less than 0.5 s apart count as one', () => {
	assert.equal(falseMutes(runs([10, 0], [5, 1], [49, 0], [5, 1])), 1);
	assert.equal(falseMutes(runs([10, 0], [5, 1], [50, 0], [5, 1])), 2);
	assert.equal(falseMutes(runs([100, 0])), 0);
});

test('a burst is what follows 0.2 s of nothing, and leaks until it is first muted', () => {
	const on = runs([5, false], [30, true], [10, false], [10, true], [25, false], [20, true]);
	const muted = runs([15, 0], [30, 1], [55, 0]);
	// The first burst is muted 0.1 s in, and the second never: all of its 0.2 s leaks.
	assert.deepEqual(leaks(on, muted), [0.1, 0.2]);
});
