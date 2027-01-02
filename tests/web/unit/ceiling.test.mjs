// The loudness ceiling's choice (ceiling.js) and its limiter's processor (ceiling.worklet.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {FakeStorage} from './fake-storage.mjs';

const KEY = 'hywt.ceiling';
// The worklet's globals, as a worklet's scope has them.
const RATE = 48000;
let Processor = null;
globalThis.sampleRate = RATE;
globalThis.AudioWorkletProcessor = class {};
globalThis.registerProcessor = (name, made) => {
	assert.equal(name, 'hywt-ceiling');
	Processor = made;
};
await import('../../../web/js/engine/ceiling.worklet.js');
const {STEPS, amplitudeOf, createCeiling} = await import('../../../web/js/ceiling.js');

const made = (storage) => {
	const applied = [], events = new EventTarget();
	const ceiling = createCeiling({storage, events, apply: (value) => applied.push(value)});
	return {ceiling, applied, events};
};
const stored = (events, key) => events.dispatchEvent(Object.assign(new Event('storage'), {key}));

test('the five steps run from Quietest to No limit', () => {
	assert.deepEqual(STEPS.map((step) => [step.word, step.db]), [['Quietest', -24],
		['Quiet', -18], ['Medium', -12], ['Loud', -6], ['No limit', 0]]);
});

test('the step is remembered in a key of its own, and applied at once', () => {
	const storage = new FakeStorage();
	const {ceiling, applied} = made(storage);
	assert.equal(ceiling.step.id, 'none', 'no limit at first');
	assert.deepEqual(applied, [1]);
	assert.equal(storage.getItem(KEY), null);
	ceiling.set(2);
	assert.equal(storage.getItem(KEY), 'medium');
	assert.equal(applied.at(-1), amplitudeOf(-12));
	const again = made(storage);
	assert.equal(again.ceiling.index, 2, 'kept over a reload');
	assert.deepEqual(again.applied, [amplitudeOf(-12)]);
});

test('an unknown stored value, or one set out of range, reads as No limit', () => {
	for (const value of ['', 'loudest', '-12', 'Medium', '{"a":1}', '2']) {
		const storage = new FakeStorage();
		storage.setItem(KEY, value);
		assert.equal(made(storage).ceiling.step.id, 'none', JSON.stringify(value));
	}
	const {ceiling} = made(new FakeStorage());
	for (const value of [-1, 5, 1.5, '2', NaN, undefined]) {
		ceiling.set(0);
		ceiling.set(value);
		assert.equal(ceiling.step.id, 'none', String(value));
	}
});

test('another tab\'s change is followed, and other keys are not', () => {
	const storage = new FakeStorage();
	const {ceiling, applied, events} = made(storage);
	let told = 0;
	ceiling.onChange(() => told++);
	storage.setItem(KEY, 'quiet');
	stored(events, 'hywt.settings.v1');
	assert.equal(ceiling.step.id, 'none');
	stored(events, KEY);
	assert.equal(ceiling.step.id, 'quiet');
	assert.equal(applied.at(-1), amplitudeOf(-18));
	assert.equal(told, 1);
	// The browser's storage cleared.
	storage.removeItem(KEY);
	stored(events, null);
	assert.equal(ceiling.step.id, 'none');
	assert.equal(told, 2);
});

test('refused storage keeps the choice for this page load', () => {
	const storage = new FakeStorage();
	storage.broken = true;
	const {ceiling, applied} = made(storage);
	ceiling.set(1);
	assert.equal(ceiling.step.id, 'quiet');
	assert.equal(applied.at(-1), amplitudeOf(-18));
	assert.equal(made(null).ceiling.step.id, 'none');
});

// Runs one block through `processor`: the channels given (none for an input with no channels),
// at `ceiling`; returns the two channels written.
const run = (processor, channels, ceiling, length = 128) => {
	const output = [new Float32Array(length), new Float32Array(length)];
	assert.equal(processor.process([channels], [output], {ceiling: [ceiling]}), true);
	return output;
};
const tone = (level, length = 128) => Float32Array.from({length},
	(_, at) => level * Math.sin(2 * Math.PI * 440 * at / RATE));
const peakOf = (samples) => samples.reduce((most, each) => Math.max(most, Math.abs(each)), 0);
const TARGET = (ceiling) => ceiling * 10 ** (-0.5 / 20);
const close = (a, b, how = 1e-4) => assert.ok(Math.abs(a - b) < how, `${a} is not ${b}`);

test('a loud sound is turned down to half a decibel under the ceiling, both ears alike', () => {
	const processor = new Processor();
	const ceiling = amplitudeOf(-12);
	const left = tone(5, 4800), right = tone(1, 4800);
	const [a, b] = run(processor, [left, right], ceiling, 4800);
	close(peakOf(a), TARGET(ceiling), 1e-3);
	assert.ok(peakOf(a) <= TARGET(ceiling) + 1e-6, 'never above the target');
	// The quieter ear is turned down as far as the loud one.
	for (let at = 0; at < 4800; at += 7) {
		if (Math.abs(left[at]) > 0.1) close(a[at] / left[at], b[at] / right[at], 1e-5);
	}
});

test('a sound under the ceiling is as it was', () => {
	const processor = new Processor();
	const quiet = tone(0.01);
	const [a, b] = run(processor, [quiet, quiet], amplitudeOf(-24));
	for (let at = 0; at < 128; at++) {
		assert.equal(a[at], quiet[at]);
		assert.equal(b[at], quiet[at]);
	}
});

test('the gain comes back toward 1 with a 150 ms release', () => {
	const processor = new Processor();
	const ceiling = 0.5;
	run(processor, [Float32Array.of(2), Float32Array.of(2)], ceiling, 1);
	const held = processor.gain;
	close(held, TARGET(ceiling) / 2, 1e-6);
	const silence = new Float32Array(RATE * 0.15);
	run(processor, [silence, silence], ceiling, silence.length);
	close(1 - processor.gain, (1 - held) / Math.E, 1e-6);
});

test('a step up starts the gain over, a step down keeps it', () => {
	const processor = new Processor();
	const silence = new Float32Array(1);
	run(processor, [Float32Array.of(2), Float32Array.of(2)], 0.5, 1);
	const held = processor.gain;
	run(processor, [silence, silence], 0.25, 1);
	assert.ok(processor.gain < held + 1e-3, 'kept on the way down');
	run(processor, [silence, silence], 0.5, 1);
	assert.equal(processor.gain, 1);
});

test('at No limit the input is copied, however loud', () => {
	const processor = new Processor();
	run(processor, [Float32Array.of(2), Float32Array.of(2)], 0.5, 1);
	const loud = tone(3), [a, b] = run(processor, [loud, loud], 1);
	assert.deepEqual(a, loud);
	assert.deepEqual(b, loud);
	assert.equal(processor.gain, 1);
});

test('an input with no channels writes nothing', () => {
	const processor = new Processor();
	const [a, b] = run(processor, [], 0.5);
	assert.equal(peakOf(a) + peakOf(b), 0);
});

// The page's stage (engine/audio.js) on a stand-in clock that notes when each gain is set and
// whether the worklet was asked for. As in Chromium, a module URL that failed once never loads.
const gains = [], loads = [], broken = new Set();
let failLoad = true;
const param = () => ({value: 0, sets: [], setValueAtTime(value, at) { this.sets.push([value, at]); }});
const node = () => ({connect() {}, disconnect() {}, start() {}, threshold: param(), knee: param(),
	ratio: param(), attack: param(), release: param(), gain: param()});
globalThis.AudioContext = class {
	constructor() {
		this.currentTime = 3;
		this.state = 'running';
		this.destination = node();
		this.audioWorklet = {addModule: async (url) => {
			loads.push(failLoad);
			if (failLoad) broken.add(url.href);
			if (broken.has(url.href)) throw new Error('no network');
		}};
	}
	createGain() {
		const made = node();
		gains.push(made);
		return made;
	}
	createDynamicsCompressor() { return node(); }
	createWaveShaper() { return node(); }
	createAnalyser() { return node(); }
	createConstantSource() { return {...node(), offset: param()}; }
	createOscillator() { return {...node(), frequency: param()}; }
	async resume() {}
};
globalThis.AudioWorkletNode = class {
	constructor() {
		this.parameters = new Map([['ceiling', param()]]);
		return Object.assign(this, {connect() {}, disconnect() {}});
	}
};
const audio = await import('../../../web/js/engine/audio.js');

test('a worklet that could not be loaded is asked for again at the next click', async () => {
	const context = audio.audioContext();
	assert.equal(await audio.loadCeiling(context), false);
	const asked = loads.length;
	failLoad = false;
	await audio.resumeAudio();
	assert.equal(loads.length, asked + 1);
	assert.equal(await audio.loadCeiling(context), true);
	assert.equal(loads.length, asked + 1, 'and once loaded, not again');
});

test('both of the clamp\'s gains are set at one time, far enough ahead to land together', () => {
	const context = audio.audioContext();
	audio.output(context);
	const [pre, post] = gains.slice(-2);
	audio.setCeiling(0.5);
	assert.deepEqual(pre.gain.sets, [[2, context.currentTime + 0.02]]);
	assert.deepEqual(post.gain.sets, [[0.5, context.currentTime + 0.02]]);
	audio.setCeiling(1);
});
