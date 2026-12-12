// A watch's forms (watch.js): the full layer as sent, in H.264, at half the frame rate, or not
// at all for a rest, stepped down when the decoder falls behind and up again after each rest,
// and the request each form makes. Every step takes the clock it is given.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {
	ASK_IF, ASK_STEPPED, DROPPABLE, FORMS, FULL, KEY, LAYERS, links,
} from '../../../web/js/engine/state.js';
import {
	PLAIN_WAIT_MS, REST_MOST_MS, REST_MS, SLOW_MS, SLOW_TIMES, ask, configure, declines, handle,
	isPlainOnly, plainWait, request, resetForms, rested, setPlainOnly, slowDecode,
} from '../../../web/js/engine/watch.js';

const MINUTE = 60000;
// A watch's ladder fields as watch.js's `watcher` starts them, on a source offering FORMS and
// decoding a strong full layer.
const watchLink = (more = {}) => ({role: 'watch', form: isPlainOnly() ? 2 : 1, upAt: 0,
	climbed: false, behind: [], slowAt: [], rest: REST_MS, fullRefused: false, plainAt: 0,
	asked: 0, askedAt: -1e9, caps: LAYERS | FORMS, layer: 1, codec: 'av01',
	strongIn: true, noFull: false, forwarded: false, skipped: 0, needKey: false, ...more});
// SLOW_TIMES slow pictures from `at`, 100 ms apart; the time of the last.
const fallBehind = (link, at) => {
	for (let count = 0; count < SLOW_TIMES; count++) slowDecode(link, at + count * 100);
	return at + (SLOW_TIMES - 1) * 100;
};

// A watch in the engine's table, as `configure` checks before it acts on an answer.
let ids = 900;
const listed = (link) => {
	link.id = ids++;
	links.set(link.id, link);
	return link;
};

afterEach(() => {
	resetForms();
	links.clear();
});

test('three slow pictures within ten seconds step a strong full layer down to H.264', () => {
	assert.deepEqual([SLOW_TIMES, SLOW_MS, REST_MS, REST_MOST_MS, PLAIN_WAIT_MS],
		[3, 10000, MINUTE, 8 * MINUTE, 5000]);
	const link = watchLink();
	// Spread out, slow pictures are a passing hitch.
	for (let at = 0; at < 10; at++) assert.equal(slowDecode(link, at * 6000), false);
	assert.equal(link.form, 1);
	assert.equal(slowDecode(link, 60000), false);
	assert.equal(slowDecode(link, 65000), false);
	assert.equal(slowDecode(link, 69999), true);
	assert.equal(link.form, 2);
	assert.equal(link.upAt, 69999 + MINUTE);
	assert.equal(link.rest, 2 * MINUTE);
	// The forms it fell to (room.js tells the person of 3 and 0 only: H.264 looks the same).
	assert.deepEqual(link.behind, [2]);
	assert.equal(isPlainOnly(), false);
});

test('H.264 that falls behind goes to half the frame rate, then to the world layer', () => {
	const link = watchLink({codec: 'avc1', strongIn: false});
	fallBehind(link, 0);
	assert.equal(link.form, 3, 'a plain full layer from form 1 goes to 3');
	fallBehind(link, 1000);
	assert.equal(link.form, 0);
	assert.deepEqual(link.behind, [3, 0]);
	// At form 0 there is nothing left to fall behind on.
	assert.equal(slowDecode(link, 2000), false);
	const two = watchLink({form: 2, codec: 'avc1'});
	fallBehind(two, 0);
	assert.equal(two.form, 3);
});

test('a source without FORMS goes straight to the world layer and back to the full one', () => {
	const link = watchLink({caps: LAYERS});
	const at = fallBehind(link, 0);
	assert.equal(link.form, 0);
	assert.deepEqual(link.behind, [0]);
	rested(link, at + MINUTE - 1);
	assert.equal(link.form, 0, 'still resting');
	rested(link, at + MINUTE);
	assert.equal(link.form, 1);
	assert.equal(link.upAt, 0, 'nothing is due at the top');
});

test('two watches falling behind on AV1 take this page to H.264 for good', () => {
	const first = watchLink(), second = watchLink();
	fallBehind(first, 0);
	assert.equal(isPlainOnly(), false);
	fallBehind(second, 0);
	assert.equal(isPlainOnly(), true);
	// From then on a watch starts at form 2 and never steps up past it.
	const later = watchLink();
	assert.equal(later.form, 2);
	rested(first, 1e9);
	assert.equal(first.form, 2);
	assert.equal(request(first, true, 0), 2);
	assert.equal(request(later, true, 1), 2);
});

test('each rest doubles up to eight minutes, and a step that holds halves it', () => {
	const link = watchLink({codec: 'avc1', strongIn: false});
	let now = fallBehind(link, 0);
	assert.equal(link.form, 3);
	now = fallBehind(link, now + 1000);
	assert.equal(link.form, 0);
	assert.deepEqual([link.upAt - now, link.rest], [2 * MINUTE, 4 * MINUTE]);
	// Up one form after the rest: 0 to 3, the next step due a rest later.
	now = link.upAt;
	rested(link, now);
	assert.deepEqual([link.form, link.upAt - now], [3, 4 * MINUTE]);
	// It held until the next step was due: that halves the rest, and up again to 2.
	now = link.upAt;
	rested(link, now);
	assert.deepEqual([link.form, link.rest, link.upAt - now], [2, 2 * MINUTE, 2 * MINUTE]);
	now = link.upAt;
	rested(link, now);
	assert.deepEqual([link.form, link.rest, link.upAt], [1, MINUTE, 0]);
	// Down again from 1: the rests start from the halved one, and never fall below REST_MS.
	link.codec = 'avc1';
	const rests = [];
	for (let time = 0; time < 5; time++) {
		link.form = 1;
		now = fallBehind(link, now + 1);
		rests.push((link.upAt - now) / MINUTE);
	}
	assert.deepEqual(rests, [1, 2, 4, 8, 8]);
});

test('a watch asks for its form while its page or its viewers want the full layer', () => {
	const link = watchLink();
	assert.equal(request(link, false, 0), 0);
	assert.equal(request(link, true, 0), 1);
	// Its viewers' request climbs past its own form, and its own form past theirs.
	assert.equal(request(link, false, 2), 2);
	assert.equal(request(link, true, 3), 3);
	link.form = 3;
	assert.equal(request(link, false, 1), 3);
	// Resting at form 0, or refusing the layer for good, it asks for the world layer whatever
	// its viewers want; so does one whose full layer stopped.
	link.form = 0;
	assert.equal(request(link, true, 3), 0);
	Object.assign(link, {form: 1, fullRefused: true});
	assert.equal(request(link, true, 2), 0);
	Object.assign(link, {fullRefused: false, noFull: true});
	assert.equal(request(link, true, 0), 0);
});

test('a source without FORMS is asked for the full layer at most, and never in a plain form', () => {
	const link = watchLink({caps: LAYERS});
	assert.equal(request(link, true, 0), 1);
	assert.equal(request(link, false, 3), 1);
	link.form = 2;
	assert.equal(request(link, true, 0), 0);
	link.form = 3;
	assert.equal(request(link, true, 3), 0);
	setPlainOnly(true);
	assert.equal(request(watchLink({caps: LAYERS}), true, 0), 0);
});

test('a forwarded watch names the form it takes without asking for the full layer', () => {
	// It is sent whatever its source receives, so it says which form it could take (ASK_IF).
	const link = watchLink({forwarded: true, form: 2});
	assert.equal(request(link, false, 0), ASK_IF | 2);
	link.form = 3;
	assert.equal(request(link, false, 0), ASK_IF | 3);
	// Resting, it names the lightest form, and asks for nothing whoever wants the layer.
	link.form = 0;
	assert.equal(request(link, true, 2), ASK_IF | 3);
	// At form 1 it takes whatever it is sent, and passes on the form a viewer of its own named.
	link.form = 1;
	assert.equal(request(link, false, 0), 0);
	assert.equal(request(link, false, 0, 2), ASK_IF | 2);
	assert.equal(request(link, false, 0, 3), ASK_IF | 3);
	// Once it or a viewer wants the layer the request is a real one, in the highest form named.
	assert.equal(request(link, true, 0, 3), 3);
	assert.equal(request(link, false, 1, 2), 2);
	// Refusing the layer for good it names no form of its own.
	Object.assign(link, {form: 2, fullRefused: true});
	assert.equal(request(link, true, 0), 0);
	assert.equal(request(link, true, 0, 3), ASK_IF | 3);
	// A watch whose source is the sharer or the relay is moved by its request alone, and a source
	// without FORMS is named nothing.
	assert.equal(request(watchLink({form: 2}), false, 0, 3), 0);
	assert.equal(request(watchLink(), false, 0, 2), 0);
	assert.equal(request(watchLink({forwarded: true, form: 2, caps: LAYERS}), false, 0), 0);
	setPlainOnly(true);
	assert.equal(request(watchLink({forwarded: true}), false, 0), ASK_IF | 2);
});

test('a request that only names a form is sent to a forwarder, never the relay', () => {
	const sent = [];
	const out = {readyState: 'open', send: (bytes) => sent.push([...bytes])};
	const link = watchLink({forwarded: true, form: 2, accepted: true, dc: out});
	ask(link, false, 0, 0, 1000);
	assert.deepEqual(sent, [[2, 5, 0, ASK_IF | 2]]);
	assert.equal(link.plainAt, 0, 'nothing was asked for, so nothing is waited for');
	plainWait(link, 1e9);
	assert.equal(link.form, 2);
	// Going full screen makes it a real request.
	ask(link, true, 0, 0, 2000);
	assert.deepEqual(sent.at(-1), [2, 5, 0, 2]);
	assert.equal(link.plainAt, 2000);
	const relayed = watchLink({forwarded: true, form: 2, accepted: true,
		ws: {readyState: 1, send: (bytes) => sent.push([...bytes])}});
	ask(relayed, false, 0, 0, 1000);
	assert.equal(sent.length, 2);
});

test('a strong full layer still arriving five seconds after asking for H.264 rests the watch', () => {
	const sent = [];
	const link = watchLink({form: 2, accepted: true, dc: {readyState: 'open',
		send: (bytes) => sent.push([...bytes])}});
	ask(link, true, 0, 0, 1000);
	assert.deepEqual(sent, [[2, 5, 0, 2]]);
	assert.equal(link.plainAt, 1000);
	plainWait(link, 1000 + PLAIN_WAIT_MS - 1);
	assert.equal(link.form, 2);
	ask(link, true, 0, 0, 1000 + PLAIN_WAIT_MS);
	assert.equal(link.form, 0);
	assert.equal(link.upAt, 1000 + PLAIN_WAIT_MS + MINUTE);
	assert.deepEqual(link.behind, [], 'no source to blame on this computer');
	assert.deepEqual(sent, [[2, 5, 0, 2], [2, 5, 0, 0]]);
	// One that got H.264 in time stays.
	const fine = watchLink({form: 2, asked: 2, plainAt: 1000, strongIn: false});
	plainWait(fine, 1e9);
	assert.equal(fine.form, 2);
	// A forwarder that asked for H.264 only for a viewer keeps its own form, and the AV1 it
	// decodes until the plain layer comes.
	const forwarder = watchLink({form: 1, asked: 2, plainAt: 1000});
	plainWait(forwarder, 1e9);
	assert.equal(forwarder.form, 1);
	assert.equal(declines(forwarder), false);
});

test('a strong configuration this browser cannot decode takes the page to H.264', async () => {
	globalThis.VideoDecoder = {isConfigSupported: async () => ({supported: false})};
	const body = (codec) => new TextEncoder().encode(JSON.stringify({video: {codec, width: 2560,
		height: 1440, framerate: 60}}));
	const link = listed(watchLink({layer: 0, codec: 'avc1', strongIn: false}));
	await configure(link, body('av01.0.13M.08'), 1);
	assert.equal(isPlainOnly(), true);
	assert.equal(link.fullRefused, false);
	assert.equal(link.strongIn, true);
	resetForms();
	// From a source without FORMS, or an H.264 one, it is refused for this watch for good.
	const old = listed(watchLink({layer: 0, caps: LAYERS}));
	await configure(old, body('av01.0.13M.08'), 1);
	assert.deepEqual([isPlainOnly(), old.fullRefused], [false, true]);
	const big = listed(watchLink({layer: 0}));
	await configure(big, body('avc1.42e033'), 1);
	assert.deepEqual([isPlainOnly(), big.fullRefused], [false, true]);
	delete globalThis.VideoDecoder;
});

test('at half the frame rate droppable pictures are skipped before decoding', () => {
	const decoded = [];
	globalThis.EncodedVideoChunk = class { constructor(init) { Object.assign(this, init); } };
	const decoder = {state: 'configured', decodeQueueSize: 0, decode: (chunk) => decoded.push(chunk)};
	const link = watchLink({form: ASK_STEPPED, codec: 'avc1', strongIn: false, layered: true,
		videoDecoder: decoder});
	const picture = new Uint8Array(12);
	handle(link, 2, FULL | KEY, picture);
	handle(link, 2, FULL | DROPPABLE, picture);
	handle(link, 2, FULL, picture);
	assert.deepEqual(decoded.map((chunk) => chunk.type), ['key', 'delta']);
	assert.equal(link.skipped, 1);
	assert.equal(link.needKey, false, 'a skipped picture asks for no keyframe');
	// Back at form 2 they decode again at once.
	link.form = 2;
	handle(link, 2, FULL | DROPPABLE, picture);
	assert.equal(decoded.length, 3);
	// A strong full layer this watch turned away is not decoded.
	Object.assign(link, {strongIn: true});
	handle(link, 2, FULL, picture);
	assert.equal(decoded.length, 3);
	assert.equal(link.needKey, true);
	// A forwarded watch resting at form 0 is sent the layer all the same, and decodes it as at
	// form 3; one whose source moves it by its request lets it go.
	Object.assign(link, {strongIn: false, form: 0, forwarded: true});
	assert.equal(declines(link), false);
	handle(link, 2, FULL | KEY, picture);
	handle(link, 2, FULL | DROPPABLE, picture);
	assert.equal(decoded.length, 4);
	assert.equal(link.skipped, 2);
	link.forwarded = false;
	assert.equal(declines(link), true);
	handle(link, 2, FULL | KEY, picture);
	assert.equal(decoded.length, 4);
	delete globalThis.EncodedVideoChunk;
});
