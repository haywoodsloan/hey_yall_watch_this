// The robot voice's engine: Flite (web/vendor/flite) with its "rms" voice, its pitch held
// flatter than a person's, and the light metallic ring put on what it says. Runs in the voice's
// worker (voice.worker.js), and in Node for the tests.

// How far the pitch moves (Hz), and how much longer than Flite's own each sound lasts.
const SPREAD = 4, STRETCH = 1.05;
// The voice's own pitch (Hz), which an utterance's `pitch` multiplies.
const PITCH = 98;
// The ring: each sound again, this much later (seconds) and this loud beside it.
const RING_AFTER = 0.007, RING_DRY = 0.68, RING_WET = 0.38;
// How much louder than Flite's own it is.
const GAIN = 2;
// Flite puts a silence at each end of what it says. Kept of it: this much (seconds) at the
// start, and at the end more where the text ends in a mark than where the sentence goes on, as
// around a bold word. Quieter than QUIET, of 32768, is silence.
const LEAD = 0.02, PAUSE = 0.3, JOIN = 0.03, QUIET = 150;

// `samples` without the silence at its ends, but for `lead` and `tail` samples of it.
export const trim = (samples, lead, tail) => {
	let from = 0, to = samples.length;
	while (from < to && Math.abs(samples[from]) < QUIET) from++;
	while (to > from && Math.abs(samples[to - 1]) < QUIET) to--;
	return samples.subarray(Math.max(0, from - lead), Math.min(samples.length, to + tail));
};

// Flite's 16-bit samples with the ring on them, as an AudioBuffer takes them.
export const ring = (samples, rate) => {
	const after = Math.round(RING_AFTER * rate);
	const out = new Float32Array(samples.length + after);
	for (let at = 0; at < out.length; at++) {
		const now = at < samples.length ? samples[at] : 0;
		const before = at >= after ? samples[at - after] : 0;
		out[at] = Math.max(-1, Math.min(1, (now * RING_DRY + before * RING_WET) * GAIN / 32768));
	}
	return out;
};

// What the program asks of a system it does not have here: it never reads or writes a file, and
// what it prints is dropped.
const system = (module, memory) => {
	const calls = {
		fd_write: (file, list, count, written) => {
			const view = new DataView(memory().buffer);
			let bytes = 0;
			for (let at = 0; at < count; at++) bytes += view.getUint32(list + at * 8 + 4, true);
			view.setUint32(written, bytes, true);
			return 0;
		},
		proc_exit: () => { throw new Error('the voice stopped'); },
	};
	const imports = {};
	for (const {module: from, name, kind} of WebAssembly.Module.imports(module)) {
		if (kind !== 'function') continue;
		imports[from] = imports[from] || {};
		// 52 is "not supported".
		imports[from][name] = calls[name] || (() => 52);
	}
	return imports;
};

// Starts the engine from its compiled program. `say(text, {pitch, rate})` gives {samples, rate}.
// One that has thrown is not to be used again.
export const startFlite = async (module) => {
	let run = null;
	const instance = await WebAssembly.instantiate(module, system(module, () => run.memory));
	run = instance.exports;
	if (run._initialize) run._initialize();
	return {
		say: (text, {pitch = 1, rate = 1} = {}) => {
			const bytes = new TextEncoder().encode(`${text}\0`);
			const room = run.room(bytes.length);
			new Uint8Array(run.memory.buffer).set(bytes, room);
			const count = run.say(room, PITCH * pitch, SPREAD, STRETCH / rate);
			const made = new Int16Array(run.memory.buffer, run.samples(), count), hz = run.rate();
			const tail = /[.,;:!?]$/.test(text) ? PAUSE : JOIN;
			return {samples: ring(trim(made, LEAD * hz, tail * hz), hz), rate: hz};
		},
	};
};
