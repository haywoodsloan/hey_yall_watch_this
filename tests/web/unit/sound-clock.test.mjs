// The sound clock stays on the speakers while a stream needs it (audio.js's `steady`): Chromium
// runs a context that has been silent for 30 seconds from a timer instead, which in a window
// behind another fires too seldom, and the clock every share is stamped on then runs slow.
// It never does that to a graph holding a node it must pull by itself: an analyser with sound
// coming in and nothing connected after it.

import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';

// The browser's sound clock, as far as `steady` uses it: nodes that say what they are
// connected to, and a source that says when it was started and stopped.
const made = [];
const node = (context, kind) => {
	const one = {context, kind, to: [], started: 0, stopped: 0,
		connect(other) { this.to.push(other); return other; },
		disconnect() { this.to.length = 0; },
		start() { this.started++; },
		stop() { this.stopped++; }};
	made.push(one);
	return one;
};
globalThis.AudioContext = class {
	constructor() {
		this.state = 'running';
		this.sampleRate = 48000;
		this.currentTime = 0;
		this.destination = node(this, 'destination');
	}

	createConstantSource() { return node(this, 'source'); }

	createAnalyser() { return node(this, 'analyser'); }

	createBufferSource() { return node(this, 'hum'); }

	createGain() { return Object.assign(node(this, 'gain'), {gain: {value: 1}}); }

	createWaveShaper() { return node(this, 'shaper'); }

	createDynamicsCompressor() {
		const one = node(this, 'limiter');
		for (const name of ['threshold', 'knee', 'ratio', 'attack', 'release']) one[name] = {value: 0};
		return one;
	}

	createBuffer(channels, length, rate) {
		const samples = new Float32Array(length);
		return {length, sampleRate: rate, numberOfChannels: channels, getChannelData: () => samples};
	}
};

const audio = await import('../../../web/js/engine/audio.js');
const state = await import('../../../web/js/engine/state.js');

const kept = () => made.filter((one) => one.kind === 'analyser');
const feeding = (analyser) => made.filter((one) => one.to.includes(analyser));

beforeEach(() => {
	state.links.clear();
	audio.steady(false);
	made.length = 0;
});

test('a stream keeps a node the browser must pull by itself, which no speaker hears', () => {
	audio.steady(true);
	const [analyser] = kept();
	assert.ok(analyser, 'an analyser');
	assert.deepEqual(analyser.to, [], 'with nothing connected after it');
	const [source] = feeding(analyser);
	assert.ok(source && source.kind === 'source' && source.started === 1 && !source.stopped,
		'and a source that runs feeding it');
	assert.deepEqual(source.to, [analyser], 'which goes nowhere else');
	// Asked again, it is the one node still.
	audio.steady(true);
	assert.equal(kept().length, 1);
	audio.steady(false);
	assert.equal(source.stopped, 1);
	assert.deepEqual(source.to, []);
	// And made anew for the next stream.
	audio.steady(true);
	assert.equal(kept().length, 2);
});

test('it is kept from the first share or watch to the last', () => {
	const share = state.create('share');
	assert.equal(kept().length, 1);
	const watch = state.create('watch');
	assert.equal(kept().length, 1);
	const [source] = feeding(kept()[0]);
	state.drop(share.id);
	assert.equal(source.stopped, 0, 'a watch still needs the clock');
	assert.equal(state.links.has(share.id), false);
	state.drop(watch.id);
	assert.equal(source.stopped, 1);
	state.drop(watch.id);
	assert.equal(source.stopped, 1, 'dropping what is gone changes nothing');
});

test('the speakers are never handed dead silence meanwhile, and nobody hears what they get', () => {
	audio.steady(true, 'room');
	const [hum] = made.filter((one) => one.kind === 'hum');
	assert.ok(hum && hum.started === 1 && hum.loop, 'a sound that goes on');
	assert.deepEqual(hum.to, [audio.output(audio.audioContext())], 'out of the page\'s speakers');
	const samples = hum.buffer.getChannelData(0), rate = hum.buffer.sampleRate;
	const power = (list) => list.reduce((sum, each) => sum + each * each, 0) / list.length;
	const level = 10 * Math.log10(power(samples));
	// Chromium calls a page louder than -72.2 dBFS one that plays sound, and marks its tab.
	assert.ok(level < -74 && level > -80, `${level} dBFS`);
	// It is loud enough to be a sound to a device that takes 16-bit samples, all the way through.
	const step = 1 / 32768;
	for (let at = 0; at < samples.length; at += rate / 20) {
		const most = Math.max(...samples.subarray(at, at + rate / 20).map(Math.abs));
		assert.ok(most > 4 * step, `${most / step} steps at ${at}`);
	}
	// It joins up with itself: the tone under the hiss, which is random and alone differs by up to
	// 4.5 steps from one sample to the next.
	const mean = (list) => list.reduce((sum, each) => sum + each, 0) / list.length;
	assert.ok(Math.abs(mean(samples.subarray(0, 50)) - mean(samples.subarray(-50))) < 3 * step);
	audio.steady(true);
	audio.steady(false, 'room');
	assert.equal(hum.stopped, 0, 'a stream still wants it');
	audio.steady(false);
	assert.equal(hum.stopped, 1);
});

test('a sound that must be heard whole waits until the speakers have had time to wake', () => {
	const ctx = audio.audioContext();
	assert.equal(audio.wakingFor(), audio.WAKE_MS, 'nothing has woken them');
	audio.steady(true);
	assert.equal(audio.wakingFor(), audio.WAKE_MS);
	ctx.currentTime += audio.WAKE_MS / 4000;
	assert.ok(Math.abs(audio.wakingFor() - audio.WAKE_MS * 0.75) < 1e-6);
	ctx.currentTime += 60;
	assert.equal(audio.wakingFor(), 0);
	audio.steady(false);
	assert.equal(audio.wakingFor(), audio.WAKE_MS);
});
