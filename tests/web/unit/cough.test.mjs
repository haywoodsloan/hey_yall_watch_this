// Mute coughs' worklet (web/js/engine/cough.worklet.js), run in Node: its features, network, and
// muting. What it catches is measured by tools/cough/evaluate.mjs.

import assert from 'node:assert/strict';
import {test} from 'node:test';

let Cough = null;
globalThis.sampleRate = 48000;
globalThis.AudioWorkletProcessor = class {
	constructor() { this.port = {postMessage() {}}; }
};
globalThis.registerProcessor = (name, made) => { Cough = made; };
const {Frames, Muting, Net, TIMES, fft, headStart, parseModel} =
	await import('../../../web/js/engine/cough.worklet.js');

const RATE = 48000;
let seed = 1;
const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
const noise = (length, level = 0.1) => Float32Array.from({length}, () => random() * level);

// A detector with random figures, whose score is moved by `bias`.
const made = (bias = 0) => {
	const header = Buffer.from(JSON.stringify({mel: {bands: 40, low: 60, high: 7000, window: 0.025,
		step: 0.01}, bands: 40, channels: 32, dilations: [1, 2, 4, 8]}).padEnd(200));
	const count = 80 + 32 * 40 * 3 + 32 + 4 * (32 * 3 + 32 + 32 * 32 + 32) + 33;
	const figures = Float32Array.from({length: count}, () => random() * 0.2);
	figures.fill(-4, 0, 40);
	figures.fill(3, 40, 80);
	figures[count - 1] = bias;
	const bytes = new Uint8Array(4 + header.length + count * 4);
	new DataView(bytes.buffer).setUint32(0, header.length, true);
	bytes.set(header, 4);
	bytes.set(new Uint8Array(figures.buffer), 4 + header.length);
	return bytes.buffer;
};

// `sound` through the worklet in blocks of 128, `at` mapping a sample to a message.
const run = (node, sound, at = {}, heard = sound) => {
	const out = new Float32Array(Math.floor(sound.length / 128) * 128);
	for (let from = 0; from < out.length; from += 128) {
		for (const [when, message] of Object.entries(at)) {
			if (when >= from && when < from + 128) node.port.onmessage({data: message});
		}
		node.process([[sound.subarray(from, from + 128)], [heard.subarray(from, from + 128)]],
			[[out.subarray(from, from + 128)]]);
	}
	return out;
};
// A node whose own score never mutes, so only marks do.
const marked = (path = {}) => new Cough({processorOptions: {model: made(-40), path}});

test('the FFT is the transform', () => {
	const n = 64, sound = noise(n, 1);
	const re = Float64Array.from(sound), im = new Float64Array(n);
	fft(re, im);
	for (let k = 0; k < n; k++) {
		let r = 0, i = 0;
		for (let t = 0; t < n; t++) {
			r += sound[t] * Math.cos(-2 * Math.PI * k * t / n);
			i += sound[t] * Math.sin(-2 * Math.PI * k * t / n);
		}
		assert.ok(Math.abs(re[k] - r) < 1e-9 && Math.abs(im[k] - i) < 1e-9, `bin ${k}`);
	}
});

const features = (rate, sound) => {
	const frames = new Frames(rate), all = [];
	for (const sample of sound) if (frames.push(sample)) all.push(Float32Array.from(frames.features));
	return all;
};

test('nothing above 7 kHz is heard, and another sample rate reads the same', () => {
	const tone = (rate, hz, level) => Float32Array.from({length: rate},
		(_, i) => level * Math.sin(2 * Math.PI * hz * i / rate));
	const low = tone(RATE, 500, 0.1);
	const both = tone(RATE, 9000, 0.1).map((value, i) => value + low[i]);
	const alone = features(RATE, low).at(-1), mixed = features(RATE, both).at(-1);
	const loud = alone.indexOf(Math.max(...alone));
	for (let band = 0; band < 40; band++) {
		if (alone[band] > alone[loud] - 5) assert.ok(Math.abs(alone[band] - mixed[band]) < 0.01);
		else assert.ok(mixed[band] < alone[loud] - 5, `band ${band} hears the 9 kHz tone`);
	}
	const other = features(44100, tone(44100, 500, 0.1)).at(-1);
	assert.ok(Math.abs(Math.max(...other) - alone[loud]) < 0.1);
});

test('a score depends on nothing that comes after it', () => {
	const model = parseModel(made());
	const scored = (sound) => {
		const net = new Net(model);
		return features(RATE, sound).map((each) => net.score(each));
	};
	const sound = noise(RATE), later = Float32Array.from(sound);
	later.set(noise(RATE / 2, 0.8), RATE / 2);
	assert.deepEqual(scored(later).slice(0, 50), scored(sound).slice(0, 50));
	assert.notDeepEqual(scored(later), scored(sound));
});

test('the rings give what a convolution over the whole sound gives', () => {
	const model = parseModel(made());
	const all = features(RATE, noise(RATE)).slice(0, 60);
	const {bands, wide, mean, std, first, blocks, out} = model;
	const causal = (rows, t, k, d) => rows[t - (2 - k) * d];
	const given = all.map((row) => row.map((value, i) => (value - mean[i]) / std[i]));
	let hidden = given.map((_, t) => Array.from({length: wide}, (_, c) => {
		let sum = first.bias[c];
		for (let i = 0; i < bands; i++) {
			for (let k = 0; k < 3; k++) {
				sum += first.weight[(c * bands + i) * 3 + k] * (causal(given, t, k, 1)?.[i] || 0);
			}
		}
		return Math.max(0, Math.fround(sum));
	}));
	for (const block of blocks) {
		const deep = hidden.map((_, t) => Array.from({length: wide}, (_, c) => {
			let sum = block.deepBias[c];
			for (let k = 0; k < 3; k++) {
				sum += block.deep[c * 3 + k] * (causal(hidden, t, k, block.dilation)?.[c] || 0);
			}
			return sum;
		}));
		hidden = hidden.map((row, t) => row.map((value, c) => {
			let sum = block.pointBias[c];
			for (let i = 0; i < wide; i++) sum += block.point[c * wide + i] * deep[t][i];
			return value + Math.max(0, sum);
		}));
	}
	const net = new Net(model);
	for (const [t, row] of all.entries()) {
		let sum = out.bias[0];
		for (let c = 0; c < wide; c++) sum += out.weight[c] * hidden[t][c];
		assert.ok(Math.abs(net.score(row) - 1 / (1 + Math.exp(-sum))) < 1e-3, `frame ${t}`);
	}
});

test('with nothing detected, the sound goes through sample for sample', () => {
	const sound = noise(RATE);
	assert.deepEqual(run(marked(), sound), sound.subarray(0, Math.floor(RATE / 128) * 128));
});

const level = Float32Array.from({length: 6 * RATE}, () => 0.5);
const gainAt = (out, seconds) => out[Math.round(seconds * RATE)] / 0.5;

test('a mark mutes within 10 ms by a 5 ms ramp, and the sound is back 0.3 s after its end', () => {
	const out = run(marked(), level, {[RATE]: {type: 'mark', on: true},
		[2 * RATE]: {type: 'mark', on: false}});
	assert.equal(gainAt(out, 0.99), 1);
	assert.ok(gainAt(out, 1.01) <= 0.1);
	for (let i = 1; i < out.length; i++) assert.ok(Math.abs(out[i] - out[i - 1]) < 0.5 / 200);
	assert.ok(gainAt(out, 2.15) === 0, 'held');
	assert.equal(gainAt(out, 2.3), 1);
});

test('each path in front of it holds the mute that much longer', () => {
	for (const [path, head] of [[{suppressor: 'standard'}, 1440],
		[{suppressor: 'standard-passing', gate: true}, 960], [{gate: true}, 480],
		[{suppressor: 'advanced'}, 2400]]) {
		assert.equal(headStart(path), head);
		const end = (given) => {
			const out = run(marked(given), level, {[RATE]: {type: 'mark', on: true},
				[2 * RATE]: {type: 'mark', on: false}});
			return out.findIndex((value, i) => i > 2 * RATE && value > 0);
		};
		assert.equal(end(path) - end({}), head);
	}
});

test('one mute lasts 3 s at most, and then the sound passes for 0.5 s at least', () => {
	const out = run(marked(), level, {[RATE / 2]: {type: 'mark', on: true}});
	const passing = [];
	for (let i = RATE / 2; i < out.length; i++) {
		if ((out[i] > 0.05) !== (out[i - 1] > 0.05)) passing.push(i / RATE);
	}
	// Muted at 0.5, back at about 3.5, muted again at about 4.
	assert.ok(passing[1] - passing[0] <= 3, `muted ${passing[1] - passing[0]} s`);
	assert.ok(passing[2] - passing[1] >= 0.5, `passed ${passing[2] - passing[1]} s`);
});

test('a score mutes from `on`, and until it has stayed under `off`', () => {
	const muting = new Muting(100, {...TIMES, on: 0.9, off: 0.5, hold: 0.1});
	const gains = [0.1, 0.95, 0.7, 0.7, 0.4, ...Array(15).fill(0.4)].map((score) => {
		muting.score(score);
		return muting.step();
	});
	assert.deepEqual(gains.slice(0, 2), [1, 0]);
	assert.equal(gains.lastIndexOf(0), 4 + 9, 'held 0.1 s past the last score over `off`');
});

test('60 s of sound takes under 3 s', () => {
	const node = new Cough({processorOptions: {model: made(), path: {}}});
	const sound = noise(60 * RATE);
	const started = performance.now();
	run(node, sound);
	assert.ok(performance.now() - started < 3000, `${performance.now() - started} ms`);
});
