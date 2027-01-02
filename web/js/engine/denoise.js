// Noise suppression for a microphone, at one of two levels. Standard is RNNoise on the audio
// thread (denoise.worklet.js), the recurrent network suppressor from Xiph.Org that OBS, Jitsi
// Meet and Mumble use, loaded the first time a microphone wants it: about 1.4 MB, which the
// browser then keeps. Advanced is DeepFilterNet 3 (deepfilter.js), for loud places.

import {deepFilter} from './deepfilter.js';
import {addModule} from './worklet.js';

export const LEVELS = ['standard', 'advanced'];

const WORKLET = new URL('./denoise.worklet.js', import.meta.url);
const WASM = new URL('../../vendor/rnnoise/rnnoise.wasm', import.meta.url);
// RNNoise hears 48 kHz only.
const RATE = 48000;
// How long a suppressor has to start.
const START_MS = 5000;

// The compiled module, for every context, and each context's worklet: a failed one of the two is
// the only one asked for again.
let code = null;
const worklets = new WeakMap();

// Whether this page could run either: a worklet, WebAssembly and a 48 kHz clock.
export const canDenoise = (ctx) => !!ctx && !!ctx.audioWorklet
	&& typeof WebAssembly === 'object' && typeof AudioWorkletNode === 'function'
	&& ctx.sampleRate === RATE;

const compiled = () => {
	if (!code) {
		code = fetch(WASM).then((answer) => {
			if (!answer.ok) throw new Error('no suppressor');
			return answer.arrayBuffer();
		}).then((bytes) => WebAssembly.compile(bytes));
		code.catch(() => { code = null; });
	}
	return code;
};

const worklet = (ctx) => {
	let ready = worklets.get(ctx);
	if (!ready) {
		ready = addModule(ctx, WORKLET);
		ready.catch(() => worklets.delete(ctx));
		worklets.set(ctx, ready);
	}
	return ready;
};

// The worklet on `ctx` and the compiled module; a failure is tried again on the next call.
const load = async (ctx) => {
	const [, module] = await Promise.all([worklet(ctx), compiled()]);
	return module;
};

// The contexts on which both files are in.
const ready = new WeakSet();
export const denoiseReady = (ctx) => ready.has(ctx);

// RNNoise: a node that suppresses the noise in what goes through it, while `on`; otherwise it
// passes the sound through 10 ms late. With a `mix`, the share of the uncleaned sound in what
// comes out, lined up with the cleaned one.
const rnnoise = async (ctx, on, mix) => {
	const module = await load(ctx);
	ready.add(ctx);
	const node = new AudioWorkletNode(ctx, 'hywt-denoise', {
		numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
		channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
		processorOptions: {module, on, mix},
	});
	// Ends the processor, which otherwise runs for good, and takes the node out.
	const stop = () => {
		node.port.postMessage({type: 'stop'});
		try { node.disconnect(); } catch (e) { /* already gone */ }
	};
	// The processor says when it runs, or fails where its module cannot start.
	try {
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
	} catch (e) {
		stop();
		throw e;
	}
	const made = {
		node,
		level: 'standard',
		// Called if it breaks while running, or (Advanced only) cannot keep up.
		onfail: () => {},
		onslow: () => {},
		on(value) { node.port.postMessage({type: 'on', on: !!value}); },
		mix(value) { node.port.postMessage({type: 'mix', mix: value}); },
		stop,
	};
	node.onprocessorerror = () => made.onfail();
	return made;
};

// A node that suppresses the noise in what goes through it at `level`, while `on`; otherwise it
// passes the sound through, late. Its `on(value)` switches it, and its `stop()` frees it.
// `mix` (Standard only) is the share of the uncleaned sound in what comes out, set again by
// `mix(value)`. Rejects where it cannot run here (canDenoise), or its files are not loaded.
export const denoiser = (ctx, on = true, level = 'standard', mix = undefined) => {
	if (!canDenoise(ctx)) return Promise.reject(new Error('no suppressor'));
	return level === 'advanced' ? deepFilter(ctx, on) : rnnoise(ctx, on, mix);
};
