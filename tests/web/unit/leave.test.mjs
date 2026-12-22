// A forwarder that lets a viewer go says so ahead of what waits on the stream's channel: LEAVE
// goes on the viewer's sound and picture lanes too, and those close no sooner than the channel.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 100000, later = [];
performance.now = () => clock;
globalThis.setTimeout = (run, wait) => { later.push([clock + wait, run]); return 0; };

const direct = await import('../../../web/js/engine/direct.js');
const lane = await import('../../../web/js/engine/lane.js');
const pics = await import('../../../web/js/engine/pictures.js');
const {APART, KEYS, links} = await import('../../../web/js/engine/state.js');

const WIRE = 2, {LEAVE, LEAVE_MS} = direct, LET_GO = [WIRE, LEAVE, 0, 0];
let ids = 900;
const channel = (backlog = 0) => ({bufferedAmount: backlog, readyState: 'open', sent: [],
	closed: false, send(bytes) { this.sent.push([...bytes]); }, close() { this.closed = true; }});
const link = (more = {}) => {
	const made = {id: ids++, role: 'watch', direct: true, state: 'live', peers: new Map(),
		refused: new Map(), layers: [direct.layerState(), direct.layerState()], upstream: 0,
		directBytes: 0, bytes: 0, outbox: [], reached: true, heardAt: clock, orphan: '',
		sharer: 5, forwarded: true, told: [0, 0, 0, 0], parts: null, caps: KEYS | APART,
		caps2: pics.PICTURES, kit: {has: () => false, idOf: () => 0}, stash: [null, null],
		unopened: 0, ...more};
	links.set(made.id, made);
	return made;
};
const viewer = (made, id) => {
	const peer = {id, open: true, dc: channel(700000), layer: 0, want: 0, burst: 0, slow: 0,
		skip: false, waitingKey: false, behindAt: -Infinity, since: clock, tree: null};
	made.peers.set(id, peer);
	return peer;
};
const pass = (ms) => {
	clock += ms;
	const due = later.filter(([at]) => at <= clock);
	later = later.filter(([at]) => at > clock);
	for (const [, run] of due) run();
};

afterEach(() => {
	links.clear();
	later = [];
});

test('a viewer let go hears it on its lanes, past what waits on the stream\'s channel', () => {
	const from = link(), peer = viewer(from, 7), sound = channel(), pictures = channel();
	direct.attachSound(from.id, 7, sound);
	direct.attachPictures(from.id, 7, pictures);
	direct.letGo(from, peer);
	assert.equal(from.peers.size, 0);
	for (const dc of [sound, pictures, peer.dc]) {
		assert.deepEqual(dc.sent, [LET_GO]);
		assert.equal(dc.closed, false, 'closing drops what has not left yet');
	}
	pass(LEAVE_MS);
	for (const dc of [sound, pictures, peer.dc]) assert.equal(dc.closed, true);
});

test('a viewer without lanes hears it on the stream\'s channel', () => {
	const from = link(), peer = viewer(from, 7);
	direct.letGo(from, peer);
	assert.deepEqual(peer.dc.sent, [LET_GO]);
	pass(LEAVE_MS);
	assert.equal(peer.dc.closed, true);
});

test('a viewer told on either lane that its source lets it go looks for another at once', () => {
	const told = new Uint8Array(LET_GO), other = new Uint8Array([WIRE, 60, 0, 0]);
	const watch = link();
	lane.closeLane(watch);
	lane.laneIn(watch, other, clock, direct.laneArrived);
	assert.equal(watch.orphan, '', 'a word it does not know says nothing');
	lane.laneIn(watch, told, clock, direct.laneArrived);
	assert.equal(watch.orphan, 'left');
	const second = link();
	pics.closePics(second);
	pics.picsIn(second, other, clock, direct.picsArrived);
	assert.equal(second.orphan, '');
	pics.picsIn(second, told, clock, direct.picsArrived);
	assert.equal(second.orphan, 'left');
});
