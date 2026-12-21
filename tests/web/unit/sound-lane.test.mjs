// A stream's sound on a lane of its own (lane.js), as WebRTC sends a call's sound beside its
// video: it never waits behind pictures, is never sent twice, goes with the packet before it to
// a viewer that lost some (RED), and what both copies lost is covered (watch.js's `conceal`)
// rather than spliced shut.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 100000;
performance.now = () => clock;

const direct = await import('../../../web/js/engine/direct.js');
const lane = await import('../../../web/js/engine/lane.js');
const {conceal, leadSlot} = await import('../../../web/js/engine/watch.js');
const {APART, ACCEPTED, links} = await import('../../../web/js/engine/state.js');

const WIRE = 2, VIDEO = 2, AUDIO = 3, START = 2, END = 4, KEY = 1;
const {SOUNDS} = lane;
let ids = 1300;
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
// A viewer's lane at its source, spoken on (`lossy` says it lost sound lately).
const laned = (made, peer, lossy = 0) => {
	const dc = channel();
	assert.equal(direct.attachSound(made.id, peer.id, dc), true);
	dc.onmessage({data: new Uint8Array([WIRE, SOUNDS, 0, lossy]).buffer});
	return dc;
};
const sound = (n) => new Uint8Array([WIRE, AUDIO, START | END, n, n, n]);
const picture = (flags, size = 100) => {
	const bytes = new Uint8Array(3 + size);
	bytes.set([WIRE, VIDEO, flags]);
	return bytes;
};
// The sounds in each lane message a channel was sent: [[number, fourth byte], ...] a message.
const onLane = (dc) => dc.sent.map((bytes) => lane.unpack(bytes)
	.map(([number, bytes]) => [number, bytes[3]]));
const kinds = (dc) => dc.sent.map((bytes) => bytes[1]);

afterEach(() => {
	links.clear();
	delete globalThis.__hywtMediaNoApart;
	clock = 100000;
});

test('a lane message holds one or two whole sounds, numbered upwards, and nothing else', () => {
	const packed = lane.pack([[7, sound(1)], [8, sound(2)]]);
	assert.deepEqual(lane.unpack(packed).map(([n, bytes]) => [n, [...bytes]]),
		[[7, [...sound(1)]], [8, [...sound(2)]]]);
	const bad = (bytes) => assert.equal(lane.unpack(Uint8Array.from(bytes)), null);
	bad([WIRE, SOUNDS, 0, 0]);
	bad([...packed.subarray(0, packed.length - 1)]);
	bad([...packed, 0]);
	bad([...lane.pack([[8, sound(1)], [7, sound(2)]])]);
	bad([...lane.pack([[1, sound(1)], [2, sound(2)], [3, sound(3)]])]);
	bad([...lane.pack([[1, picture(START | END, 3)]])]);
	bad([...lane.pack([[1, Uint8Array.from([WIRE, AUDIO, START, 1, 1, 1])]])]);
	const flagged = lane.pack([[1, sound(1)]]);
	flagged[2] = 1;
	bad([...flagged]);
});

test('a source offers APART, unless a test makes it one from before the lane', () => {
	const share = link('share');
	const peer = {id: 1, dc: channel(), open: false};
	share.peers.set(1, peer);
	direct.admit(share, peer);
	assert.equal(peer.dc.sent[0][1], ACCEPTED);
	assert.ok(peer.dc.sent[0][3] & APART);
	globalThis.__hywtMediaNoApart = true;
	const older = {id: 2, dc: channel(), open: false};
	share.peers.set(2, older);
	direct.admit(share, older);
	assert.equal(older.dc.sent[0][3] & APART, 0);
	assert.equal(direct.attachSound(share.id, 2, channel()), false, 'nor takes a lane');
});

test('sound goes on the lane of a viewer that spoke on it, and only there', () => {
	const share = link('share');
	const [laneless, waiting, talking] = [1, 2, 3].map((id) => viewer(share, id));
	const quiet = channel();
	assert.equal(direct.attachSound(share.id, 2, quiet), true);
	const talked = laned(share, talking);
	assert.equal(direct.attachSound(share.id, 3, channel()), false, 'one lane a viewer');
	assert.equal(direct.attachSound(share.id, 9, channel()), false, 'only for a viewer it serves');
	direct.fanout(share, sound(1));
	direct.fanout(share, sound(2));
	assert.deepEqual(kinds(laneless.dc), [AUDIO, AUDIO]);
	assert.deepEqual(kinds(waiting.dc), [AUDIO, AUDIO], 'a lane not yet spoken on is not used');
	assert.deepEqual(quiet.sent, []);
	assert.deepEqual(kinds(talking.dc), [], 'nothing on the stream\'s channel');
	assert.deepEqual(onLane(talked), [[[1, 1]], [[2, 2]]]);
	assert.equal(share.directBytes, laneless.dc.sent.length * 6 * 2 + 2 * (4 + 6 + 6));
	// Pictures still go on the stream's channel.
	direct.fanout(share, picture(START | END | KEY));
	assert.deepEqual(kinds(talking.dc), [VIDEO]);
	// A lane the viewer closed sends its sound back to the stream's channel.
	talked.onclose();
	direct.fanout(share, sound(3));
	assert.deepEqual(kinds(talking.dc), [VIDEO, AUDIO]);
});

test('a viewer that lost sound gets each packet with the one before it, for RED_MS', () => {
	const share = link('share');
	const peer = viewer(share, 1);
	direct.fanout(share, sound(1));
	const dc = laned(share, peer, 1);
	// The first on the lane goes alone: the one before went on the stream's channel.
	direct.fanout(share, sound(2));
	direct.fanout(share, sound(3));
	assert.deepEqual(onLane(dc), [[[2, 2]], [[2, 2], [3, 3]]]);
	clock += lane.RED_MS;
	direct.fanout(share, sound(4));
	assert.deepEqual(onLane(dc).at(-1), [[4, 4]], 'and alone again once the loss is past');
	// Saying it lost some again turns it back on.
	dc.onmessage({data: new Uint8Array([WIRE, SOUNDS, 0, 1]).buffer});
	direct.fanout(share, sound(5));
	assert.deepEqual(onLane(dc).at(-1), [[4, 4], [5, 5]]);
	// But not while the link is short of room: more would only lose more.
	peer.draining = true;
	direct.fanout(share, sound(6));
	assert.deepEqual(onLane(dc).at(-1), [[6, 6]]);
	peer.draining = false;
	dc.bufferedAmount = lane.RED_ROOM;
	direct.fanout(share, sound(7));
	assert.deepEqual(onLane(dc).at(-1), [[7, 7]]);
	dc.bufferedAmount = 0;
	direct.fanout(share, sound(8));
	assert.deepEqual(onLane(dc).at(-1), [[7, 7], [8, 8]]);
});

test('a lane backed up past QUEUED skips sound rather than sending it stale', () => {
	const share = link('share');
	const peer = viewer(share, 1);
	const dc = laned(share, peer);
	dc.bufferedAmount = lane.QUEUED + 1;
	direct.fanout(share, sound(1));
	assert.deepEqual(dc.sent, []);
	assert.deepEqual(peer.dc.sent, [], 'nor sends it the other way');
	dc.bufferedAmount = 0;
	direct.fanout(share, sound(2));
	assert.deepEqual(onLane(dc), [[[2, 2]]]);
});

test('a viewer says at most RATE things a second on its lane', () => {
	const share = link('share');
	const peer = viewer(share, 1);
	const dc = channel();
	direct.attachSound(share.id, 1, dc);
	for (let i = 0; i < lane.RATE; i++) dc.onmessage({data: new Uint8Array([9]).buffer});
	dc.onmessage({data: new Uint8Array([WIRE, SOUNDS, 0, 0]).buffer});
	assert.equal(peer.laneOn, false, 'past its rate it is let go');
	clock += 1000;
	dc.onmessage({data: new Uint8Array([WIRE, SOUNDS, 0, 0]).buffer});
	assert.equal(peer.laneOn, true);
});

test('a viewer that goes takes its lane with it', () => {
	const share = link('share');
	const peer = viewer(share, 1);
	const dc = laned(share, peer);
	direct.dropPeer(share, 1);
	assert.equal(dc.closed, true);
	assert.equal(peer.lane, null);
});

test('a viewer plays each sound once and in turn, and hears how many were lost before it', () => {
	const watch = {bytes: 0};
	const got = [];
	const deliver = (made, bytes, now, lost) => got.push([bytes[3], lost]);
	lane.closeLane(watch);
	const message = (...entries) => lane.pack(entries.map((n) => [n, sound(n)]));
	lane.laneIn(watch, message(1), clock, deliver);
	lane.laneIn(watch, message(1, 2), clock, deliver);
	lane.laneIn(watch, message(4), clock, deliver);
	lane.laneIn(watch, message(4, 5), clock, deliver);
	// 6 and 7 lost with their message, and 7 saved by the next one's second copy; then 3,
	// coming after 4 was played, is too late.
	lane.laneIn(watch, message(7, 8), clock, deliver);
	lane.laneIn(watch, message(3), clock, deliver);
	assert.deepEqual(got, [[1, 0], [2, 0], [4, 1], [5, 0], [7, 1], [8, 0]]);
	assert.deepEqual(lane.laneStats(watch), {sounds: 6, lost: 2, saved: 1, open: false});
	assert.equal(watch.laneLostAt, clock, 'it says so on its lane for LOSS_MS');
	assert.equal(watch.bytes, [1, 2, 1, 2, 2, 1].reduce((total, n) => total + 4 + n * 12, 0));
});

test('a viewer speaks on its lane every SAY_MS, saying whether it lost sound lately', () => {
	const dc = channel(), lanePipe = channel();
	const watch = {dc, sharer: 4, stream: '4:screen'};
	lane.closeLane(watch);
	Object.assign(watch, {lane: lanePipe, laneFor: dc});
	lane.laneTick(watch, true, clock, () => {});
	assert.deepEqual(lanePipe.sent.map((bytes) => [...bytes]), [[WIRE, SOUNDS, 0, 0]]);
	lane.laneTick(watch, true, clock + 500, () => {});
	assert.equal(lanePipe.sent.length, 1);
	watch.laneLostAt = clock + 900;
	lane.laneTick(watch, true, clock + lane.SAY_MS, () => {});
	assert.deepEqual([...lanePipe.sent[1]], [WIRE, SOUNDS, 0, 1]);
	lane.laneTick(watch, true, clock + 900 + lane.LOSS_MS, () => {});
	assert.deepEqual([...lanePipe.sent[2]], [WIRE, SOUNDS, 0, 0]);
	// A lane goes with the stream's channel it was opened beside.
	watch.dc = channel();
	lane.laneTick(watch, false, clock + 20000, () => {});
	assert.equal(watch.lane, null);
	assert.equal(lanePipe.closed, true);
});

test('once the lane carries sound, sound still on the stream\'s channel is old and dropped', () => {
	const watch = link('watch', {direct: true, dc: channel(), parts: null, caps: APART,
		kit: {has: () => false, idOf: () => 0}, stash: [null, null], unopened: 0});
	const below = viewer(watch, 2);
	direct.arrived(watch, sound(1));
	assert.equal(watch.unopened, 1, 'opened as before');
	assert.deepEqual(kinds(below.dc), [AUDIO]);
	lane.closeLane(watch);
	Object.assign(watch, {lane: channel(), laneFor: watch.dc, laneSeq: 1});
	direct.laneArrived(watch, sound(2), clock, 0);
	assert.equal(watch.unopened, 2);
	direct.arrived(watch, sound(1));
	assert.equal(watch.unopened, 2, 'not opened');
	assert.deepEqual(kinds(below.dc), [AUDIO, AUDIO], 'nor passed on');
});

test('a forwarder holds a lane sound for its viewers\' channels until a picture\'s last part', () => {
	const watch = link('watch', {direct: true, dc: channel(), parts: null});
	const [plain, laneful] = [2, 3].map((id) => viewer(watch, id));
	const dc = laned(watch, laneful);
	watch.layers[0].keyed = true;
	// The first of a picture's two parts went on, and a sound came on the lane meanwhile.
	direct.fanout(watch, picture(START | KEY));
	watch.parts = [new Uint8Array(1)];
	direct.sound(watch, sound(1));
	assert.deepEqual(onLane(dc), [[[1, 1]]], 'on a lane at once');
	assert.deepEqual(kinds(plain.dc), [VIDEO], 'but not between the picture\'s parts');
	assert.equal(watch.layers[0].cache.length, 1);
	watch.parts = null;
	direct.fanout(watch, picture(END));
	direct.flushSounds(watch);
	assert.deepEqual(kinds(plain.dc), [VIDEO, VIDEO, AUDIO]);
	assert.deepEqual(watch.layers[0].cache.map((bytes) => bytes[1]), [VIDEO, VIDEO, AUDIO]);
	assert.deepEqual(kinds(laneful.dc), [VIDEO, VIDEO], 'once');
	// Sound it lost itself leaves a gap in its own count, which its lane viewers hide too.
	direct.sound(watch, sound(2), 2);
	assert.deepEqual(onLane(dc).at(-1), [[4, 2]]);
});

test('sound lost on the lane leaves its gap in place: the sound after it is not spliced on', () => {
	const watch = {anchor: 0, next: 10.18, missed: null, catchUp: false, lead: 0};
	assert.equal(leadSlot({...watch}, 10, 10.2, 0.02).at, 10.18, 'nothing lost: spliced on');
	assert.equal(leadSlot({...watch}, 10, 10.2, 0.02, 0.02).at, 10.2);
});

test('the gap starts with the last sound backwards, fading out', () => {
	const buffer = (channels, frames, rate) => {
		const planes = Array.from({length: channels}, () => new Float32Array(frames));
		return {numberOfChannels: channels, length: frames, sampleRate: rate,
			duration: frames / rate, getChannelData: (c) => planes[c]};
	};
	const started = [];
	const ctx = {currentTime: 10, createBuffer: buffer,
		createBufferSource: () => ({connect() {}, start(at) { started.push([this.buffer, at]); }})};
	const last = buffer(1, 960, 48000);
	last.getChannelData(0).forEach((_, i, plane) => { plane[i] = i + 1; });
	const watch = {lastSound: last, sounds: [], gain: {}};
	assert.equal(conceal(watch, ctx, 10.1, 10.11), true);
	const [[made, at]] = started;
	assert.equal(at, 10.1);
	assert.equal(made.length, 480, 'as long as the gap');
	const out = made.getChannelData(0);
	assert.equal(out[0], 960, 'starting where the last sound ended');
	assert.ok(out[1] < 959 && out[479] < 3, 'and fading');
	assert.deepEqual(watch.sounds.map((one) => one.end), [10.11]);
	assert.equal(watch.concealed, 1);
	// No longer than the last sound, never in the past, nor for a sliver.
	conceal(watch, ctx, 10.2, 10.5);
	assert.equal(started[1][0].length, 960);
	conceal(watch, ctx, 9, 10.001);
	assert.equal(started.length, 2);
});
