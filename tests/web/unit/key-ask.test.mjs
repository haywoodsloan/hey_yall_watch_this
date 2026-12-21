// A viewer that lost its place asks for a keyframe instead of waiting for the next one the
// sharer makes by itself, which on a still desktop can be half a minute away (Dec 21): the
// source asks for one when a viewer it drained is waiting, a watch asks when it cannot decode,
// and the ask passes up through forwarders to the sharer's worker, at most once a second.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 100000;
performance.now = () => clock;

const direct = await import('../../../web/js/engine/direct.js');
const {forget} = await import('../../../web/js/engine/capacity.js');
const {CONVERTED} = await import('../../../web/js/engine/convert.js');
const {handle} = await import('../../../web/js/engine/watch.js');
const {
	ACCEPTED, CONVERTS, FORMS, KEYS, KEY_ASK, KEY_ASK_MS, LAYER, LAYERS, links,
} = await import('../../../web/js/engine/state.js');
const {BALANCE, DROP, MOVES} = direct;

const WIRE = 2, VIDEO = 2, START = 2, KEY = 1, FULL = 8;
const ASK = [WIRE, KEY_ASK, 0, 0];
let ids = 700;
const channel = (backlog = 0) => ({bufferedAmount: backlog, readyState: 'open', sent: [],
	send(bytes) { this.sent.push([...bytes]); }, close() {}});
const viewer = (made, id, more = {}) => {
	const peer = {id, open: true, dc: channel(), layer: 0, want: 0, burst: 0, slow: 0,
		skip: false, waitingKey: false, behindAt: -Infinity, since: clock, tree: null, window: 0,
		asks: 0, reports: 0, caps: LAYERS | FORMS | BALANCE | CONVERTS | KEYS | MOVES, ...more};
	made.peers.set(id, peer);
	return peer;
};
// A sharer's link, whose worker's messages are kept, or a watch's with its own channel up.
const link = (role, more = {}) => {
	const posted = [];
	const made = {id: ids++, role, state: 'live', peers: new Map(), refused: new Map(),
		layers: [direct.layerState(), direct.layerState(), direct.layerState()], upstream: 0,
		directBytes: 0, bytes: 0, outbox: [], reached: true, heardAt: clock, told: [],
		worker: role === 'share' ? {posted, postMessage(message) { posted.push(message); }} : null,
		posted, ...more};
	links.set(made.id, made);
	return made;
};
const watching = (more = {}) => link('watch', {direct: true, dc: channel(), ws: null,
	caps: LAYERS | FORMS | BALANCE | CONVERTS | KEYS, tree: true, ...more});
const picture = (flags, size = 1000) => {
	const bytes = new Uint8Array(3 + size);
	bytes.set([WIRE, VIDEO, flags]);
	return bytes;
};
const keys = (made) => made.posted.filter((message) => message.type === 'key');

afterEach(() => {
	links.clear();
	forget();
});

test('a source offers KEYS, and one that did not is never asked', () => {
	const share = link('share');
	const peer = {id: 1, dc: channel(), open: false};
	share.peers.set(1, peer);
	direct.admit(share, peer);
	const [accepted] = peer.dc.sent;
	assert.equal(accepted[1], ACCEPTED);
	assert.ok(accepted[3] & KEYS);
	// A watch under a source that did not offer it waits as before.
	const older = watching({caps: LAYERS | FORMS});
	direct.askKey(older);
	assert.equal(older.dc.sent.length, 0);
});

test('a watch on the relay asks it for a keyframe once it offers KEYS, at most once a second', () => {
	// The relay passes the ask on to the sharer, as a WebRTC media server passes on a picture
	// loss indication (media_relay.py's KIND_KEY_ASK).
	const socket = () => ({...channel(), readyState: 1});
	const relay = socket();
	const watch = link('watch', {ws: relay, caps: LAYERS | FORMS | KEYS});
	direct.askKey(watch);
	assert.deepEqual(relay.sent, [ASK]);
	direct.askKey(watch);
	assert.equal(relay.sent.length, 1);
	clock += KEY_ASK_MS;
	direct.askKey(watch);
	assert.equal(relay.sent.length, 2);
	// A relay from before, or a socket that is not open, is never asked.
	const older = link('watch', {ws: socket(), caps: LAYERS | FORMS});
	direct.askKey(older);
	assert.equal(older.ws.sent.length, 0);
	const closing = link('watch', {ws: {...socket(), readyState: 2}, caps: LAYERS | FORMS | KEYS});
	direct.askKey(closing);
	assert.equal(closing.ws.sent.length, 0);
});

test('a drained viewer waiting for a keyframe has its source ask for one, once a second', () => {
	const share = link('share'), behind = viewer(share, 1);
	behind.dc.bufferedAmount = 4 * DROP;
	direct.fanout(share, picture(START | KEY));
	assert.equal(behind.draining, true);
	assert.equal(keys(share).length, 0, 'not while it drains: a keyframe would only add to it');
	behind.dc.bufferedAmount = 0;
	direct.fanout(share, picture(START));
	assert.equal(behind.dc.sent.length, 0, 'waits for a keyframe');
	assert.deepEqual(keys(share), [{type: 'key', full: false}]);
	clock += KEY_ASK_MS - 1;
	direct.fanout(share, picture(START));
	assert.equal(keys(share).length, 1, 'no faster than once a KEY_ASK_MS');
	clock += 1;
	direct.fanout(share, picture(START));
	assert.equal(keys(share).length, 2);
	direct.fanout(share, picture(START | KEY));
	assert.equal(behind.dc.sent.length, 1, 'live again at the keyframe');
	// The full layer's viewer asks for the full layer's.
	const full = viewer(share, 2, {layer: 1, want: 1, skip: true, waitingKey: true});
	clock += KEY_ASK_MS;
	direct.fanout(share, picture(START | FULL));
	assert.equal(full.dc.sent.length, 0);
	assert.deepEqual(keys(share).at(-1), {type: 'key', full: true});
});

test('a viewer\'s ask reaches the sharer\'s worker through a forwarder', () => {
	const share = link('share'), peer = viewer(share, 1, {layer: 1});
	direct.fromViewer(share, peer, new Uint8Array(ASK).buffer);
	assert.deepEqual(keys(share), [{type: 'key', full: true}]);
	assert.equal(peer.demoted, undefined);
	// A forwarder passes its viewer's ask up its own channel; a converter makes its own.
	const pass = watching({conv: {wantKey: false}}), below = viewer(pass, 2, {layer: 0});
	direct.fromViewer(pass, below, new Uint8Array(ASK).buffer);
	assert.deepEqual(pass.dc.sent, [ASK]);
	const converted = viewer(pass, 3, {layer: CONVERTED});
	direct.fromViewer(pass, converted, new Uint8Array(ASK).buffer);
	assert.equal(pass.conv.wantKey, true);
	assert.equal(pass.dc.sent.length, 1);
});

test('an ask from a viewer that was not offered KEYS, or a malformed one, goes to the relay', () => {
	const share = link('share');
	const old = viewer(share, 1, {caps: LAYERS | FORMS});
	direct.fromViewer(share, old, new Uint8Array(ASK).buffer);
	assert.equal(old.demoted, true);
	const odd = viewer(share, 2);
	direct.fromViewer(share, odd, new Uint8Array([WIRE, KEY_ASK, 0, 1]).buffer);
	assert.equal(odd.demoted, true);
	assert.equal(keys(share).length, 0);
	// Past LAYER_RATE a second, asks are let go: after a network cut a viewer's channel lets
	// everything it held back through at once. Its layer requests still count on their own.
	const busy = viewer(share, 3);
	for (let i = 0; i < 3 * direct.LAYER_RATE; i++) {
		direct.fromViewer(share, busy, new Uint8Array(ASK).buffer);
	}
	assert.equal(busy.demoted, undefined);
	for (let i = 0; i < direct.LAYER_RATE; i++) {
		direct.fromViewer(share, busy, new Uint8Array([WIRE, LAYER, 0, i % 2]).buffer);
	}
	assert.equal(busy.demoted, undefined);
	direct.fromViewer(share, busy, new Uint8Array([WIRE, LAYER, 0, 0]).buffer);
	assert.equal(busy.demoted, true);
});

test('a watch that cannot decode asks its source for a keyframe while it waits', () => {
	const watch = watching({form: 1, queue: [], videoOff: false, layer: 0, needKey: true,
		uploaded: 0, skipped: 0});
	const decoded = [];
	watch.videoDecoder = {state: 'configured', decodeQueueSize: 0, decode(chunk) {
		decoded.push(chunk.type);
	}};
	globalThis.EncodedVideoChunk = class { constructor(init) { this.type = init.type; } };
	const plain = new Uint8Array(16);
	handle(watch, VIDEO, 0, plain);
	assert.deepEqual(watch.dc.sent, [ASK]);
	assert.deepEqual(decoded, []);
	handle(watch, VIDEO, 0, plain);
	assert.equal(watch.dc.sent.length, 1, 'once a KEY_ASK_MS');
	handle(watch, VIDEO, KEY, plain);
	assert.deepEqual(decoded, ['key']);
	assert.equal(watch.needKey, false);
	// A decoder that fell behind asks at once.
	clock += KEY_ASK_MS;
	globalThis.__hywtMediaDecodeQueue = 9;
	try {
		handle(watch, VIDEO, 0, plain);
	} finally {
		delete globalThis.__hywtMediaDecodeQueue;
	}
	assert.equal(watch.needKey, true);
	assert.equal(watch.dc.sent.length, 2);
});
