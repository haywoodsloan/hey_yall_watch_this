// A viewer that converts (convert.js) and what direct.js carries for it: who offers, whose
// requests it answers itself, the wide reports and the request's codec bits, the converted
// layer beside the two its source sends, and a conversion from its first viewer to its last.

import assert from 'node:assert/strict';
import {afterEach, beforeEach, test} from 'node:test';

let clock = 100000;
performance.now = () => clock;

// The browser's encoder, as far as a converter uses it: every configuration is supported
// unless `refuse` says no, and each picture given comes back as one chunk.
const coders = [];
let refuse = () => false;
globalThis.VideoEncoder = class {
	static async isConfigSupported(config) {
		return {supported: !refuse(config)};
	}

	constructor(init) {
		Object.assign(this, {init, state: 'unconfigured', encodeQueueSize: 0, config: null,
			frames: []});
		coders.push(this);
	}

	configure(config) {
		this.config = config;
		this.state = 'configured';
	}

	encode(frame, options) {
		this.frames.push(options.keyFrame);
		this.init.output({type: options.keyFrame ? 'key' : 'delta', timestamp: frame.timestamp,
			byteLength: 4, copyTo: (into) => into.set([1, 2, 3, 4])},
		this.layer === undefined ? undefined : {svc: {temporalLayerId: this.layer}});
	}

	close() {
		this.state = 'closed';
	}
};

// The browser's decoder, as far as a conversion uses its own: each chunk given comes back as
// one picture with the chunk's stamp, unless `stalled`, and says when it is closed.
const decoders = [], pictures = [];
let stalled = false;
globalThis.EncodedVideoChunk = class { constructor(init) { Object.assign(this, init); } };
globalThis.VideoDecoder = class {
	constructor(init) {
		Object.assign(this, {init, state: 'unconfigured', decodeQueueSize: 0, config: null,
			chunks: []});
		decoders.push(this);
	}

	configure(config) {
		this.config = config;
		this.state = 'configured';
	}

	decode(chunk) {
		this.chunks.push(chunk.type);
		if (stalled) return;
		const picture = {timestamp: chunk.timestamp, closed: false,
			close() { this.closed = true; }};
		pictures.push(picture);
		this.init.output(picture);
	}

	close() {
		this.state = 'closed';
	}
};

const direct = await import('../../../web/js/engine/direct.js');
const convert = await import('../../../web/js/engine/convert.js');
const capacity = await import('../../../web/js/engine/capacity.js');
const {AV1, H264, HEVC, STRONG_CODECS} = await import('../../../web/js/engine/codecs.js');
const gpu = await import('../../../web/js/engine/gpu.js');
const {RUNGS} = await import('../../../web/js/engine/ladder.js');
const state = await import('../../../web/js/engine/state.js');
const {resetForms, setPlainOnly} = await import('../../../web/js/engine/watch.js');
const {steerState} = await import('../../../web/js/engine/sync.js');
const {lagging, wallNow} = await import('../../../web/js/engine/timing.js');

const {
	BALANCE, BUSY, ELSE, GUESS, MOVABLE, MOVES, PLAIN_IN, SAID, SHRINKS, SIZED_ENTRY, SIZES, STEPPED,
	TAKES, TOLD, TREE, TREE_ENTRY, TREE_WIDE, WIDE_ENTRY,
} = direct;
const {CONVERTED, HOLD_MS} = convert;
const {
	ASK_AV1, ASK_HEVC, ASK_IF, ASK_PLAIN, ASK_STEPPED, CONFIG, CONVERTS, DROPPABLE, END, FULL, KEY,
	LAYER, START, STRONG, VIDEO, WIRE, links,
} = state;

const EVERY = 0xff, R1080 = RUNGS.findIndex((rung) => rung.id === '1080p60');
const R1080_30 = RUNGS.findIndex((rung) => rung.id === '1080p30');
const GPU = {dec: AV1 | HEVC, enc: {[H264]: EVERY}};
const GPU_ALL = {dec: AV1 | HEVC, enc: {[H264]: EVERY, [HEVC]: EVERY, [AV1]: EVERY}};
const SOURCE = {width: 1920, height: 1080, framerate: 60, kind: 'strong', codec: AV1, text: false};
let ids = 500;
const channel = () => ({bufferedAmount: 0, readyState: 'open', sent: [],
	send(bytes) { this.sent.push(bytes); }, close() {}});
// A viewer of `made`, as direct.js keeps one it offered everything.
const viewer = (made, more = {}) => {
	const peer = {id: ids++, open: true, dc: channel(), layer: 0, want: 0, burst: 0, slow: 0,
		skip: false, waitingKey: false, behindAt: -Infinity, since: clock, tree: null, asked: 0,
		named: 0, takes: 0, window: clock, asks: 0, reports: 0,
		caps: BALANCE | MOVES | CONVERTS, ...more};
	made.peers.set(peer.id, peer);
	return peer;
};
// A live watch in a tree room that decodes a strong full layer at its best form, as direct.js
// and watch.js keep one; its key kit seals a body as itself.
const watch = (more = {}) => {
	const made = {id: ids++, role: 'watch', direct: true, tree: true, state: 'live', form: 1,
		peers: new Map(), refused: new Map(), outbox: [], upstream: 1, layer: 1,
		layers: [direct.layerState(), direct.layerState(), direct.layerState()], directBytes: 0,
		bytes: 0, reached: true, heardAt: clock, caps: BALANCE | MOVES | CONVERTS, leaf: false,
		fullVideo: {...SOURCE}, sealWith: 7, audioKey: 'null', epoch: 5,
		kit: {seal: async (id, aad, plain) => plain}, ...more};
	made.layers[1].strong = true;
	links.set(made.id, made);
	return made;
};
const share = (more = {}) => {
	const told = [];
	const made = {id: ids++, role: 'share', state: 'live', peers: new Map(), refused: new Map(),
		layers: [direct.layerState(), direct.layerState()], outbox: [], told: [0, 0, 0, 0],
		caps: BALANCE | MOVES, worker: {postMessage: (message) => told.push(message)},
		plan: {strong: true, codec: 'av01', alias: false}, heard: told, ...more};
	made.layers[1].strong = true;
	links.set(made.id, made);
	return made;
};
const asks = (peer, form, takes = 0) => Object.assign(peer, {asked: form & ASK_IF ? 0 : form,
	named: form & ~ASK_IF, takes});
// Lets what a converter started (its encoder, a chunk's sealing) finish.
const settle = async () => {
	for (let at = 0; at < 60; at++) await Promise.resolve();
};
const tick = async (link, ms = 1000) => {
	clock += ms;
	convert.convertTick(link, clock);
	await settle();
};
const frame = (at) => ({timestamp: at * 1000});
const message = (kind, flags, ...body) => new Uint8Array([WIRE, kind, flags, ...body]);

beforeEach(() => {
	convert.setCaps(GPU);
	refuse = () => false;
	coders.length = 0;
	decoders.length = 0;
	pictures.length = 0;
	stalled = false;
});
afterEach(() => {
	for (const link of links.values()) convert.stopConvert(link);
	links.clear();
	capacity.forget();
	resetForms();
	convert.setCaps(null);
});

test('only a watch that decodes the stream at its best, and may pass it on, offers to convert', () => {
	const link = watch();
	assert.deepEqual(convert.offers(link, clock), convert.pageCaps());
	assert.equal(convert.pageCaps().dec, AV1 | HEVC);
	for (const [why, more] of [['a leaf (bandwidth saver)', {leaf: true}], ['a lower form', {form: 2}],
		['resting', {form: 0}], ['a voice', {voice: true}], ['through the relay', {direct: false}],
		['no tree room', {tree: false}], ['not live', {state: 'connecting'}],
		['a layer its browser refused', {fullRefused: true}]]) {
		assert.equal(convert.offers(watch(more), clock), null, why);
	}
	// It lately failed to keep up.
	const broken = watch({convBroken: {until: clock + 1, wait: 60000}});
	assert.equal(convert.offers(broken, clock), null);
	assert.ok(convert.offers(broken, clock + 1));
	// A page converts up to two streams at a time.
	link.conv = {state: 'ready'};
	const next = watch();
	assert.ok(convert.offers(next, clock), 'a second watch offers while one converts');
	next.conv = {state: 'ready'};
	assert.equal(convert.MAX_CONVERTS, 2);
	assert.equal(convert.offers(watch(), clock), null, 'a third does not while two convert');
	assert.ok(convert.offers(link, clock), 'the ones converting still offer');
	assert.ok(convert.offers(next, clock));
	link.conv = next.conv = null;
	// A browser that decodes no strong codec, or a GPU that converts nothing.
	setPlainOnly(true);
	assert.equal(convert.offers(watch(), clock), null);
	resetForms();
	convert.setCaps(null);
	assert.equal(convert.offers(link, clock), null);
});

test('a late watch offers nothing new but keeps a conversion it has', async () => {
	// The stream reaches the watch late (timing.js's `lagging`): 350 ms late in three of the
	// last eight seconds.
	const late = () => {
		const steer = steerState();
		steer.worst = [0.35, 0.35, 0.35, 0.05, 0.05, 0.05, 0.05, 0.05];
		return {steer, time: {at: wallNow()}};
	};
	const idle = watch({timing: late()});
	assert.equal(lagging(idle), true);
	assert.equal(convert.offers(idle, clock), null, 'no conversion starts on a late stream');
	// One converting for a viewer carries on: its report keeps its GPU and BUSY (with WEAK), and
	// the sharer's page moves the viewer only once the spell has lasted LATE_MS (seats.js).
	const link = watch(), needy = viewer(link, {layer: 1, want: 1});
	asks(needy, ASK_PLAIN);
	await tick(link);
	assert.equal(link.conv.state, 'ready');
	link.timing = late();
	assert.ok(convert.offers(link, clock));
	assert.equal(convert.absorbs(link, clock), true, 'it still answers its viewer\'s request');
	await tick(link, 250);
	link.timing.time.at = wallNow();
	await tick(link, 250);
	assert.ok(link.conv, 'and goes on converting');
	assert.equal(link.conv.state, 'ready');
});

test('a viewer needs converting when it asks for a plain codec and does not take the stream\'s', () => {
	const link = watch(), peer = viewer(link);
	assert.equal(convert.needs(link, asks(peer, 1, STRONG_CODECS)), false);
	assert.equal(convert.needs(link, asks(peer, ASK_PLAIN)), true);
	assert.equal(convert.needs(link, asks(peer, ASK_STEPPED)), true);
	assert.equal(convert.needs(link, asks(peer, ASK_IF | ASK_PLAIN)), true, 'named, not asked');
	assert.equal(convert.needs(link, asks(peer, ASK_PLAIN, HEVC)), true, 'takes HEVC, gets AV1');
	// A viewer passing on a request from below that itself takes the stream's codec keeps it.
	assert.equal(convert.needs(link, asks(peer, ASK_PLAIN, AV1)), false);
	link.fullVideo.codec = HEVC;
	assert.equal(convert.needs(link, asks(peer, ASK_PLAIN, AV1)), true);
	assert.equal(convert.needs(link, asks(peer, ASK_PLAIN, HEVC)), false);
});

test('a converter answers requests for a plain codec itself, and passes on only what it must', () => {
	const link = watch(), one = viewer(link), two = viewer(link);
	asks(one, ASK_STEPPED);
	asks(two, ASK_IF | ASK_PLAIN, HEVC);
	assert.equal(convert.absorbs(link, clock), true);
	assert.equal(direct.wantsFull(link), 1, 'its viewer wants the layer: as sent will do');
	assert.equal(direct.namedBelow(link), 1);
	assert.equal(direct.takenBelow(link), STRONG_CODECS, 'it answers for them itself');
	// The layer is not known yet (the world layer): still its to answer.
	link.fullVideo = null;
	assert.equal(convert.absorbs(link, clock), true);
	// The sharer's fallback to H.264 ends only once nobody asks it for a plain codec.
	link.fullVideo = {...SOURCE, kind: 'held'};
	assert.equal(convert.absorbs(link, clock), true);
	// H.264 by the sharer's own plan, a layer converted above, or a picture nothing worth it
	// can be made of: the requests climb as they always did.
	for (const full of [{...SOURCE, kind: 'plain', codec: H264}, {...SOURCE, kind: 'converted',
		codec: H264}, {...SOURCE, width: 1280, height: 720, framerate: 30}]) {
		link.fullVideo = full;
		assert.equal(convert.absorbs(link, clock), false, full.kind);
		assert.equal(direct.wantsFull(link), ASK_STEPPED);
		assert.equal(direct.namedBelow(link), ASK_STEPPED);
		assert.equal(direct.takenBelow(link), 0, 'what every viewer it serves takes');
	}
	asks(one, 1, AV1 | HEVC);
	assert.equal(direct.takenBelow(link), HEVC);
	// A watch that does not convert passes everything.
	const pass = watch({leaf: true}), below = viewer(pass);
	asks(below, ASK_PLAIN, HEVC);
	assert.equal(direct.wantsFull(pass), ASK_PLAIN);
	assert.equal(direct.takenBelow(pass), HEVC);
});

test('a wide report says what a viewer takes and converts, and reads back the same', () => {
	convert.setCaps({dec: AV1 | HEVC, enc: {[H264]: 0xfc, [HEVC]: 0x3c, [AV1]: 0x0c}});
	const link = watch(), old = viewer(link, {caps: BALANCE | MOVES}), said = viewer(link);
	asks(old, ASK_PLAIN, HEVC);
	said.tree = [[said.id, 0, 0, TAKES | MOVABLE, SAID | STEPPED, 0, 0, 0, 0, 37]];
	const bytes = direct.treeBytes(link);
	assert.equal(bytes[1], TREE_WIDE);
	assert.equal(bytes.length, 4 + 3 * WIDE_ENTRY);
	const source = {id: 77, caps: BALANCE | MOVES | CONVERTS};
	const tree = direct.readTree(source, bytes);
	assert.equal(tree.length, 3);
	const [own, first, second] = tree;
	assert.deepEqual(own.slice(0, 3), [77, 0, 2]);
	assert.equal(own[4], SAID, 'its own word, converting nothing yet');
	assert.equal(own[5], AV1 | HEVC | (AV1 | HEVC) << 2,
		'takes both strong codecs, and its GPU decodes both');
	assert.deepEqual(own.slice(6, 9), [0xfc, 0x3c, 0x0c]);
	assert.deepEqual(direct.entryCaps(own), {dec: AV1 | HEVC, shrinks: false,
		enc: {[H264]: 0xfc, [HEVC]: 0x3c, [AV1]: 0x0c}}, 'a source from before sizes is told none');
	// A viewer that sends no wide report: its source says what its request said.
	assert.deepEqual(first.slice(0, 2), [old.id, 77]);
	assert.equal(first[4], TOLD);
	assert.equal(first[5], HEVC);
	assert.equal(direct.entryCaps(first), null);
	// One that does is passed on as it said it.
	assert.deepEqual(second.slice(4), [SAID | STEPPED, 0, 0, 0, 0, 37, 0]);
	// While it converts, and for a viewer that needs pictures it may skip.
	link.conv = {state: 'ready', bitrate: 1};
	link.form = 3;
	const busy = direct.readTree(source, direct.treeBytes(link))[0];
	assert.equal(busy[4], SAID | BUSY | STEPPED);
	assert.equal(busy[5] & STRONG_CODECS, 0, 'at a plain form it takes no strong codec');
	assert.equal(direct.entryCaps(busy), null, 'and offers nothing');
	link.conv = null;
});

test('a watch\'s own entry says what else its page\'s GPU does', () => {
	const link = watch(), other = watch(), said = viewer(link);
	said.tree = [[said.id, 0, 0, TAKES | MOVABLE, SAID, 0, 0, 0, 0, 0]];
	const source = {id: 77, caps: BALANCE | MOVES | CONVERTS};
	const read = () => direct.readTree(source, direct.treeBytes(link));
	assert.equal(read()[0][4], SAID);
	assert.equal(direct.entryWork(read()[0]), 0);
	other.conv = {gen: 1, ...RUNGS[R1080]};
	const [own, kid] = read();
	assert.equal(own[4], SAID | ELSE, 'for a page from before the number, that there is something');
	assert.equal(own[5] >> 4, gpu.pack(gpu.rungWork(R1080)));
	assert.equal(own[5] & 0x0f, direct.readTree(source, direct.treeBytes(other))[0][5] & 0x0f,
		'beside the codecs, which it leaves alone');
	assert.equal(direct.entryWork(own), gpu.unpack(gpu.pack(gpu.rungWork(R1080))));
	assert.equal(kid[4], SAID, 'only its own entry');
	assert.equal(direct.entryWork(kid), 0);
	// What a viewer's page says of itself is passed on as it came: a guess (`GUESS`), and its work.
	said.tree[0][4] = SAID | GUESS | ELSE;
	said.tree[0][5] = 9 << 4 | HEVC;
	assert.deepEqual(read()[1].slice(4, 6), [SAID | GUESS | ELSE, 9 << 4 | HEVC]);
	assert.equal(direct.entryWork(read()[1]), gpu.unpack(9));
	// A page from before the number says ELSE alone: as much as a 1080p60 conversion.
	said.tree[0][5] = HEVC;
	assert.equal(direct.entryWork(read()[1]), gpu.rungWork(R1080));
	other.conv = null;
});

test('a wide report is only read from a viewer that was offered one, and a narrow one stays', () => {
	const link = watch(), bytes = direct.treeBytes(link);
	assert.equal(direct.readTree({id: 5, caps: BALANCE | MOVES}, bytes), null);
	assert.equal(direct.readTree({id: 5, caps: BALANCE | MOVES | CONVERTS},
		bytes.subarray(0, bytes.length - 1)), null, 'a malformed one');
	// To a source that does not offer CONVERTS (the relay, an older page): the report as ever.
	link.caps = BALANCE | MOVES;
	const narrow = direct.treeBytes(link);
	assert.equal(narrow[1], TREE);
	assert.equal(narrow.length, 4 + TREE_ENTRY);
	const [entry] = direct.readTree({id: 5, caps: BALANCE | MOVES | CONVERTS}, narrow);
	assert.deepEqual(entry.slice(4), [0, 0, 0, 0, 0, 0, 0]);
	assert.equal(direct.entryCaps(entry), null);
});

test('a report says that a page makes pictures smaller, to a source that reads it', () => {
	convert.setCaps({dec: AV1 | H264, enc: {[H264]: 0xfc}});
	const link = watch({caps2: SIZES}), below = viewer(link);
	below.tree = [[below.id, 0, 0, TAKES | MOVABLE, SAID, HEVC << 2, 4, 0, 0, 0, SHRINKS]];
	const source = {id: 77, caps: BALANCE | MOVES | CONVERTS}, bytes = direct.treeBytes(link);
	assert.equal(bytes.length, 4 + 2 * SIZED_ENTRY);
	const [own, kid] = direct.readTree(source, bytes);
	assert.equal(own[5], AV1 | HEVC | AV1 << 2, 'the codecs as ever: no bit of H.264 among them');
	assert.equal(own[10], SHRINKS | PLAIN_IN);
	assert.deepEqual(direct.entryCaps(own), {dec: AV1 | H264, shrinks: true,
		enc: {[H264]: 0xfc, [HEVC]: 0, [AV1]: 0}});
	assert.deepEqual(direct.entryCaps(kid), {dec: HEVC, shrinks: true,
		enc: {[H264]: 4, [HEVC]: 0, [AV1]: 0}}, 'passed on as it said it');
	// One that converts nothing now says nothing of sizes, and bits nobody knows are dropped.
	link.form = 2;
	assert.equal(direct.readTree(source, direct.treeBytes(link))[0][10], 0);
	bytes[4 + SIZED_ENTRY - 1] = 0xff;
	assert.equal(direct.readTree(source, bytes)[0][10], SHRINKS | PLAIN_IN);
	assert.equal(direct.readTree(source, bytes.subarray(0, bytes.length - 1)), null);
});

test('a wide report carries a finer upload than the bucket', () => {
	assert.equal(capacity.fine(0), 0);
	assert.equal(capacity.fineOf(0), 0);
	for (const upload of [100000, 1000000, 3000000, 8000000, 40000000]) {
		const back = capacity.fineOf(capacity.fine(upload));
		assert.ok(back <= upload * 1.0001 && back > upload * 0.96, `${upload} read ${back}`);
	}
	assert.equal(capacity.fine(1e12), 255);
	// An entry's fine byte where it has one, else its bucket.
	const flags = capacity.bucket(8000000) << capacity.UPLOAD;
	assert.equal(capacity.entryUpload([1, 0, 0, flags, 0, 0, 0, 0, 0, 0]), 8000000);
	assert.equal(capacity.entryUpload([1, 0, 0, flags]), 8000000);
	const fine = capacity.entryUpload([1, 0, 0, flags, 0, 0, 0, 0, 0, capacity.fine(6000000)]);
	assert.ok(fine > 5700000 && fine <= 6000000, String(fine));
});

test('a request says which strong codecs its viewer takes, only to a source that asked', () => {
	const link = share(), peer = viewer(link);
	const send = (to, value) => direct.fromViewer(link, to,
		new Uint8Array([WIRE, LAYER, 0, value]).buffer);
	send(peer, ASK_PLAIN | ASK_HEVC);
	assert.deepEqual([peer.asked, peer.named, peer.takes, peer.want], [ASK_PLAIN, ASK_PLAIN, HEVC,
		ASK_PLAIN]);
	send(peer, ASK_IF | ASK_STEPPED | ASK_AV1 | ASK_HEVC);
	assert.deepEqual([peer.asked, peer.named, peer.takes], [0, ASK_STEPPED, STRONG_CODECS]);
	send(peer, 1);
	assert.deepEqual([peer.asked, peer.takes], [1, 0], 'a request without them, as ever');
	assert.equal(peer.open, true);
	// Bits past the two codecs, or a form that is none.
	const odd = viewer(link);
	send(odd, ASK_PLAIN | 32);
	assert.equal(odd.open, false);
	const bad = viewer(link);
	send(bad, ASK_IF | ASK_AV1);
	assert.equal(bad.open, false);
	// A viewer this link never offered CONVERTS must not send them.
	const old = viewer(link, {caps: BALANCE | MOVES});
	send(old, ASK_PLAIN);
	assert.equal(old.open, true);
	send(old, ASK_PLAIN | ASK_AV1);
	assert.equal(old.open, false);
});

test('a covered room\'s share hears of no plain request, but of every stepped one', () => {
	const link = share(), one = viewer(link), two = viewer(link);
	Object.assign(one, {want: ASK_PLAIN});
	Object.assign(two, {want: 1});
	direct.refresh(link);
	assert.deepEqual(link.heard.pop(), {type: 'direct', viewers: 2, full: 2, plain: 1, stepped: 0});
	link.absorb = true;
	link.stepping = 2;
	direct.refresh(link);
	assert.deepEqual(link.heard.pop(), {type: 'direct', viewers: 2, full: 2, plain: 0, stepped: 2});
	// The sharer keeps the layer as sent for a direct viewer that only passes a request on, and
	// turns away one that does not take it itself, to wait on the world layer for its move.
	one.tree = [[one.id, 0, 1, TAKES, SAID, AV1, 0, 0, 0, 0]];
	assert.equal(direct.passing(link, one), true);
	assert.equal(direct.refuses(link, one), false);
	assert.equal(direct.targetLayer(link, one), 1);
	one.tree = [[one.id, 0, 1, TAKES, SAID, HEVC, 0, 0, 0, 0]];
	assert.equal(direct.refuses(link, one), true);
	assert.equal(direct.targetLayer(link, one), 0);
	link.absorb = false;
	one.tree = [[one.id, 0, 1, TAKES, SAID, AV1, 0, 0, 0, 0]];
	assert.equal(direct.refuses(link, one), true, 'not covered: as before converters');
});

test('a conversion starts with its first viewer, in H.264 at the picture\'s rung', async () => {
	const link = watch(), needy = viewer(link, {layer: 1, want: 1}), fine = viewer(link, {layer: 1,
		want: 1});
	asks(needy, ASK_PLAIN);
	asks(fine, 1, STRONG_CODECS);
	// The strong layer as its source sends it.
	direct.fanout(link, message(CONFIG, FULL | STRONG, 9));
	direct.fanout(link, message(VIDEO, FULL | START | END | KEY, 1));
	assert.equal(fine.dc.sent.length, 2);
	assert.equal(needy.dc.sent.length, 0, 'held back from a layer it cannot take');
	assert.equal(convert.holdsBack(link, needy), true);
	await tick(link);
	const conv = link.conv, [encoder] = coders;
	assert.equal(conv.state, 'ready');
	assert.deepEqual([conv.codec, conv.rung, conv.width, conv.height, conv.layers],
		[H264, R1080, 1920, 1080, 1]);
	assert.equal(encoder.config.hardwareAcceleration, 'prefer-hardware', 'never on the CPU');
	assert.equal(encoder.config.codec.slice(0, 4), 'avc1');
	assert.deepEqual(encoder.config.avc, {format: 'annexb'});
	assert.equal(encoder.config.bitrate, RUNGS[R1080].bitrate);
	assert.equal(encoder.config.scalabilityMode, undefined);
	assert.equal(convert.convertBits(link), RUNGS[R1080].bitrate + direct.SOUND_BITS);
	assert.equal(direct.targetLayer(link, needy), CONVERTED);
	assert.equal(direct.targetLayer(link, fine), 1);
	// Its watch hands it each picture it decoded: the first is a keyframe, sealed under the key
	// the sharer seals with, behind a configuration of its own.
	convert.convertFrame(link, frame(40), clock);
	await settle();
	const layer = link.layers[CONVERTED];
	assert.equal(layer.config[1], CONFIG);
	assert.equal(layer.config[2] & (FULL | STRONG), FULL, 'H.264: every browser decodes it');
	const said = JSON.parse(new TextDecoder().decode(layer.config.subarray(3)));
	assert.deepEqual(said, {video: {codec: encoder.config.codec, width: 1920, height: 1080,
		framerate: 60, bitrate: RUNGS[R1080].bitrate, converted: true, from: 'av01'}, audio: null,
	epoch: 5});
	assert.equal(layer.keyed, true);
	const got = needy.dc.sent;
	assert.equal(got.length, 2, 'the converted configuration and its keyframe');
	assert.equal(got[1][1], VIDEO);
	assert.equal(got[1][2], FULL | START | END | KEY);
	assert.equal(new DataView(got[1].buffer).getFloat64(3, true), 40000, 'the sharer\'s own stamp');
	assert.equal(needy.layer, CONVERTED);
	assert.equal(fine.dc.sent.length, 2, 'nothing of it reaches a viewer on the layer as sent');
	assert.equal(link.upstream, 1, 'and the layer its source sends is what it still follows');
	convert.convertFrame(link, frame(57), clock);
	await settle();
	assert.equal(needy.dc.sent.at(-1)[2], FULL | START | END);
	assert.deepEqual(encoder.frames, [true, false]);
});

test('a converter makes HEVC for viewers that all take it, and H.264 once one does not', async () => {
	convert.setCaps(GPU_ALL);
	const link = watch(), one = viewer(link, {layer: 1, want: 1});
	asks(one, ASK_PLAIN, HEVC);
	await tick(link);
	assert.equal(link.conv.codec, HEVC);
	assert.equal(coders[0].config.codec.slice(0, 4), 'hvc1');
	assert.deepEqual(coders[0].config.hevc, {format: 'annexb'});
	assert.equal(coders[0].config.bitrate, RUNGS[R1080].bitrate / 2);
	convert.convertFrame(link, frame(1), clock);
	await settle();
	assert.equal(link.layers[CONVERTED].config[2] & (FULL | STRONG), FULL | STRONG,
		'a strong codec: a page that cannot decode it says so, as for a share\'s own');
	// A viewer that takes neither joins: H.264 for both, at once.
	const two = viewer(link, {layer: 1, want: 1});
	asks(two, ASK_PLAIN);
	await tick(link);
	assert.equal(link.conv.codec, H264);
	assert.equal(coders[0].state, 'closed');
	// It leaves: H.264 still suits the one that stays, so HEVC comes back only after HOLD_MS.
	link.peers.delete(two.id);
	await tick(link);
	assert.equal(link.conv.codec, H264);
	await tick(link, HOLD_MS - 1000);
	assert.equal(link.conv.codec, H264);
	await tick(link, 1000);
	assert.equal(link.conv.codec, HEVC);
});

test('a viewer that needs pictures it may skip gets H.264 in two temporal layers', async () => {
	convert.setCaps(GPU_ALL);
	const link = watch(), one = viewer(link, {layer: 1, want: 1});
	asks(one, ASK_STEPPED, HEVC);
	await tick(link);
	const [encoder] = coders;
	assert.equal(link.conv.codec, H264, 'strong codecs are never layered');
	assert.equal(link.conv.layers, 2);
	assert.equal(encoder.config.scalabilityMode, 'L1T2');
	convert.convertFrame(link, frame(1), clock);
	encoder.layer = 1;
	convert.convertFrame(link, frame(2), clock);
	encoder.layer = 0;
	convert.convertFrame(link, frame(3), clock);
	await settle();
	const flags = one.dc.sent.filter((bytes) => bytes[1] === VIDEO).map((bytes) => bytes[2]);
	assert.deepEqual(flags, [FULL | START | END | KEY, FULL | START | END | DROPPABLE,
		FULL | START | END]);
	const said = JSON.parse(new TextDecoder().decode(link.layers[CONVERTED].config.subarray(3)));
	assert.equal(said.video.layers, 2);
});

test('a conversion ends HOLD_MS after its last viewer, or at once when it may not go on', async () => {
	const link = watch(), one = viewer(link, {layer: 1, want: 1});
	asks(one, ASK_PLAIN);
	await tick(link);
	assert.ok(link.conv);
	asks(one, 1, STRONG_CODECS);
	await tick(link, HOLD_MS - 1000);
	assert.ok(link.conv, 'it runs on a while: the viewer may be back');
	await tick(link, 1000);
	assert.equal(link.conv, null);
	assert.equal(coders[0].state, 'closed');
	// The bandwidth saver: no offer, so nothing to convert with.
	asks(one, ASK_PLAIN);
	await tick(link);
	assert.ok(link.conv);
	link.leaf = true;
	await tick(link);
	assert.equal(link.conv, null);
	assert.equal(link.layers[CONVERTED].config, null);
});

test('a converter that cannot keep up stops offering, twice as long each time', async () => {
	const link = watch(), one = viewer(link, {layer: 1, want: 1});
	asks(one, ASK_PLAIN);
	await tick(link);
	// Its encoder has made a picture, so it is no longer starting.
	convert.convertFrame(link, frame(1), clock);
	coders[0].encodeQueueSize = 3;
	for (let at = 2; at <= convert.SLOW_TIMES; at++) convert.convertFrame(link, frame(at), clock);
	assert.ok(link.conv);
	convert.convertFrame(link, frame(9), clock);
	assert.equal(link.conv, null);
	assert.equal(convert.offers(link, clock), null);
	assert.equal(convert.absorbs(link, clock), false, 'its viewers\' requests climb the tree again');
	assert.equal(direct.wantsFull(link), ASK_PLAIN);
	assert.deepEqual(link.convBroken, {until: clock + convert.BROKEN_MS, wait: convert.BROKEN_MS});
	assert.equal(gpu.elsewhere(link, clock), gpu.rungWork(R1080), 'its GPU is asked last for a while');
	await tick(link, convert.BROKEN_MS);
	assert.ok(link.conv, 'it tries again');
	// Its encoder fails outright.
	coders.at(-1).init.error(new Error('gone'));
	assert.equal(link.conv, null);
	assert.equal(link.convBroken.wait, 2 * convert.BROKEN_MS);
	link.convBroken.wait = convert.MAX_BROKEN_MS;
	link.convBroken.until = clock;
	await tick(link);
	convert.convertSlow(link, clock);
	for (let at = 0; at < convert.SLOW_TIMES; at++) convert.convertSlow(link, clock);
	assert.equal(link.convBroken.wait, convert.MAX_BROKEN_MS);
});

test('one of two conversions that breaks leaves the other, and the page converts one a while', async () => {
	const one = watch(), two = watch();
	asks(viewer(one, {layer: 1, want: 1}), ASK_PLAIN);
	asks(viewer(two, {layer: 1, want: 1}), ASK_PLAIN);
	await tick(one);
	convert.convertTick(two, clock);
	await settle();
	assert.ok(one.conv && two.conv, 'one GPU converts both streams');
	const [, encoder] = coders;
	encoder.init.error(new Error('gone'));
	assert.equal(two.conv, null);
	assert.deepEqual(two.convBroken, {until: clock + convert.BROKEN_MS, wait: convert.BROKEN_MS});
	await tick(one);
	assert.equal(one.conv.state, 'ready', 'the other carries on');
	// No second conversion meanwhile: not from a third watch either.
	const three = watch();
	assert.equal(convert.offers(three, clock), null);
	assert.ok(convert.offers(one, clock), 'the one converting still offers');
	clock += convert.BROKEN_MS - 1001;
	assert.equal(convert.offers(three, clock), null);
	clock += 1;
	assert.ok(convert.offers(three, clock), 'once the pair wait is over, a second may start');
	// One that breaks alone leaves the page free to convert two.
	convert.stopConvert(one);
	const four = watch();
	asks(viewer(four, {layer: 1, want: 1}), ASK_PLAIN);
	await tick(four);
	coders.at(-1).init.error(new Error('gone'));
	assert.equal(four.conv, null);
	one.conv = {state: 'ready'};
	assert.ok(convert.offers(three, clock), 'nothing else converted when it broke');
	one.conv = null;
});

test('an encoder that has made nothing yet is starting, not falling behind', async () => {
	const link = watch(), one = viewer(link, {layer: 1, want: 1});
	asks(one, ASK_PLAIN);
	await tick(link);
	const [encoder] = coders, conv = link.conv;
	// A GPU's encoder takes a moment to begin, longer on a busy one: the pictures it was given
	// wait in its queue, and those that come meanwhile are left out without a count.
	encoder.encodeQueueSize = 3;
	for (let at = 1; at <= 30; at++) {
		clock += 16;
		convert.convertFrame(link, frame(at), clock);
	}
	assert.equal(link.conv, conv, 'still converting');
	assert.deepEqual([conv.slow, conv.slowAt.length, encoder.frames.length], [0, 0, 0]);
	assert.equal(link.convBroken, undefined);
	// It begins: from its first picture on, a queue with no room is a converter behind.
	encoder.encodeQueueSize = 0;
	convert.convertFrame(link, frame(40), clock);
	assert.deepEqual(encoder.frames, [true]);
	encoder.encodeQueueSize = 3;
	convert.convertFrame(link, frame(41), clock);
	assert.equal(conv.slow, 1);
});
test('an encoder that never begins is a converter that broke', async () => {
	const link = watch(), one = viewer(link, {layer: 1, want: 1});
	asks(one, ASK_PLAIN);
	await tick(link);
	coders[0].encodeQueueSize = 3;
	clock += convert.START_MS - 1;
	convert.convertFrame(link, frame(1), clock);
	assert.ok(link.conv);
	clock += 1;
	convert.convertFrame(link, frame(2), clock);
	assert.equal(link.conv, null);
	assert.deepEqual(link.convBroken, {until: clock + convert.BROKEN_MS, wait: convert.BROKEN_MS});
});
test('a conversion\'s decoder that has made nothing yet is starting too', async () => {
	const link = watch({fullSetup: SETUP}), one = viewer(link, {layer: 1, want: 1});
	asks(one, ASK_PLAIN);
	await tick(link);
	stalled = true;
	chunk(link, true, 1);
	const [decoder] = decoders, conv = link.conv;
	// Its chunks wait in its queue: they are given all the same, or it would have to start
	// again at a keyframe it has not made a picture of yet.
	decoder.decodeQueueSize = 9;
	for (let at = 2; at <= 30; at++) {
		clock += 16;
		chunk(link, false, at);
	}
	assert.equal(decoder.chunks.length, 30);
	assert.deepEqual([link.conv, conv.slow], [conv, 0]);
	// One that never begins broke.
	clock += convert.START_MS;
	chunk(link, false, 31);
	assert.equal(link.conv, null);
	assert.ok(link.convBroken);
});

// The full layer's decoder configuration as watch.js keeps it for a conversion (`fullSetup`).
const SETUP = {codec: 'av01.0.09M.08', codedWidth: 1920, codedHeight: 1080,
	optimizeForLatency: true};
const chunk = (link, key, at) => convert.convertChunk(link, key, at * 1000, new Uint8Array(4),
	clock);

test('a conversion decodes the stream itself, whatever its page shows of it', async () => {
	const link = watch({fullSetup: SETUP}), one = viewer(link, {layer: 1, want: 1});
	asks(one, ASK_PLAIN);
	// Nothing is decoded for a conversion that has not begun.
	chunk(link, true, 1);
	assert.equal(decoders.length, 0);
	await tick(link);
	const [encoder] = coders;
	// Its own decoder starts at the stream's next keyframe, on the GPU like its encoder: until
	// then the watch's pictures are what it has (`convertFrame`).
	assert.equal(convert.convertOwn(link), false);
	chunk(link, false, 2);
	assert.equal(decoders.length, 0);
	convert.convertFrame(link, frame(2), clock);
	assert.deepEqual(encoder.frames, [true]);
	chunk(link, true, 3);
	const [decoder] = decoders;
	assert.deepEqual(decoder.config, {...SETUP, hardwareAcceleration: 'prefer-hardware'});
	assert.deepEqual(decoder.chunks, ['key']);
	assert.equal(convert.convertOwn(link), true);
	assert.deepEqual(encoder.frames, [true, false]);
	assert.deepEqual(pictures.map((picture) => picture.closed), [true],
		'a picture is given back as soon as the encoder has it');
	// From then on the watch's own pictures, late or never on a page nobody shows, are not
	// wanted (watch.js asks `convertOwn`), and one the conversion already encoded while the
	// two decoders overlapped is not encoded twice.
	convert.convertFrame(link, frame(3), clock);
	convert.convertFrame(link, frame(2), clock);
	assert.deepEqual(encoder.frames, [true, false]);
	chunk(link, false, 4);
	chunk(link, false, 5);
	assert.deepEqual(decoder.chunks, ['key', 'delta', 'delta']);
	assert.deepEqual(encoder.frames, [true, false, false, false]);
	await settle();
	const stamps = one.dc.sent.filter((bytes) => bytes[1] === VIDEO)
		.map((bytes) => new DataView(bytes.buffer).getFloat64(3, true));
	assert.deepEqual(stamps, [2000, 3000, 4000, 5000]);
	// A decoder with no room waits for the next keyframe, and counts as a picture missed.
	decoder.decodeQueueSize = 9;
	chunk(link, false, 6);
	chunk(link, false, 7);
	assert.equal(link.conv.slow, 1, 'once: the pictures after it wait for a keyframe unasked');
	decoder.decodeQueueSize = 0;
	chunk(link, true, 8);
	assert.deepEqual(decoder.chunks, ['key', 'delta', 'delta', 'key']);
});

test('a conversion\'s decoder outlives a change of what it makes, and follows the stream', async () => {
	convert.setCaps(GPU_ALL);
	const link = watch({fullSetup: SETUP}), one = viewer(link, {layer: 1, want: 1});
	asks(one, ASK_PLAIN, HEVC);
	await tick(link);
	chunk(link, true, 1);
	assert.equal(link.conv.codec, HEVC);
	// The picture turns to text: H.264 from now on, from the same decoder, with no wait for a
	// keyframe of the stream's.
	link.fullVideo = {...SOURCE, text: true};
	await tick(link);
	await tick(link, HOLD_MS);
	await settle();
	assert.equal(link.conv.codec, H264);
	assert.equal(decoders.length, 1);
	assert.equal(decoders[0].state, 'configured');
	assert.equal(convert.convertOwn(link), true);
	chunk(link, false, 2);
	assert.deepEqual(coders.at(-1).frames, [true]);
	// The sharer's encoder starts over (a new configuration): a new decoder from its keyframe.
	link.fullSetup = {...SETUP};
	chunk(link, false, 3);
	assert.equal(decoders.length, 1, 'nothing of the new stream before its keyframe');
	assert.deepEqual(coders.at(-1).frames, [true]);
	chunk(link, true, 4);
	assert.equal(decoders.length, 2);
	assert.equal(decoders[0].state, 'closed');
	assert.deepEqual(coders.at(-1).frames, [true, false]);
	// Its last viewer gone for good, the decoder goes with the conversion.
	asks(one, 1, STRONG_CODECS);
	await tick(link);
	await tick(link, HOLD_MS);
	assert.equal(link.conv, null);
	assert.equal(decoders[1].state, 'closed');
	assert.equal(convert.convertOwn(link), false);
});

test('a GPU that does not decode the stream after all is a converter that broke', async () => {
	const link = watch({fullSetup: SETUP}), one = viewer(link, {layer: 1, want: 1});
	asks(one, ASK_PLAIN);
	await tick(link);
	chunk(link, true, 1);
	decoders[0].init.error(new Error('no decoder'));
	assert.equal(link.conv, null);
	assert.equal(decoders[0].state, 'closed');
	assert.deepEqual(link.convBroken, {until: clock + convert.BROKEN_MS, wait: convert.BROKEN_MS});
});

test('a GPU without the encoder after all is a converter that broke, never the CPU', async () => {
	const link = watch(), one = viewer(link, {layer: 1, want: 1});
	asks(one, ASK_PLAIN);
	refuse = (config) => config.hardwareAcceleration === 'prefer-hardware';
	await tick(link);
	assert.equal(link.conv, null);
	assert.equal(coders.length, 0);
	assert.ok(link.convBroken);
});

// A 1440p share, and a viewer that plays nothing over 1080p (a streaming stick: `link.no1440`).
const BIG = {...SOURCE, width: 2560, height: 1440};
const TAKES_ALL = {dec: AV1 | HEVC | H264, enc: {[H264]: EVERY, [HEVC]: EVERY, [AV1]: EVERY}};
const stickOf = (link, more = {}) => {
	const stick = viewer(link, {layer: 1, want: 1, ...more});
	link.no1440 = new Set([...(link.no1440 || []), stick.id]);
	return stick;
};

test('a converter makes a 1440p share smaller for a stick, in the best codec it takes', async () => {
	convert.setCaps(TAKES_ALL);
	const link = watch({fullVideo: {...BIG}}), fine = viewer(link, {layer: 1, want: 1});
	const stick = stickOf(link);
	asks(fine, 1, STRONG_CODECS);
	asks(stick, 1, STRONG_CODECS);
	direct.fanout(link, message(CONFIG, FULL | STRONG, 9));
	direct.fanout(link, message(VIDEO, FULL | START | END | KEY, 1));
	assert.equal(fine.dc.sent.length, 2);
	assert.equal(stick.dc.sent.length, 0, 'never a picture larger than it plays');
	assert.deepEqual([convert.needs(link, fine), convert.needs(link, stick)], [false, true]);
	await tick(link);
	assert.deepEqual([link.conv.codec, link.conv.rung, link.conv.width, link.conv.height],
		[AV1, R1080, 1920, 1080], 'the share\'s own codec, smaller');
	assert.equal(direct.targetLayer(link, stick), CONVERTED);
	assert.equal(direct.targetLayer(link, fine), 1, 'everyone else keeps 1440p');
	// One that takes only HEVC beside H.264, and a picture of text.
	asks(stick, ASK_PLAIN, HEVC);
	await tick(link);
	assert.deepEqual([link.conv.codec, link.conv.rung], [HEVC, R1080]);
	link.fullVideo = {...BIG, text: true};
	await tick(link);
	await tick(link, HOLD_MS);
	assert.deepEqual([link.conv.codec, link.conv.rung], [H264, R1080]);
});

test('a converter with no 1080p60 makes 1080p30 for a stick', async () => {
	convert.setCaps({dec: AV1, enc: {[H264]: EVERY & ~(1 << R1080), [AV1]: 1 | 1 << R1080_30}});
	const link = watch({fullVideo: {...BIG}}), stick = stickOf(link);
	asks(stick, 1, AV1);
	await tick(link);
	assert.deepEqual([link.conv.codec, link.conv.rung, link.conv.framerate, link.conv.height],
		[AV1, R1080_30, 30, 1080]);
});

test('a 1440p share in H.264 is converted for its size alone', async () => {
	convert.setCaps(TAKES_ALL);
	const link = watch({fullVideo: {...BIG, kind: 'plain', codec: H264}});
	link.layers[1].strong = false;
	const fine = viewer(link, {layer: 1, want: 1}), stick = stickOf(link);
	asks(fine, ASK_PLAIN);
	asks(stick, ASK_PLAIN);
	assert.equal(convert.holdsBack(link, fine), false);
	assert.equal(convert.holdsBack(link, stick), true);
	assert.equal(convert.absorbs(link, clock), false, 'requests climb as in any H.264 share');
	await tick(link);
	assert.deepEqual([link.conv.codec, link.conv.rung], [H264, R1080]);
	assert.equal(direct.targetLayer(link, stick), CONVERTED);
	assert.equal(direct.targetLayer(link, fine), 1, 'a viewer without AV1 takes it as it is');
	convert.convertFrame(link, frame(40), clock);
	await settle();
	const said = JSON.parse(new TextDecoder().decode(link.layers[CONVERTED].config.subarray(3)));
	assert.equal(said.video.from, 'avc1');
	// The sharer's fallback to H.264 (`held`) is one too.
	link.fullVideo = {...BIG, kind: 'held', codec: AV1};
	await tick(link);
	assert.deepEqual([link.conv.from, link.conv.codec, link.conv.rung], [H264, H264, R1080]);
	// At 1080p nobody needs it, and a GPU that does not decode H.264 makes nothing of it.
	link.fullVideo = {...SOURCE, kind: 'plain', codec: H264};
	await tick(link);
	assert.equal(link.conv, null);
	convert.setCaps(GPU_ALL);
	link.fullVideo = {...BIG, kind: 'plain', codec: H264};
	await tick(link);
	assert.equal(link.conv, null);
	assert.equal(convert.holdsBack(link, stick), true, 'the stick waits at the small picture');
	assert.equal(convert.holdsBack(link, fine), false);
});

test('a converter counts the sticks under a viewer, unless a converter between sees to them', () => {
	convert.setCaps(TAKES_ALL);
	const link = watch({fullVideo: {...BIG}, no1440: new Set([9001])});
	const between = viewer(link, {layer: 1, want: 1});
	asks(between, 1, STRONG_CODECS);
	const entry = (id, parent, sizes = 0) => [id, parent, 0, MOVABLE, SAID,
		STRONG_CODECS | (sizes ? AV1 << 2 : 0), sizes ? EVERY : 0, 0, 0, 0, sizes];
	between.tree = [entry(between.id, 0), entry(9001, between.id)];
	assert.equal(convert.needs(link, between), true, 'it passes on what it is sent');
	between.tree = [entry(between.id, 0, SHRINKS), entry(9001, between.id)];
	assert.equal(convert.needs(link, between), false, 'it makes the stick\'s picture itself');
	between.tree = [entry(between.id, 0), entry(9000, between.id, SHRINKS), entry(9001, 9000)];
	assert.equal(convert.needs(link, between), false);
	between.tree = [entry(between.id, 0), entry(9000, between.id), entry(9001, 9000)];
	assert.equal(convert.needs(link, between), true);
	// A share that fits the stick, or one converted above, is nobody's to make smaller.
	link.fullVideo = {...SOURCE};
	assert.equal(convert.needs(link, between), false);
	link.fullVideo = {...BIG, kind: 'converted'};
	assert.equal(convert.needs(link, between), false);
});

test('a converter goes back to the larger picture HOLD_MS after its stick left', async () => {
	convert.setCaps(TAKES_ALL);
	const link = watch({fullVideo: {...BIG}}), plain = viewer(link, {layer: 1, want: 1});
	const stick = stickOf(link);
	asks(plain, ASK_PLAIN);
	asks(stick, 1, STRONG_CODECS);
	await tick(link);
	assert.deepEqual([link.conv.codec, link.conv.rung], [H264, R1080]);
	link.peers.delete(stick.id);
	await tick(link);
	assert.equal(link.conv.rung, R1080, 'what it makes still suits the viewer it has');
	await tick(link, HOLD_MS);
	assert.deepEqual([link.conv.codec, link.conv.rung], [H264, 0]);
	// A stick that comes is served at once.
	stickOf(link, {asked: 1, named: 1, takes: AV1});
	await tick(link);
	assert.equal(link.conv.rung, R1080);
});
