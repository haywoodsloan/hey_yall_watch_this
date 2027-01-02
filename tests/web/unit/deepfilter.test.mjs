import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';

import {openStages} from '../../../web/js/engine/deepfilter-stages.js';
import {DOWNLOAD_BYTES, FILES, STORE} from '../../../web/js/engine/deepfilter.js';
import {startFlite} from '../../../web/js/ui/robot/flite.js';

const read = (url) => readFileSync(fileURLToPath(url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const source = (name) => readFileSync(new URL(`../../../web/js/engine/${name}`, import.meta.url),
	'utf8');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('Advanced\'s files are the ones the page checks a download against', () => {
	for (const file of Object.values(FILES)) {
		const bytes = read(file.url);
		assert.equal(bytes.length, file.bytes, file.url.pathname);
		assert.equal(sha256(bytes), file.sha256, file.url.pathname);
	}
	// The program is downloaded gzipped, and unpacks to the program the page checks it against.
	const program = gunzipSync(read(FILES.wasm.url));
	assert.deepEqual([...read(FILES.wasm.url).subarray(0, 2)], [0x1f, 0x8b]);
	assert.equal(program.length, FILES.wasm.unpacked.bytes);
	assert.equal(sha256(program), FILES.wasm.unpacked.sha256);
	assert.ok(WebAssembly.validate(program));
	assert.equal(DOWNLOAD_BYTES, FILES.wasm.bytes + FILES.model.bytes);
	// Settings says how much it downloads.
	const words = readFileSync(new URL('../../../web/js/ui/settings-dialog.js', import.meta.url),
		'utf8');
	assert.match(words, new RegExp(`one-time ${Math.round(DOWNLOAD_BYTES / 1e6)} MB download`));
});

// deepfilter.js loading Advanced as a page does, in this process, each file answered by
// `serve` (given its name), the model only once the program is in: whether it loaded, the
// names asked for, and how far loading said it had got between the two.
let pages = 0;
const loadServed = async (serve) => {
	const real = globalThis.fetch, asked = [];
	let release;
	const held = new Promise((resolve) => { release = resolve; });
	globalThis.fetch = async (url) => {
		const name = new URL(url).pathname.split('/').pop(), bytes = serve(name);
		asked.push(name);
		if (name !== 'DeepFilterNet3_onnx.bin') return new Response(bytes);
		return new Response(new ReadableStream({async pull(controller) {
			await held;
			controller.enqueue(bytes);
			controller.close();
		}}));
	};
	try {
		const page = await import(`../../../web/js/engine/deepfilter.js?${++pages}`);
		const loading = page.loadAdvanced();
		loading.catch(() => {});
		const share = page.FILES.wasm.bytes / page.DOWNLOAD_BYTES;
		for (const end = Date.now() + 10000; Date.now() < end; await sleep(10)) {
			const now = page.advancedStatus();
			if (now.state !== 'loading' || now.fraction > share - 1e-9) break;
		}
		const midway = page.advancedStatus().fraction;
		release();
		const loaded = await loading.then((ready) => ready.module instanceof WebAssembly.Module,
			() => false);
		return {loaded, asked: asked.sort(), midway, share};
	} finally {
		globalThis.fetch = real;
	}
};

test('Advanced\'s program comes packed, is taken as it is where a host unpacked it, and is '
	+ 'refused changed', async () => {
	const packed = read(FILES.wasm.url), program = gunzipSync(packed), model = read(FILES.model.url);
	const serving = (wasm) => (name) => (name === 'DeepFilterNet3_onnx.bin' ? model : wasm);
	const changed = (bytes) => {
		const copy = Uint8Array.from(bytes);
		copy[copy.length >> 1] ^= 1;
		return copy;
	};
	for (const [wasm, what] of [[packed, 'packed'], [program, 'unpacked on the way']]) {
		const {loaded, asked, midway, share} = await loadServed(serving(wasm));
		assert.ok(loaded, what);
		assert.deepEqual(asked, ['DeepFilterNet3_onnx.bin', 'df_bg.wasm.gz.bin']);
		// The program counts as its packed share of the download, however it came.
		assert.ok(Math.abs(midway - share) < 1e-9, `${what}: ${midway}, not ${share}`);
	}
	for (const [wasm, what] of [[changed(packed), 'packed'], [changed(program), 'unpacked']]) {
		assert.equal((await loadServed(serving(wasm))).loaded, false, what);
	}
});

test('a new build of Advanced is kept under a new name, so browsers download it once', () => {
	assert.ok(STORE.startsWith('hywt-deepfilternet-'));
	// The program as it runs names the store, not as it is downloaded: a browser that kept
	// this build before the program was packed has it still, under the program's own name.
	assert.equal(STORE, `hywt-deepfilternet-${FILES.wasm.unpacked.sha256.slice(0, 12)}`
		+ FILES.model.sha256.slice(0, 12));
	assert.equal(FILES.wasm.unpacked.url.pathname.split('/').pop(), 'df_bg.wasm');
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
	module: new WebAssembly.Module(gunzipSync(read(FILES.wasm.url))),
	model: new Uint8Array(read(FILES.model.url)).buffer,
});

// DeepFilterNet on its own, as its library runs it, with the worker's settings.
const alone = async (input) => {
	const df = await import('../../../web/vendor/deepfilternet/df.js');
	const {module, model} = advanced();
	const program = df.initSync(module);
	const worker = source('deepfilter.worker.js');
	const setting = (name) => Number(new RegExp(`const ${name} = ([\\d.]+);`).exec(worker)[1]);
	const state = df.df_create(new Uint8Array(model), setting('ATTENUATION_DB'));
	df.df_set_post_filter_beta(state, setting('POST_FILTER'));
	openStages(program.memory, state);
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

// Speech, at `level` dBFS after a second of nothing, over a hiss at `hiss` dBFS: the robot voice
// (ui/robot/), which is speech enough for the network to take for a person's. `dipped` is the
// share of the frames that carry it which came out more than 6 dB quieter than they went in.
const said = async (text, level, hiss) => {
	const vendored = new URL('../../../web/vendor/flite/flite.wasm.gz.bin', import.meta.url);
	const engine = await startFlite(await WebAssembly.compile(gunzipSync(read(vendored))));
	const {samples, rate} = engine.say(text);
	const times = RATE / rate, clean = new Float32Array(RATE
		+ Math.floor(samples.length * times / FRAME) * FRAME);
	let sum = 0;
	for (let i = RATE; i < clean.length; i++) {
		const at = (i - RATE) / times, before = Math.floor(at), part = at - before;
		clean[i] = samples[before] * (1 - part) + (samples[before + 1] || 0) * part;
		sum += clean[i] * clean[i];
	}
	const gain = 10 ** (level / 20) / Math.sqrt(sum / (clean.length - RATE));
	let seed = 1;
	const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
	const input = clean.map((sample) => sample * gain + rand() * Math.sqrt(3) * 10 ** (hiss / 20));
	const power = (sound, frame) => {
		let total = 0;
		for (let i = frame * FRAME; i < (frame + 1) * FRAME; i++) total += sound[i] * sound[i];
		return total;
	};
	const voiced = [];
	const loud = clean.map((sample) => sample * gain);
	const powers = Array.from({length: clean.length / FRAME - LATE}, (_, frame) => power(loud, frame));
	const loudest = Math.max(...powers);
	powers.forEach((each, frame) => { if (each > loudest / 100) voiced.push(frame); });
	const dipped = (output) => voiced.filter((frame) =>
		power(output, frame + LATE) < powers[frame] / 4).length / voiced.length;
	return {input, dipped};
};

test('Advanced lets clear speech through whole, from its first word', async () => {
	// With the library's own limits a quarter to a half of these frames came out about 12 dB
	// quieter than they went in.
	for (const [level, hiss] of [[-20, -50], [-20, -40], [-26, -60]]) {
		const {input, dipped} = await said('Everyone in the room heard what we said.', level, hiss);
		const share = dipped(await throughWorker(input));
		assert.ok(share < 0.02, `${level} over ${hiss} dBFS: ${Math.round(share * 100)}% dipped`);
	}
});
