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
let failModule = false, failStart = false, failNext = 0;
const EMPTY_WASM = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
globalThis.fetch = async () => ({ok: true, arrayBuffer: async () => EMPTY_WASM.buffer.slice(0)});
globalThis.AudioWorkletNode = class {
	constructor() {
		this.sent = [];
		this.cut = false;
		this.port = {postMessage: (message) => this.sent.push(message)};
		nodes.push(this);
		const fails = failNext > 0 && failNext--;
		queueMicrotask(() => {
			if (failStart || fails) this.onprocessorerror();
			else this.port.onmessage({data: {type: 'ready'}});
		});
	}

	connect(other) {
		this.connected = true;
		(this.to = this.to || []).push(other);
	}

	disconnect() {
		this.cut = true;
		this.to = [];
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

const gate = (strictness = 1) => new processors['hywt-gate']({processorOptions: {strictness}});
const noise = (db, seconds, seed = 1) => {
	let state = seed;
	// Uniform noise of RMS `db`.
	return Float32Array.from({length: Math.round(seconds * RATE)}, () => {
		state = (state * 48271) % 2147483647;
		return (state / 2147483647 * 2 - 1) * amp(db) * Math.sqrt(3);
	});
};
const join = (...parts) => {
	const all = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of parts) {
		all.set(part, at);
		at += part.length;
	}
	return all;
};
const silence = (seconds) => new Float32Array(Math.round(seconds * RATE));
const gated = (processor, samples) => run(processor, [samples])[0];
// The level (dB) of `out` from `from` to `to` seconds against what went in 10 ms before.
const kept = (out, into, from, to) => {
	let came = 0, went = 0;
	for (let at = Math.round(from * RATE); at < to * RATE; at++) {
		went += out[at] ** 2;
		came += into[at - 480] ** 2;
	}
	return 10 * Math.log10(went / came);
};

test('the gate delays by 10 ms and passes a loud sound whole from its first sample', () => {
	const into = join(silence(0.1), tone(-20, 0.5));
	const out = gated(gate(1), into);
	for (let at = 4800 + 96; at < into.length - 480; at++) {
		assert.ok(Math.abs(out[at + 480] - into[at]) < 1e-6, `sample ${at}`);
	}
	assert.equal(peakOf(out, 0, 4800 + 480), 0, 'silent before');
});

test('Gentle opens at -55 and Strict at -35 dBFS, by the RMS', () => {
	for (const [strictness, at] of [[0, -55], [2, -35]]) {
		// A sine's RMS is 3 dB under its peak.
		const over = gated(gate(strictness), tone(at + 3 + 1, 1));
		assert.ok(peakOf(over, RATE / 2) > 0, `opens at ${at + 1}`);
		assert.equal(peakOf(gated(gate(strictness), tone(at + 3 - 1, 1))), 0, `shut at ${at - 1}`);
	}
});

test('it holds 0.25 s after the sound drops, then closes over 0.15 s', () => {
	const into = join(tone(-20, 0.5), noise(-90, 1));
	const out = gated(gate(2), into);
	const end = 0.5;
	assert.ok(Math.abs(kept(out, into, end + 0.02, end + 0.24)) < 0.01, 'held');
	assert.ok(kept(out, into, end + 0.3, end + 0.35) < -6, 'closing');
	assert.equal(peakOf(out, Math.round((end + 0.44) * RATE)), 0, 'shut');
});

test('Automatic uses -55 until 1 s is heard, then 10 over the quietest of the last 5 s', () => {
	const into = noise(-45, 4);
	const out = gated(gate(1), into);
	assert.ok(Math.abs(kept(out, into, 0.1, 0.9)) < 0.01, 'open at first');
	assert.equal(peakOf(out, RATE * 2), 0, 'shut once it is learned');
	// Speech 20 dB over that noise still opens it.
	const loud = join(into, tone(-20, 0.5));
	assert.ok(peakOf(gated(gate(1), loud), Math.round(RATE * 4.1)) > 0.05);
});

test('it never goes under -55 or over -35 dBFS', () => {
	for (const [db, opens, shut] of [[-70, -52, -58], [-30, -33, -37]]) {
		const room = noise(db, 4);
		for (const [then, wanted] of [[opens, true], [shut, false]]) {
			const into = join(room, silence(0), tone(then + 3, 0.6));
			const out = gated(gate(1), into);
			assert.equal(peakOf(out, Math.round(RATE * 4.4)) > amp(then), wanted, `${db}: ${then}`);
		}
	}
});

test('silent stretches, and the five on each side of them, teach it nothing', () => {
	// Noise after silence: its first 50 ms are not heard, nor is any stretch partly silent.
	const processor = gate(1);
	gated(processor, join(silence(1), noise(-60, 2)));
	assert.ok(processor.kept.slice(-150).every((each) => each === null || each > -62));
	const fresh = gate(1);
	gated(fresh, noise(-60, 0.2));
	assert.equal(fresh.heard, 10, 'decided 50 ms late, the first five not heard for what came before');
});

test('after a long digital silence it is at -55 again', () => {
	const into = join(noise(-45, 3), silence(5), noise(-45, 0.8));
	const out = gated(gate(1), into);
	assert.ok(Math.abs(kept(out, into, 8.1, 8.7)) < 0.01);
});

test('a strictness change keeps what was learned, and a stopped gate ends', () => {
	const processor = gate(1);
	gated(processor, noise(-45, 3));
	const heard = processor.heard;
	processor.port.onmessage({data: {type: 'strictness', value: 0}});
	assert.equal(processor.heard, heard);
	assert.ok(peakOf(gated(processor, noise(-45, 0.5)), RATE / 4) > 0, 'Gentle passes it');
	processor.port.onmessage({data: {type: 'stop'}});
	assert.equal(processor.process([[]], [[new Float32Array(128)]]), false);
});

// Your own microphone's gate (`own`): the same processor, opening much closer to the quiet.
const mine = (strictness = 1) =>
	new processors['hywt-gate']({processorOptions: {strictness, own: true}});

test('your mic\'s gate starts at -65 (Strict -62) before it has heard anything', () => {
	for (const [strictness, at] of [[0, -65], [1, -65], [2, -62]]) {
		const over = gated(mine(strictness), tone(at + 3 + 0.5, 0.3));
		assert.ok(peakOf(over, RATE / 4) > 0, `opens over ${at}`);
		assert.equal(peakOf(gated(mine(strictness), tone(at + 3 - 0.5, 0.3))), 0,
			`shut under ${at}`);
	}
});

test('your mic\'s gate opens 2, 3, or 4 dB over the quietest moment, within its range', () => {
	// The noise, what opens it, and what does not, for each step.
	for (const [strictness, above] of [[0, 2], [1, 3], [2, 4]]) {
		const processor = mine(strictness);
		gated(processor, noise(-50, 4));
		const threshold = 10 * Math.log10(processor.threshold);
		assert.ok(Math.abs(threshold - (-50 + above)) < 1.6, `${strictness}: ${threshold}`);
	}
	for (const [strictness, low, high] of [[0, -65, -42], [1, -65, -40], [2, -62, -38]]) {
		const quiet = mine(strictness);
		gated(quiet, noise(-75, 3));
		near(10 * Math.log10(quiet.threshold), low, 1e-9, `${strictness} floor`);
		const loud = mine(strictness);
		gated(loud, noise(-30, 3));
		near(10 * Math.log10(loud.threshold), high, 1e-9, `${strictness} ceiling`);
	}
});

test('your mic\'s gate holds 0.4, 0.25, or 0.15 s, and changes with the strictness', () => {
	for (const [strictness, hold] of [[0, 0.4], [1, 0.25], [2, 0.15]]) {
		const into = join(tone(-20, 0.5), noise(-90, 1));
		const out = gated(mine(strictness), into);
		assert.ok(Math.abs(kept(out, into, 0.5 + 0.01, 0.5 + hold - 0.01)) < 0.01, `held ${hold}`);
		assert.ok(kept(out, into, 0.5 + hold + 0.05, 0.5 + hold + 0.1) < -6, `closing ${hold}`);
	}
	const processor = mine(0);
	processor.port.onmessage({data: {type: 'strictness', value: 2}});
	assert.equal(processor.hold, Math.round(0.15 * RATE));
});

test('friends\' gate is as it was', () => {
	const processor = gate(1);
	near(10 * Math.log10(processor.threshold), -55, 1e-9, 'start');
	assert.equal(processor.hold, RATE / 4);
	gated(processor, noise(-50, 4));
	near(10 * Math.log10(processor.threshold), -40, 1.6, '10 over');
});

const {chain, state} = await import('../../../web/js/engine/comfort.js');
// A clock as far as a chain goes: gains and analysers that note what they lead to.
const wired = () => {
	const node = () => ({gain: {value: 1}, to: [], connect(other) { this.to.push(other); },
		disconnect() { this.to = []; }});
	return Object.assign(clock(), {createGain: node, createAnalyser: node, destination: node()});
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const CLEAN = {gate: false, strictness: 1, denoise: true, strength: 1};
const suppressors = () => nodes.length;

test('a suppressor goes in once it has started, and is stopped where no longer wanted', async () => {
	const ctx = wired(), into = ctx.createGain();
	const made = chain(ctx, 'voice', into, {clean: CLEAN});
	assert.deepEqual(made.head.to, [into], 'it plays as it came while loading');
	await settle();
	const node = nodes.at(-1);
	assert.deepEqual(made.head.to, [node]);
	assert.deepEqual(node.to, [into]);
	const count = suppressors();
	made.set({...CLEAN, strength: 2});
	assert.equal(suppressors(), count, 'no new one for a step');
	assert.deepEqual(node.sent.at(-1), {type: 'mix', mix: 0});
	made.set(null);
	assert.deepEqual(node.sent.at(-1), {type: 'stop'});
	assert.deepEqual(made.head.to, [into]);
	made.stop();
});

test('a voice that was silent is held until its suppressor is in', async () => {
	const ctx = wired(), into = ctx.createGain();
	const first = chain(ctx, 'voice', into, {clean: CLEAN});
	await settle();
	first.stop();
	// Loaded now: a new chain, and one that was silent at level 0, are held.
	for (const held of [() => chain(ctx, 'voice', into, {clean: CLEAN}), () => {
		const quiet = chain(ctx, 'voice', into);
		quiet.set(CLEAN, true);
		return quiet;
	}]) {
		const made = held();
		const [mute] = made.head.to;
		assert.ok(mute && mute.gain.value === 0, 'into a gain of 0, so that it runs');
		assert.deepEqual(mute.to, [into]);
		await settle();
		assert.deepEqual(made.head.to, [nodes.at(-1)]);
		made.stop();
	}
	// A switch turned on for a voice that plays does not hold it.
	const playing = chain(ctx, 'voice', into);
	playing.set(CLEAN, false);
	assert.deepEqual(playing.head.to, [into]);
	await settle();
	playing.stop();
});

test('a suppressor that starts after its chain stopped, or was switched off, is stopped', async () => {
	const ctx = wired(), into = ctx.createGain();
	for (const end of [(made) => made.stop(), (made) => made.set(null)]) {
		const made = chain(ctx, 'voice', into, {clean: CLEAN});
		end(made);
		await settle();
		const node = nodes.at(-1);
		assert.deepEqual(node.sent, [{type: 'stop'}]);
		assert.ok(!node.connected, 'never connected');
		made.stop();
	}
});

test('one suppressor failing while another starts leaves neither voice uncleaned in silence',
	async () => {
		const ctx = wired(), into = ctx.createGain();
		// The files are in, so both starts are under way at once: the first one's fails.
		const before = chain(ctx, 'voice', into, {clean: CLEAN});
		await settle();
		before.stop();
		const count = nodes.length;
		const two = [1, 2].map(() => chain(ctx, 'voice', into, {clean: CLEAN}));
		failNext = 1;
		await settle();
		await settle();
		assert.ok(nodes.length - count >= 2);
		const warned = state.noise === 'failed';
		for (const each of two) {
			assert.ok(warned || each.cancelling, 'cleaned, or the switch says why not');
		}
		for (const each of two) each.stop();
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
