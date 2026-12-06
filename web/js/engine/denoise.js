// Noise suppression for a microphone: RNNoise on the audio thread (denoise.worklet.js), the
// recurrent network suppressor from Xiph.Org that OBS, Jitsi Meet and Mumble use. Loaded the
// first time a microphone wants it: about 1.4 MB, which the browser then keeps.

const WORKLET = new URL('./denoise.worklet.js', import.meta.url);
const WASM = new URL('../../vendor/rnnoise/rnnoise.wasm', import.meta.url);
// RNNoise hears 48 kHz only.
const RATE = 48000;
// How long a suppressor has to start.
const START_MS = 5000;

const loading = new WeakMap();

// Whether this page could run it: a worklet, WebAssembly and a 48 kHz clock.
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

// A node that suppresses the noise in what goes through it, while `on`; otherwise it passes
// the sound through 10 ms late, as it does when on. Its `on(value)` switches it, and its
// `stop()` frees it. Rejects where it cannot run here (canDenoise), or its files do not load.
export const denoiser = async (ctx, on = true) => {
	if (!canDenoise(ctx)) throw new Error('no suppressor');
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
		// Called if it breaks while running.
		onfail: () => {},
		on(value) { node.port.postMessage({type: 'on', on: !!value}); },
		stop() {
			node.port.postMessage({type: 'stop'});
			try { node.disconnect(); } catch (e) { /* already gone */ }
		},
	};
	node.onprocessorerror = () => made.onfail();
	return made;
};
