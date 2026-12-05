import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	SYNC_DELAY_MS, SYNC_GIVE_UP, SYNC_HOLD_MS, SYNC_MARGIN_MS, SYNC_MAX_MS, SYNC_MIN_MS, SYNC_STALE,
	SYNC_STALE_MS,
	delayNeed, delayState, steerState, syncBase, syncDelay, syncHeard, syncNeed, syncSample,
	syncState, syncSteer, syncWanted,
} from '../../../web/js/engine/sync.js';

test('an exchange measures the clock offset within half its round trip', () => {
	const sync = syncState();
	// The source's clock reads 5000 ms ahead; each way takes 20 ms.
	assert.ok(syncSample(sync, 1000, 6020, 6021, 1041, 0, 0));
	assert.equal(sync.offset, -5000);
	assert.equal(sync.error, 20);
	// A tighter exchange replaces it; a looser one does not.
	syncSample(sync, 2000, 7002, 7002, 2004, 0, 0);
	assert.equal(sync.error, 2);
	syncSample(sync, 3000, 8100, 8100, 3200, 0, 0);
	assert.ok(sync.error < 3);
	assert.ok(!syncSample(sync, 10, 0, 50, 20, 0, 0), 'an answer that took longer than the trip');
	assert.equal(syncBase(sync, 1000000, 2), 1000000 + 2000 + sync.offset);
	assert.equal(syncBase(syncState(), 1000000, 2), null);
});

test('exchanges run fast until enough are held, then slowly', () => {
	const sync = syncState();
	assert.ok(syncWanted(sync, 0));
	sync.sent = 0;
	assert.ok(!syncWanted(sync, 100));
	assert.ok(syncWanted(sync, 250));
	for (let i = 0; i < 8; i++) syncSample(sync, i * 300, i * 300 + 1, i * 300 + 1, i * 300 + 2, 0, 0);
	sync.sent = 3000;
	assert.ok(!syncWanted(sync, 3300));
	assert.ok(syncWanted(sync, 5000));
});

test('the shared delay rises at once to the slowest viewer and falls only after a hold', () => {
	const state = delayState();
	assert.equal(syncDelay(state, 0), SYNC_DELAY_MS);
	delayNeed(state, 1, 430, 0);
	assert.equal(syncDelay(state, 0), 430 + SYNC_MARGIN_MS);
	delayNeed(state, 2, 900, 0);
	assert.equal(syncDelay(state, 0), SYNC_MAX_MS);
	// Both now need little: nothing changes until that has held.
	delayNeed(state, 1, 100, 1000);
	delayNeed(state, 2, 120, 1000);
	assert.equal(syncDelay(state, 1000), SYNC_MAX_MS);
	delayNeed(state, 1, 100, 1000 + SYNC_HOLD_MS - 100);
	delayNeed(state, 2, 120, 1000 + SYNC_HOLD_MS - 100);
	assert.equal(syncDelay(state, 1000 + SYNC_HOLD_MS - 100), SYNC_MAX_MS);
	delayNeed(state, 1, 100, 1000 + SYNC_HOLD_MS);
	delayNeed(state, 2, 120, 1000 + SYNC_HOLD_MS);
	assert.ok(syncDelay(state, 1000 + SYNC_HOLD_MS) < SYNC_MAX_MS);
	// A viewer that stopped reporting stops counting, and the delay never goes below its floor.
	const later = 1000 + SYNC_HOLD_MS + SYNC_STALE_MS + 1;
	for (let at = later; at < later + 20 * SYNC_HOLD_MS; at += 500) syncDelay(state, at);
	assert.equal(state.delay, SYNC_MIN_MS);
});

test('a viewer plays the sharer\'s time plus the shared delay, and reports what it needs', () => {
	const state = steerState();
	// Sound for sharer time 10.0 s arrives at 10.1 s on this clock; everyone plays 0.4 s late.
	const first = syncSteer(state, 10.1, 10, 0.02, 10, 0.4);
	assert.ok(Math.abs(first.at - 10.4) < 1e-9);
	assert.equal(first.speed, 1);
	// Sound that arrives too late for the delay is skipped at first.
	assert.equal(syncSteer(state, 11.0, 10.5, 0.02, 10.5, 0.4), null);
	// The worst arrivals of the last seconds become the viewer's need.
	const heard = steerState();
	assert.equal(syncNeed(heard), null);
	for (let second = 0; second < 6; second++) syncHeard(heard, second + 0.5, 0.12 + second / 100);
	assert.equal(syncNeed(heard), Math.ceil((0.12 + 3 / 100) * 1000));
});

test('what a stall held back is skipped, and a viewer left behind jumps back to live', () => {
	const state = steerState();
	// Live: sound for sharer time t arrives 0.1 s later; everyone plays 0.4 s late.
	let t = 0;
	for (; t < 6; t += 0.02) assert.ok(syncSteer(state, t + 0.1, t, 0.02, t, 0.4));
	const need = syncNeed(state);
	// A two-second stall, then everything it held back arrives at once: none of it plays, and
	// none of it counts toward what this viewer needs the room to wait for.
	const back = t + 2;
	for (; t < back - 0.5; t += 0.02) assert.equal(syncSteer(state, back, t, 0.02, t, 0.4), null);
	for (; t < back + 4; t += 0.02) assert.ok(syncSteer(state, t + 0.1, t, 0.02, t, 0.4));
	assert.ok(Math.abs(syncNeed(state) - need) <= 1, 'the stall raised nothing');
	assert.equal(state.late, 0);
	// A viewer the path held back for long enough to play later than the room...
	Object.assign(state, {late: 2, raised: t, anchor: null});
	let slot = syncSteer(state, t + 0.1, t, 0.02, t, 0.4);
	assert.ok(Math.abs(slot.at - (t + 2.4)) < 1e-9, 'plays two seconds late');
	// ...moves up once everything has arrived in time for a while.
	const from = t;
	for (t += 0.02; t < from + SYNC_GIVE_UP + 0.1; t += 0.02) {
		slot = syncSteer(state, t + 0.1, t, 0.02, t, 0.4);
	}
	assert.ok(state.late < SYNC_STALE, 'back to live');
	assert.ok(slot.at - t < 0.4 + SYNC_STALE);
});
