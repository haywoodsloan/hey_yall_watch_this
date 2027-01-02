// The loudness ceiling's limiter (engine/audio.js): below the ceiling's top step it turns both
// ears down together before the hard clamp behind it has to chop. `ceiling` is the step as an
// amplitude, 1 at No limit, where the input is copied.

// A steady tone ends this far under the clamp: 0.5 dB.
const TARGET = 10 ** (-0.5 / 20);
// How fast the gain comes back toward 1.
const RELEASE_S = 0.15;

class Ceiling extends AudioWorkletProcessor {
	static get parameterDescriptors() {
		return [{name: 'ceiling', defaultValue: 1, minValue: 0.001, maxValue: 1,
			automationRate: 'k-rate'}];
	}

	constructor() {
		super();
		this.gain = 1;
		this.last = 1;
		this.keep = Math.exp(-1 / (RELEASE_S * sampleRate));
	}

	process(inputs, outputs, parameters) {
		const input = inputs[0], output = outputs[0];
		const ceiling = parameters.ceiling[0];
		// A step up starts again from no turning down, and the next loud sample sets it. A step
		// down keeps what there is, so it never makes a sound held down louder.
		if (ceiling > this.last) this.gain = 1;
		this.last = ceiling;
		if (!input.length) return true;
		const left = input[0], right = input[1] || input[0];
		const outLeft = output[0], outRight = output[1] || output[0];
		if (ceiling >= 1) {
			outLeft.set(left);
			outRight.set(right);
			this.gain = 1;
			return true;
		}
		const target = ceiling * TARGET;
		for (let i = 0; i < left.length; i++) {
			const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]));
			let gain = 1 - (1 - this.gain) * this.keep;
			if (peak * gain > target) gain = target / peak;
			this.gain = gain;
			outLeft[i] = left[i] * gain;
			outRight[i] = right[i] * gain;
		}
		return true;
	}
}

registerProcessor('hywt-ceiling', Ceiling);
