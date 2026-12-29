// The features and labels training learns from, made with the worklet's own code, so learning and
// the page cannot differ. usage: node features.mjs --data DIR
//
// Writes DIR/features/{learn,check}.f32 (40 figures a frame), .lab (a byte a frame: 1 a cough,
// 0 not, 2 ignored), and .json (each piece's frames and whether it holds a cough).

import {mkdirSync, openSync, readFileSync, writeFileSync, writeSync, closeSync} from 'node:fs';
import {join} from 'node:path';

import {RATE, STRETCH, active, change, dice, seeded, under} from './augment.mjs';
import {made, read, robot} from './sounds.mjs';

globalThis.AudioWorkletProcessor = class {};
globalThis.registerProcessor = () => {};
const {Frames} = await import('../../web/js/engine/cough.worklet.js');

const data = process.argv[process.argv.indexOf('--data') + 1];
const items = JSON.parse(readFileSync(join(data, 'learn.json'), 'utf8'));
const out = join(data, 'features');
mkdirSync(out, {recursive: true});

const writer = (name) => {
	const figures = openSync(join(out, `${name}.f32`), 'w');
	const labels = openSync(join(out, `${name}.lab`), 'w');
	const pieces = [];
	return {
		// `cough` says the sound is a cough clip: its active stretches are, and its quiet gaps
		// are neither.
		add(sound, cough) {
			const whole = under(sound.clean, sound.seed);
			const heard = sound.changed ? under(change(sound.clean, dice(sound.seed)), sound.seed)
				: whole;
			// Labelled on the sound before its changes, so added noise is never a cough.
			const on = cough ? active(whole) : null;
			const frames = new Frames(RATE);
			const count = Math.floor(heard.length / STRETCH);
			const table = new Float32Array(count * 40), marks = new Uint8Array(count);
			let frame = 0;
			for (let i = 0; i < count * STRETCH; i++) {
				if (!frames.push(heard[i])) continue;
				table.set(frames.features, frame * 40);
				if (cough && frame * STRETCH >= RATE) marks[frame] = on[frame] ? 1 : 2;
				frame++;
			}
			writeSync(figures, table);
			writeSync(labels, marks);
			pieces.push({frames: count, cough});
		},
		close() {
			closeSync(figures);
			closeSync(labels);
			writeFileSync(join(out, `${name}.json`), JSON.stringify(pieces));
		},
	};
};

const started = Date.now();
const learn = writer('learn'), check = writer('check');
let number = 0;
for (const item of items) {
	const sound = read(item.file);
	const into = seeded(item.id, 5) % 20 === 0 ? check : learn;
	const cough = item.kind === 'cough';
	if (item.kind === 'speech') {
		// A speaker's sound in pieces of 10 s, each changed its own way, three times over.
		for (let at = 0, k = 0; at + RATE < sound.length; at += 10 * RATE, k++) {
			const clean = sound.subarray(at, at + 10 * RATE);
			for (let turn = 0; turn < 3; turn++) {
				into.add({clean, seed: seeded(item.id, 100 * k + turn), changed: turn > 0}, false);
			}
		}
	} else {
		into.add({clean: sound, seed: seeded(item.id), changed: false}, cough);
		into.add({clean: sound, seed: seeded(item.id, 1), changed: true}, cough);
	}
	if (++number % 1000 === 0) console.log(number, '/', items.length);
}
// The page's robot voice (it must never be muted), and sharp sounds that are no cough.
for (const [index, clean] of (await robot()).entries()) {
	for (let turn = 0; turn < 8; turn++) {
		learn.add({clean, seed: seeded(`robot ${index}`, turn), changed: turn > 0}, false);
	}
}
for (let index = 0; index < 1500; index++) {
	learn.add({clean: made(index + 1), seed: seeded(`made ${index}`), changed: index % 2 > 0}, false);
}
learn.close();
check.close();
console.log('features made in', Math.round((Date.now() - started) / 1000), 's');
