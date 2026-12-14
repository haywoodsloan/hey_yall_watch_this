import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';

import {DOWNLOAD_BYTES, FILES, STORE} from '../../../web/js/engine/deepfilter.js';

const read = (url) => readFileSync(fileURLToPath(url));
const source = (name) => readFileSync(new URL(`../../../web/js/engine/${name}`, import.meta.url),
	'utf8');

test('Advanced\'s files are the ones the page checks a download against', () => {
	for (const file of Object.values(FILES)) {
		const bytes = read(file.url);
		assert.equal(bytes.length, file.bytes, file.url.pathname);
		assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256,
			file.url.pathname);
	}
	assert.equal(DOWNLOAD_BYTES, FILES.wasm.bytes + FILES.model.bytes);
	// The menu says how much it downloads.
	const page = readFileSync(new URL('../../../web/index.html', import.meta.url), 'utf8');
	assert.match(page, new RegExp(`one-time ${Math.round(DOWNLOAD_BYTES / 1e6)} MB download`));
});

test('a new build of Advanced is kept under a new name, so browsers download it once', () => {
	assert.ok(STORE.startsWith('hywt-deepfilternet-'));
	assert.ok(STORE.includes(FILES.wasm.sha256.slice(0, 12)));
	assert.ok(STORE.includes(FILES.model.sha256.slice(0, 12)));
});

test('the worklet holds the sound back exactly as far as the model does', () => {
	// The model's own settings, from config.ini in its archive.
	const archive = gunzipSync(read(FILES.model.url)).toString('latin1');
	const value = (name) => Number(new RegExp(`^${name} = (\\d+)`, 'm').exec(archive)[1]);
	const hop = value('hop_size'), window = value('fft_size');
	const ahead = Math.max(value('conv_lookahead'), value('df_lookahead'));
	assert.equal(value('sr'), 48000);
	assert.equal(Number(/const FRAME = (\d+);/.exec(source('deepfilter.worker.js'))[1]), hop);
	const worklet = source('deepfilter.worklet.js');
	assert.equal(Number(/const FRAME = (\d+);/.exec(worklet)[1]), hop);
	assert.equal(Number(/const LATE = (\d+);/.exec(worklet)[1]), (window - hop + ahead * hop) / hop);
	// The worker lowers each frame that comes back by the lift of the frame it is the sound of.
	assert.equal(Number(/const LATE = (\d+);/.exec(source('deepfilter.worker.js'))[1]),
		(window - hop + ahead * hop) / hop);
});

test('the worker calls only what the vendored glue exports', () => {
	const glue = readFileSync(new URL('../../../web/vendor/deepfilternet/df.js', import.meta.url),
		'utf8');
	const imported = /import \{([^}]+)\}/.exec(source('deepfilter.worker.js'))[1]
		.split(',').map((name) => name.trim()).filter(Boolean);
	for (const name of imported) {
		assert.match(glue, new RegExp(`export (function ${name}\\(|\\{ ${name} \\})`), name);
	}
});

// A voice for DeepFilterNet to keep: a pulse train at a wandering pitch, through the formants of
// four vowels, in syllables of a quarter second with a pause every fourth, scaled so its
// syllables are as loud as `level` dBFS, over a hiss `under` dB below that (negative: louder).
const RATE = 48000, FRAME = 480, LATE = 3;
const spoken = (seconds, level, under = 30) => {
	let seed = 1;
	const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
	const vowels = [[700, 1220, 2600], [300, 2300, 3000], [500, 900, 2500], [400, 1900, 2550]];
	const formants = vowels[0].map(() => [0, 0]);
	const voice = new Float32Array(seconds * RATE);
	let phase = 0;
	for (let i = 0; i < voice.length; i++) {
		const t = i / RATE, syllable = Math.floor(t * 4);
		phase += (120 + 20 * Math.sin(2 * Math.PI * 0.7 * t) + 8 * Math.sin(2 * Math.PI * 5 * t)) / RATE;
		let pulse = 0.02 * rand();
		if (phase >= 1) {
			phase -= 1;
			pulse += 1;
		}
		let sample = 0;
		vowels[syllable % vowels.length].forEach((frequency, k) => {
			const r = Math.exp(-Math.PI * (60 + 30 * k) / RATE), held = formants[k];
			const y = pulse + 2 * r * Math.cos(2 * Math.PI * frequency / RATE) * held[0] - r * r * held[1];
			held[1] = held[0];
			held[0] = y;
			sample += y / (k + 1);
		});
		voice[i] = syllable % 4 === 3 ? 0 : sample * Math.sqrt(Math.sin(Math.PI * (t * 4 - syllable)));
	}
	const power = (samples, frame) => {
		let sum = 0;
		for (let i = frame * FRAME; i < (frame + 1) * FRAME; i++) sum += samples[i] * samples[i];
		return sum / FRAME;
	};
	const frames = voice.length / FRAME;
	const powers = Array.from({length: frames}, (_, frame) => power(voice, frame));
	const loudest = Math.max(...powers);
	// The frames that carry the voice, after the first second (the network's settling).
	const voiced = powers.map((p, frame) => frame >= 100 && frame < frames - LATE
		&& p > loudest / 100);
	const average = powers.filter((_, frame) => voiced[frame]).reduce((a, b) => a + b) /
		voiced.filter(Boolean).length;
	const gain = Math.sqrt(10 ** (level / 10) / average);
	const hiss = Math.sqrt(3) * 10 ** ((level - under) / 20);
	const input = voice.map((sample) => sample * gain + rand() * hiss);
	// How loud the voice came out against how loud it went in, in dB, over the voiced frames.
	const kept = (output) => {
		let into = 0, out = 0;
		voiced.forEach((yes, frame) => {
			if (!yes) return;
			into += power(input, frame);
			out += power(output, frame + LATE);
		});
		return 10 * Math.log10((out + 1e-30) / into);
	};
	return {input, kept};
};

const advanced = () => ({
	module: new WebAssembly.Module(read(FILES.wasm.url)),
	model: new Uint8Array(read(FILES.model.url)).buffer,
});

// DeepFilterNet on its own, as its library runs it, with the worker's settings.
const alone = async (input) => {
	const df = await import('../../../web/vendor/deepfilternet/df.js');
	const {module, model} = advanced();
	df.initSync(module);
	const worker = source('deepfilter.worker.js');
	const setting = (name) => Number(new RegExp(`const ${name} = ([\\d.]+);`).exec(worker)[1]);
	const state = df.df_create(new Uint8Array(model), setting('ATTENUATION_DB'));
	df.df_set_post_filter_beta(state, setting('POST_FILTER'));
	const output = new Float32Array(input.length);
	for (let at = 0; at < output.length; at += FRAME) {
		output.set(df.df_process_frame(state, input.slice(at, at + FRAME)), at);
	}
	return output;
};

// deepfilter.worker.js as the page runs it, in this process: started with the module and the
// model, then sent every frame on its port; what comes back, in order.
let workers = 0;
const throughWorker = async (input) => {
	const said = [];
	globalThis.postMessage = (message) => said.push(message);
	globalThis.onmessage = null;
	await import(`../../../web/js/engine/deepfilter.worker.js?${++workers}`);
	const {port1, port2} = new MessageChannel();
	globalThis.onmessage({data: {type: 'start', ...advanced(), port: port2}});
	assert.deepEqual(said, [{type: 'ready'}]);
	const output = new Float32Array(input.length), frames = input.length / FRAME;
	await new Promise((resolve) => {
		let back = 0;
		port1.onmessage = ({data}) => {
			output.set(data.samples, data.seq * FRAME);
			if (++back === frames) resolve();
		};
		for (let seq = 0; seq < frames; seq++) {
			const samples = input.slice(seq * FRAME, (seq + 1) * FRAME);
			port1.postMessage({type: 'frame', seq, samples}, [samples.buffer]);
		}
	});
	port1.close();
	return output;
};

test('Advanced keeps a quiet voice, which the network on its own would mute', async () => {
	const quiet = spoken(4, -50);
	const muted = quiet.kept(await alone(quiet.input));
	assert.ok(muted < -60, `the network alone kept it at ${muted} dB`);
	const kept = quiet.kept(await throughWorker(quiet.input));
	assert.ok(kept > -10 && kept < 1, `it came out at ${kept} dB`);
});

test('Advanced hands loud sound to the network untouched', async () => {
	// A voice near clipping, and a quieter one under a louder noise, as in a loud room.
	for (const [level, under] of [[-12, 30], [-24, -9]]) {
		const {input} = spoken(2, level, under);
		assert.deepEqual(await throughWorker(input), await alone(input), `${level} dBFS`);
	}
});
