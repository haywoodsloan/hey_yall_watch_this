// How much later than usual a stream reaches a watch (rise.js), which the watch tells its source
// (QUEUED) so the sharer sends less before anything is lost, as WebRTC's delay-based estimate
// does; and what a source makes of that word (direct.js's `queuedBelow`, capacity.js's
// `limited`, quality.js's lost pictures).

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 100000;
performance.now = () => clock;

const {BASE_S, CLEAR_MS, QUEUED_MS, RECENT_MS, riseHeard, riseOf, riseState} =
	await import('../../../web/js/engine/rise.js');
const direct = await import('../../../web/js/engine/direct.js');
const {links} = await import('../../../web/js/engine/state.js');

afterEach(() => {
	links.clear();
	clock = 100000;
});

// Messages every 20 ms from `from` for `ms`, each `delay` (ms) late, or `delay(at)`.
const feed = (state, from, ms, delay) => {
	for (let at = from; at < from + ms; at += 20) {
		riseHeard(state, at, typeof delay === 'function' ? delay(at) : delay);
	}
	return from + ms;
};

test('nothing counts before the base has two seconds behind it', () => {
	const state = riseState();
	const at = feed(state, 0, 900, 50);
	assert.deepEqual(riseOf(state, at), {queue: 0, queued: false});
	const later = feed(state, at, RECENT_MS + 100, 400);
	assert.deepEqual(riseOf(state, later), {queue: 350, queued: true},
		'a second second makes a base');
});

test('a queue building on the way counts once everything waits, not for one late message', () => {
	const state = riseState();
	let at = feed(state, 0, 5000, 40);
	assert.deepEqual(riseOf(state, at), {queue: 0, queued: false});
	// A keyframe's own time on a narrow link: one message 300 ms late among the rest.
	riseHeard(state, at, 340);
	at = feed(state, at + 20, 400, 40);
	assert.deepEqual(riseOf(state, at), {queue: 0, queued: false});
	// Everything 200 ms later: a queue.
	at = feed(state, at, RECENT_MS + 40, 40 + 200);
	assert.deepEqual(riseOf(state, at), {queue: 200, queued: true});
});

test('the word holds down to CLEAR_MS, so a queue near the line does not flicker', () => {
	const state = riseState();
	let at = feed(state, 0, 3000, 10);
	at = feed(state, at, 600, 10 + QUEUED_MS + 10);
	assert.equal(riseOf(state, at).queued, true);
	at = feed(state, at, 600, 10 + CLEAR_MS + 10);
	assert.equal(riseOf(state, at).queued, true, 'still above CLEAR_MS');
	at = feed(state, at, 600, 10 + CLEAR_MS - 10);
	assert.equal(riseOf(state, at).queued, false);
	at = feed(state, at, 600, 10 + QUEUED_MS - 10);
	assert.equal(riseOf(state, at).queued, false, 'and needs QUEUED_MS again to come back');
});

test('a queue that stands for good becomes the base after BASE_S', () => {
	const state = riseState();
	let at = feed(state, 0, 3000, 20);
	at = feed(state, at, 2000, 500);
	assert.equal(riseOf(state, at).queued, true);
	at = feed(state, at, (BASE_S + 1) * 1000, 500);
	assert.deepEqual(riseOf(state, at), {queue: 0, queued: false});
});

test('old messages are let go as new ones come, without a look', () => {
	const state = riseState();
	feed(state, 0, 60000, 30);
	assert.ok(state.recent.length <= RECENT_MS / 20 + 1, `${state.recent.length} kept`);
	assert.ok(state.seconds.length <= BASE_S);
});

// A source's viewer whose last report said QUEUED (more's bit 64) at `at`.
const reported = (more, at = clock) => ({id: 7, tree: [[7, 0, 0, 0, more]], treeAt: at});

test('a source takes a viewer\'s word that its stream queues for FRESH_MS', () => {
	const share = {id: 1, role: 'share'};
	assert.equal(direct.queuedBelow(share, reported(direct.QUEUED), clock), true);
	assert.equal(direct.queuedBelow(share, reported(0), clock), false);
	assert.equal(direct.queuedBelow(share, reported(direct.QUEUED, clock - direct.FRESH_MS - 1),
		clock), false, 'an old report says nothing');
	assert.equal(direct.queuedBelow(share, {id: 7, tree: null}, clock), false);
});

test('a forwarder whose own stream queues takes none of its viewers\' word for its own', () => {
	const rise = riseState();
	feed(rise, clock - 4000, 3400, 30);
	feed(rise, clock - 600, 600, 400);
	const forwarder = {id: 2, role: 'watch', rise};
	assert.equal(direct.rising(forwarder), true);
	assert.equal(direct.queuedBelow(forwarder, reported(direct.QUEUED), clock), false);
	forwarder.rise = null;
	assert.equal(direct.queuedBelow(forwarder, reported(direct.QUEUED), clock), true);
});
