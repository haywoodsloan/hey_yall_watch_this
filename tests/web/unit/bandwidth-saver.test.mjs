// The bandwidth saver's side of the relay tree: a watch that is a leaf tells its sharer it
// takes nobody, turns away an ask that reaches it anyway, lets go of the viewers it served
// when it becomes one, and forwards again once it is not.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

const clock = 100000;
performance.now = () => clock;

const direct = await import('../../../web/js/engine/direct.js');
const {forwarders} = await import('../../../web/js/engine/joins.js');
const {forget} = await import('../../../web/js/engine/capacity.js');
const {links} = await import('../../../web/js/engine/state.js');
const {BALANCE, DIRECT_MOVE, LEAVE, MOVABLE, MOVES, TAKES} = direct;

const WIRE = 2;
const ABLE = TAKES | MOVABLE | DIRECT_MOVE;
let ids = 700;
const channel = () => ({bufferedAmount: 0, readyState: 'open', sent: [], closed: false,
	send(bytes) { this.sent.push(bytes); }, close() { this.closed = true; }});
const viewer = (made, id, more = {}) => {
	const peer = {id, open: true, dc: channel(), layer: 0, want: 0, burst: 0, slow: 0,
		skip: false, waitingKey: false, behindAt: -Infinity, since: clock, tree: null, ...more};
	made.peers.set(id, peer);
	return peer;
};
// A live forwarded watch, as direct.js keeps one.
const watch = (more = {}) => {
	const made = {id: ids++, role: 'watch', direct: true, state: 'live', peers: new Map(),
		refused: new Map(), layers: [direct.layerState(), direct.layerState()], upstream: 0,
		directBytes: 0, bytes: 0, outbox: [], reached: true, heardAt: clock, caps: BALANCE | MOVES,
		leaf: false, ...more};
	links.set(made.id, made);
	return made;
};
const ownFlags = (link) => direct.treeBytes(link)[4 + 9];
const sent = (link) => link.outbox.splice(0).map((entry) => `${entry.to} ${entry.signal}`);

afterEach(() => {
	links.clear();
	forget();
});

test('a leaf tells its source it takes nobody, and takes nobody who asks anyway', () => {
	const pass = watch();
	assert.equal(ownFlags(pass) & TAKES, TAKES);
	direct.becomeLeaf(pass, true);
	assert.equal(direct.accepting(pass), false);
	assert.equal(ownFlags(pass) & TAKES, 0, 'its report no longer offers a place');
	assert.equal(ownFlags(pass) & MOVABLE, MOVABLE, 'it still moves where the sharer says');
	// An ask sent before its report arrived is answered `relay` at once (`asked` reads
	// `accepting`), so the viewer goes on to the next forwarder rather than waiting for a
	// channel; the browser tests see it happen.
});

test('the sharer names no leaf as a forwarder', () => {
	const share = {id: ids++, role: 'share', state: 'live', peers: new Map(), refused: new Map(),
		layers: [direct.layerState(), direct.layerState()], outbox: [], caps: BALANCE | MOVES};
	links.set(share.id, share);
	viewer(share, 51).tree = [[51, 0, 0, MOVABLE | DIRECT_MOVE]];
	viewer(share, 52).tree = [[52, 0, 0, ABLE]];
	assert.deepEqual(forwarders(share, 99, false), [52]);
	share.peers.get(52).tree = [[52, 0, 0, MOVABLE | DIRECT_MOVE]];
	assert.deepEqual(forwarders(share, 99, false), [], 'with every viewer a leaf, nobody');
});

test('becoming a leaf lets every viewer go at once, and the watch carries on', () => {
	const pass = watch();
	const one = viewer(pass, 61), two = viewer(pass, 62);
	const coming = viewer(pass, 63, {open: false, dc: null});
	direct.becomeLeaf(pass, true);
	for (const peer of [one, two]) {
		assert.deepEqual([...peer.dc.sent.at(-1)], [WIRE, LEAVE, 0, 0],
			'LEAVE, not its stream ending: it moves and keeps its picture');
		assert.equal(peer.open, false);
	}
	assert.equal(coming.open, false);
	assert.deepEqual(sent(pass), ['63 relay'], 'one still connecting is sent on at once');
	assert.equal(pass.peers.size, 0);
	assert.equal(pass.state, 'live');
	assert.equal(direct.treeBytes(pass)[3], 1, 'its report lists itself alone');
	// Told again on the next tick, it lets nobody else go.
	const late = viewer(pass, 64);
	direct.becomeLeaf(pass, true);
	assert.equal(late.open, true);
});

test('a watch that stops being a leaf forwards again', () => {
	const pass = watch();
	direct.becomeLeaf(pass, true);
	direct.becomeLeaf(pass, false);
	assert.equal(direct.accepting(pass), true);
	assert.equal(ownFlags(pass) & TAKES, TAKES);
});

test('a share is never a leaf: its own viewers stay', () => {
	const share = {id: ids++, role: 'share', state: 'live', peers: new Map(), refused: new Map(),
		layers: [direct.layerState(), direct.layerState()], outbox: []};
	links.set(share.id, share);
	const one = viewer(share, 81);
	direct.becomeLeaf(share, true);
	assert.equal(one.open, true);
	assert.equal(one.dc.sent.length, 0);
	assert.equal(share.peers.size, 1);
});
