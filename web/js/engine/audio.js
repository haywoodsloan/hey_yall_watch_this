// The page's one sound clock. Every stream plays through it and every share is stamped on it,
// so a picture and its sound stay together. A browser starts it only after a click or a key.

let context = null, limiter = null;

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
	return context;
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
