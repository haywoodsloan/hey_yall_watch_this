// A new direct channel's opening (direct.js): the source sends nothing on it in the
// `datachannel` event, where Chromium can drop what it sends without a word, and admits the
// viewer when the viewer speaks first (its hello, `join`) or, for a page from before the hello,
// from `upkeep` once the channel has been open ADMIT_MS.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 100000;
performance.now = () => clock;

const direct = await import('../../../web/js/engine/direct.js');
const {links} = await import('../../../web/js/engine/state.js');
const {ADMIT_MS} = direct;

const WIRE = 2, ACCEPTED = 0, CONFIG = 1, LAYER = 5;
let ids = 900;
const channel = () => ({bufferedAmount: 0, readyState: 'open', sent: [],
	send(bytes) { this.sent.push(bytes); }, close() {}});
const link = (role, more = {}) => {
	const made = {id: ids++, role, state: 'live', peers: new Map(), refused: new Map(),
		layers: [direct.layerState(), direct.layerState()], upstream: 0, directBytes: 0, bytes: 0,
		outbox: [], reached: true, heardAt: clock, caps: 0, told: [0, 0, 0, 0], ...more};
	links.set(made.id, made);
	return made;
};
// A viewer's peer as `asked` makes it, before its channel exists.
const accepted = (made, id) => {
	const peer = {id, dc: null, open: false, demoted: false, want: 0, layer: 0,
		waitingKey: true, skip: true, draining: false, burst: 0, slow: 0, window: 0, asks: 0,
		reports: 0, asked: 0, named: 0, tree: null, since: clock, ready: 0};
	made.peers.set(id, peer);
	return peer;
};
const hello = () => new Uint8Array([WIRE, LAYER, 0, 0]).buffer;
const kinds = (dc) => dc.sent.map((bytes) => bytes[1]);

afterEach(() => {
	links.clear();
	clock = 100000;
});

test('a source sends nothing on a channel that reads open in the datachannel event', () => {
	const share = link('share');
	const peer = accepted(share, 1), dc = channel();
	assert.equal(direct.attach(share.id, 1, dc), true);
	assert.deepEqual(dc.sent, []);
	assert.equal(peer.open, false);
	assert.equal(peer.ready, clock, 'the channel opening is noted');
	// A late open event changes nothing more.
	clock += 50;
	dc.onopen();
	assert.equal(peer.ready, 100000);
	assert.deepEqual(dc.sent, []);
});

test('the viewer\'s first message admits it: ACCEPTED, then the layer\'s CONFIG', () => {
	const share = link('share');
	share.layers[0].config = new Uint8Array([WIRE, CONFIG, 0, 9]);
	const peer = accepted(share, 1), dc = channel();
	direct.attach(share.id, 1, dc);
	dc.onmessage({data: hello()});
	assert.deepEqual(kinds(dc), [ACCEPTED, CONFIG]);
	assert.equal(peer.open, true);
	assert.equal(peer.demoted, false, 'the hello is a request for the world layer');
	assert.equal(peer.want, 0);
	// A forwarder admits the same way, with no CONFIG while its layer has none.
	const forwarder = link('watch', {tree: true});
	const below = accepted(forwarder, 2), other = channel();
	other.readyState = 'connecting';
	direct.attach(forwarder.id, 2, other);
	assert.equal(below.ready, 0);
	other.readyState = 'open';
	other.onopen();
	assert.deepEqual(other.sent, []);
	other.onmessage({data: hello()});
	assert.deepEqual(kinds(other), [ACCEPTED]);
	assert.equal(below.open, true);
	assert.equal(below.demoted, false);
});

test('a viewer that says nothing is admitted from upkeep once ADMIT_MS has passed', () => {
	assert.equal(ADMIT_MS, 250);
	const share = link('share');
	share.layers[0].config = new Uint8Array([WIRE, CONFIG, 0, 9]);
	const peer = accepted(share, 1), dc = channel();
	direct.attach(share.id, 1, dc);
	clock += ADMIT_MS - 1;
	direct.upkeep(share);
	assert.deepEqual(dc.sent, []);
	assert.equal(peer.open, false);
	clock += 1;
	direct.upkeep(share);
	assert.deepEqual(kinds(dc), [ACCEPTED, CONFIG]);
	assert.equal(peer.open, true);
	// Once, however many ticks follow, and its later requests are read as ever.
	clock += ADMIT_MS;
	direct.upkeep(share);
	assert.equal(dc.sent.length, 2);
	dc.onmessage({data: hello()});
	assert.equal(dc.sent.length, 2);
	assert.equal(peer.demoted, false);
});

test('an accepted viewer whose channel never opens is not admitted, and is let go', () => {
	const share = link('share');
	const peer = accepted(share, 1), dc = channel();
	dc.readyState = 'connecting';
	direct.attach(share.id, 1, dc);
	clock += direct.CONNECT_MS - 1;
	direct.upkeep(share);
	assert.deepEqual(dc.sent, []);
	assert.equal(share.peers.get(1), peer);
	clock += 2;
	direct.upkeep(share);
	assert.equal(share.peers.has(1), false);
	assert.deepEqual(dc.sent, []);
});

test('a demoted or replaced peer is never admitted, by its word or by upkeep', () => {
	const share = link('share');
	const demoted = accepted(share, 1), first = channel();
	direct.attach(share.id, 1, first);
	demoted.demoted = true;
	first.onmessage({data: hello()});
	clock += ADMIT_MS;
	direct.upkeep(share);
	assert.deepEqual(first.sent, []);
	assert.equal(demoted.open, false);
	const old = accepted(share, 2), second = channel();
	direct.attach(share.id, 2, second);
	// A repeat ask replaced it with a new peer, whose channel is yet to come.
	const fresh = accepted(share, 2);
	second.onmessage({data: hello()});
	clock += ADMIT_MS;
	direct.upkeep(share);
	assert.deepEqual(second.sent, []);
	assert.equal(old.open, false);
	assert.equal(fresh.open, false);
});
