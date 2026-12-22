// Keeping the relay tree off connections that are slow or late: when a viewer counts as
// behind, who is marked weak and by whom, where the sharer then sends people, and how long a
// refusal lasts.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 100000;
performance.now = () => clock;

const direct = await import('../../../web/js/engine/direct.js');
const {forwarders} = await import('../../../web/js/engine/joins.js');
const {forget} = await import('../../../web/js/engine/capacity.js');
const {riseState} = await import('../../../web/js/engine/rise.js');
const {SYNC_WINDOW} = await import('../../../web/js/engine/sync.js');
const {WEAK_NEED_MS} = await import('../../../web/js/engine/timing.js');
const {links} = await import('../../../web/js/engine/state.js');
const {
	BALANCE, DIRECT_MOVE, DROP, MAX_DIRECT, MOVABLE, MOVES, MOVE_GAP_MS, REFUSE_MS, SETTLE_MS, TAKES, TREE_ENTRY, WEAK,
	WEAK_MS, WORLD_BITS,
} = direct;

const WIRE = 2, VIDEO = 2, START = 2, KEY = 1, FULL = 8;
const ABLE = TAKES | MOVABLE | DIRECT_MOVE;
let ids = 500;
const channel = (backlog = 0) => ({bufferedAmount: backlog, readyState: 'open', sent: [],
	send(bytes) { this.sent.push(bytes); }, close() {}});
// An open viewer of a link, as direct.js keeps one; `tree` is its last report.
const viewer = (made, id, more = {}) => {
	const peer = {id, open: true, dc: channel(), layer: 0, want: 0, burst: 0, slow: 0,
		skip: false, waitingKey: false, behindAt: -Infinity, since: clock, tree: null, ...more};
	made.peers.set(id, peer);
	return peer;
};
const link = (role, more = {}) => {
	const made = {id: ids++, role, state: 'live', peers: new Map(), refused: new Map(),
		layers: [direct.layerState(), direct.layerState()], upstream: 0, directBytes: 0, bytes: 0,
		outbox: [], reached: true, heardAt: clock, caps: BALANCE | MOVES, ...more};
	links.set(made.id, made);
	return made;
};
const picture = (flags, size = 1000) => {
	const bytes = new Uint8Array(3 + size);
	bytes.set([WIRE, VIDEO, flags]);
	return bytes;
};
// A report's entries as its source reads them: [id, parent, viewers, flags].
const read = (bytes) => {
	const view = new DataView(bytes.buffer), entries = [];
	for (let at = 4; at < bytes.length; at += TREE_ENTRY) {
		entries.push([view.getUint32(at, true), view.getUint32(at + 4, true), bytes[at + 8],
			bytes[at + 9]]);
	}
	return entries;
};

afterEach(() => {
	links.clear();
	forget();
});

test('a viewer is behind by time, not by a flat count of bytes', () => {
	const share = link('share');
	// A second and a half of the small layer at its largest; the relay's flat mark is two to
	// three seconds of it. A 960x540 one stays at the floor.
	assert.equal(direct.behindBytes(share, 0), WORLD_BITS / 8 * direct.BEHIND_S);
	assert.ok(direct.behindBytes(share, 0) > DROP / 2);
	share.width = 960;
	share.height = 540;
	assert.equal(direct.behindBytes(share, 0), DROP / 2);
	// A 1440p60 full layer: one big keyframe no longer counts as falling behind.
	share.ladder = {rungs: [{bitrate: 9400000}]};
	share.plan = {rung: 0, alias: false};
	assert.equal(direct.behindBytes(share, 1), (9400000 + direct.SOUND_BITS) / 8 * direct.BEHIND_S);
	assert.ok(direct.behindBytes(share, 1) > 3 * DROP);
	// A forwarder goes by what its source has sent it lately, and never past 4 x DROP.
	const pass = link('watch', {inPeak: 6000000});
	assert.equal(direct.behindBytes(pass, 1), 6000000 / 8 * direct.BEHIND_S);
	assert.equal(direct.behindBytes(pass, 0), WORLD_BITS / 8 * direct.BEHIND_S);
	pass.inPeak = 40000000;
	assert.equal(direct.behindBytes(pass, 1), 4 * DROP);

	const keeping = viewer(share, 1), behind = viewer(share, 2);
	keeping.dc.bufferedAmount = 200000;
	behind.dc.bufferedAmount = 300000;
	direct.fanout(share, picture(START | KEY));
	assert.equal(keeping.dc.sent.length, 1);
	assert.equal(behind.dc.sent.length, 0, 'skipped until it catches up');
	assert.equal(behind.behindAt, clock);
	assert.equal(keeping.behindAt, -Infinity);
	// Back under the mark is not enough: it gets pictures again, from a keyframe, only once its
	// channel is nearly empty, so it picks the stream up live.
	behind.dc.bufferedAmount = 100000;
	direct.fanout(share, picture(START | KEY));
	assert.equal(behind.dc.sent.length, 0, 'still draining');
	behind.dc.bufferedAmount = DROP / 2 / direct.LIVE_PART;
	direct.fanout(share, picture(START));
	assert.equal(behind.dc.sent.length, 0, 'waits for a keyframe');
	direct.fanout(share, picture(START | KEY));
	assert.equal(behind.dc.sent.length, 1, 'live again');
	// The same backlog on the full layer is nothing.
	const full = viewer(share, 3, {layer: 1, want: 1});
	full.dc.bufferedAmount = 300000;
	direct.fanout(share, picture(START | KEY | FULL));
	assert.equal(full.dc.sent.length, 1);
});

test('a source marks a viewer that fell behind as weak in its report, for a while', () => {
	const pass = link('watch');
	const fine = viewer(pass, 11), slow = viewer(pass, 12);
	fine.tree = [[11, 0, 0, ABLE]];
	slow.tree = [[12, 0, 1, ABLE], [13, 12, 0, ABLE]];
	slow.behindAt = clock - 1000;
	const flags = () => new Map(read(direct.treeBytes(pass)).map((entry) => [entry[0], entry[3]]));
	assert.equal(flags().get(12) & WEAK, WEAK);
	assert.equal(flags().get(11) & WEAK, 0);
	assert.equal(flags().get(13) & WEAK, 0, 'its own viewer is not, only badly placed');
	assert.equal(flags().get(0) & WEAK, 0);
	assert.deepEqual(slow.tree[0], [12, 0, 1, ABLE], 'the stored report is not changed');
	clock += WEAK_MS;
	assert.equal(flags().get(12) & WEAK, 0);
});

test('a viewer the stream reaches late says so, and takes nobody', () => {
	const pass = link('watch');
	const state = {steer: {worst: [0.1, 0.1, 0.1, 0.1, null, null, null, null]},
		time: {at: performance.timeOrigin + clock}};
	pass.timing = state;
	assert.equal(direct.accepting(pass), true);
	assert.equal(read(direct.treeBytes(pass))[0][3] & (WEAK | TAKES), TAKES);
	// Its third worst second of the last eight was past WEAK_NEED_MS.
	state.steer.worst = [0.5, 0.1, 0.45, 0.1, (WEAK_NEED_MS + 20) / 1000, 0.1, null, null];
	assert.equal(direct.accepting(pass), false);
	assert.equal(read(direct.treeBytes(pass))[0][3] & (WEAK | TAKES), WEAK);
	// One bad second is not lateness.
	state.steer.worst = [2, 0.1, 0.1, 0.1, 0.1, 0.1, null, null];
	assert.equal(direct.accepting(pass), true);
});

test('a viewer late only from the sharer\'s queue takes viewers, also just after it drained', () => {
	const late = {steer: {worst: [0.5, 0.5, 0.5, 0.5, null, null, null, null]},
		time: {at: performance.timeOrigin + clock}};
	const pass = link('watch', {timing: late, rise: {...riseState(), queued: true, at: clock}});
	assert.equal(direct.accepting(pass), true, 'the stream queues on its way');
	// The queue is gone, and its seconds are still in the lag.
	pass.rise.queued = false;
	clock += SYNC_WINDOW * 1000 - 1;
	late.time.at = performance.timeOrigin + clock;
	pass.heardAt = clock;
	assert.equal(direct.accepting(pass), true, 'it queued a moment ago');
	clock += 1;
	assert.equal(direct.accepting(pass), false, 'late for a cause of its own');
	// A forwarded watch's lateness is never the sharer's queue.
	const below = link('watch', {timing: late, forwarded: true, heardAt: clock,
		rise: {...riseState(), at: clock}});
	assert.equal(direct.accepting(below), false);
});

test('a viewer a move sent away that comes straight back has its place', () => {
	const share = link('share');
	assert.equal(direct.expected(share, 7), false, 'nobody it knows');
	share.cameFrom = new Map([[7, {from: 0, above: 0, at: clock}], [8, {from: 9, above: 0, at: clock}]]);
	assert.equal(direct.expected(share, 7), true);
	assert.equal(direct.expected(share, 8), false, 'one that was under someone else');
	clock += MOVE_GAP_MS;
	assert.equal(direct.expected(share, 7), false, 'long after its move');
	// One a planned move sent here is taken once, and nobody past MAX_DIRECT.
	share.invited = new Map([[8, clock + 1000], [9, clock + 1000]]);
	assert.equal(direct.expected(share, 8), true);
	assert.equal(direct.expected(share, 8), false);
	for (let id = 20; share.peers.size < MAX_DIRECT; id++) viewer(share, id);
	assert.equal(direct.expected(share, 9), false);
});

test('nobody new is sent to a weak viewer, or to anyone watching through one', () => {
	const share = link('share');
	const one = viewer(share, 21), two = viewer(share, 22);
	one.tree = [[21, 0, 1, ABLE | WEAK], [23, 21, 0, ABLE]];
	two.tree = [[22, 0, 0, ABLE]];
	assert.deepEqual(forwarders(share, 99, false), [22]);
	// The sharer's own word on a direct viewer counts the same.
	one.tree = [[21, 0, 1, ABLE], [23, 21, 0, ABLE]];
	assert.deepEqual(forwarders(share, 99, false).sort(), [21, 22, 23]);
	one.behindAt = clock - 1;
	assert.deepEqual(forwarders(share, 99, false), [22]);
});

test('the sharer moves a viewer out from under a weak source', () => {
	const share = link('share');
	const one = viewer(share, 31), two = viewer(share, 32), three = viewer(share, 35);
	one.tree = [[31, 0, 1, ABLE], [33, 31, 1, ABLE], [36, 33, 0, ABLE]];
	two.tree = [[32, 0, 1, ABLE], [34, 32, 0, ABLE]];
	three.tree = [[35, 0, 0, ABLE]];
	const moves = () => share.outbox.splice(0).filter((sent) => sent.signal === 'forward');
	direct.balance(share);
	clock += SETTLE_MS + 1000;
	// 31 falls behind: 33 watches through it, and 36 through 33.
	one.behindAt = clock;
	direct.balance(share);
	assert.deepEqual(moves(), [{to: 33, signal: 'forward', payload: {via: [35, 31]}}],
		'33 goes to 35, which has the most room, bringing 36 along; 31 stays where it is');
	// The reports catch up. The tree is a level deeper for it, and the move that takes that
	// level back off passes 31 over, empty as it is.
	one.tree = [[31, 0, 0, ABLE]];
	three.tree = [[35, 0, 1, ABLE], [33, 35, 1, ABLE], [36, 33, 0, ABLE]];
	clock += 6000;
	one.behindAt = clock;
	direct.balance(share);
	assert.deepEqual(moves(), [{to: 36, signal: 'forward', payload: {via: [32, 33]}}]);
});

test('a rescue goes to the sharer itself when it has a free place and nobody else has room', () => {
	const share = link('share');
	const one = viewer(share, 41);
	one.tree = [[41, 0, 1, ABLE | WEAK], [43, 41, 0, ABLE]];
	direct.balance(share);
	clock += SETTLE_MS + 1000;
	direct.balance(share);
	const sent = share.outbox.filter((each) => each.signal === 'forward');
	assert.deepEqual(sent, [{to: 43, signal: 'forward', payload: {via: [41]}}]);
});

test('a viewer sent to the relay is taken back after a minute, every time', () => {
	const share = link('share');
	direct.refuse(share, 51);
	assert.equal(direct.refusing(share, 51), true);
	assert.equal(direct.refusing(share, 52), false);
	clock += REFUSE_MS;
	assert.equal(direct.refusing(share, 51), false);
	direct.refuse(share, 51);
	clock += REFUSE_MS - 1;
	assert.equal(direct.refusing(share, 51), true);
	clock += 1;
	assert.equal(direct.refusing(share, 51), false, 'no longer the second time');
});
