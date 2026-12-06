// Noise suppression for a microphone, at one of two levels. Standard is RNNoise on the audio
// thread (denoise.worklet.js), the recurrent network suppressor from Xiph.Org that OBS, Jitsi
// Meet and Mumble use, loaded the first time a microphone wants it: about 1.4 MB, which the
// browser then keeps. Advanced is DeepFilterNet 3 (deepfilter.js), for loud places.

import {deepFilter} from './deepfilter.js';

export const LEVELS = ['standard', 'advanced'];

const WORKLET = new URL('./denoise.worklet.js', import.meta.url);
const WASM = new URL('../../vendor/rnnoise/rnnoise.wasm', import.meta.url);
// RNNoise hears 48 kHz only.
const RATE = 48000;
// How long a suppressor has to start.
const START_MS = 5000;

const loading = new WeakMap();

// Whether this page could run either: a worklet, WebAssembly and a 48 kHz clock.
export const canDenoise = (ctx) => !!ctx && !!ctx.audioWorklet
	&& typeof WebAssembly === 'object' && typeof AudioWorkletNode === 'function'
	&& ctx.sampleRate === RATE;

// The worklet and the compiled module, once per audio context; a failure is tried again on
// the next call.
const load = (ctx) => {
	let ready = loading.get(ctx);
	if (!ready) {
		const code = fetch(WASM).then((answer) => {
			if (!answer.ok) throw new Error('no suppressor');
			return answer.arrayBuffer();
		}).then((bytes) => WebAssembly.compile(bytes));
		ready = Promise.all([ctx.audioWorklet.addModule(WORKLET), code]).then(([, module]) => module);
		ready.catch(() => loading.delete(ctx));
		loading.set(ctx, ready);
	}
	return ready;
};

// RNNoise: a node that suppresses the noise in what goes through it, while `on`; otherwise it
// passes the sound through 10 ms late, as it does when on.
const rnnoise = async (ctx, on) => {
	const module = await load(ctx);
	const node = new AudioWorkletNode(ctx, 'hywt-denoise', {
		numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
		channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
		processorOptions: {module, on},
	});
	// The processor says when it runs, or fails where its module cannot start.
	await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('no suppressor')), START_MS);
		node.port.onmessage = ({data}) => {
			if (!data || data.type !== 'ready') return;
			clearTimeout(timer);
			resolve();
		};
		node.onprocessorerror = () => {
			clearTimeout(timer);
			reject(new Error('no suppressor'));
		};
	});
	const made = {
		node,
		level: 'standard',
		// Called if it breaks while running, or (Advanced only) cannot keep up.
		onfail: () => {},
		onslow: () => {},
		on(value) { node.port.postMessage({type: 'on', on: !!value}); },
		stop() {
			node.port.postMessage({type: 'stop'});
			try { node.disconnect(); } catch (e) { /* already gone */ }
		},
	};
	node.onprocessorerror = () => made.onfail();
	return made;
};

// A node that suppresses the noise in what goes through it at `level`, while `on`; otherwise
// it passes the sound through as late as it does when on. Its `on(value)` switches it, and its
// `stop()` frees it. Rejects where it cannot run here (canDenoise), or its files are not
// loaded.
export const denoiser = (ctx, on = true, level = 'standard') => {
	if (!canDenoise(ctx)) return Promise.reject(new Error('no suppressor'));
	return level === 'advanced' ? deepFilter(ctx, on) : rnnoise(ctx, on);
};
