// What a page answers a viewer that asks it for a stream (direct.js's `asked`), one rule at a time:
// taken, sent on, kept waiting or sent to the relay, and what the page keeps of it. Where a sharer
// sends a viewer is `route`'s to say (join-rules.test.mjs).

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

// peers.js looks once whether the browser has WebRTC. Whom the page tries to reach is all that is
// asked of it here.
let tried = 0;
globalThis.RTCPeerConnection = class {
	constructor() {
		tried++;
		throw new Error('no network in this test');
	}
};
const {MBIT, planned} = await import('./planned.mjs');
const {direct, sim} = await import('./room-sim.mjs');
const capacity = await import('../../../web/js/engine/capacity.js');
const peers = await import('../../../web/js/engine/peers.js');
const {links} = await import('../../../web/js/engine/state.js');

const {ADMIT_MS, MOVE_GAP_MS, REFUSE_MS, WAIT_MS, asked, attach, refuse, upkeep} = direct;
const ME = 500, N = 600, WIRE = 2, LAYER = 5;
peers.configure({me: ME});

afterEach(() => {
	links.clear();
	capacity.forget();
});

const none = {takes: false};
// Two viewers in seats and a forwarder in the third, unless said otherwise.
const three = {A: none, B: none, C: {}}, full = {A: none, B: none, C: none, D: none};
// What N is told: 'accept', 'relay', the names of those it is sent to, or null for nothing yet.
const answer = (room, {blind = false, held, from = N} = {}) => {
	const {link, ids} = room;
	link.outbox.length = 0;
	asked(link, from, blind, held);
	assert.ok(link.outbox.length < 2);
	const [said] = link.outbox;
	if (!said) return null;
	assert.equal(said.to, from);
	return said.signal !== 'forward' ? said.signal
		: said.payload.via.map((id) => Object.keys(ids).find((name) => ids[name] === id));
};

test('a viewer the sharer has a seat for is taken, and the connection to it started', () => {
	const room = planned({A: none}), {link} = room, before = tried;
	assert.equal(answer(room), 'accept');
	assert.equal(tried, before + 1);
	const {id, dc, open, demoted, want, layer, waitingKey, skip, tree, since} = link.peers.get(N);
	assert.deepEqual({id, dc, open, demoted, want, layer, waitingKey, skip, tree, since}, {id: N, dc: null,
		open: false, demoted: false, want: 0, layer: 0, waitingKey: true, skip: true, tree: null,
		since: sim.clock}, 'it is sent nothing before its channel opens, then a keyframe first');
	// It asks again: its old place goes, so it is no second viewer.
	const old = link.peers.get(N);
	old.open = true;
	assert.equal(answer(room), 'accept');
	assert.equal(link.peers.size, 2);
	assert.notEqual(link.peers.get(N), old);
	assert.equal(old.open, false);
});

test('a viewer taken is sent nothing until ADMIT_MS after its channel opened', () => {
	// One from before the hello, which says nothing first: Chromium may drop what is sent sooner.
	const room = planned({A: none}), {link} = room, sent = [];
	assert.equal(answer(room), 'accept');
	const dc = {readyState: 'open', bufferedAmount: 0, send: (data) => sent.push(data), close() {},
		addEventListener() {}};
	assert.equal(attach(link.id, N, dc), true);
	sim.clock += ADMIT_MS - 1;
	upkeep(link);
	assert.equal(sent.length, 0);
	sim.clock += 1;
	upkeep(link);
	assert.ok(sent.length > 0);
	assert.equal(link.peers.get(N).open, true);
	assert.equal(attach(link.id, N, dc), false, 'nor is a second channel taken for it');
	// What it asks for from then on is read.
	dc.onmessage({data: new Uint8Array([WIRE, LAYER, 0, 1]).buffer});
	assert.equal(link.peers.get(N).want, 1);
});

test('one sent on, or to the relay, is kept nowhere', () => {
	const room = planned({...three, D: none});
	assert.deepEqual(answer(room), ['C']);
	assert.equal(answer(planned(full)), 'relay');
	assert.equal(room.link.peers.has(N), false);
});

test('who cannot reach the sharer is only told where else to go', () => {
	assert.equal(answer(planned({A: none}), {blind: true}), 'relay', 'however many seats are free');
	assert.deepEqual(answer(planned({A: none, C: {}}), {blind: true}), ['C']);
	// Nor is one taken that a move sent here: the page itself knows that the two cannot connect.
	const sent = (blind, from = N) => {
		const room = planned({A: none, C: {}});
		room.link.invited = new Map([[from, room.now + 1]]);
		return answer(room, {blind, from});
	};
	assert.equal(sent(false), 'accept');
	assert.deepEqual(sent(true), ['C']);
	assert.deepEqual(sent(false, ME), ['C'], 'nobody this page cannot reach');
});

test('one a move sent here has the seat, though the upload is short', () => {
	const at = (change) => {
		const room = planned({...three, C: {...none, open: true}}, {upload: MBIT});
		change(room);
		return answer(room);
	};
	assert.equal(at(() => {}), 'relay');
	assert.equal(at(({link, now}) => { link.invited = new Map([[N, now + 1]]); }), 'accept');
	const left = (ago) => at(({link, now}) => {
		link.cameFrom = new Map([[N, {from: 0, above: 0, at: now - ago}]]);
	});
	assert.equal(left(MOVE_GAP_MS - 1), 'accept', 'its new source did not take it');
	assert.equal(left(MOVE_GAP_MS), 'relay');
});

test('one that waits is asked for again, and no longer than a wait lasts', () => {
	const room = planned({...full, D: {...none, open: false, joined: 5}}), {link} = room;
	assert.equal(answer(room), null);
	assert.deepEqual(link.waiting.get(N), {at: sim.clock, blind: false});
	const held = link.waiting.get(N);
	sim.clock += WAIT_MS - 1;
	assert.equal(answer(room, {held}), null);
	assert.equal(link.waiting.get(N), held, 'since it first asked');
	sim.clock += 1;
	assert.equal(answer(room, {held}), 'relay');
	assert.equal(link.waiting.has(N), false);
});

test('one coming back from the relay is one until it has its answer', () => {
	const back = (tree) => {
		const room = planned(tree);
		room.link.returning = new Set([N, 7]);
		return [answer(room), [...room.link.returning]];
	};
	assert.deepEqual(back(full), [null, [N, 7]], 'it waits as long as it takes');
	assert.deepEqual(back({A: none}), ['accept', [7]]);
	assert.deepEqual(back({A: none, B: none, C: {}}), [['C'], [7]]);
});

test('whom no page takes', () => {
	const at = (change) => {
		const room = planned({A: none});
		change(room.link);
		return answer(room);
	};
	assert.equal(at(() => {}), 'accept');
	assert.equal(at((link) => { link.state = 'connecting'; }), 'accept', 'a share that is about to start');
	assert.equal(at((link) => { link.state = 'ended'; }), 'relay');
	assert.equal(at((link) => { link.worker = null; }), 'relay', 'a share that makes no pictures');
	// Not one it sent to the relay itself, for a minute.
	const sent = (ago) => at((link) => {
		refuse(link, N);
		sim.clock += ago;
	});
	assert.equal(sent(REFUSE_MS - 1), 'relay');
	assert.equal(sent(REFUSE_MS), 'accept');
});

test('a forwarder takes a viewer only while its own stream is good and it has room', () => {
	const at = (change = {}, viewers = {}, ask) => {
		const room = planned(viewers);
		Object.assign(room.link, {role: 'watch', reached: true, state: 'live', worker: null,
			beats: false, inBits: MBIT, ...change});
		return answer(room, ask);
	};
	assert.equal(at(), 'accept');
	assert.equal(at({}, {A: none}), 'accept');
	assert.equal(at({}, {A: none, B: none}), 'relay', 'two is what it serves');
	assert.equal(at({reached: false}), 'relay', 'its stream has not come');
	assert.equal(at({state: 'connecting'}), 'relay');
	assert.equal(at({leaf: true}), 'relay', 'its person saves bandwidth');
	assert.equal(at({}, {}, {blind: true}), 'relay', 'it sends nobody on');
	assert.equal(at({}, {}, {from: ME}), 'relay');
});
