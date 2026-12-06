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

// The frame the worklet sends: 10 ms at 48 kHz, DeepFilterNet 3's hop.
const FRAME = 480;
// How much noise it may take out, in dB: 100 is no limit. It is the setting for loud places,
// so it takes out all it can.
const ATTENUATION_DB = 100;
// DeepFilterNet's post-filter, which takes out a little more in very noisy stretches at some
// cost to the voice; 0.02 is the strength its own command line uses (`deep-filter --pf`).
const POST_FILTER = 0.02;
// Over every second of sound, how much of it the work may take before this computer is
// called too slow: past this the voice would break up.
const BUSY = 0.85;
const WINDOW = 100;
// How many seconds in a row may be too busy; the first few after starting usually are.
const BUSY_SECONDS = 3;

let state = 0;
let busy = 0, frames = 0, late = 0;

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
		let samples;
		try {
			samples = df_process_frame(state, data.samples);
		} catch (e) {
			port.onmessage = null;
			postMessage({type: 'failed'});
			return;
		}
		measure(performance.now() - started);
		port.postMessage({type: 'frame', seq: data.seq, samples}, [samples.buffer]);
	};
};

onmessage = ({data}) => {
	if (!data || data.type !== 'start' || state) return;
	try {
		initSync(data.module);
		state = df_create(new Uint8Array(data.model), ATTENUATION_DB);
		df_set_post_filter_beta(state, POST_FILTER);
		if (df_get_frame_length(state) !== FRAME) throw new Error('unexpected frame');
	} catch (e) {
		postMessage({type: 'failed'});
		return;
	}
	run(data.port);
	postMessage({type: 'ready'});
};
