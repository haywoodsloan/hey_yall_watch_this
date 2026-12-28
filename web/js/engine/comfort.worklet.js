// Sound comfort's processors (comfort.js), on the audio thread. Each takes plain arrays, so the
// unit tests run it in Node.

// Even out loudness: what a steady tone's peak comes out at (dBFS) for each step (Light, Medium,
// Strong) where it comes in at -36 and at -12.
const QUIET_TO = [-32, -30, -27], LOUD_TO = [-16, -18, -21];
// Below this nothing is turned up or down (dBFS).
const FLOOR = -54;
// How fast the level it goes by falls (s), and how fast the gain comes back up (s). Turning down
// is at once.
const RELEASE = 0.05, RISE = 0.15;

// The curve from the level in to the level out (dB) of step `step`: straight lines between these
// points, the last one's slope going on above -12, and nothing changed below `FLOOR`. It never
// falls, and never boosts by more than 9 dB.
export const curve = (step, db) => {
	if (db <= FLOOR) return db;
	const points = [[FLOOR, FLOOR], [-36, QUIET_TO[step]], [-24, -24], [-12, LOUD_TO[step]]];
	let at = 1;
	while (at < points.length - 1 && db > points[at][0]) at++;
	const [x0, y0] = points[at - 1], [x1, y1] = points[at];
	return y0 + (db - x0) * (y1 - y0) / (x1 - x0);
};

// Turns loud sounds down and quiet ones up around -24 dBFS, sample by sample, with no delay and
// one gain for all its channels. Its level is never under the sample it is about to scale, so no
// sample comes out above the curve's output for that level, from the first one of a sudden sound.
class Even extends AudioWorkletProcessor {
	constructor(options) {
		super();
		this.step = (options && options.processorOptions && options.processorOptions.step) ?? 1;
		this.level = 0;
		this.gain = 1;
		this.stopped = false;
		this.fall = Math.exp(-1 / (RELEASE * sampleRate));
		this.rise = 1 - Math.exp(-1 / (RISE * sampleRate));
		this.port.onmessage = ({data}) => {
			if (data && data.type === 'step') this.step = data.step;
			else if (data && data.type === 'stop') this.stopped = true;
		};
	}

	process(inputs, outputs) {
		if (this.stopped) return false;
		const input = inputs[0] || [], output = outputs[0];
		const floor = 10 ** (FLOOR / 20);
		const length = output[0] ? output[0].length : 0;
		for (let i = 0; i < length; i++) {
			let peak = 0;
			for (let c = 0; c < input.length; c++) peak = Math.max(peak, Math.abs(input[c][i]));
			this.level = Math.max(peak, this.level * this.fall);
			let target = 1;
			if (this.level > floor) {
				const db = 20 * Math.log10(this.level);
				target = 10 ** ((curve(this.step, db) - db) / 20);
			}
			if (target < this.gain) this.gain = target;
			else this.gain += (target - this.gain) * this.rise;
			for (let c = 0; c < output.length; c++) {
				output[c][i] = input[c] ? input[c][i] * this.gain : 0;
			}
		}
		return true;
	}
}

registerProcessor('hywt-even', Even);
