// The full layer's forms on the direct path (direct.js): what a source offers, the requests it
// takes and counts for the sharer's worker, the layer a share moves each viewer to, the request
// that climbs the tree, and the layering a share's worker may choose (ladder.js).

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

const clock = 100000;
performance.now = () => clock;

const direct = await import('../../../web/js/engine/direct.js');
const {layerable} = await import('../../../web/js/engine/ladder.js');
const {FORMS, LAYERS, links} = await import('../../../web/js/engine/state.js');
const {BALANCE, MOVES, OWN_FULL, TREE_ENTRY} = direct;

const WIRE = 2, ACCEPTED = 0, CONFIG = 1, VIDEO = 2, LAYER = 5;
const KEY = 1, START = 2, END = 4, FULL = 8, STRONG = 16;
let ids = 700;
const channel = () => ({bufferedAmount: 0, readyState: 'open', sent: [],
	send(bytes) { this.sent.push(bytes); }, close() {}});
const viewer = (made, id, more = {}) => {
	const peer = {id, open: true, dc: channel(), layer: 0, want: 0, asked: 0, named: 0, burst: 0, slow: 0,
		skip: false, waitingKey: false, behindAt: -Infinity, since: clock, tree: null, window: 0,
		asks: 0, reports: 0, caps: 0, ...more};
	made.peers.set(id, peer);
	return peer;
};
const link = (role, more = {}) => {
	const made = {id: ids++, role, state: 'live', peers: new Map(), refused: new Map(),
		layers: [direct.layerState(), direct.layerState()], upstream: 0, directBytes: 0, bytes: 0,
		outbox: [], reached: true, heardAt: clock, caps: BALANCE | MOVES, told: [0, 0, 0, 0],
		...more};
	links.set(made.id, made);
	return made;
};
const message = (kind, flags, tag = 0) => new Uint8Array([WIRE, kind, flags, tag]);
const whole = START | END;
// What a viewer's channel was sent, as [kind, flags, tag] each.
const got = (peer) => peer.dc.sent.map((bytes) => [bytes[1], bytes[2], bytes[3]]);

afterEach(() => links.clear());

test('a source offers FORMS wherever it offers layers', () => {
	assert.equal(FORMS, 16);
	assert.equal(FORMS & (LAYERS | 2 | BALANCE | MOVES), 0, 'a bit of its own');
	const share = link('share');
	const peer = viewer(share, 1, {open: false});
	direct.admit(share, peer);
	assert.equal(peer.dc.sent[0][1], ACCEPTED);
	assert.equal(peer.dc.sent[0][3] & (LAYERS | FORMS), LAYERS | FORMS);
	const forwarder = link('watch', {tree: true});
	const below = viewer(forwarder, 2, {open: false});
	direct.admit(forwarder, below);
	assert.equal(below.dc.sent[0][3] & (LAYERS | FORMS), LAYERS | FORMS);
	const leafless = link('watch', {tree: false});
	const alone = viewer(leafless, 3, {open: false});
	direct.admit(leafless, alone);
	assert.equal(alone.dc.sent[0][3] & (LAYERS | FORMS), 0);
});

test('a share takes requests 0 to 3, counts each kind for its worker, and refuses the rest', () => {
	const posted = [];
	const share = link('share', {worker: {postMessage: (data) => posted.push(data)}});
	const peers = [1, 2, 3, 4].map((id) => viewer(share, id));
	peers.forEach((peer, at) => direct.fromViewer(share, peer, message(LAYER, 0, at).buffer));
	assert.deepEqual(peers.map((peer) => [peer.asked, peer.want]), [[0, 0], [1, 1], [2, 2], [3, 3]]);
	assert.deepEqual(posted.at(-1), {type: 'direct', viewers: 4, full: 3, plain: 2, stepped: 1});
	assert.deepEqual(share.told, [4, 3, 2, 1]);
	// The same counts again are not posted; a change in any one is.
	const before = posted.length;
	direct.refresh(share);
	assert.equal(posted.length, before);
	direct.fromViewer(share, peers[3], message(LAYER, 0, 2).buffer);
	assert.deepEqual(posted.at(-1), {type: 'direct', viewers: 4, full: 3, plain: 2, stepped: 0});
	direct.fromViewer(share, peers[0], message(LAYER, 0, 4).buffer);
	assert.equal(peers[0].demoted, true);
});

test('a request with ASK_IF names a form and asks for nothing', () => {
	const forwarder = link('watch', {tree: true});
	const [one, two, three] = [1, 2, 3].map((id) => viewer(forwarder, id));
	direct.fromViewer(forwarder, one, message(LAYER, 0, 4 | 2).buffer);
	direct.fromViewer(forwarder, two, message(LAYER, 0, 1).buffer);
	assert.deepEqual([one.asked, one.named, two.asked, two.named], [0, 2, 1, 1]);
	// What the forwarder's own request is made of: something wants the layer, and in form 2.
	assert.deepEqual([direct.wantsFull(forwarder), direct.namedBelow(forwarder)], [1, 2]);
	direct.fromViewer(forwarder, two, message(LAYER, 0, 0).buffer);
	assert.deepEqual([direct.wantsFull(forwarder), direct.namedBelow(forwarder)], [0, 2]);
	direct.fromViewer(forwarder, three, message(LAYER, 0, 4 | 3).buffer);
	assert.deepEqual([direct.wantsFull(forwarder), direct.namedBelow(forwarder)], [0, 3]);
	// A share keeps such a viewer on the world layer and counts no request of its.
	const posted = [];
	const share = link('share', {worker: {postMessage: (data) => posted.push(data)}});
	const peer = viewer(share, 4, {want: 2, asked: 2, named: 2});
	direct.fromViewer(share, peer, message(LAYER, 0, 4 | 2).buffer);
	assert.deepEqual([peer.want, peer.asked, peer.named], [0, 0, 2]);
	assert.deepEqual(posted.at(-1), {type: 'direct', viewers: 1, full: 0, plain: 0, stepped: 0});
	// ASK_IF with no form to name, or anything past it, is refused like any other message.
	for (const value of [4, 5, 8]) {
		const odd = viewer(share, 10 + value);
		direct.fromViewer(share, odd, message(LAYER, 0, value).buffer);
		assert.equal(odd.demoted, true, String(value));
	}
});

test('a share moves a viewer that asked for H.264 off a strong full layer and back', () => {
	const share = link('share');
	const plain = viewer(share, 1, {want: 2, asked: 2});
	const full = viewer(share, 2, {want: 1, asked: 1});
	direct.fanout(share, message(CONFIG, whole, 1));
	direct.fanout(share, message(VIDEO, whole | KEY, 2));
	direct.fanout(share, message(CONFIG, whole | FULL | STRONG, 3));
	direct.fanout(share, message(VIDEO, whole | FULL | KEY, 4));
	assert.equal(direct.targetLayer(share, plain), 0);
	assert.equal(direct.targetLayer(share, full), 1);
	assert.deepEqual([plain.layer, full.layer], [0, 1]);
	assert.deepEqual(got(full).slice(-2), [[CONFIG, whole | FULL | STRONG, 3],
		[VIDEO, whole | FULL | KEY, 4]]);
	assert.ok(got(plain).every(([, flags]) => !(flags & FULL)), 'nothing of the strong layer');
	// A plain configuration: it moves at that layer's keyframe.
	direct.fanout(share, message(CONFIG, whole | FULL, 5));
	direct.fanout(share, message(VIDEO, whole | FULL | KEY, 6));
	direct.fanout(share, message(VIDEO, whole | FULL, 7));
	assert.equal(plain.layer, 1);
	assert.deepEqual(got(plain).slice(-3), [[CONFIG, whole | FULL, 5],
		[VIDEO, whole | FULL | KEY, 6], [VIDEO, whole | FULL, 7]]);
	// It turns strong again: the configuration is not sent to it, nor its pictures, and at the
	// next chunk it is back on the world layer from that layer's cache.
	const mark = plain.dc.sent.length;
	direct.fanout(share, message(CONFIG, whole | FULL | STRONG, 8));
	direct.fanout(share, message(VIDEO, whole | FULL | KEY, 9));
	assert.equal(plain.layer, 0);
	assert.deepEqual(got(plain).slice(mark), [[CONFIG, whole, 1], [VIDEO, whole | KEY, 2]]);
});

test('pictures on their way when nobody watches any more are not kept for whoever comes next', () => {
	const share = link('share');
	const peer = viewer(share, 1, {want: 2, asked: 2});
	direct.fanout(share, message(CONFIG, whole, 1));
	direct.fanout(share, message(VIDEO, whole | KEY, 2));
	direct.fanout(share, message(CONFIG, whole | FULL, 3));
	direct.fanout(share, message(VIDEO, whole | FULL | KEY, 4));
	assert.equal(peer.layer, 1);
	// It leaves the full layer. The worker, which hears of it a moment later, still sends some.
	direct.fromViewer(share, peer, message(LAYER, 0, 0).buffer);
	direct.fanout(share, message(VIDEO, whole | FULL | KEY, 5));
	direct.fanout(share, message(VIDEO, whole | FULL, 6));
	direct.fanout(share, message(VIDEO, whole, 7));
	assert.equal(peer.layer, 0);
	// Back much later, it keeps the world layer's picture until the full layer's next keyframe.
	const mark = peer.dc.sent.length;
	direct.fromViewer(share, peer, message(LAYER, 0, 2).buffer);
	direct.fanout(share, message(VIDEO, whole, 8));
	assert.deepEqual(got(peer).slice(mark), [[VIDEO, whole, 8]]);
	direct.fanout(share, message(VIDEO, whole | FULL | KEY, 9));
	assert.deepEqual(got(peer).slice(mark + 1), [[CONFIG, whole | FULL, 3],
		[VIDEO, whole | FULL | KEY, 9]]);
	// The same for the world layer once the last viewer is gone.
	share.peers.delete(1);
	direct.refresh(share);
	direct.fanout(share, message(VIDEO, whole | KEY, 10));
	const next = viewer(share, 2, {open: false});
	direct.admit(share, next);
	assert.deepEqual(got(next).slice(1), [[CONFIG, whole, 1]]);
	assert.ok(next.waitingKey);
});

test('a forwarder\'s viewers follow the layer it receives, strong or not', () => {
	const forwarder = link('watch', {tree: true});
	const below = viewer(forwarder, 1, {want: 0, asked: 2});
	direct.fanout(forwarder, message(CONFIG, whole | FULL | STRONG, 1));
	direct.fanout(forwarder, message(VIDEO, whole | FULL | KEY, 2));
	assert.equal(below.layer, 1);
	assert.deepEqual(got(below), [[CONFIG, whole | FULL | STRONG, 1], [VIDEO, whole | FULL | KEY, 2]]);
});

test('a forwarder asks for the highest request among the viewers it serves', () => {
	const forwarder = link('watch', {tree: true});
	assert.equal(direct.wantsFull(forwarder), 0);
	viewer(forwarder, 1, {asked: 0});
	viewer(forwarder, 2, {asked: 3});
	viewer(forwarder, 3, {asked: 2});
	assert.equal(direct.wantsFull(forwarder), 3);
	viewer(forwarder, 4, {asked: 3, open: false});
	forwarder.peers.get(2).open = false;
	assert.equal(direct.wantsFull(forwarder), 2);
	forwarder.tree = false;
	assert.equal(direct.wantsFull(forwarder), 0);
});

test('a watch that does not take the full layer does not report it watches full screen', () => {
	const watch = link('watch', {leaf: true, fullScreen: true, form: 1, fullRefused: false,
		caps: BALANCE | MOVES});
	const flags = () => direct.treeBytes(watch)[4 + TREE_ENTRY - 1];
	assert.equal(flags() & OWN_FULL, OWN_FULL);
	watch.form = 0;
	assert.equal(flags() & OWN_FULL, 0);
	Object.assign(watch, {form: 3, fullRefused: true});
	assert.equal(flags() & OWN_FULL, 0);
	watch.fullRefused = false;
	assert.equal(flags() & OWN_FULL, OWN_FULL);
});

test('a forwarded watch that does not take the full layer stays with its forwarder', () => {
	// Moving it would be the tree's to plan: on its own it would circle the forwarders.
	for (const more of [{form: 0}, {form: 3, fullRefused: true}, {form: 2, strongIn: true}]) {
		const watch = link('watch', {direct: true, forwarded: true, fullRefused: false,
			strongIn: false, orphan: '', tickedAt: clock, beats: false, holdSince: 0, ...more});
		direct.watchDirect(watch);
		assert.equal(watch.orphan, '');
	}
});

test('a plan is layered only where it costs the sharer no GPU encoder', () => {
	// [with the mode, on the GPU, on the GPU with the mode]
	assert.equal(layerable(true, false, false), true, 'no GPU encoder: software either way');
	assert.equal(layerable(true, true, true), true, 'the GPU encodes it with the mode');
	assert.equal(layerable(true, true, false), false, 'the mode would cost the GPU encoder');
	assert.equal(layerable(false, false, false), false);
	assert.equal(layerable(false, true, true), false);
});
