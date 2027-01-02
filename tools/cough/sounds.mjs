// Reading the decoded sounds, and making the ones that are not coughs and not speech.

import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';

import {RATE, dice} from './augment.mjs';
import {startFlite} from '../../web/js/ui/robot/flite.js';

// A .f32 file as prepare.py writes it.
export const read = (path) => {
	const bytes = readFileSync(path);
	return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
};

const LINES = ['Friday the fifth is fine.', 'Six small ships sail south.', 'Hey y\'all, watch this.',
	'Think about these three things.', 'Check the port, pick a key, and talk.',
	'Stop, that is it, get back to the top.', 'He hurried home at half past ten.',
	'Put the cup back on the desk.', 'What? Wait. No way!', 'Ha ha ha, that was great.'];

// What the robot voice of the page says, at 48 kHz.
export const robot = async () => {
	const file = new URL('../../web/vendor/flite/flite.wasm.gz.bin', import.meta.url);
	const engine = await startFlite(await WebAssembly.compile(gunzipSync(readFileSync(file))));
	return LINES.flatMap((line) => [0.8, 1, 1.3].map((pitch) => {
		const {samples, rate} = engine.say(line, {pitch, rate: 1});
		const out = new Float32Array(Math.floor(samples.length * RATE / rate));
		for (let i = 0; i < out.length; i++) {
			const at = i * rate / RATE, from = Math.floor(at), part = at - from;
			out[i] = samples[from] * (1 - part) + (samples[from + 1] || 0) * part;
		}
		return out;
	}));
};

// Sharp and steady sounds that are not coughs: keys and knocks (short decaying bursts), claps of
// noise with a slow rise, tones, and hiss that starts at once.
export const made = (seed) => {
	const random = dice(seed);
	const out = new Float32Array(6 * RATE);
	for (let at = Math.floor(random() * RATE / 2); at < out.length;) {
		const kind = Math.floor(random() * 4), level = 10 ** (-(6 + 34 * random()) / 20);
		const long = Math.floor(RATE * [0.005 + 0.04 * random(), 0.2 + random(), 0.2 + random(),
			0.3 + random()][kind]);
		const hz = 100 * 40 ** random(), dark = random() * 0.97;
		let held = 0;
		for (let i = 0; i < long && at + i < out.length; i++) {
			held = dark * held + (1 - dark) * (random() * 2 - 1);
			let value = held * (1 + 3 * dark);
			if (kind === 0) value *= Math.exp(-5 * i / long);
			else if (kind === 1) value *= Math.sin(Math.PI * i / long);
			else if (kind === 2) value = Math.sin(2 * Math.PI * hz * i / RATE);
			out[at + i] += level * value;
		}
		at += long + Math.floor(RATE * (0.05 + 0.6 * random()));
	}
	return out;
};
