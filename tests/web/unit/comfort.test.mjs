// Sound comfort: loading that can be retried, and (below) the presets, the gate, and the stored
// choices.

import assert from 'node:assert/strict';
import {test} from 'node:test';

// The worklets' globals, as a worklet's scope has them.
const RATE = 48000, processors = {};
globalThis.sampleRate = RATE;
globalThis.AudioWorkletProcessor = class {
	constructor() {
		this.port = {postMessage() {}, onmessage: null};
	}
};
globalThis.registerProcessor = (name, made) => { processors[name] = made; };
const {curve} = await import('../../../web/js/engine/comfort.worklet.js');

// Noise cancelling's loader (engine/denoise.js) on a stand-in clock. As in Chromium, a module URL
// that failed once never loads.
const asked = [], broken = new Set(), nodes = [];
let failModule = false, failStart = false;
const EMPTY_WASM = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
globalThis.fetch = async () => ({ok: true, arrayBuffer: async () => EMPTY_WASM.buffer.slice(0)});
globalThis.AudioWorkletNode = class {
	constructor() {
		this.sent = [];
		this.cut = false;
		this.port = {postMessage: (message) => this.sent.push(message)};
		nodes.push(this);
		queueMicrotask(() => {
			if (failStart) this.onprocessorerror();
			else this.port.onmessage({data: {type: 'ready'}});
		});
	}

	disconnect() {
		this.cut = true;
	}
};
const clock = () => ({sampleRate: 48000, audioWorklet: {addModule: async (url) => {
	asked.push(url.href);
	if (failModule) broken.add(url.href);
	if (broken.has(url.href)) throw new Error('no network');
}}});
const {denoiser} = await import('../../../web/js/engine/denoise.js');

test('a noise cancelling worklet that failed to load is asked for under a new URL', async () => {
	const ctx = clock();
	failModule = true;
	await assert.rejects(denoiser(ctx));
	failModule = false;
	const made = await denoiser(ctx);
	assert.equal(asked.length, 2);
	assert.equal(new URL(asked[1]).search, '?retry=1');
	made.stop();
	await denoiser(ctx);
	assert.equal(asked.length, 2, 'and once loaded, not again');
});

test('a suppressor that fails to start is stopped and taken out', async () => {
	failStart = true;
	await assert.rejects(denoiser(clock()));
	failStart = false;
	const node = nodes.at(-1);
	assert.deepEqual(node.sent, [{type: 'stop'}]);
	assert.ok(node.cut);
});

const amp = (db) => 10 ** (db / 20), dbOf = (level) => 20 * Math.log10(level);
const even = (step) => new processors['hywt-even']({processorOptions: {step}});
// Runs `samples` (one array a channel) through `processor` in blocks, and returns what came out.
const run = (processor, channels, length = channels[0] ? channels[0].length : 128) => {
	const out = (channels.length ? channels : [[]]).map(() => new Float32Array(length));
	for (let at = 0; at < length; at += 128) {
		const end = Math.min(at + 128, length);
		processor.process([channels.map((each) => each.subarray(at, end))],
			[out.map((each) => each.subarray(at, end))]);
	}
	return out;
};
const tone = (db, seconds, hz = 440) => Float32Array.from({length: Math.round(seconds * RATE)},
	(_, at) => amp(db) * Math.sin(2 * Math.PI * hz * at / RATE));
const peakOf = (samples, from = 0, to = samples.length) => {
	let most = 0;
	for (let at = from; at < to; at++) most = Math.max(most, Math.abs(samples[at]));
	return most;
};
const near = (value, wanted, how, what) => assert.ok(Math.abs(value - wanted) <= how,
	`${what}: ${value} is not ${wanted}`);

test('the Even out curve follows the table, never falls, boosts 9 dB at most, and leaves faint sound', () => {
	const table = [[-12, -16, -18, -21], [-24, -24, -24, -24], [-36, -32, -30, -27],
		[-60, -60, -60, -60]];
	for (const [into, ...outs] of table) {
		for (const [step, out] of outs.entries()) near(curve(step, into), out, 1e-9, `${step} ${into}`);
	}
	for (let step = 0; step < 3; step++) {
		let last = -Infinity;
		for (let db = -90; db <= 6; db += 0.1) {
			const out = curve(step, db);
			assert.ok(out >= last - 1e-9, `falls at ${db}`);
			assert.ok(out - db <= 9 + 1e-9, `boosts ${out - db} at ${db}`);
			if (db <= -54) assert.equal(out, db);
			last = out;
		}
		// Above -12 the last slope goes on.
		near(curve(step, 0) - curve(step, -12), curve(step, -12) - curve(step, -24), 1e-9, 'slope');
	}
});

test('a steady tone settles on the table', () => {
	for (const step of [0, 1, 2]) {
		for (const db of [-12, -24, -36, -60]) {
			const [out] = run(even(step), [tone(db, 1.5)]);
			near(dbOf(peakOf(out, RATE)), curve(step, db), 0.3, `${step} ${db}`);
		}
	}
});

test('it turns down from the first sample, and back up slowly', () => {
	const processor = even(2);
	run(processor, [tone(-36, 2)]);
	const [loud] = run(processor, [tone(-12, 1)]);
	assert.ok(dbOf(peakOf(loud)) <= dbOf(peakOf(loud, RATE / 2)) + 0.5, 'no sample above its settled level');
	const [quiet] = run(processor, [tone(-36, 1)]);
	assert.ok(dbOf(peakOf(quiet, 0, RATE / 20)) < -32, 'not yet back up after 50 ms');
	near(dbOf(peakOf(quiet, RATE * 0.8)), -27, 0.5, 'up after 0.8 s');
});

test('both channels get one gain, set by the louder, and a silent input writes silence', () => {
	const [left, right] = run(even(2), [tone(-12, 1), tone(-24, 1)]);
	near(dbOf(peakOf(left, RATE / 2) / peakOf(right, RATE / 2)), 12, 0.01, 'the ears keep their difference');
	near(dbOf(peakOf(left, RATE / 2)), -21, 0.3, 'the louder');
	const [silent] = run(even(2), [], 256);
	assert.equal(peakOf(silent), 0);
});

test('a processor told to stop ends', () => {
	const processor = even(1);
	processor.port.onmessage({data: {type: 'stop'}});
	assert.equal(processor.process([[]], [[new Float32Array(128)]]), false);
});

const {createComfort, read} = await import('../../../web/js/comfort.js');
const {FakeStorage} = await import('./fake-storage.mjs');
// settings.js writes to the browser's own storage.
globalThis.localStorage = new FakeStorage();
const {settings} = await import('../../../web/js/settings.js');
const KEY = 'hywt.comfort';
const START = {which: 'all', even: {on: false, step: 1}, gentle: {on: false, step: 1},
	clear: {on: false, step: 1}, gate: {on: false, step: 1}, denoise: {on: false, step: 1}};

const comfortOn = (storage) => {
	const applied = [], tried = [], events = new EventTarget();
	const comfort = createComfort({storage, events, apply: (value) => applied.push(value),
		tryAgain: (name) => tried.push(name)});
	return {comfort, applied, events, tried};
};
const storedIn = (events, key) => events.dispatchEvent(Object.assign(new Event('storage'), {key}));

test('everything starts off, and unknown stored values read as their start value', () => {
	assert.deepEqual(comfortOn(new FakeStorage()).comfort.value, START);
	for (const text of ['', 'x', '7', 'null', '[]', '{"which":"ears"}',
		'{"even":{"on":"yes","step":9},"gate":{"step":-1}}', '{"denoise":{"step":1.5}}']) {
		assert.deepEqual(read(text), START, text);
	}
	assert.deepEqual(read('{"which":"screens","clear":{"on":true,"step":2}}'),
		{...START, which: 'screens', clear: {on: true, step: 2}});
});

test('a choice is kept and applied at once, and a slider keeps its step while off', () => {
	const storage = new FakeStorage();
	const {comfort, applied, tried} = comfortOn(storage);
	let told = 0;
	comfort.onChange(() => told++);
	comfort.set('which', 'voices');
	comfort.set('gentle', {on: true});
	comfort.set('gentle', {step: 2});
	comfort.set('gentle', {on: false});
	assert.deepEqual(comfort.value.gentle, {on: false, step: 2});
	assert.equal(comfort.value.which, 'voices');
	assert.equal(applied.length, 5);
	assert.equal(told, 4);
	assert.deepEqual(tried, ['gentle'], 'a load is tried again only where a switch is turned on');
	assert.deepEqual(comfortOn(storage).comfort.value, comfort.value, 'kept over a reload');
});

test('another tab\'s change is followed, and a settings save leaves the key alone', () => {
	const storage = new FakeStorage();
	const {comfort, events} = comfortOn(storage);
	storage.setItem(KEY, '{"even":{"on":true,"step":0}}');
	storedIn(events, 'hywt.settings.v1');
	assert.equal(comfort.value.even.on, false);
	storedIn(events, KEY);
	assert.deepEqual(comfort.value.even, {on: true, step: 0});
	globalThis.localStorage.setItem(KEY, 'mine');
	settings.set('roomSounds', false);
	assert.equal(globalThis.localStorage.getItem(KEY), 'mine');
	storage.removeItem(KEY);
	storedIn(events, null);
	assert.deepEqual(comfort.value, START);
});

test('refused storage keeps the choice for this page load', () => {
	const storage = new FakeStorage();
	storage.broken = true;
	const {comfort} = comfortOn(storage);
	comfort.set('gate', {on: true});
	assert.equal(comfort.value.gate.on, true);
	comfort.set('which', 'screens');
	assert.equal(comfort.value.gate.on, true);
});
