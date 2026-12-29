// Mute coughs, on the audio thread: a very small network of our own (tools/cough/) listens to your
// microphone before noise cancelling, and the sent sound is silenced while it hears a cough.
// Its first input is the sound on its way out, after noise cancelling and the gate; its second is
// what the detector hears. Nothing looks ahead: a score acts from the sample that completed it.
//
// The network's figures are cough.bin. How it mutes is here (TIMES), so one hash of each file
// says all that decides a mute.
//
// Also runs in Node, where tools/cough/ makes its features and measures it with this very code.

// The muting times (seconds) and the scores muting starts and stops at, set on the tuning data.
export const TIMES = {on: 0.946, off: 0.19, hold: 0.2, ramp: 0.005, most: 3, rest: 0.5};
// How much later than the detector the muted sound is (samples at 48 kHz): the suppressor in
// your microphone's path, and the gate behind it. So muting is held that much longer. Standard
// holds 30 ms back, and 10 ms switched off. Advanced holds up to 60 ms more than its figure
// while its worker is late.
const HEADS = {none: 0, standard: 1440, 'standard-passing': 480, advanced: 2400,
	'advanced-passing': 2400};
const GATE = 480;
export const headStart = ({suppressor = 'none', gate = false} = {}) =>
	(HEADS[suppressor] || 0) + (gate ? GATE : 0);

// The turns of a transform of `n` points, made once.
const turns = new Map();
const turnsOf = (n) => {
	let made = turns.get(n);
	if (!made) {
		made = {cos: Float64Array.from({length: n / 2}, (_, i) => Math.cos(-2 * Math.PI * i / n)),
			sin: Float64Array.from({length: n / 2}, (_, i) => Math.sin(-2 * Math.PI * i / n))};
		turns.set(n, made);
	}
	return made;
};

// An in-place FFT of a power of two, forward.
export const fft = (re, im) => {
	const n = re.length, {cos, sin} = turnsOf(n);
	for (let i = 1, j = 0; i < n; i++) {
		let bit = n >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) {
			let t = re[i]; re[i] = re[j]; re[j] = t;
			t = im[i]; im[i] = im[j]; im[j] = t;
		}
	}
	for (let size = 2; size <= n; size <<= 1) {
		const half = size >> 1, step = n / size;
		for (let i = 0; i < n; i += size) {
			for (let k = 0; k < half; k++) {
				const at = i + k, to = at + half, c = cos[k * step], s = sin[k * step];
				const r = re[to] * c - im[to] * s, m = re[to] * s + im[to] * c;
				re[to] = re[at] - r;
				im[to] = im[at] - m;
				re[at] += r;
				im[at] += m;
			}
		}
	}
};

const mel = (hz) => 2595 * Math.log10(1 + hz / 700);
const hertz = (m) => 700 * (10 ** (m / 2595) - 1);

// The sound as the network hears it: every `step`, the log power of the last `window` in mel
// bands. Each power is divided by the window's own, so another sample rate reads the same, and
// nothing above the highest band is heard.
export class Frames {
	constructor(rate, {bands = 40, low = 60, high = 7000, window = 0.025, step = 0.01} = {}) {
		this.size = Math.round(rate * window);
		this.step = Math.round(rate * step);
		let points = 1;
		while (points < this.size) points *= 2;
		this.points = points;
		this.shape = Float64Array.from({length: this.size},
			(_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / this.size));
		const power = this.shape.reduce((sum, each) => sum + each * each, 0);
		this.scale = 2 / (points * power);
		this.ring = new Float32Array(this.size);
		this.at = 0;
		this.since = 0;
		this.re = new Float64Array(points);
		this.im = new Float64Array(points);
		const edges = Array.from({length: bands + 2},
			(_, i) => hertz(mel(low) + (mel(high) - mel(low)) * i / (bands + 1)));
		this.filters = Array.from({length: bands}, (_, band) => {
			const [from, peak, to] = edges.slice(band, band + 3);
			const weights = [];
			let first = -1;
			for (let bin = 0; bin <= points / 2; bin++) {
				const hz = bin * rate / points;
				if (hz <= from || hz >= to) continue;
				if (first < 0) first = bin;
				weights.push(hz < peak ? (hz - from) / (peak - from) : (to - hz) / (to - peak));
			}
			return {first, weights};
		});
		this.features = new Float32Array(bands);
	}

	// Takes one sample; true where it completes a frame, whose figures are then in `features`.
	push(sample) {
		this.ring[this.at] = sample;
		this.at = (this.at + 1) % this.size;
		if (++this.since < this.step) return false;
		this.since = 0;
		const {re, im, ring, shape, size} = this;
		re.fill(0);
		im.fill(0);
		for (let i = 0; i < size; i++) re[i] = ring[(this.at + i) % size] * shape[i];
		fft(re, im);
		for (const [band, {first, weights}] of this.filters.entries()) {
			let sum = 0;
			for (let i = 0; i < weights.length; i++) {
				const bin = first + i;
				sum += weights[i] * (re[bin] * re[bin] + im[bin] * im[bin]);
			}
			this.features[band] = Math.log10(sum * this.scale + 1e-10);
		}
		return true;
	}
}

// cough.bin: the header's length (little-endian uint32), a JSON header, and float32 figures.
export const parseModel = (buffer) => {
	const length = new DataView(buffer).getUint32(0, true);
	let text = '';
	const bytes = new Uint8Array(buffer, 4, length);
	for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
	const header = JSON.parse(text);
	const figures = new DataView(buffer, 4 + length);
	let at = 0;
	const take = (count) => {
		const out = new Float32Array(count);
		for (let i = 0; i < count; i++, at += 4) out[i] = figures.getFloat32(at, true);
		return out;
	};
	const {bands, channels: wide, dilations} = header;
	const model = {header, bands, wide,
		mean: take(bands), std: take(bands),
		first: {weight: take(wide * bands * 3), bias: take(wide)},
		blocks: dilations.map((dilation) => ({dilation,
			deep: take(wide * 3), deepBias: take(wide),
			point: take(wide * wide), pointBias: take(wide)})),
		out: {weight: take(wide), bias: take(1)}};
	if (4 + length + at !== buffer.byteLength) throw new Error('not a detector');
	return model;
};

// The network, one frame at a time: a convolution over the last 3 frames, then depthwise
// separable ones further apart each time, each added to what it was given, then one score. Each
// layer keeps a ring of its inputs.
export class Net {
	constructor(model) {
		this.model = model;
		const {bands, wide} = model;
		this.input = [0, 1, 2].map(() => new Float32Array(bands));
		this.rings = model.blocks.map(({dilation}) =>
			Array.from({length: 2 * dilation + 1}, () => new Float32Array(wide)));
		this.count = 0;
		this.hidden = new Float32Array(wide);
		this.deep = new Float32Array(wide);
	}

	score(features) {
		const {bands, wide, mean, std, first, blocks, out} = this.model;
		const now = this.input[this.count % 3];
		for (let i = 0; i < bands; i++) now[i] = (features[i] - mean[i]) / std[i];
		// The frames 2 and 1 back, and this one; the first are zeros.
		const rows = [this.input[(this.count + 1) % 3], this.input[(this.count + 2) % 3], now];
		const hidden = this.hidden;
		for (let c = 0; c < wide; c++) {
			let sum = first.bias[c];
			for (let i = 0; i < bands; i++) {
				const at = (c * bands + i) * 3;
				sum += first.weight[at] * rows[0][i] + first.weight[at + 1] * rows[1][i]
					+ first.weight[at + 2] * rows[2][i];
			}
			hidden[c] = sum > 0 ? sum : 0;
		}
		for (const [index, block] of blocks.entries()) {
			const ring = this.rings[index], size = ring.length, {dilation} = block;
			const slot = this.count % size;
			ring[slot].set(hidden);
			const far = ring[(slot + 1) % size], near = ring[(slot + size - dilation) % size];
			const deep = this.deep;
			for (let c = 0; c < wide; c++) {
				deep[c] = block.deepBias[c] + block.deep[c * 3] * far[c]
					+ block.deep[c * 3 + 1] * near[c] + block.deep[c * 3 + 2] * ring[slot][c];
			}
			for (let c = 0; c < wide; c++) {
				let sum = block.pointBias[c];
				for (let i = 0; i < wide; i++) sum += block.point[c * wide + i] * deep[i];
				if (sum > 0) hidden[c] += sum;
			}
		}
		this.count++;
		let sum = out.bias[0];
		for (let c = 0; c < wide; c++) sum += out.weight[c] * hidden[c];
		return 1 / (1 + Math.exp(-sum));
	}
}

// When to mute, sample by sample: from a score of `on` until it has stayed under `off` for
// `hold` and the head start. One mute lasts `most` at most, and then the sound passes for `rest`
// at least. `gain` says how much passes, faded over `ramp`.
export class Muting {
	constructor(rate, times = TIMES, head = 0) {
		this.on = times.on;
		this.off = times.off;
		this.hold = Math.round(times.hold * rate);
		this.head = head;
		this.most = Math.round((times.most - times.ramp) * rate);
		this.rest = Math.round(times.rest * rate);
		this.ramp = 1 / Math.max(1, Math.round(times.ramp * rate));
		this.loud = false;
		this.quiet = true;
		this.marked = false;
		this.muting = false;
		this.length = 0;
		this.under = 0;
		this.resting = 0;
		this.gain = 1;
	}

	score(score) {
		this.loud = score >= this.on;
		this.quiet = score < this.off;
	}

	// The next sample's gain.
	step() {
		const loud = this.loud || this.marked;
		if (this.muting) {
			this.length++;
			this.under = !loud && this.quiet ? this.under + 1 : 0;
			if (this.length >= this.most) {
				this.muting = false;
				this.resting = this.rest;
			} else if (this.under > this.hold + this.head) this.muting = false;
		} else if (this.resting > 0) this.resting--;
		else if (loud) {
			this.muting = true;
			this.length = 0;
			this.under = 0;
		}
		if (this.muting) this.gain = Math.max(0, this.gain - this.ramp);
		else this.gain = Math.min(1, this.gain + this.ramp);
		return this.gain;
	}
}

class Cough extends AudioWorkletProcessor {
	constructor(options) {
		super();
		const {model, path, report, times = TIMES} = options.processorOptions;
		const parsed = parseModel(model);
		this.frames = new Frames(sampleRate, parsed.header.mel);
		this.net = new Net(parsed);
		this.muting = new Muting(sampleRate, times, 0);
		this.path(path);
		this.report = !!report;
		this.level = 0;
		this.stopped = false;
		this.port.onmessage = ({data}) => {
			if (!data) return;
			if (data.type === 'path') this.path(data);
			// For the tests: a cough starts or ends, from the next sample.
			else if (data.type === 'mark') this.muting.marked = !!data.on;
			else if (data.type === 'stop') this.stopped = true;
		};
	}

	path(path) {
		this.muting.head = Math.round(headStart(path) * sampleRate / 48000);
	}

	process(inputs, outputs) {
		if (this.stopped) return false;
		const sent = inputs[0], heard = inputs[1], output = outputs[0];
		const length = output[0].length;
		for (let i = 0; i < length; i++) {
			let sample = 0;
			if (heard && heard.length) {
				for (let c = 0; c < heard.length; c++) sample += heard[c][i];
				sample /= heard.length;
			}
			this.level += sample * sample;
			if (this.frames.push(sample)) {
				const score = this.net.score(this.frames.features);
				this.muting.score(score);
				if (this.report) {
					this.port.postMessage({type: 'score', score,
						level: Math.sqrt(this.level / this.frames.step)});
				}
				this.level = 0;
			}
			const gain = this.muting.step();
			for (let c = 0; c < output.length; c++) {
				const from = sent && sent.length ? sent[Math.min(c, sent.length - 1)][i] : 0;
				output[c][i] = from * gain;
			}
		}
		return true;
	}
}

registerProcessor('hywt-cough', Cough);
