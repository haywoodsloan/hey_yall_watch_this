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

// The voice gate. Its look-ahead and the stretches it learns by (samples: 10 ms at 48 kHz), the
// ramp as it opens, how long it stays open after the sound drops, and how long it takes to close.
const DELAY = 480, STRETCH = 480, ATTACK = 96, HOLD = 0.25, CLOSE = 0.15;
// Closing falls to this before it shuts.
const SHUT = 10 ** (-60 / 20);
// The thresholds (dBFS): Gentle's and Strict's, and the range of Automatic's.
const GENTLE = -55, STRICT = -35;
// Automatic learns from the last KEPT stretches (5 s), and needs ENOUGH heard ones (1 s) of
// them; a stretch is heard where it and the BORDER on each side are at -80 dBFS or above.
const KEPT = 500, ENOUGH = 100, BORDER = 5, HEARD = 10 ** (-80 / 10);
// Your own microphone's gate (`own`, engine/mic-chain.js), a rule of its own for each step
// (Gentle, Automatic, Strict): it opens this far over the quietest moment, never lower than LOW
// or higher than HIGH, is at LOW until it has heard 1 s, and stays open this long (s). It opens
// much closer to the quiet than a friend's, so that the soft start of a word gets through.
const OWN = {above: [2, 3, 4], low: [-65, -65, -62], high: [-42, -40, -38],
	hold: [0.4, 0.25, 0.15]};

// Silences a voice below its threshold, 10 ms late, so the sound that opens it is let through
// whole. With no input it runs on zeros, so digital silence counts. With `own` it goes by OWN's
// rule, a friend's voice (comfort.js) by the one above.
class Gate extends AudioWorkletProcessor {
	constructor(options) {
		super();
		const given = (options && options.processorOptions) || {};
		// 0 Gentle, 1 Automatic, 2 Strict.
		this.strictness = given.strictness ?? 1;
		this.own = !!given.own;
		this.stopped = false;
		// The delayed sound, each channel's, and the squares of the last DELAY samples.
		this.delayed = [new Float32Array(DELAY), new Float32Array(DELAY)];
		this.squares = new Float64Array(DELAY);
		this.sum = 0;
		this.at = 0;
		this.gain = 0;
		this.held = 0;
		this.open = false;
		this.closing = SHUT ** (1 / (CLOSE * sampleRate));
		this.hold = Math.round(HOLD * sampleRate);
		// Learning: the mean squares of the last stretches, the one filling, and the kept levels
		// (dB, or null for a stretch not heard).
		this.recent = [];
		this.filled = 0;
		this.stretch = 0;
		this.kept = [];
		this.heard = 0;
		this.threshold = 0;
		this.choose();
		this.port.onmessage = ({data}) => {
			if (data && data.type === 'strictness') {
				this.strictness = data.value;
				this.choose();
			} else if (data && data.type === 'stop') this.stopped = true;
		};
	}

	// The quietest moment heard in the last KEPT stretches (dB); null until ENOUGH were heard.
	quietest() {
		if (this.heard < ENOUGH) return null;
		let least = Infinity;
		for (const each of this.kept) if (each !== null && each < least) least = each;
		return least;
	}

	// The threshold, as a mean square, and how long it stays open.
	choose() {
		if (this.own) {
			const at = this.strictness, quietest = this.quietest();
			const db = quietest === null ? OWN.low[at]
				: Math.min(OWN.high[at], Math.max(OWN.low[at], quietest + OWN.above[at]));
			this.threshold = 10 ** (db / 10);
			this.hold = Math.round(OWN.hold[at] * sampleRate);
			return;
		}
		let db = this.strictness === 0 ? GENTLE : STRICT;
		if (this.strictness === 1) {
			db = GENTLE;
			const quietest = this.quietest();
			if (quietest !== null) db = Math.min(STRICT, Math.max(GENTLE, quietest + 10));
		}
		this.threshold = 10 ** (db / 10);
	}

	// A stretch is whole: the one BORDER before it is decided, heard only among heard ones.
	learn(square) {
		const recent = this.recent;
		recent.push(square);
		if (recent.length > 2 * BORDER + 1) recent.shift();
		if (recent.length <= BORDER) return;
		// Stretches before the first are silent.
		const middle = recent.length - 1 - BORDER;
		let heard = recent.length === 2 * BORDER + 1;
		for (const each of recent) heard = heard && each >= HEARD;
		this.kept.push(heard ? 10 * Math.log10(recent[middle]) : null);
		if (heard) this.heard++;
		if (this.kept.length > KEPT && this.kept.shift() !== null) this.heard--;
		this.choose();
	}

	process(inputs, outputs) {
		if (this.stopped) return false;
		const input = inputs[0] || [], output = outputs[0];
		const channels = Math.min(2, input.length);
		const length = output[0].length;
		for (let i = 0; i < length; i++) {
			let square = 0;
			for (let c = 0; c < channels; c++) square += input[c][i] * input[c][i];
			if (channels) square /= channels;
			this.sum += square - this.squares[this.at];
			this.squares[this.at] = square;
			this.stretch += square;
			if (++this.filled === STRETCH) {
				this.learn(this.stretch / STRETCH);
				this.stretch = 0;
				this.filled = 0;
				// Added up afresh now and then, so that rounding never builds up.
				let sum = 0;
				for (const each of this.squares) sum += each;
				this.sum = sum;
			}
			if (this.sum / DELAY >= this.threshold) {
				this.open = true;
				this.held = this.hold;
			} else if (this.open && --this.held <= 0) this.open = false;
			if (this.open) this.gain = Math.min(1, this.gain + 1 / ATTACK);
			else {
				this.gain *= this.closing;
				if (this.gain < SHUT) this.gain = 0;
			}
			for (let c = 0; c < this.delayed.length; c++) {
				const ring = this.delayed[c];
				const came = input[c] ? input[c][i] : channels === 1 && c === 1 ? input[0][i] : 0;
				if (output[c]) output[c][i] = ring[this.at] * this.gain;
				ring[this.at] = came;
			}
			this.at = (this.at + 1) % DELAY;
		}
		return true;
	}
}

registerProcessor('hywt-even', Even);
registerProcessor('hywt-gate', Gate);
