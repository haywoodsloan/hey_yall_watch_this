// How a watch on the relay comes back to the direct route (return.js): the probe beside it is
// swapped in once it shows the stream, and one its source took only to try whether its uplink
// carries a copy more, once that try has held.

import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';

const {engine} = await import('../../../web/js/engine/index.js');
const {DWELL_MS, PROVE_MS, Return} = await import('../../../web/js/return.js');

const SHARER = 1, ME = 2, FRIEND = 3;
let clock = 0, links = 0;
performance.now = () => clock;
Object.assign(engine, {supported: true, rtc: true, direct: () => ++links, stop: () => {},
	inbound: () => {}});

// A watcher on the relay since now, and its return.
const relayed = () => {
	const watcher = {sharer: SHARER, kind: 'screen', voice: false, relayOnly: true, promoted: 0,
		env: {me: ME}, stats: {state: 'live', frames: 100}, sent: [],
		signal(to, kind) { this.sent.push([to, kind]); }, promote() { this.promoted++; }};
	const ret = new Return(watcher, {direct: 8000, forward: 8000});
	ret.fellBack(clock);
	return {watcher, ret};
};
// The probe is under way through FRIEND, which the sharer named, and shows pictures.
const showing = (more) => {
	const made = relayed(), {ret} = made;
	clock += DWELL_MS;
	ret.check(clock);
	ret.receive(SHARER, 'forward', {via: [FRIEND]});
	assert.deepEqual([ret.peer, ret.forwarded], [FRIEND, true]);
	clock += 300;
	ret.check(clock);
	assert.equal(made.watcher.promoted, 0, 'nothing shown yet');
	ret.stats = {state: 'live', orphan: '', frames: 1, audio: 0, trial: false, ...more};
	return made;
};

beforeEach(() => { clock = 1000; });

test('a probe that shows the stream is swapped in at once', () => {
	const {watcher, ret} = showing();
	ret.check(clock);
	assert.equal(watcher.promoted, 1);
});

test('a probe on trial is swapped in once the try has held, and the relay stays till then', () => {
	const {watcher, ret} = showing({trial: true});
	for (let at = 0; at < PROVE_MS; at += 250) {
		ret.check(clock);
		clock += 250;
	}
	assert.equal(watcher.promoted, 0);
	assert.ok(ret.link, 'still trying');
	ret.check(clock);
	assert.equal(watcher.promoted, 1);
});

test('a try that fails ends the probe, and the watch stays on the relay', () => {
	const {watcher, ret} = showing({trial: true});
	ret.check(clock);
	clock += 2000;
	// Its source let it go: the uplink was one copy short after all.
	ret.stats.orphan = 'left';
	ret.check(clock);
	assert.equal(watcher.promoted, 0);
	assert.equal(ret.link, 0);
	assert.ok(ret.at > clock, 'the next probe waits');
	// The next one starts its own time.
	clock = ret.at;
	ret.check(clock);
	ret.receive(SHARER, 'forward', {via: [FRIEND]});
	ret.stats = {state: 'live', orphan: '', frames: 1, audio: 0, trial: true};
	ret.check(clock);
	assert.equal(watcher.promoted, 0);
});

test('a try whose stream queues proves nothing: it ends, and the relay\'s picture stayed up', () => {
	const {watcher, ret} = showing({trial: true});
	// Its first picture came, and each after it later than the last: the uplink is one copy short.
	// The source's word that it let go waits in the same queue.
	ret.stats.queued = true;
	for (let at = 0; at < 8000; at += 250) {
		ret.check(clock);
		clock += 250;
	}
	ret.check(clock);
	assert.equal(watcher.promoted, 0);
	assert.equal(ret.link, 0);
});

test('a try proves itself from when its stream last queued', () => {
	const {watcher, ret} = showing({trial: true});
	// The first pictures come in a burst.
	ret.stats.queued = true;
	for (let at = 0; at < 2000; at += 250) {
		ret.check(clock);
		clock += 250;
	}
	ret.stats.queued = false;
	for (let at = 0; at < PROVE_MS; at += 250) {
		ret.check(clock);
		clock += 250;
	}
	assert.equal(watcher.promoted, 0);
	ret.check(clock);
	assert.equal(watcher.promoted, 1);
});
