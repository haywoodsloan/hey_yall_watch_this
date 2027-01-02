// The random changes of level, tone, and noise that coughs and speech get alike, in learning and
// in the changed speech of the evaluation, all from a seed. Sounds are 48 kHz float32.

export const RATE = 48000, STRETCH = 480;

// A seeded random number from 0 to 1 (mulberry32).
export const dice = (seed) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};
// A seed for `name`, the same on every run.
export const seeded = (name, salt = 0) => {
	let hash = 2166136261 ^ salt;
	for (const c of String(name)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
	return hash >>> 0;
};

const amp = (db) => 10 ** (db / 20);

// The RMS (dBFS) of each whole stretch.
export const levels = (sound) => Float64Array.from({length: Math.floor(sound.length / STRETCH)},
	(_, at) => {
		let sum = 0;
		for (let i = at * STRETCH; i < (at + 1) * STRETCH; i++) sum += sound[i] * sound[i];
		return 10 * Math.log10(sum / STRETCH + 1e-12);
	});

// Which stretches are within 20 dB of the loudest.
export const active = (sound) => {
	const each = levels(sound);
	const most = each.reduce((a, b) => Math.max(a, b), -Infinity);
	return Array.from(each, (db) => db >= most - 20 && db > -90);
};

// A peaking filter (the Audio EQ Cookbook's).
const peak = (sound, hz, db, q) => {
	const a = 10 ** (db / 40), w = 2 * Math.PI * hz / RATE, alpha = Math.sin(w) / (2 * q);
	const a0 = 1 + alpha / a;
	const b0 = (1 + alpha * a) / a0, b1 = -2 * Math.cos(w) / a0, b2 = (1 - alpha * a) / a0;
	const a1 = b1, a2 = (1 - alpha / a) / a0;
	let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
	for (let i = 0; i < sound.length; i++) {
		const x = sound[i];
		const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
		x2 = x1;
		x1 = x;
		y2 = y1;
		y1 = y;
		sound[i] = y;
	}
};

// Level (-12 to +6 dB), tone (up to 6 dB up or down in any band), and noise (15 to 40 dB below
// the sound, white or darker). Returns a new sound.
export const change = (sound, random) => {
	const out = Float32Array.from(sound);
	for (let k = 0; k < 3; k++) {
		peak(out, 80 * (8000 / 80) ** random(), random() * 12 - 6, 0.5 + 1.5 * random());
	}
	const gain = amp(random() * 18 - 12);
	const on = active(out);
	let sum = 0, count = 0;
	for (const [at, is] of on.entries()) {
		if (!is) continue;
		for (let i = at * STRETCH; i < (at + 1) * STRETCH; i++) sum += out[i] * out[i];
		count += STRETCH;
	}
	const loud = Math.sqrt(sum / (count || 1));
	const noise = loud * amp(-(15 + 25 * random()));
	// 0 is white; toward 1 more of it is low.
	const dark = random() < 0.5 ? 0 : 0.9 + 0.09 * random();
	const scale = noise * Math.sqrt(3) * Math.sqrt((1 + dark) / (1 - dark));
	let held = 0;
	for (let i = 0; i < out.length; i++) {
		held = dark * held + (1 - dark) * (random() * 2 - 1);
		out[i] = (out[i] + held * scale) * gain;
	}
	return out;
};

// A second of low noise (white, -60 dBFS) before the sound, and the same under it, as the
// evaluation plays every clip. A whole number of stretches.
export const under = (sound, seed = 1) => {
	const random = dice(seed);
	const out = new Float32Array(Math.ceil((RATE + sound.length) / STRETCH) * STRETCH);
	for (let i = 0; i < out.length; i++) {
		out[i] = (random() * 2 - 1) * amp(-60) * Math.sqrt(3) + (sound[i - RATE] || 0);
	}
	return out;
};
