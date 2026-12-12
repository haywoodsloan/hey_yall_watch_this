import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	REST_MOST_MS, REST_MS, SLOW_MS, SLOW_TIMES, rested, slowDecode,
} from '../../../web/js/engine/watch.js';

const MINUTE = 60000;
// A watch's refusal fields, as watch.js's `watcher` starts them.
const watchLink = () => ({fullRefused: false, slowAt: [], rest: REST_MS, restUntil: 0});

test('three slow pictures within ten seconds refuse the full layer', () => {
	assert.deepEqual([SLOW_TIMES, SLOW_MS, REST_MS, REST_MOST_MS],
		[3, 10000, MINUTE, 8 * MINUTE]);
	const link = watchLink();
	// Spread out, slow pictures are a passing hitch.
	for (let at = 0; at < 10; at++) assert.equal(slowDecode(link, at * 6000), false);
	assert.equal(link.fullRefused, false);
	assert.equal(slowDecode(link, 60000), false);
	assert.equal(slowDecode(link, 65000), false);
	assert.equal(slowDecode(link, 69999), true);
	assert.equal(link.fullRefused, true);
	assert.equal(link.restUntil, 69999 + MINUTE);
});

test('each rest is twice the last, up to eight minutes, and then the layer is asked again', () => {
	const link = watchLink(), rests = [];
	let now = 0;
	for (let time = 0; time < 5; time++) {
		for (let at = 0; at < SLOW_TIMES; at++) slowDecode(link, now += 100);
		assert.equal(link.fullRefused, true);
		const rest = link.restUntil - now;
		rests.push(rest / MINUTE);
		rested(link, now + rest - 1);
		assert.equal(link.fullRefused, true, 'still resting');
		now += rest;
		rested(link, now);
		assert.equal(link.fullRefused, false, 'lifted');
	}
	assert.deepEqual(rests, [1, 2, 4, 8, 8]);
});

test('a layer the browser cannot decode at all is never lifted', () => {
	// configure's refusal: refused, with no rest.
	const link = Object.assign(watchLink(), {fullRefused: true, restUntil: 0});
	rested(link, 1e12);
	assert.equal(link.fullRefused, true);
	// And slow pictures meanwhile do not give it a rest.
	for (let at = 0; at < SLOW_TIMES; at++) assert.equal(slowDecode(link, at), false);
	rested(link, 1e12);
	assert.equal(link.fullRefused, true);
});
