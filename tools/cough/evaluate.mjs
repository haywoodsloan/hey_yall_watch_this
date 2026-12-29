// Measures the detector as the spec's evaluation defines it, on tuning data or, once, on the final
// test's. It runs the detector's worklet, causally. The detector missed the bar and isn't on the
// page (specs/006-cleaner-mic/detector-results.md).
//
//   node evaluate.mjs --data DIR --split tune [--model FILE] [--sweep]
//   node evaluate.mjs --data DIR --split final --out detector-results.md

import {createHash} from 'node:crypto';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

import {RATE, STRETCH, active, change, dice, levels, seeded, under} from './augment.mjs';
import {read} from './sounds.mjs';

let Cough = null;
globalThis.sampleRate = RATE;
globalThis.AudioWorkletProcessor = class {
	constructor() { this.port = {postMessage() {}}; }
};
globalThis.registerProcessor = (name, made) => { Cough = made; };
const worklet = await import('./cough.worklet.js');
const {Frames, Net, Muting, parseModel, TIMES} = worklet;

// The changed speech's seed in the final run, fixed before it.
export const CHANGED_SEED = 71;

// The terms of the spec, from which stretches are active and which are muted or lowered.
export const caught = (on, muted) => {
	let all = 0, gone = 0;
	for (let at = 0; at < on.length; at++) {
		if (!on[at]) continue;
		all++;
		if (muted[at]) gone++;
	}
	return gone > all / 2;
};
// Times speech is lowered; times less than 0.5 s apart count as one.
export const falseMutes = (lowered) => {
	let count = 0, last = -Infinity;
	for (let at = 0; at < lowered.length; at++) {
		if (!lowered[at]) continue;
		if (at - last > 50) count++;
		last = at;
	}
	return count;
};
// A burst is a run of active stretches after at least 0.2 s without one; its leak is the time (s)
// to its first muted stretch, or its whole length.
export const leaks = (on, muted) => {
	const found = [];
	let start = -1, end = -1, hit = -1;
	const close = () => {
		if (start >= 0) found.push(((hit < 0 ? end + 1 : hit) - start) / 100);
		start = -1;
	};
	for (let at = 0; at < on.length; at++) {
		if (!on[at]) continue;
		if (start >= 0 && at - end > 20) close();
		if (start < 0) {
			start = at;
			hit = -1;
		}
		end = at;
		if (hit < 0 && muted[at]) hit = at;
	}
	close();
	return found;
};

// The detector's score at the end of each stretch.
const scores = (model, sound) => {
	const frames = new Frames(RATE, model.header.mel), net = new Net(model);
	const out = new Float32Array(Math.floor(sound.length / STRETCH));
	let at = 0;
	for (let i = 0; i < out.length * STRETCH; i++) {
		if (frames.push(sound[i])) out[at++] = net.score(frames.features);
	}
	return out;
};
// Which stretches muting by those scores silences, by stretches: what a sweep goes by.
const roughly = (score, times) => {
	const muting = new Muting(100, times, 0), muted = new Uint8Array(score.length);
	for (let at = 0; at < score.length; at++) {
		muted[at] = muting.step() < 0.5 ? 1 : 0;
		muting.score(score[at]);
	}
	return muted;
};
// The sound through the worklet, in blocks of 128: which stretches came out 20 dB down, which
// 6 dB down, and the share of the active stretches' energy sent.
const through = (bytes, sound, on) => {
	const node = new Cough({processorOptions: {model: bytes, path: {}}});
	const out = new Float32Array(Math.floor(sound.length / 128) * 128);
	for (let at = 0; at < out.length; at += 128) {
		const block = sound.subarray(at, at + 128);
		node.process([[block], [block]], [[out.subarray(at, at + 128)]]);
	}
	const into = levels(sound), came = levels(out);
	const muted = new Uint8Array(came.length), lowered = new Uint8Array(came.length);
	let all = 0, sent = 0;
	for (let at = 0; at < came.length; at++) {
		muted[at] = came[at] <= into[at] - 20 ? 1 : 0;
		lowered[at] = came[at] <= into[at] - 6 ? 1 : 0;
		if (!on || !on[at]) continue;
		for (let i = at * STRETCH; i < (at + 1) * STRETCH; i++) {
			all += sound[i] ** 2;
			sent += out[i] ** 2;
		}
	}
	return {muted, lowered, all, sent};
};

const load = (items, changedSalt, quieter = 1) => {
	const clips = [], speech = [], changed = [], other = [];
	for (const item of items) {
		const clean = read(item.file).map((value) => value * quieter);
		if (item.kind === 'speech') {
			speech.push(under(clean, seeded(item.id)));
			changed.push(under(change(clean, dice(seeded(item.id, changedSalt))), seeded(item.id)));
		} else (item.kind === 'cough' ? clips : other).push(under(clean, seeded(item.id)));
	}
	return {clips, speech, changed, other};
};
// Which stretches of a clip are the cough's: not the noise before it.
const activeOf = (sound) => {
	const on = active(sound);
	on.fill(false, 0, RATE / STRETCH);
	return on;
};

const figures = (bytes, sets) => {
	let count = 0, all = 0, sent = 0;
	const leak = [];
	for (const sound of sets.clips) {
		const on = activeOf(sound);
		const got = through(bytes, sound, on);
		if (caught(on, got.muted)) count++;
		all += got.all;
		sent += got.sent;
		leak.push(...leaks(on, got.muted));
	}
	const rate = (speech) => {
		let times = 0, seconds = 0;
		for (const sound of speech) {
			times += falseMutes(through(bytes, sound).lowered);
			seconds += sound.length / RATE;
		}
		return {times, seconds, per10: seconds ? times / seconds * 600 : 0};
	};
	leak.sort((a, b) => a - b);
	const at = (share) => leak[Math.min(leak.length - 1, Math.floor(share * leak.length))];
	return {clips: sets.clips.length, caught: count, share: count / sets.clips.length,
		plain: rate(sets.speech), changed: rate(sets.changed),
		leak: [at(0.5), at(0.95)], energy: sent / all};
};

const percent = (value) => `${(100 * value).toFixed(1)}%`;
const line = (got) => `coughs caught ${got.caught} of ${got.clips} (${percent(got.share)}); false `
	+ `mutes per 10 min: speech ${got.plain.per10.toFixed(2)} (${got.plain.times} in `
	+ `${Math.round(got.plain.seconds)} s), changed ${got.changed.per10.toFixed(2)} `
	+ `(${got.changed.times}); leak median ${got.leak[0]} s, 95th ${got.leak[1]} s; energy sent `
	+ percent(got.energy);

const sweep = (model, sets) => {
	const each = (list) => list.map((sound) => scores(model, sound));
	const clips = each(sets.clips), on = sets.clips.map(activeOf);
	const speech = [each(sets.speech), each(sets.changed)];
	const seconds = sets.speech.reduce((sum, sound) => sum + sound.length / RATE, 0);
	const found = [];
	for (const hold of [0.06, 0.1, 0.2]) {
		for (const offShare of [1, 0.6, 0.2]) {
			// The lowest score to mute from that keeps both kinds of speech within 0.5 false mutes
			// per 10 minutes, found by halving (in log-odds).
			let low = -3, high = 16;
			const at = (odds) => {
				const starts = 1 / (1 + Math.exp(-odds));
				return {...TIMES, on: starts, off: starts * offShare, hold};
			};
			const wrong = (times) => Math.max(...speech.map((list) => list.reduce((sum, score) =>
				sum + falseMutes(roughly(score, times)), 0) / seconds * 600));
			for (let turn = 0; turn < 14; turn++) {
				const middle = (low + high) / 2;
				if (wrong(at(middle)) <= 0.5) high = middle;
				else low = middle;
			}
			const times = at(high);
			const share = clips.reduce((sum, score, i) =>
				sum + (caught(on[i], roughly(score, times)) ? 1 : 0), 0) / clips.length;
			found.push({times, share, wrong: wrong(times)});
			console.log(`on ${times.on.toFixed(6)}, off ${times.off.toFixed(6)}, hold ${hold}: `
				+ `${percent(share)} caught, ${wrong(times).toFixed(2)} false`);
		}
	}
	const best = found.filter((each_) => each_.wrong <= 0.5).sort((a, b) => b.share - a.share)[0];
	console.log('best', JSON.stringify(best));
};

const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

const main = () => {
	const args = process.argv.slice(2);
	const value = (name, otherwise) => {
		const at = args.indexOf(name);
		return at < 0 ? otherwise : args[at + 1];
	};
	const data = value('--data'), split = value('--split', 'tune');
	const file = value('--model', join(data, 'model', 'cough.bin'));
	const bytes = new Uint8Array(readFileSync(file)).slice().buffer;
	const final = split === 'final';
	const hashes = {'cough.worklet.js': sha(new URL('cough.worklet.js', import.meta.url)),
		'cough.bin': sha(file)};
	if (final) {
		// Once. A crash part way may run again, on the same frozen files only.
		const marker = join(data, 'final-run.json');
		if (existsSync(marker)) {
			const before = JSON.parse(readFileSync(marker, 'utf8'));
			if (before.done || JSON.stringify(before.hashes) !== JSON.stringify(hashes)) {
				throw new Error('the final test has been run; see ' + marker);
			}
		}
		writeFileSync(marker, JSON.stringify({started: new Date().toISOString(), hashes}));
	}
	const items = JSON.parse(readFileSync(join(data, final ? 'final.json' : 'tune.json'), 'utf8'));
	const salt = final ? CHANGED_SEED : 7;
	const sets = load(items, salt);
	if (args.includes('--sweep')) return sweep(parseModel(bytes), sets);
	const got = figures(bytes, sets);
	console.log(line(got));
	const quiet = figures(bytes, load(items, salt, 10 ** (-12 / 20)));
	console.log('12 dB quieter:', line(quiet));
	if (sets.other.length) {
		const wrong = sets.other.filter((sound) => through(bytes, sound).muted.some((each) => each));
		console.log(`recordings with no cough muted at all: ${wrong.length} of ${sets.other.length}`);
	}
	if (final) {
		const passes = got.share >= 0.7 && got.plain.per10 <= 1 && got.changed.per10 <= 1;
		writeFileSync(value('--out'), `# Cough muting: the final test\n\n`
			+ `**${passes ? 'Passes: the switch ships as Mute coughs.' : 'Misses the bar: the '
				+ 'switch is left out.'}** Run ${new Date().toISOString().slice(0, 10)}, once.\n\n`
			+ `| Measure | Data | Result | Bar |\n| --- | --- | --- | --- |\n`
			+ `| Coughs caught | ESC-50 cough clips | ${got.caught} of ${got.clips} | 7 of 10 |\n`
			+ `| False mutes per 10 minutes | dev-clean-2 | ${got.plain.per10.toFixed(2)} | 1.0 |\n`
			+ `| False mutes per 10 minutes | dev-clean-2, changed | `
			+ `${got.changed.per10.toFixed(2)} | 1.0 |\n\n`
			+ `- As recorded: ${line(got)}.\n- 12 dB quieter: ${line(quiet)}.\n`
			+ `- Speech: ${items.filter((i) => i.kind === 'speech').length} speakers.\n\n`
			+ `| File | SHA-256 |\n| --- | --- |\n`
			+ Object.entries(hashes).map(([name, hash]) => `| ${name} | ${hash} |\n`).join(''));
		writeFileSync(join(data, 'final-run.json'), JSON.stringify({done: true, hashes, passes}));
	}
	return null;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
