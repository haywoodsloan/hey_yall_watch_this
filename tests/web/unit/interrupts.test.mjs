// Dropped pictures and short interruptions (Dec 21): a network cut at either end of a direct
// channel, and a decoder that fails mid-stream. What a cut held back arrives at once and is no
// flood; time behind counts only while the connection has its route; a decoder that failed is
// set up again in place, a few times, before the watch gives up on its route.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 100000;
performance.now = () => clock;

// A browser's peer connection, enough for peers.js to make one and hear its state change.
const made = [];
globalThis.RTCPeerConnection = class {
	constructor() {
		this.connectionState = 'new';
		made.push(this);
	}

	createDataChannel(label) {
		return {label, readyState: 'connecting', close() {}};
	}

	createOffer() {
		return new Promise(() => {});
	}

	getStats() {
		return Promise.resolve(new Map());
	}

	close() {}
};
const turn = (pc, state) => {
	pc.connectionState = state;
	pc.onconnectionstatechange();
};

const direct = await import('../../../web/js/engine/direct.js');
const peers = await import('../../../web/js/engine/peers.js');
const timing = await import('../../../web/js/engine/timing.js');
const watch = await import('../../../web/js/engine/watch.js');
const {forget} = await import('../../../web/js/engine/capacity.js');
const {FORMS, KEYS, KEY_ASK, LAYERS, links} = await import('../../../web/js/engine/state.js');
const {BALANCE, CONVERTS: CONVERT_CAP, DROP, FLOOD, HUSH_MS, MOVES, SLOW_MS, TREE, TREE_ENTRY,
	TREE_RATE} = direct;

const WIRE = 2, VIDEO = 2, START = 2, KEY = 1;
let ids = 900;
const channel = (backlog = 0) => ({bufferedAmount: backlog, readyState: 'open', sent: [],
	send(bytes) { this.sent.push([...bytes]); }, close() {}});
const viewer = (link, id, more = {}) => {
	const peer = {id, open: true, dc: channel(), layer: 0, want: 0, burst: 0, slow: 0,
		skip: false, waitingKey: false, behindAt: -Infinity, since: clock, tree: null, window: 0,
		asks: 0, keyAsks: 0, reports: 0, said: 0, pings: 0, needs: 0, syncAt: -Infinity,
		heardAt: -Infinity, backAt: -Infinity,
		caps: LAYERS | FORMS | BALANCE | CONVERT_CAP | KEYS | MOVES | timing.SYNC, ...more};
	link.peers.set(id, peer);
	return peer;
};
const share = () => {
	const link = {id: ids++, role: 'share', state: 'live', peers: new Map(), refused: new Map(),
		layers: [direct.layerState(), direct.layerState(), direct.layerState()], upstream: 0,
		directBytes: 0, bytes: 0, outbox: [], told: [], posted: [],
		worker: {postMessage(message) { link.posted.push(message); }}};
	links.set(link.id, link);
	return link;
};
const picture = (flags, size = 1000) => {
	const bytes = new Uint8Array(3 + size);
	bytes.set([WIRE, VIDEO, flags]);
	return bytes;
};
// A viewer's report of itself alone.
const report = () => {
	const bytes = new Uint8Array(4 + TREE_ENTRY);
	bytes.set([WIRE, TREE, 0, 1]);
	return bytes.buffer;
};

afterEach(() => {
	links.clear();
	forget();
	peers.reset();
	made.length = 0;
});

test('reports and asks a network cut held back arrive at once without sending the viewer away',
	() => {
		const link = share(), peer = viewer(link, 1);
		// Ten seconds of a viewer's reports and keyframe asks, all in the same moment.
		for (let i = 0; i < 10 * TREE_RATE; i++) direct.fromViewer(link, peer, report());
		for (let i = 0; i < 10; i++) direct.fromViewer(link, peer, new Uint8Array([WIRE, KEY_ASK, 0, 0]).buffer);
		assert.equal(peer.demoted, undefined);
		assert.ok(peer.tree, 'the report within the rate was read');
		// And its clock's pings and needs too.
		const ping = new Uint8Array(timing.PING_BYTES);
		ping.set([WIRE, timing.PING, 0, 0]);
		for (let i = 0; i < 3 * timing.PING_RATE; i++) timing.heardBelow(link, peer, ping);
		assert.equal(peer.demoted, undefined);
		const pongs = peer.dc.sent.filter((bytes) => bytes[1] === timing.PONG);
		assert.equal(pongs.length, timing.PING_RATE, 'pings past the rate go unanswered');
		// Something malformed still sends it to the relay.
		const odd = new Uint8Array(4 + TREE_ENTRY + 1);
		odd.set([WIRE, TREE, 0, 1]);
		clock += 1000;
		direct.fromViewer(link, peer, odd.buffer);
		assert.equal(peer.demoted, true);
	});

test('a viewer that floods its source is sent to the relay all the same', () => {
	const link = share(), peer = viewer(link, 1);
	const ask = new Uint8Array([WIRE, KEY_ASK, 0, 0]).buffer;
	for (let i = 0; i < FLOOD; i++) direct.fromViewer(link, peer, ask);
	assert.equal(peer.demoted, undefined, 'FLOOD messages in a second are a burst');
	direct.fromViewer(link, peer, ask);
	assert.equal(peer.demoted, true);
});

test('a connection says since when it has its route: never while the route is lost', () => {
	peers.configure({me: 1, ice: [], send: () => {}, incoming: () => false});
	assert.equal(peers.steadySince(2), -Infinity, 'no connection, nothing to say');
	peers.ensure(2);
	const [pc] = made;
	clock += 500;
	turn(pc, 'connected');
	assert.equal(peers.steadySince(2), clock);
	turn(pc, 'disconnected');
	assert.equal(peers.steadySince(2), Infinity);
	clock += 2000;
	turn(pc, 'connected');
	assert.equal(peers.steadySince(2), clock);
});

test('a viewer behind through a network cut is not sent to the relay for it', () => {
	peers.configure({me: 1, ice: [], send: () => {}, incoming: () => false});
	peers.ensure(2);
	const [pc] = made;
	turn(pc, 'connected');
	const link = share(), peer = viewer(link, 2);
	// The cut: the channel stops emptying, and some seconds on the browser says the route is lost.
	peer.dc.bufferedAmount = 4 * DROP;
	direct.fanout(link, picture(START | KEY));
	assert.equal(peer.draining, true);
	const behindSince = clock;
	clock += 2000;
	turn(pc, 'disconnected');
	clock += 6000;
	direct.fanout(link, picture(START));
	assert.equal(peer.demoted, undefined, 'eight seconds behind, all but two with no route');
	// The route is back; the backlog takes a moment to go.
	turn(pc, 'connected');
	const found = clock;
	clock += SLOW_MS - 1;
	direct.fanout(link, picture(START));
	assert.equal(peer.demoted, undefined);
	assert.ok(clock - behindSince > SLOW_MS);
	// Still behind SLOW_MS after its route came back: that is a slow viewer.
	clock = found + SLOW_MS + 1;
	direct.fanout(link, picture(START));
	assert.equal(peer.demoted, true);
});

test('a viewer behind with its route all along is sent to the relay after SLOW_MS as before',
	() => {
		const link = share(), peer = viewer(link, 3);
		peer.dc.bufferedAmount = 4 * DROP;
		direct.fanout(link, picture(START | KEY));
		clock += SLOW_MS + 1;
		direct.fanout(link, picture(START));
		assert.equal(peer.demoted, true);
	});

test('a viewer that pings and goes quiet is cut off, not slow, until it is heard again', () => {
	const link = share(), peer = viewer(link, 4, {synced: true});
	const ping = new Uint8Array(timing.PING_BYTES);
	ping.set([WIRE, timing.PING, 0, 0]);
	direct.fromViewer(link, peer, ping.buffer);
	// The cut: nothing comes up and the channel stops emptying, before the browser can tell.
	peer.dc.bufferedAmount = 4 * DROP;
	direct.fanout(link, picture(START | KEY));
	clock += SLOW_MS + 1500;
	direct.fanout(link, picture(START));
	assert.equal(peer.demoted, undefined, 'quiet for over HUSH_MS: cut off, not slow');
	assert.ok(clock - peer.heardAt > HUSH_MS);
	// Back: what it sent meanwhile arrives, and the backlog has SLOW_MS from then to go.
	clock += 1000;
	direct.fromViewer(link, peer, ping.buffer);
	const back = clock;
	for (const at of [2000, SLOW_MS - 1]) {
		clock = back + at;
		direct.fromViewer(link, peer, ping.buffer);
	}
	direct.fanout(link, picture(START));
	assert.equal(peer.demoted, undefined);
	clock = back + SLOW_MS + 1;
	direct.fanout(link, picture(START));
	assert.equal(peer.demoted, true, 'still behind SLOW_MS after it was heard again: slow');
});

test('a viewer that pings all along while behind is slow, and goes after SLOW_MS', () => {
	const link = share(), peer = viewer(link, 5, {synced: true});
	const ping = new Uint8Array(timing.PING_BYTES);
	ping.set([WIRE, timing.PING, 0, 0]);
	direct.fromViewer(link, peer, ping.buffer);
	peer.dc.bufferedAmount = 4 * DROP;
	direct.fanout(link, picture(START | KEY));
	for (let i = 0; i < 2; i++) {
		clock += 2000;
		direct.fromViewer(link, peer, ping.buffer);
	}
	clock += 1;
	direct.fanout(link, picture(START));
	assert.equal(peer.demoted, true);
});

// A direct watch with a picture decoder, as `reconfigure` makes it.
const decoders = [];
globalThis.VideoDecoder = class {
	constructor(init) {
		this.init = init;
		this.state = 'unconfigured';
		decoders.push(this);
	}

	configure() {
		this.state = 'configured';
	}

	close() {
		this.state = 'closed';
	}
};
const watching = () => {
	const link = {id: ids++, role: 'watch', state: 'live', direct: true, dc: channel(), ws: null,
		caps: LAYERS | FORMS | KEYS, queue: [], layer: 1, needKey: false};
	links.set(link.id, link);
	return link;
};
const breakDecoder = (link) => {
	const decoder = link.videoDecoder;
	decoder.state = 'closed';
	decoder.init.error(new Error('decoding error'));
};

test('a decoder that fails is set up again in place, and the watch asks for a keyframe', () => {
	decoders.length = 0;
	const link = watching(), setup = {codec: 'avc1.64002a', codedWidth: 1920, codedHeight: 1080};
	watch.pictureDecoder(link, setup);
	const first = link.videoDecoder;
	breakDecoder(link);
	assert.notEqual(link.videoDecoder, first);
	assert.equal(link.videoDecoder.state, 'configured');
	assert.equal(link.state, 'live');
	assert.equal(link.needKey, true, 'the new decoder starts at a keyframe');
	assert.deepEqual(link.dc.sent, [[WIRE, KEY_ASK, 0, 0]]);
	// One that keeps failing is a decoder that cannot do the stream: the watch fails as before,
	// and its route is tried again.
	for (let i = 1; i < watch.BREAKS; i++) {
		clock += 100;
		breakDecoder(link);
		assert.equal(link.state, 'live');
	}
	clock += 100;
	breakDecoder(link);
	assert.equal(link.state, 'failed');
	assert.equal(link.error, 'codec');
});

test('failures further apart than BREAK_MS are each set up again', () => {
	const link = watching();
	watch.pictureDecoder(link, {codec: 'avc1.64002a'});
	for (let i = 0; i < 2 * watch.BREAKS; i++) {
		clock += watch.BREAK_MS / 2;
		breakDecoder(link);
		assert.equal(link.state, 'live');
	}
	// A failure of a decoder since replaced changes nothing.
	const old = link.videoDecoder;
	watch.pictureDecoder(link, {codec: 'avc1.64002a'});
	old.init.error(new Error('late'));
	assert.equal(link.state, 'live');
});
