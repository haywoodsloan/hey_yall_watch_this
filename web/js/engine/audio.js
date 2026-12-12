// The page's one sound clock. Every stream plays through it and every share is stamped on it,
// so a picture and its sound stay together. A browser starts it only after a click or a key.

// How many samples a gauge listens over: 43 ms at 48 kHz, longer than a display frame lasts.
const WINDOW = 2048;

let context = null, limiter = null, heard = null;
// The speakers the page's sound goes to, by device id ('' for the system default): set from
// Settings (devices.js), and applied to the context when it is made and whenever it changes.
let sink = '';

// The page's AudioContext, made on first use; null where the browser has none.
export const audioContext = () => {
	if (context || typeof AudioContext !== 'function') return context;
	try {
		// Opus runs at 48 kHz: asking for it spares a resample each way.
		context = new AudioContext({latencyHint: 'interactive', sampleRate: 48000});
	} catch (e) {
		try {
			context = new AudioContext();
		} catch (failed) {
			context = null;
		}
	}
	if (context && sink) toSink(context, sink);
	return context;
};

// Moves `ctx`'s sound to device `id`. Resolves true once it plays there, or false where it
// cannot (a device unplugged, or the permission to use it gone, or no way to choose in this
// browser): the system default then plays, never nothing. `sink` may have moved on meanwhile,
// so a late failure only falls back while it is still the one asked for.
const toSink = async (ctx, id) => {
	if (typeof ctx.setSinkId !== 'function') return !id;
	try {
		if (ctx.sinkId !== id) await ctx.setSinkId(id);
		return true;
	} catch (e) {
		if (sink === id && ctx.sinkId !== '') {
			try {
				await ctx.setSinkId('');
			} catch (failed) { /* the default cannot be refused */ }
		}
		return false;
	}
};

// Plays the page's sound on device `deviceId` ('' for the system default) from now on: on the
// context if it is made, else when it is. Resolves as `toSink` does, true while no context is
// made yet.
export const setOutput = (deviceId) => {
	sink = typeof deviceId === 'string' ? deviceId : '';
	return context ? toSink(context, sink) : Promise.resolve(true);
};

// Starts the clock; call from a click or a key press. True once it runs.
export const resumeAudio = async () => {
	const ctx = audioContext();
	if (!ctx) return false;
	if (ctx.state !== 'running') {
		try {
			await ctx.resume();
		} catch (e) { /* still suspended: the next gesture tries again */ }
	}
	return ctx.state === 'running';
};

// Where every stream's sound goes: a limiter ahead of the speakers, so a stream turned up to
// 500% is loud rather than clipped.
export const output = (ctx) => {
	if (limiter && limiter.context === ctx) return limiter;
	limiter = ctx.createDynamicsCompressor();
	limiter.threshold.value = -3;
	limiter.knee.value = 0;
	limiter.ratio.value = 20;
	limiter.attack.value = 0.003;
	limiter.release.value = 0.15;
	limiter.connect(ctx.destination);
	return limiter;
};

// A node that measures the sound flowing through it, for `loudness`, and passes it on
// unchanged. It measures with nothing connected after it too.
export const gauge = (ctx) => {
	const node = ctx.createAnalyser();
	node.fftSize = WINDOW;
	return node;
};

// How loud the sound through `node` (a `gauge`, or null) is now: its RMS over the last 43 ms,
// 0 to 1 of full scale. A clock that stopped holds its last sound, which is not sound now.
export const loudness = (node) => {
	if (!node || node.context.state !== 'running') return 0;
	heard = heard || new Float32Array(WINDOW);
	node.getFloatTimeDomainData(heard);
	let sum = 0;
	for (let at = 0; at < WINDOW; at++) sum += heard[at] * heard[at];
	return Math.sqrt(sum / WINDOW);
};
