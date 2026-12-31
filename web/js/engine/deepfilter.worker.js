// Advanced noise suppression, off the audio thread: DeepFilterNet 3, in the WebAssembly build
// of its own library (web/vendor/deepfilternet/README.md). The page compiles the module and
// hands it over with the model (deepfilter.js); the microphone's worklet
// (deepfilter.worklet.js) then sends 10 ms frames straight here on its own port, and gets
// each one back cleaned, in order.
//
// It runs here rather than in the worklet because building the network takes most of a
// second, and each frame a few milliseconds, which the audio thread, playing everyone else in
// the room, must never wait for.

import {df_create, df_get_frame_length, df_process_frame, df_set_post_filter_beta, initSync}
	from '../../vendor/deepfilternet/df.js';
import {openStages} from './deepfilter-stages.js';

// The frame the worklet sends: 10 ms at 48 kHz, DeepFilterNet 3's hop.
const FRAME = 480;
// How much noise it may take out, in dB: 100 is no limit. It is the setting for loud places,
// so it takes out all it can.
const ATTENUATION_DB = 100;
// DeepFilterNet's post-filter, which takes out a little more in very noisy stretches at some
// cost to the voice; 0.02 is the strength its own command line uses (`deep-filter --pf`).
const POST_FILTER = 0.02;
// Quiet sound goes in lifted, and comes out lowered by as much again. The network takes sound
// quieter than about -47 dBFS for no voice at all and mutes it outright, however little noise
// is under it, and drops much of a soft voice that follows louder talk (measured 2026-12-13
// with read speech over hiss, pink noise and a fan's hum). So each frame is lifted by as much
// as brings the last second's sound up to -30 dBFS, at most 30 dB; sound already that loud
// goes in untouched, as before. The lift follows a second's average rather than each frame:
// lifting the pauses between words more than the words makes the voice look fainter against
// the noise, and the network then takes more of it.
const LIFT_TO_DB = -30;
const LIFT_MOST_DB = 30;
const LIFT_KEEP = Math.exp(-FRAME / 48000);
// The network's answer to a frame is the sound of the frame this many before (its window and
// look ahead, as the worklet's LATE), so that is the lift it is lowered by.
const LATE = 3;
// Over every second of sound, how much of it the work may take before this computer is
// called too slow: past this the voice would break up.
const BUSY = 0.85;
const WINDOW = 100;
// How many seconds in a row may be too busy; the first few after starting usually are.
const BUSY_SECONDS = 3;

let state = 0;
let busy = 0, frames = 0, late = 0;
// The last second's average power (none yet), and the lifts of the latest frames, by count.
let power = -1, count = 0;
const lifts = new Float32Array(LATE + 1).fill(1);

// How much to lift a frame by, from the average it joins.
const liftFor = (samples) => {
	let sum = 0;
	for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
	power = power < 0 ? sum / samples.length
		: LIFT_KEEP * power + (1 - LIFT_KEEP) * sum / samples.length;
	const db = LIFT_TO_DB - 10 * Math.log10(power + 1e-20);
	return 10 ** (Math.min(LIFT_MOST_DB, Math.max(0, db)) / 20);
};

// Counts the time the work takes against the time the sound lasts.
const measure = (spent) => {
	busy += spent;
	if (++frames < WINDOW) return;
	late = busy > WINDOW * 10 * BUSY ? late + 1 : 0;
	busy = 0;
	frames = 0;
	if (late === BUSY_SECONDS) postMessage({type: 'slow'});
};

const run = (port) => {
	port.onmessage = ({data}) => {
		if (!data || data.type !== 'frame') return;
		const started = performance.now();
		const frame = data.samples, lift = liftFor(frame);
		lifts[count % lifts.length] = lift;
		if (lift !== 1) for (let i = 0; i < frame.length; i++) frame[i] *= lift;
		let samples;
		try {
			samples = df_process_frame(state, frame);
		} catch (e) {
			port.onmessage = null;
			postMessage({type: 'failed'});
			return;
		}
		const lower = lifts[(count + 1) % lifts.length];
		count++;
		if (lower !== 1) for (let i = 0; i < samples.length; i++) samples[i] /= lower;
		measure(performance.now() - started);
		port.postMessage({type: 'frame', seq: data.seq, samples}, [samples.buffer]);
	};
};

onmessage = ({data}) => {
	if (!data || data.type !== 'start' || state) return;
	try {
		const program = initSync(data.module);
		state = df_create(new Uint8Array(data.model), ATTENUATION_DB);
		df_set_post_filter_beta(state, POST_FILTER);
		openStages(program.memory, state);
		if (df_get_frame_length(state) !== FRAME) throw new Error('unexpected frame');
	} catch (e) {
		postMessage({type: 'failed'});
		return;
	}
	run(data.port);
	postMessage({type: 'ready'});
};
