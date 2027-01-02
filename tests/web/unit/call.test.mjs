// Voices on the browser's own call audio (call.js): a pair connection offers one audio
// transceiver where both pages can seal what it carries, a voice share puts its sound on that
// pair's sender for a listener it can reach so, and the listener hears it from the receiver
// instead of the stream's channel, or goes back to the channel when the call opens nothing.
// The browser is stood in for: connections, transceivers, the sound clock, the sealing worker.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';
import {setImmediate} from 'node:timers';

let clock = 100000;
performance.now = () => clock;
const settle = async () => {
	for (let round = 0; round < 8; round++) await new Promise((resolve) => setImmediate(resolve));
};

const node = (context, kind) => ({context, kind, to: [], gain: {value: 1}, threshold: {value: 0},
	knee: {value: 0}, ratio: {value: 0}, attack: {value: 0}, release: {value: 0}, offset: {value: 0},
	connect(other) { this.to.push(other); return other; },
	disconnect(other) { this.to = other ? this.to.filter((one) => one !== other) : []; },
	start() {}, stop() {}});
globalThis.AudioContext = class {
	constructor() {
		this.state = 'running';
		this.currentTime = 0;
		this.destination = node(this, 'destination');
	}

	createGain() { return node(this, 'gain'); }

	createAnalyser() { return node(this, 'analyser'); }

	createConstantSource() { return node(this, 'constant'); }

	createDynamicsCompressor() { return node(this, 'limiter'); }

	createWaveShaper() { return node(this, 'clamp'); }

	createMediaStreamSource(stream) { return {...node(this, 'call source'), stream}; }

	createMediaStreamDestination() {
		const out = node(this, 'call out'), track = {kind: 'audio', readyState: 'live',
			enabled: true, stop() { this.readyState = 'ended'; }};
		out.stream = {getAudioTracks: () => [track]};
		return out;
	}
};
globalThis.MediaStream = class {
	constructor(tracks) { this.tracks = tracks; }
};
globalThis.Audio = class {
	constructor() {
		this.muted = false;
		this.srcObject = null;
		this.playing = false;
	}

	play() { this.playing = true; return Promise.resolve(); }

	pause() { this.playing = false; }
};
const workers = [];
globalThis.Worker = class {
	constructor(url) {
		this.url = String(url);
		this.posted = [];
		this.onmessage = null;
		workers.push(this);
	}

	postMessage(message) { this.posted.push(message); }
};
globalThis.RTCRtpScriptTransform = class {
	constructor(worker, options) {
		this.worker = worker;
		this.options = options;
	}
};
globalThis.RTCRtpSender = class {};
globalThis.RTCRtpSender.prototype.transform = null;

const transceiver = (direction) => ({direction, currentDirection: null,
	sender: {track: null, transform: null, given: [], encodings: [{active: true}],
		replaceTrack(track) { this.given.push(track); this.track = track; return Promise.resolve(); },
		getParameters() { return {transactionId: 't', encodings: this.encodings.map((one) => ({...one}))}; },
		setParameters(wanted) { this.encodings = wanted.encodings; return Promise.resolve(); }},
	receiver: {track: {kind: 'audio'}, transform: null}});
// A connection as far as the handshake goes: an offer has audio where its maker added a
// transceiver, and an answer takes it up both ways only where the answering page did.
class FakeConnection {
	constructor(config) {
		this.config = config;
		this.transceivers = [];
		this.connectionState = 'new';
		FakeConnection.made.push(this);
	}

	createDataChannel(label) {
		return {label, readyState: 'connecting', binaryType: '', close() {},
			addEventListener() {}};
	}

	addTransceiver(kind, init) {
		const made = transceiver(init.direction);
		this.transceivers.push(made);
		return made;
	}

	getTransceivers() { return this.transceivers; }

	async createOffer() { return {type: 'offer', sdp: this.transceivers.length ? 'audio' : 'none'}; }

	async createAnswer() {
		const both = this.transceivers.some((each) => each.direction === 'sendrecv');
		return {type: 'answer', sdp: both ? 'sendrecv' : this.transceivers.length ? 'recvonly' : 'none'};
	}

	async setLocalDescription(description) {
		this.localDescription = description;
		if (description.type === 'answer') this.agreed(description.sdp, 'recvonly');
	}

	async setRemoteDescription(description) {
		this.remoteDescription = description;
		if (description.type === 'offer' && description.sdp === 'audio') {
			this.transceivers.push(transceiver('recvonly'));
		}
		if (description.type === 'answer') this.agreed(description.sdp, 'sendonly');
	}

	agreed(sdp, half) {
		for (const each of this.transceivers) each.currentDirection = sdp === 'sendrecv' ? sdp : half;
	}

	async addIceCandidate() {}

	getStats() { return Promise.resolve(new Map()); }

	close() { this.connectionState = 'closed'; }
}
FakeConnection.made = [];
globalThis.RTCPeerConnection = FakeConnection;

const call = await import('../../../web/js/engine/call.js');
const peers = await import('../../../web/js/engine/peers.js');
const direct = await import('../../../web/js/engine/direct.js');
const {ACCEPTED, links} = await import('../../../web/js/engine/state.js');
const {engine} = await import('../../../web/js/engine/index.js');
const {audioContext} = await import('../../../web/js/engine/audio.js');

const WIRE = 2, AUDIO = 3, START = 2, END = 4;
const {CALL} = call;
const signals = [];
const configure = (me) => peers.configure({me, ice: [],
	send: (to, signal, payload) => signals.push({to, signal, payload})});
// A pair connection to member `id` that this page (the lower id) offered, answered by a page
// that takes up the call (`both`) or one from before it.
const offered = async (id, both = true) => {
	peers.ensure(id);
	await settle();
	const offer = signals.find((one) => one.to === id && one.signal === 'offer');
	peers.inbound(id, 'answer', {session: offer.payload.session, sdp: both ? 'sendrecv' : 'recvonly'});
	await settle();
	return FakeConnection.made.at(-1);
};
// One that member `id` (the lower id) offered this page, with call audio or without.
const answered = async (id, audio = true) => {
	peers.inbound(id, 'offer', {session: 77, sdp: audio ? 'audio' : 'none'});
	await settle();
	return FakeConnection.made.at(-1);
};
const channel = () => ({bufferedAmount: 0, readyState: 'open', sent: [],
	send(bytes) { this.sent.push([...bytes]); }, close() { this.closed = true; }});
let ids = 2100;
const voiceShare = (more = {}) => {
	const made = {id: ids++, role: 'share', state: 'live', voice: true, muted: false, peers: new Map(),
		refused: new Map(), layers: [direct.layerState(), direct.layerState()], told: [0, 0, 0, 0],
		directBytes: 0, bytes: 0, outbox: [], worker: null, item: {source: node(null, 'mic')}, ...more};
	links.set(made.id, made);
	return made;
};
const listener = (made, id) => {
	const peer = {id, dc: channel(), open: false, demoted: false, want: 0, layer: 0, burst: 0,
		slow: 0, skip: false, waitingKey: false, behindAt: -Infinity, since: clock, tree: null,
		window: 0, asks: 0, keyAsks: 0, reports: 0, said: 0, heardAt: -Infinity};
	made.peers.set(id, peer);
	return peer;
};
const sound = (n) => new Uint8Array([WIRE, AUDIO, START | END, n, n, n]);
const kinds = (dc) => dc.sent.map((bytes) => bytes[1]);
const counted = (tag, opened, unopened = 0) => {
	for (const worker of workers) {
		if (worker.onmessage) worker.onmessage({data: {type: 'count', tag, opened, unopened}});
	}
};

afterEach(() => {
	peers.reset();
	links.clear();
	signals.length = 0;
	FakeConnection.made.length = 0;
	delete globalThis.__hywtMediaNoCall;
	audioContext().state = 'running';
	clock = 100000;
});

test('a pair connection carries call audio both ways only where both pages take it up', async () => {
	configure(1);
	const pc = await offered(5);
	assert.equal(pc.config.bundlePolicy, 'max-bundle', 'one route for the channels and the audio');
	assert.equal(pc.transceivers.length, 1, 'one audio transceiver, in the first offer');
	const [voice] = pc.transceivers;
	assert.equal(voice.sender.transform.options.side, 'send');
	assert.equal(voice.sender.transform.options.tag, call.SAY);
	assert.equal(voice.receiver.transform.options.tag, call.heardFrom(5));
	assert.equal(workers.at(-1).url.endsWith('/call.worker.js'), true);
	assert.equal(peers.voiceWith(5), voice);
	// A page from before it answers receive-only: no call.
	await offered(6, false);
	assert.equal(peers.voiceWith(6), null);
	// As the answerer, this page takes up the offer's audio before it answers.
	configure(9);
	const theirs = await answered(3);
	assert.equal(signals.at(-1).signal, 'answer');
	assert.equal(signals.at(-1).payload.sdp, 'sendrecv');
	assert.equal(peers.voiceWith(3), theirs.transceivers[0]);
	assert.equal(theirs.transceivers[0].receiver.transform.options.tag, call.heardFrom(3));
	// An offer from a page from before it has no audio to take up.
	await answered(4, false);
	assert.equal(peers.voiceWith(4), null);
});

test('a page that cannot seal call audio offers none and takes none up', async () => {
	globalThis.__hywtMediaNoCall = true;
	configure(1);
	const pc = await offered(5);
	assert.equal(pc.transceivers.length, 0);
	assert.equal(peers.voiceWith(5), null);
	configure(9);
	const theirs = await answered(3);
	assert.equal(signals.at(-1).payload.sdp, 'recvonly');
	assert.equal(theirs.transceivers[0].direction, 'recvonly');
	assert.equal(peers.voiceWith(3), null);
});

test('a voice share calls a listener it can, and sends it no sound on the stream', async () => {
	configure(1);
	await offered(5);
	await offered(6, false);
	const share = voiceShare();
	const called = listener(share, 5), plain = listener(share, 6);
	share.layers[0].config = new Uint8Array([WIRE, 1, 0, 9]);
	direct.admit(share, called);
	direct.admit(share, plain);
	assert.deepEqual(kinds(called.dc), [ACCEPTED, CALL, 1], 'told first, before the configuration');
	assert.deepEqual(called.dc.sent[1], [WIRE, CALL, 0, 1]);
	assert.deepEqual(kinds(plain.dc), [ACCEPTED, 1], 'a listener from before it hears no CALL');
	const voice = peers.voiceWith(5);
	assert.equal(called.rtp, voice.sender);
	assert.equal(voice.sender.track, share.callTrack);
	assert.equal(share.callTrack.kind, 'audio');
	assert.equal(voice.sender.encodings[0].maxBitrate, call.CALL_BITS, 'Opus at the voice\'s own rate');
	assert.ok(share.item.source.to.includes(share.callOut), 'the call takes the sound the encoder does');
	direct.fanout(share, sound(1));
	assert.deepEqual(kinds(called.dc), [ACCEPTED, CALL, 1]);
	assert.deepEqual(kinds(plain.dc), [ACCEPTED, 1, AUDIO]);
	// Muted, the track sends silence; the call goes on.
	engine.mute(share.id, true);
	assert.equal(share.callTrack.enabled, false);
	engine.mute(share.id, false);
	assert.equal(share.callTrack.enabled, true);
	// A screen's share never calls.
	const screen = voiceShare({voice: false});
	const viewer = listener(screen, 5);
	direct.admit(screen, viewer);
	assert.deepEqual(kinds(viewer.dc), [ACCEPTED]);
});

test('a listener that heard nothing on the call gets the voice on its stream again', async () => {
	configure(1);
	await offered(5);
	const share = voiceShare();
	const peer = listener(share, 5);
	direct.admit(share, peer);
	const voice = peers.voiceWith(5);
	peer.dc.onmessage = null;
	direct.fromViewer(share, peer, new Uint8Array([WIRE, CALL, 0, 0]).buffer);
	assert.notEqual(peer.demoted, true, 'not sent to the relay');
	assert.equal(peer.open, true);
	assert.equal(peer.rtp, null);
	assert.equal(voice.sender.track, null, 'the sender stops');
	direct.fanout(share, sound(2));
	assert.deepEqual(kinds(peer.dc).at(-1), AUDIO);
	// Said again, it changes nothing and sends nobody to the relay.
	direct.fromViewer(share, peer, new Uint8Array([WIRE, CALL, 0, 0]).buffer);
	assert.equal(peer.open, true);
	// A viewer never called that says it is sent to the relay, as for anything it does not know.
	const other = voiceShare();
	const stranger = listener(other, 6);
	direct.admit(other, stranger);
	direct.fromViewer(other, stranger, new Uint8Array([WIRE, CALL, 0, 0]).buffer);
	assert.equal(stranger.demoted, true);
});

test('a listener let go stops the sender, unless a newer share already took it', async () => {
	configure(1);
	await offered(5);
	const share = voiceShare();
	direct.admit(share, listener(share, 5));
	const voice = peers.voiceWith(5);
	const track = share.callTrack;
	direct.dropPeer(share, 5);
	assert.equal(voice.sender.track, null);
	// The share after it (a microphone started again) called before the old one let go.
	const next = voiceShare();
	direct.admit(next, listener(next, 5));
	direct.admit(share, listener(share, 5));
	assert.equal(voice.sender.track, track);
	direct.admit(next, listener(next, 5));
	assert.equal(voice.sender.track, next.callTrack);
	engine.stop(share.id);
	assert.equal(voice.sender.track, next.callTrack, 'the old share ending leaves the new one on');
	assert.equal(track.readyState, 'ended');
	engine.stop(next.id);
	assert.equal(voice.sender.track, null);
});

test('a listener hears the call through its volume and measure, and not the stream', async () => {
	configure(9);
	const pc = await answered(3);
	const id = engine.direct(3, false, {voice: true, stream: '3:mic'});
	const link = links.get(id);
	link.dc = channel();
	link.state = 'live';
	direct.arrived(link, new Uint8Array([WIRE, CALL, 0, 1]));
	const [voice] = pc.transceivers;
	assert.ok(link.call, 'on call audio');
	assert.equal(link.rtp, voice.receiver);
	assert.equal(link.call.el.muted, true);
	assert.equal(link.call.el.playing, true);
	assert.deepEqual(link.call.el.srcObject.tracks, [voice.receiver.track]);
	assert.deepEqual(link.call.source.to, [link.head], 'into the front of its chain');
	assert.deepEqual(link.head.to, [link.gauge], 'measured as it arrives');
	assert.deepEqual(link.gauge.to, [link.gain]);
	// Sound on the stream's channel is no longer played.
	const bytes = link.bytes;
	direct.arrived(link, sound(4));
	assert.equal(link.bytes, bytes);
	// What the call opens counts as the watch's sound; what it could not, as unopened.
	counted(call.heardFrom(3), 40, 2);
	clock += 1000;
	direct.watchDirect(link);
	assert.equal(link.audio, 40);
	assert.equal(link.unopened, 2);
	clock += 10000;
	direct.watchDirect(link);
	assert.ok(link.call, 'a call that opened something is kept');
	// The keys for that voice reach the worker under its tag.
	engine.keys(id, 0, [[7, 'a2V5']]);
	assert.deepEqual(workers.at(-1).posted.at(-1), {type: 'keys', tag: call.heardFrom(3),
		list: [[7, 'a2V5']], current: undefined, fresh: undefined});
	// The source ends the call; the voice comes on the stream again.
	direct.arrived(link, new Uint8Array([WIRE, CALL, 0, 0]));
	assert.equal(link.call, null);
	assert.equal(link.rtp, null);
	assert.equal(voice.receiver.track !== null, true);
	direct.arrived(link, sound(5));
	assert.ok(link.bytes > bytes);
});

test('a call that opens nothing in CALL_WAIT_MS goes back to the stream, for good', async () => {
	configure(9);
	await answered(3);
	const id = engine.direct(3, false, {voice: true, stream: '3:mic'});
	const link = links.get(id);
	link.dc = channel();
	link.state = 'live';
	direct.arrived(link, new Uint8Array([WIRE, CALL, 0, 1]));
	const {el, source} = link.call;
	clock += call.CALL_WAIT_MS - 1;
	direct.watchDirect(link);
	assert.ok(link.call);
	clock += 2;
	direct.watchDirect(link);
	assert.equal(link.call, null);
	assert.deepEqual(link.dc.sent.at(-1), [WIRE, CALL, 0, 0]);
	assert.equal(el.playing, false);
	assert.equal(el.srcObject, null);
	assert.deepEqual(source.to, []);
	direct.arrived(link, new Uint8Array([WIRE, CALL, 0, 1]));
	assert.equal(link.call, null, 'not tried again on this watch');
});

test('a call that comes before the sound clock runs waits for it, then is heard', async () => {
	configure(9);
	const pc = await answered(3);
	const ctx = audioContext();
	const id = engine.direct(3, false, {voice: true, stream: '3:mic'});
	const link = links.get(id);
	link.dc = channel();
	link.state = 'live';
	// A join straight from a link before its first click, or Firefox still opening the speakers.
	ctx.state = 'suspended';
	direct.arrived(link, new Uint8Array([WIRE, CALL, 0, 1]));
	assert.ok(!link.call);
	assert.equal(link.dc.sent.length, 0, 'not refused');
	assert.equal(link.callWaiting, true);
	clock += call.CALL_WAIT_MS * 10;
	direct.watchDirect(link);
	assert.ok(!link.call);
	assert.equal(link.dc.sent.length, 0, 'still waiting');
	ctx.state = 'running';
	direct.watchDirect(link);
	assert.ok(link.call, 'heard once the clock runs');
	assert.equal(link.callWaiting, false);
	assert.equal(link.rtp, pc.transceivers[0].receiver);
	// Its own wait starts there: a call that then opens nothing still goes back to the stream.
	clock += call.CALL_WAIT_MS + 1;
	direct.watchDirect(link);
	assert.equal(link.call, null);
	assert.deepEqual(link.dc.sent.at(-1), [WIRE, CALL, 0, 0]);
	// A source that ends a waiting call leaves nothing waiting.
	const other = links.get(engine.direct(3, false, {voice: true, stream: '3:mic'}));
	other.dc = channel();
	other.state = 'live';
	ctx.state = 'suspended';
	direct.arrived(other, new Uint8Array([WIRE, CALL, 0, 1]));
	direct.arrived(other, new Uint8Array([WIRE, CALL, 0, 0]));
	ctx.state = 'running';
	direct.watchDirect(other);
	assert.ok(!other.call);
	assert.equal(other.dc.sent.length, 0);
});

test('a listener with no call to hear on says so at once', async () => {
	configure(9);
	await answered(3, false);
	const id = engine.direct(3, false, {voice: true, stream: '3:mic'});
	const link = links.get(id);
	link.dc = channel();
	link.state = 'live';
	direct.arrived(link, new Uint8Array([WIRE, CALL, 0, 1]));
	assert.ok(!link.call);
	assert.deepEqual(link.dc.sent.at(-1), [WIRE, CALL, 0, 0]);
});

test('a new watch of the same voice takes the call over, and a watch that ends lets it go', async () => {
	configure(9);
	await answered(3);
	const first = links.get(engine.direct(3, false, {voice: true, stream: '3:mic'}));
	const second = links.get(engine.direct(3, false, {voice: true, stream: '3:mic'}));
	for (const link of [first, second]) {
		link.dc = channel();
		link.state = 'live';
	}
	direct.arrived(first, new Uint8Array([WIRE, CALL, 0, 1]));
	const old = first.call;
	direct.arrived(second, new Uint8Array([WIRE, CALL, 0, 1]));
	assert.equal(first.call, null, 'never heard twice');
	assert.deepEqual(old.source.to, []);
	assert.ok(second.call);
	const {el} = second.call;
	engine.stop(second.id);
	assert.equal(second.call, null);
	assert.equal(el.playing, false);
});

test('the sealing worker never sends a packet it cannot seal, and drops one it cannot open',
	async () => {
		const sent = [];
		const scope = {postMessage: (message) => sent.push(message)};
		const source = await import('node:fs').then((fs) => fs.readFileSync(
			new URL('../../../web/js/engine/call.worker.js', import.meta.url), 'utf8'));
		const seal = await import('../../../web/js/engine/seal.js');
		// The worker's own code, run with `self` and `postMessage` stood in for.
		const body = source.replace(/^import .*$/m, '');
		const {LINGER_MS, keyTurn, sealKit} = seal;
		new Function('self', 'postMessage', 'LINGER_MS', 'keyTurn', 'sealKit', 'TransformStream',
			body)(scope, scope.postMessage, LINGER_MS, keyTurn, sealKit, TransformStream);
		const run = async (side, tag, frames) => {
			const out = [];
			const readable = new ReadableStream({start(controller) {
				for (const frame of frames) controller.enqueue(frame);
				controller.close();
			}});
			const writable = new WritableStream({write(frame) { out.push(frame); }});
			scope.onrtctransform({transformer: {readable, writable, options: {side, tag}}});
			await settle();
			await new Promise((resolve) => setTimeout(resolve, 20));
			return out;
		};
		const frame = (bytes) => ({data: Uint8Array.from(bytes).buffer});
		// No key yet: nothing leaves.
		assert.deepEqual(await run('send', 'say', [frame([1, 2, 3])]), []);
		const key = Buffer.alloc(32, 7).toString('base64');
		scope.onmessage({data: {type: 'keys', tag: 'say', list: [[3, key]], current: 3}});
		scope.onmessage({data: {type: 'keys', tag: 'from:1', list: [[3, key]]}});
		const sealed = await run('send', 'say', [frame([1, 2, 3]), frame([4, 5])]);
		assert.equal(sealed.length, 2);
		assert.equal(new Uint8Array(sealed[0].data).length, 3 + 32);
		assert.deepEqual([...new Uint8Array(sealed[0].data).subarray(0, 4)], [3, 0, 0, 0]);
		const opened = await run('receive', 'from:1', [...sealed, frame(new Array(40).fill(9))]);
		assert.deepEqual(opened.map((one) => [...new Uint8Array(one.data)]), [[1, 2, 3], [4, 5]]);
		// The page hears the counts at most every 200 ms.
		assert.deepEqual(sent.at(-1), {type: 'count', tag: 'from:1', opened: 1, unopened: 0});
		clock += 200;
		await run('receive', 'from:1', [frame([1, 2])]);
		assert.deepEqual(sent.at(-1), {type: 'count', tag: 'from:1', opened: 2, unopened: 2});
		// Padding, which holds no sound, is not a sound that could not be opened.
		clock += 200;
		assert.deepEqual(await run('receive', 'from:1', [frame([]), sealed[0]]), []);
		assert.deepEqual(sent.at(-1), {type: 'count', tag: 'from:1', opened: 2, unopened: 3});
		// Another voice's key does not open it.
		assert.deepEqual(await run('receive', 'from:2', sealed), []);
		// A new key seals nothing until everyone has had time to get it.
		const next = Buffer.alloc(32, 8).toString('base64');
		scope.onmessage({data: {type: 'keys', tag: 'say', list: [[3, key], [4, next]], current: 4}});
		const [after] = await run('send', 'say', [frame([1, 2, 3])]);
		assert.deepEqual([...new Uint8Array(after.data).subarray(0, 4)], [3, 0, 0, 0]);
	});

test('a new list of secrets drops every key a link and a call hold, at once', async () => {
	configure(9);
	await answered(3);
	const watch = links.get(engine.direct(3, false, {voice: true, stream: '3:mic'}));
	const posted = [];
	const share = voiceShare({worker: {postMessage: (message) => posted.push(message)}});
	const key = Buffer.alloc(32, 7).toString('base64');
	engine.keys(watch.id, 0, [[7, key]], -Infinity, 1);
	engine.keys(share.id, 7, [[7, key]], -Infinity, 1);
	assert.ok(watch.kit.has(7) && share.timing.kit.has(7));
	const sealer = workers.at(-1);
	sealer.posted.length = posted.length = 0;
	engine.dropKeys(2);
	assert.ok(!watch.kit.has(7) && !share.timing.kit.has(7));
	assert.deepEqual(posted, [{type: 'keys', list: [], current: 0, fresh: false, cut: 2}]);
	const tags = Object.fromEntries(sealer.posted.map((message) => [message.tag, message]));
	assert.deepEqual(tags[call.SAY], {type: 'keys', tag: call.SAY, list: [], current: 0,
		fresh: false, cut: 2});
	assert.deepEqual(tags[call.heardFrom(3)].list, []);
	assert.equal(tags[call.heardFrom(3)].cut, 2);
});

test('the sealing worker seals and opens nothing between a new list and its keys', async () => {
	const scope = {postMessage() {}};
	const source = await import('node:fs').then((fs) => fs.readFileSync(
		new URL('../../../web/js/engine/call.worker.js', import.meta.url), 'utf8'));
	const {LINGER_MS, keyTurn, sealKit} = await import('../../../web/js/engine/seal.js');
	new Function('self', 'postMessage', 'LINGER_MS', 'keyTurn', 'sealKit', 'TransformStream',
		source.replace(/^import .*$/m, ''))(scope, scope.postMessage, LINGER_MS, keyTurn, sealKit,
		TransformStream);
	const run = async (side, tag, frames) => {
		const out = [];
		const readable = new ReadableStream({start(controller) {
			for (const frame of frames) controller.enqueue(frame);
			controller.close();
		}});
		const writable = new WritableStream({write(frame) { out.push(frame); }});
		scope.onrtctransform({transformer: {readable, writable, options: {side, tag}}});
		await settle();
		await new Promise((resolve) => setTimeout(resolve, 20));
		return out;
	};
	const frame = () => ({data: Uint8Array.from([1, 2, 3]).buffer});
	const keys = (tag, list, cut, current) => scope.onmessage({data: {type: 'keys', tag, list, cut,
		...(current === undefined ? {} : {current, fresh: false})}});
	const old = Buffer.alloc(32, 7).toString('base64'), next = Buffer.alloc(32, 8).toString('base64');
	keys('say', [[3, old]], 1, 3);
	keys('from:1', [[3, old]], 1);
	const before = await run('send', 'say', [frame()]);
	keys('say', [], 2, 0);
	keys('from:1', [], 2);
	assert.deepEqual(await run('send', 'say', [frame()]), []);
	assert.deepEqual(await run('receive', 'from:1', before), []);
	keys('say', [[4, next]], 2, 4);
	keys('from:1', [[4, next]], 2);
	const [after] = await run('send', 'say', [frame()]);
	assert.deepEqual([...new Uint8Array(after.data).subarray(0, 4)], [4, 0, 0, 0], 'at once');
});
