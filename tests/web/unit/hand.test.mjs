// The raised hand's rules (hand.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {HandToasts, nextRaise, orderQueue, readHand, readLower} from '../../../web/js/hand.js';

test('a hand and a lower are whole numbers in range, or nothing', () => {
	assert.deepEqual(readHand({n: 1, ms: 0}), {n: 1, ms: 0});
	assert.deepEqual(readHand({n: 2147483647, ms: 2147483647, more: 1}),
		{n: 2147483647, ms: 2147483647});
	for (const bad of [null, undefined, 1, 'x', {}, {n: 1}, {n: 0, ms: 1}, {n: 1, ms: -1},
		{n: 1.5, ms: 1}, {n: 1, ms: 2147483648}, {n: 2147483648, ms: 1}, {n: '1', ms: 1}]) {
		assert.equal(readHand(bad), null, JSON.stringify(bad));
	}
	assert.equal(readLower(3), 3);
	for (const bad of [0, -1, 1.5, 2147483648, '3', null, undefined]) {
		assert.equal(readLower(bad), null);
	}
});

test('a raise\'s number counts up and wraps', () => {
	assert.equal(nextRaise(0), 1);
	assert.equal(nextRaise(99999998), 99999999);
	assert.equal(nextRaise(99999999), 1);
});

test('the longest wait is first, and ties go to the lower member id', () => {
	assert.deepEqual(orderQueue([{id: 3, at: 5}, {id: 2, at: 9}, {id: 1, at: 9}, {id: 4, at: 1}])
		.map(({id}) => id), [4, 3, 1, 2]);
});

test('the owner hears of a hand once in 10 seconds a person, and never of an old one', () => {
	const toasts = new HandToasts();
	toasts.begin(1000);
	assert.equal(toasts.due(2, 900, 1100), false, 'up before this page was there');
	assert.equal(toasts.due(2, 1000, 1100), false);
	assert.equal(toasts.due(2, 1500, 1500), true);
	assert.equal(toasts.due(2, 3000, 3000), false, 'again too soon');
	assert.equal(toasts.due(3, 3000, 3000), true, 'another person');
	assert.equal(toasts.due(2, 11500, 11500), true);
	// Becoming the owner: what is up already says nothing.
	toasts.begin(20000);
	assert.equal(toasts.due(3, 19000, 20500), false);
	assert.equal(toasts.due(3, 20500, 20500), true);
});
