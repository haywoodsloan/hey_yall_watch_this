// The self-check's recorder, on the audio thread (self-check.js): it lets `skip` samples go by,
// keeps the next `keep` of the sound put into it, and posts them once it has them all or is
// told to stop: {type: 'done', samples}. Meanwhile {type: 'progress', at} says how many it has.
// It writes silence.

// How often it says how far it is (samples: 0.1 s at 48 kHz).
const EVERY = 4800;

class Recorder extends AudioWorkletProcessor {
	constructor(options) {
		super();
		const {skip, keep} = options.processorOptions;
		this.skip = skip;
		this.kept = new Float32Array(keep);
		this.at = 0;
		this.said = -1;
		this.done = false;
		this.port.onmessage = ({data}) => {
			if (data && data.type === 'stop') this.finish();
		};
	}

	finish() {
		if (this.done) return;
		this.done = true;
		const samples = this.kept.slice(0, this.at);
		this.port.postMessage({type: 'done', samples}, [samples.buffer]);
	}

	process(inputs) {
		if (this.done) return false;
		const input = inputs[0] && inputs[0][0];
		const length = input ? input.length : 128;
		for (let i = 0; i < length && this.at < this.kept.length; i++) {
			if (this.skip > 0) this.skip--;
			else this.kept[this.at++] = input ? input[i] : 0;
		}
		if (this.skip <= 0 && Math.floor(this.at / EVERY) !== this.said) {
			this.said = Math.floor(this.at / EVERY);
			this.port.postMessage({type: 'progress', at: this.at});
		}
		if (this.at === this.kept.length) this.finish();
		return !this.done;
	}
}

registerProcessor('hywt-record', Recorder);
