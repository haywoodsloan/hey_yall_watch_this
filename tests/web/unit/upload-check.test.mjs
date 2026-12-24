// The upload check (upload-check.js), played over a stand-in for the network: one uplink with a
// queue, a round trip, and lost messages, on a clock of its own.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 100000, line = [], order = 0;
performance.now = () => clock;
globalThis.setTimeout = (run, wait = 0) => {
	line.push({at: clock + wait, order: ++order, run});
	return order;
};
globalThis.clearTimeout = (id) => { line = line.filter((one) => one.order !== id); };
// Runs what is due in the next `ms`, in order.
const pass = (ms) => {
	const until = clock + ms;
	for (;;) {
		const due = line.filter((one) => one.at <= until)
			.sort((one, other) => one.at - other.at || one.order - other.order)[0];
		if (!due) break;
		line = line.filter((one) => one !== due);
		clock = Math.max(clock, due.at);
		due.run();
	}
	clock = until;
};

// The way from this page to another: `rate` bits a second behind a queue of at most `queue` ms,
// `trip` ms there and back, and `loses(n)` whether message n never arrives. `answers`: 'yes', 'no'
// (nobody speaks there), or 'old' (a page from before the check, which closes the channel).
let ways = new Map(), opened = [];
const way = (more = {}) => ({rate: Infinity, queue: 400, trip: 40, loses: () => false,
	answers: 'yes', ...more});
const link = (to, over) => {
	const end = () => ({readyState: 'connecting', bufferedAmount: 0, onopen: null, onclose: null,
		onmessage: null, addEventListener() {}});
	const near = end(), far = end();
	const heard = {near, far, to, sent: 0, deepest: 0, free: clock};
	const deliver = (side, data, at) => setTimeout(() => {
		if (side.readyState === 'open' && side.onmessage) side.onmessage({data});
	}, at - clock);
	const buffer = (data) => (data instanceof ArrayBuffer ? data : data.slice().buffer);
	near.send = (data) => {
		const bytes = buffer(data), count = ++heard.sent;
		const start = Math.max(clock, heard.free), wait = start - clock;
		if (wait > over.queue || over.loses(count)) return;
		heard.free = start + (bytes.byteLength + 80) * 8000 / over.rate;
		heard.deepest = Math.max(heard.deepest, heard.free - clock);
		deliver(far, bytes, heard.free + over.trip / 2);
	};
	far.send = (data) => deliver(near, buffer(data), clock + over.trip / 2);
	const shut = (side, other) => () => {
		if (side.readyState === 'closed') return;
		side.readyState = 'closed';
		setTimeout(() => { if (other.readyState !== 'closed') { other.readyState = 'closed'; if (other.onclose) other.onclose(); } }, over.trip / 2);
	};
	near.close = shut(near, far);
	far.close = shut(far, near);
	setTimeout(() => {
		if (near.readyState !== 'connecting') return;
		near.readyState = far.readyState = 'open';
		if (over.answers === 'yes') answerCheck(far, 1);
		else if (over.answers === 'old') far.close();
		if (near.onopen) near.onopen();
	}, over.trip);
	opened.push(heard);
	return near;
};
let making = 0;
globalThis.RTCPeerConnection = class {
	constructor() { this.to = making; }
	createDataChannel(label) {
		return label === LABEL ? link(this.to, ways.get(this.to)) : {addEventListener() {}, close() {}};
	}
	createOffer() { return new Promise(() => {}); }
	close() {}
};

const check = await import('../../../web/js/engine/upload-check.js');
const capacity = await import('../../../web/js/engine/capacity.js');
const direct = await import('../../../web/js/engine/direct.js');
const peers = await import('../../../web/js/engine/peers.js');
const {links} = await import('../../../web/js/engine/state.js');
const {
	ALL_TRIES, FRESH_MS, LABEL, MOST_BYTES, OPTIONS, SIZE, TELL, TRIES, UPLINK_MS, WAIT_MS, answerCheck,
	checkDue, checkTick, checkUplink, checking, resetChecks, uplinkOf,
} = check;
const {AGAIN, CALM_MS, CALM_TIMES, forget, page} = capacity;
const MBIT = 1000000;

// A check over one way: what it found, how long it took, and what it put on the wire.
const over = (more) => {
	const from = clock, at = {found: undefined, ms: 0};
	const dc = link(9, way(more)), heard = opened[opened.length - 1];
	const step = check.check(dc, (found) => Object.assign(at, {found, ms: clock - from}));
	for (let i = 0; i < 50 && at.found === undefined; i++) {
		pass(100);
		step();
	}
	return {...at, ...heard, bytes: heard.sent * SIZE};
};
// The page's own check with the members `ids`, run to its end.
const room = (members) => {
	ways = new Map(Object.entries(members).map(([id, more]) => [Number(id), way(more)]));
	peers.configure({me: 1, ice: [], send() {}, incoming: () => true});
};
const ready = (id) => {
	making = id;
	peers.ensure(id);
};
const run = (ids, tell) => {
	for (const id of ways.keys()) ready(id);
	const started = checkUplink(ids, tell);
	for (let i = 0; i < 100 && checking(); i++) {
		pass(100);
		checkTick();
	}
	return started;
};

afterEach(() => {
	pass(5000);
	for (const id of ways.keys()) peers.drop(id);
	line = [];
	opened = [];
	links.clear();
	forget();
	resetChecks();
	delete globalThis.__hywtMediaNoCheck;
});

test('an uplink is read within a tenth, quickly, with a short queue and little data', () => {
	for (const [rate, trip] of [[2, 40], [3, 20], [3, 40], [3, 100], [5, 40], [10, 40]]) {
		const {found, ms, deepest, bytes} = over({rate: rate * MBIT, trip});
		assert.ok(Math.abs(found / (rate * MBIT) - 1) < 0.1, `${rate} Mbit/s, ${trip} ms: ${found}`);
		assert.ok(ms < 1200, `${rate} Mbit/s, ${trip} ms took ${ms} ms`);
		assert.ok(deepest < 120, `${rate} Mbit/s, ${trip} ms queued ${deepest} ms`);
		assert.ok(bytes <= MOST_BYTES);
	}
});

test('a quick uplink is only found to be quick', () => {
	for (const rate of [50 * MBIT, Infinity]) {
		const {found, ms, bytes} = over({rate});
		assert.equal(found, Infinity);
		assert.ok(ms < 600, `${ms} ms`);
		assert.ok(bytes < MOST_BYTES);
	}
});

test('a long round trip does not keep a quick uplink from being found quick', () => {
	for (const rate of [20 * MBIT, 50 * MBIT, Infinity]) {
		const {found, ms, bytes} = over({rate, trip: 110});
		assert.equal(found, Infinity, `${rate}`);
		assert.ok(ms < 1500, `${ms} ms`);
		assert.ok(bytes < MOST_BYTES + 40000);
	}
	// Nor a smaller one from being read.
	const {found} = over({rate: 6 * MBIT, trip: 110});
	assert.ok(Math.abs(found / (6 * MBIT) - 1) < 0.1, `${found}`);
	// So long that the pace is still on its way up when the time is out: nothing is known.
	assert.equal(over({trip: 400}).found, null);
});

test('a check whose time is out waits for what is still on the way', () => {
	// A round trip and ROOM_MS more: over long ones that is what the answer is read from.
	for (const [rate, trip] of [[9, 120], [6, 160]]) {
		const {found} = over({rate: rate * MBIT, trip});
		assert.ok(Math.abs(found / (rate * MBIT) - 1) < 0.1, `${rate} over ${trip} ms: ${found}`);
	}
	for (const trip of [120, 160, 200]) assert.equal(over({rate: 20 * MBIT, trip}).found, Infinity, `${trip}`);
});

test('a message lost on the way, with no queue, says nothing of the uplink', () => {
	assert.equal(over({loses: (count) => count === 40}).found, null);
});

test('a page that does not answer, or is from before the check, says nothing', () => {
	const silent = over({answers: 'no'});
	assert.equal(silent.found, null);
	assert.ok(silent.ms >= WAIT_MS && silent.ms < WAIT_MS + 500);
	const old = over({answers: 'old'});
	assert.equal(old.found, null);
	assert.ok(old.ms < 500);
});

test('two pages that check with one another\'s downlink take turns', () => {
	const ends = [], from = clock;
	for (const rate of [3, 5]) {
		check.check(link(9, way({rate: rate * MBIT})), (found) => ends.push([found, clock - from, rate]));
	}
	for (let i = 0; i < 30; i++) pass(100);
	assert.equal(ends.length, 2);
	for (const [found, , rate] of ends) assert.ok(Math.abs(found / (rate * MBIT) - 1) < 0.1);
	assert.ok(ends[1][1] - ends[0][1] > 200, 'the second waits for the first');
});

test('a small uplink is checked twice, and the better of the two is the page\'s measure', () => {
	room({2: {rate: 2 * MBIT}, 3: {rate: 3 * MBIT}});
	assert.equal(checkDue(false), true);
	assert.equal(run([2, 3]), true);
	assert.deepEqual(opened.map((one) => one.to), [2, 3], 'the second time with someone else');
	assert.ok(Math.abs(page.upload / (3 * MBIT) - 1) < 0.1, `${page.upload}`);
	assert.equal(checkDue(false), false, 'not again before the measure has stood a while');
	assert.equal(checkDue(true), false, 'nor for a share that starts now');
	pass(CALM_MS);
	assert.equal(checkDue(false), true, 'then it looks again');
});

test('a quick uplink stays unmeasured, and is not checked again but for a new share', () => {
	room({2: {}});
	run([2]);
	assert.equal(opened.length, 1, 'once is enough');
	assert.equal(page.upload, 0);
	pass(10 * CALM_MS);
	assert.equal(checkDue(false), false);
	assert.equal(checkDue(true), true);
});

test('members that cannot answer are passed over, and asked no more than twice', () => {
	room({2: {answers: 'old'}, 3: {rate: 3 * MBIT}});
	run([2, 3]);
	assert.deepEqual(opened.map((one) => one.to), [2, 3, 3]);
	assert.ok(page.upload > 0);
	resetChecks();
	forget();
	opened = [];
	room({2: {answers: 'old'}});
	for (let i = 0; i < TRIES; i++) assert.equal(run([2]), true);
	assert.equal(run([2]), false);
	assert.equal(opened.length, TRIES);
	assert.equal(page.upload, 0);
});

test('the sharers a page watches hear what it found', () => {
	room({2: {rate: 3 * MBIT}});
	run([2], [2]);
	pass(2000);
	assert.ok(Math.abs(uplinkOf(1, clock) / (3 * MBIT) - 1) < 0.15, `${uplinkOf(1, clock)}`);
	assert.equal(uplinkOf(5, clock), 0, 'nothing is known of anyone else');
	pass(UPLINK_MS);
	assert.equal(uplinkOf(1, clock), 0, 'nor of this one for ever');
	assert.equal(TELL, 4);
});

test('a page made as one from before the check neither checks nor answers', () => {
	globalThis.__hywtMediaNoCheck = true;
	room({2: {}});
	assert.equal(checkDue(true), false);
	assert.equal(run([2]), false);
	assert.equal(answerCheck({}), false);
});

// A link as direct.js keeps one that others ask for its stream.
const asks = (role, more = {}) => {
	const made = {id: 70, role, state: 'live', worker: {}, reached: true, tree: true, leaf: false,
		direct: true, peers: new Map(), refused: new Map(), outbox: [], upstream: 0, directBytes: 0,
		bytes: 0, heardAt: clock, layers: [direct.layerState(), direct.layerState()], ...more};
	links.set(made.id, made);
	return made;
};
const answers = (made) => made.outbox.splice(0).map((one) => [one.to, one.signal]);

test('whoever asks while the uplink is checked waits for what it finds', () => {
	room({2: {rate: 3 * MBIT}});
	ready(2);
	const share = asks('share');
	checkUplink([2]);
	direct.asked(share, 5, false);
	assert.deepEqual(answers(share), [], 'held');
	for (let i = 0; i < 20 && checking(); i++) {
		pass(100);
		checkTick();
		direct.upkeep(share);
		if (checking()) assert.deepEqual(answers(share), []);
	}
	direct.upkeep(share);
	assert.deepEqual(answers(share), [[5, 'accept']]);
	assert.ok(page.upload > 0, 'the size of the picture follows from it');
	// A voice waits for nothing, and nobody waits longer than CHECK_MS.
	const voice = asks('share', {id: 71, voice: true}), late = asks('share', {id: 72});
	resetChecks();
	room({3: {answers: 'no'}});
	ready(3);
	checkUplink([3]);
	direct.asked(voice, 5, false);
	assert.deepEqual(answers(voice), [[5, 'accept']]);
	direct.asked(late, 5, false);
	pass(direct.CHECK_MS - 100);
	direct.upkeep(late);
	assert.deepEqual(answers(late), []);
	pass(100);
	direct.upkeep(late);
	assert.deepEqual(answers(late), [[5, 'accept']]);
});

test('a look again raises a measure, or waits longer', () => {
	capacity.checked(3 * MBIT);
	assert.equal(page.upload, 3 * MBIT);
	clock += CALM_MS;
	capacity.checked(3 * MBIT * AGAIN - 1);
	assert.equal(page.upload, 3 * MBIT, 'the same, near enough');
	assert.equal(page.calm, CALM_MS * CALM_TIMES);
	assert.equal(capacity.calmed(clock + CALM_MS), false);
	clock += page.calm;
	assert.equal(capacity.calmed(clock), true);
	capacity.checked(2 * MBIT, true);
	assert.equal(page.upload, 3 * MBIT, 'pictures were going out: they took their part');
	clock += page.calm;
	capacity.checked(6 * MBIT);
	assert.equal(page.upload, 6 * MBIT);
	clock += page.calm;
	capacity.checked(Infinity);
	assert.equal(page.upload, 0, 'quick: not measured any more');
	assert.ok(page.calm > CALM_MS, 'though a shortage after that is not looked at as soon');
	capacity.checked(6 * MBIT, true);
	assert.equal(page.upload, 0, 'nor measured beside pictures');
	capacity.checked(6 * MBIT);
	capacity.checked(3 * MBIT);
	assert.equal(page.upload, 3 * MBIT, 'nothing goes out: it is what it is');
});

test('a page that sends pictures and has no measure is not checked, but for a share it starts', () => {
	links.set(1, {id: 1, role: 'share', peers: new Map([[4, {id: 4, open: true}]])});
	assert.equal(checkDue(false), false);
	assert.equal(checkDue(true), true);
	capacity.checked(3 * MBIT);
	clock += CALM_MS;
	assert.equal(checkDue(false), true, 'a measure is looked at again beside them');
});

// A share whose pictures one viewer takes, beside a measure of 3 Mbit/s that has stood long enough.
const beside = (rate) => {
	links.set(1, {id: 1, role: 'share', peers: new Map([[4, {id: 4, open: true}]])});
	capacity.checked(3 * MBIT);
	pass(CALM_MS);
	opened = [];
	room({2: {rate}});
	run([2]);
};

test('beside pictures, a check that finds no more than the measure is the end of it', () => {
	beside(3 * MBIT);
	assert.equal(opened.length, 1, 'not asked a second time');
	assert.equal(page.upload, 3 * MBIT);
	assert.equal(page.calm, CALM_MS * CALM_TIMES, 'and the next look waits longer');
});

test('beside pictures, one that finds more is made twice, and raises the measure', () => {
	beside(6 * MBIT);
	assert.equal(opened.length, 2);
	assert.ok(Math.abs(page.upload / (6 * MBIT) - 1) < 0.15, `${page.upload}`);
});

test('a look again that nobody answers leaves the measure, and waits longer too', () => {
	capacity.checked(3 * MBIT);
	pass(CALM_MS);
	room({2: {answers: 'old'}});
	run([2]);
	assert.equal(page.upload, 3 * MBIT);
	assert.equal(page.calm, CALM_MS * CALM_TIMES);
});

test('all members together are asked no more than ALL_TRIES times for nothing', () => {
	capacity.checked(3 * MBIT);
	room(Object.fromEntries([2, 3, 4, 5, 6].map((id) => [id, {answers: 'old'}])));
	for (const ids of [[2, 3], [2, 3], [4]]) assert.equal(run(ids), true);
	assert.equal(run([5]), true);
	assert.equal(opened.length, ALL_TRIES);
	assert.equal(page.checks, true);
	assert.equal(run([6]), false, 'though this one never was');
	assert.equal(page.checks, false, 'the page raises its measure by trying from here on');
	assert.equal(opened.length, ALL_TRIES);
});

test('a check that finds something starts the count of tries anew', () => {
	room({2: {answers: 'old'}, 3: {rate: 3 * MBIT}});
	run([2, 3]);
	for (let i = 0; i < TRIES; i++) assert.equal(run([2]), true);
	assert.equal(run([2]), false);
});

test('a share started within FRESH_MS of what a check found does not check again', () => {
	room({2: {rate: 3 * MBIT}});
	run([2]);
	assert.equal(checkDue(true, page.limitedAt + FRESH_MS - 1), false);
	assert.equal(checkDue(true, page.limitedAt + FRESH_MS), true);
});

test('a measure read off pictures does not keep a page that never checked from checking', () => {
	Object.assign(page, {upload: 3 * MBIT, limitedAt: clock});
	assert.equal(page.checks, false);
	assert.equal(checkDue(false), true);
});

test('messages of a check are never put in order or sent again', () => {
	// A resend would hold the ones after it back, and be read as a slow uplink.
	assert.deepEqual(OPTIONS, {ordered: false, maxRetransmits: 0});
});
