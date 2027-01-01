// A stream's pictures on a lane of their own that gives up a message LIFE_MS after it was sent
// (pictures.js), as WebRTC gives up a lost video packet and asks for a keyframe: which messages
// go there, the switch at a keyframe and back, configurations on both channels taken once, and a
// viewer that lost some waiting for (and asking for) a keyframe, with the viewers under it.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 100000;
performance.now = () => clock;

const direct = await import('../../../web/js/engine/direct.js');
const pics = await import('../../../web/js/engine/pictures.js');
const {ACCEPTED, CONFIG, KEYS, KEY_ASK, links} = await import('../../../web/js/engine/state.js');

const WIRE = 2, VIDEO = 2, AUDIO = 3, START = 2, END = 4, KEY = 1;
const {PICS, PICTURES} = pics;
let ids = 1800;
const channel = (backlog = 0) => ({bufferedAmount: backlog, readyState: 'open', sent: [],
	send(bytes) { this.sent.push(Uint8Array.from(bytes)); }, close() { this.closed = true; }});
const link = (role, more = {}) => {
	const made = {id: ids++, role, state: 'live', peers: new Map(), refused: new Map(),
		layers: [direct.layerState(), direct.layerState(), direct.layerState()], upstream: 0,
		directBytes: 0, bytes: 0, outbox: [], reached: true, heardAt: clock, told: [0, 0, 0, 0],
		...more};
	links.set(made.id, made);
	return made;
};
const viewer = (made, id) => {
	const peer = {id, open: true, dc: channel(), layer: 0, want: 0, burst: 0, slow: 0,
		skip: false, waitingKey: false, behindAt: -Infinity, since: clock, tree: null};
	made.peers.set(id, peer);
	return peer;
};
// A viewer's picture lane at its source, spoken on.
const laned = (made, peer) => {
	const dc = channel();
	assert.equal(direct.attachPictures(made.id, peer.id, dc), true);
	dc.onmessage({data: new Uint8Array([WIRE, PICS, 0, 0]).buffer});
	return dc;
};
const picture = (flags, mark = 0, size = 20) => {
	const bytes = new Uint8Array(3 + size);
	bytes.set([WIRE, VIDEO, flags, mark]);
	return bytes;
};
const config = (mark) => new Uint8Array([WIRE, CONFIG, START | END, mark, 9, 9]);
// What a channel was sent: [kind, number or null, inner kind, its mark] each.
const sent = (dc) => dc.sent.map((bytes) => {
	const entry = pics.unwrap(bytes);
	return entry ? [PICS, entry[0], entry[1][1], entry[1][3]] : [bytes[1], null, bytes[1], bytes[3]];
});
// A watch that opens nothing (no keys): `unopened` counts what it would have opened.
const watcher = (more = {}) => link('watch', {direct: true, dc: channel(), parts: null,
	caps: KEYS, caps2: PICTURES, kit: {has: () => false, idOf: () => 0}, stash: [null, null],
	unopened: 0, needKey: false, picsHold: {parts: null}, picsConfig: -1, ...more});

afterEach(() => {
	links.clear();
	delete globalThis.__hywtMediaNoPicsOffer;
	clock = 100000;
});

test('a lane message is a numbered picture message or configuration, and nothing else', () => {
	const wrapped = pics.wrap(70000, picture(START | KEY, 5));
	const [number, message] = pics.unwrap(wrapped);
	assert.equal(number, 70000);
	assert.deepEqual([...message], [...picture(START | KEY, 5)]);
	assert.equal(pics.unwrap(pics.wrap(3, config(1)))[0], 3);
	const bad = (bytes) => assert.equal(pics.unwrap(Uint8Array.from(bytes)), null);
	bad([WIRE, PICS, 0, 0]);
	bad([...pics.wrap(1, new Uint8Array([WIRE, AUDIO, START | END, 1]))]);
	const flagged = pics.wrap(1, picture(START));
	flagged[2] = 1;
	bad([...flagged]);
});

test('a source offers PICTURES in ACCEPTED\'s second byte, unless a test makes it an older one',
	() => {
		const share = link('share');
		const peer = {id: 1, dc: channel(), open: false};
		share.peers.set(1, peer);
		direct.admit(share, peer);
		assert.equal(peer.dc.sent[0][1], ACCEPTED);
		assert.equal(peer.dc.sent[0][4], PICTURES | direct.SIZES);
		const voice = link('share', {voice: true});
		const listener = {id: 3, dc: channel(), open: false};
		voice.peers.set(3, listener);
		direct.admit(voice, listener);
		assert.equal(listener.dc.sent[0][4], direct.SIZES, 'a voice has no pictures');
		globalThis.__hywtMediaNoPicsOffer = true;
		const older = {id: 2, dc: channel(), open: false};
		share.peers.set(2, older);
		direct.admit(share, older);
		assert.equal(older.dc.sent[0][4], direct.SIZES);
		assert.equal(direct.attachPictures(share.id, 2, channel()), false, 'nor takes a lane');
		assert.equal(direct.attachPictures(share.id, 9, channel()), false);
	});

test('pictures go on a viewer\'s lane from the next keyframe on, and only there', () => {
	const share = link('share');
	const [older, peer] = [1, 2].map((id) => viewer(share, id));
	direct.fanout(share, config(1));
	direct.fanout(share, picture(START | END | KEY, 1));
	const dc = laned(share, peer);
	// Mid-chunk: the channel keeps the pictures until a keyframe.
	direct.fanout(share, picture(START | END, 2));
	direct.fanout(share, config(2));
	direct.fanout(share, picture(START | KEY, 3));
	direct.fanout(share, picture(END, 3));
	direct.fanout(share, picture(START | END, 4));
	assert.deepEqual(sent(older.dc).map(([kind, , , mark]) => [kind, mark]),
		[[CONFIG, 1], [VIDEO, 1], [VIDEO, 2], [CONFIG, 2], [VIDEO, 3], [VIDEO, 3], [VIDEO, 4]]);
	assert.deepEqual(sent(peer.dc), [[CONFIG, null, CONFIG, 1], [VIDEO, null, VIDEO, 1],
		[VIDEO, null, VIDEO, 2], [PICS, 0, CONFIG, 2]], 'the configuration numbered on both');
	assert.deepEqual(sent(dc), [[PICS, 0, CONFIG, 2], [PICS, 1, VIDEO, 3], [PICS, 2, VIDEO, 3],
		[PICS, 3, VIDEO, 4]]);
	// A behind viewer is judged by its lane's backlog.
	assert.equal(pics.picsBacklog(peer), 0);
	dc.bufferedAmount = 5000;
	assert.equal(pics.picsBacklog(peer), 5000);
});

test('a lane that closes sends the pictures back to the channel from the next keyframe', () => {
	const share = link('share');
	const peer = viewer(share, 2);
	direct.fanout(share, config(1));
	const dc = laned(share, peer);
	direct.fanout(share, picture(START | END | KEY, 1));
	direct.fanout(share, picture(START | END, 2));
	dc.onclose();
	assert.equal(peer.pics, null);
	direct.fanout(share, picture(START | END, 3));
	direct.fanout(share, picture(START | END | KEY, 4));
	assert.deepEqual(sent(peer.dc).map(([kind, , , mark]) => [kind, mark]),
		[[CONFIG, 1], [VIDEO, 4]], 'not the picture that needed the ones on the lane');
	assert.equal(sent(dc).length, 2);
	// A viewer that goes takes its lane with it.
	const other = viewer(share, 3);
	const lane = laned(share, other);
	direct.dropPeer(share, 3);
	assert.equal(lane.closed, true);
});

test('a viewer puts what comes back in turn, and gives a gap up once later ones waited HOLE_MS',
	() => {
		const watch = watcher();
		Object.assign(watch, {pics: channel(), picsSeq: -1, picsVideo: false, picsHeld: new Map()});
		const got = [];
		const take = (link, message, now, lost, number) => got.push([message[3], lost, number]);
		watch.parts = [new Uint8Array(1)];
		pics.picsIn(watch, pics.wrap(0, config(1)), clock, take);
		assert.ok(watch.parts, 'a configuration leaves the channel\'s picture alone');
		pics.picsIn(watch, pics.wrap(2, picture(END, 2)), clock, take);
		assert.deepEqual(got, [[1, 0, 0]], 'one that came before its turn waits');
		pics.picsIn(watch, pics.wrap(1, picture(START | KEY, 2)), clock, take);
		assert.equal(watch.parts, null, 'the lane\'s first picture ends the channel\'s half one');
		assert.deepEqual(got, [[1, 0, 0], [2, 0, 1], [2, 0, 2]], 'and goes on in turn');
		// 3 never comes: 5 and 4 wait for it HOLE_MS, then go on without it.
		pics.picsIn(watch, pics.wrap(5, picture(START | END, 5)), clock, take);
		clock += 100;
		pics.picsIn(watch, pics.wrap(4, picture(START | END, 4)), clock, take);
		pics.picsIn(watch, pics.wrap(4, picture(START | END, 4)), clock, take);
		assert.equal(got.length, 3);
		clock += pics.HOLE_MS - 100;
		pics.picsFlush(watch, clock, take);
		assert.deepEqual(got.slice(3), [[4, 1, 4], [5, 0, 5]]);
		pics.picsIn(watch, pics.wrap(3, picture(START | END, 3)), clock, take);
		assert.equal(got.length, 5, 'too late');
		assert.deepEqual(pics.picsStats(watch), {messages: 5, lost: 1, open: false});
		assert.equal(pics.picsCarry(watch), true);
		// With HELD_MOST waiting, the gap goes at once.
		for (let n = 7; n < 7 + pics.HELD_MOST; n++) {
			pics.picsIn(watch, pics.wrap(n, picture(START | END, 6)), clock, take);
		}
		assert.equal(got.length, 5 + pics.HELD_MOST);
		assert.equal(watch.picsHeld.size, 0);
	});

test('a configuration is taken once, from whichever channel brings it first', () => {
	const watch = watcher();
	Object.assign(watch, {pics: channel(), picsSeq: -1, picsVideo: false});
	const below = viewer(watch, 5);
	// One sent on the channel alone before the lane: taken.
	direct.arrived(watch, config(1));
	assert.equal(watch.unopened, 1);
	// Numbered 4 on both: the lane's copy first, the channel's dropped; then 9 the other way.
	direct.picsArrived(watch, config(2), clock, 0, 4);
	direct.arrived(watch, pics.wrap(4, config(2)));
	direct.arrived(watch, pics.wrap(9, config(3)));
	direct.picsArrived(watch, config(3), clock, 0, 9);
	assert.equal(watch.unopened, 3);
	assert.deepEqual(below.dc.sent.map((bytes) => [bytes[1], bytes[3]]),
		[[CONFIG, 1], [CONFIG, 2], [CONFIG, 3]], 'passed on once each');
	// An older numbered one the lane gave up, coming late on the channel, and one sent on the
	// channel alone before the lane opened: both older than what was taken.
	direct.arrived(watch, pics.wrap(6, config(4)));
	direct.arrived(watch, config(5));
	assert.equal(watch.unopened, 3);
	// Once the lane carries pictures, those still on the channel are old.
	direct.picsArrived(watch, picture(START | END | KEY, 1), clock, 0, 10);
	watch.picsVideo = true;
	direct.arrived(watch, picture(START | END, 7));
	assert.equal(watch.unopened, 4);
	direct.arrived(watch, new Uint8Array([WIRE, AUDIO, START | END, 1]));
	assert.equal(watch.unopened, 5, 'sound still comes on the channel');
});

test('a message given up costs the picture: the viewer and those under it wait for a keyframe',
	() => {
		const watch = watcher({layers: [direct.layerState(), direct.layerState(),
			direct.layerState()]});
		Object.assign(watch, {pics: channel(), picsSeq: -1, picsVideo: true});
		const below = viewer(watch, 5);
		direct.picsArrived(watch, picture(START | KEY, 1), clock, 0, 0);
		watch.picsHold.parts = [new Uint8Array(3)];
		assert.equal(watch.layers[0].cache.length, 1);
		direct.picsArrived(watch, picture(START | END, 2), clock, 1, 2);
		assert.equal(watch.needKey, true);
		assert.equal(watch.picsLost, 1);
		assert.deepEqual(watch.dc.sent.map((bytes) => [...bytes]), [[WIRE, KEY_ASK, 0, 0]],
			'it asks its source for a keyframe');
		assert.equal(below.waitingKey, true);
		assert.deepEqual(below.dc.sent.map((bytes) => bytes[3]), [1], 'nothing more passed on');
		direct.picsArrived(watch, picture(START | END | KEY, 3), clock, 0, 3);
		assert.deepEqual(below.dc.sent.map((bytes) => bytes[3]), [1, 3], 'until the keyframe');
	});
