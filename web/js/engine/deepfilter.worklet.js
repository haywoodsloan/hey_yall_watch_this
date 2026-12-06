// The microphone's advanced noise suppression, on the audio thread: this only carries the
// sound. Each 10 ms frame goes to DeepFilterNet in a worker (deepfilter.worker.js) on a port
// the page links here, and comes back cleaned; this plays what came back a little later, so
// the worker has time to answer without the audio thread ever waiting for it.
//
// DeepFilterNet's own output is 30 ms behind what went in (its window and its look ahead:
// 480 + 2 × 480 samples). Switched off, a frame is not sent at all and the sound plays as it
// came, held back just as far, so switching never skips or repeats any.

const FRAME = 480;
// DeepFilterNet 3's delay, in frames: (window − hop + look ahead × hop) / hop.
const LATE = 3;
// How long a frame may take to come back, in frames, before its turn to play: the audio
// thread renders several blocks at once, so less than this can be too soon even for a fast
// worker. A frame later than that pushes playing back to wait for it, up to `MOST`, past
// which what is waiting is dropped to catch up.
const WAIT = 2;
const MOST = 8;
// Frames kept, a power of two above the most that are ever held.
const SLOTS = 16;
// What a slot holds: a frame not sent (plays as it came), sent and not back yet, or back.
const DRY = 0, SENT = 1, DONE = 2;

class DeepFilter extends AudioWorkletProcessor {
	constructor(options) {
		super();
		this.on = options.processorOptions.on !== false;
		this.port2 = null;
		this.stopped = false;
		// Each frame that came in, by number, with what became of it.
		this.raw = Array.from({length: SLOTS}, () => new Float32Array(FRAME));
		this.clean = Array.from({length: SLOTS}, () => new Float32Array(FRAME));
		this.state = new Uint8Array(SLOTS);
		this.number = new Float64Array(SLOTS).fill(-1);
		// The frame filling now, and how full.
		this.filling = 0;
		this.count = 0;
		// Where playing is: frame and sample. It starts behind by the wait.
		this.playing = -WAIT;
		this.at = 0;
		this.port.onmessage = ({data}) => {
			if (!data) return;
			if (data.type === 'on') this.on = !!data.on;
			else if (data.type === 'link') this.link(data.port);
			else if (data.type === 'stop') this.stop();
		};
		this.port.postMessage({type: 'ready'});
	}

	link(port) {
		this.port2 = port;
		port.onmessage = ({data}) => {
			if (!data || data.type !== 'frame') return;
			const slot = data.seq % SLOTS;
			if (this.number[slot] !== data.seq || this.state[slot] !== SENT) return;
			this.clean[slot].set(data.samples);
			this.state[slot] = DONE;
		};
	}

	stop() {
		this.stopped = true;
		if (this.port2) this.port2.close();
		this.port2 = null;
	}

	// A whole frame came in: kept, and sent while on.
	filled() {
		const seq = this.filling, slot = seq % SLOTS;
		this.number[slot] = seq;
		this.state[slot] = DRY;
		if (this.on && this.port2) {
			const samples = this.raw[slot].slice();
			this.port2.postMessage({type: 'frame', seq, samples}, [samples.buffer]);
			this.state[slot] = SENT;
		}
		this.filling++;
		this.count = 0;
	}

	// The next sample to play, or null while the frame it is in has not come back.
	next() {
		const seq = this.playing;
		if (seq < 0) return 0;
		const slot = seq % SLOTS;
		if (this.number[slot] !== seq || this.state[slot] === SENT) return null;
		if (this.state[slot] === DONE) return this.clean[slot][this.at];
		// As it came, as late as the filter would have made it.
		const before = seq - LATE;
		if (before < 0) return 0;
		const from = before % SLOTS;
		return this.number[from] === before ? this.raw[from][this.at] : 0;
	}

	process(inputs, outputs) {
		if (this.stopped) return false;
		const input = inputs[0] && inputs[0][0], output = outputs[0][0];
		for (let i = 0; i < output.length; i++) {
			this.raw[this.filling % SLOTS][this.count++] = input ? input[i] : 0;
			if (this.count === FRAME) this.filled();
		}
		// Too far behind: skip ahead to the usual wait.
		if (this.filling - this.playing > MOST) {
			this.playing = this.filling - WAIT;
			this.at = 0;
		}
		for (let i = 0; i < output.length; i++) {
			const sample = this.next();
			if (sample === null) {
				output[i] = 0;
				continue;
			}
			output[i] = sample;
			if (++this.at === FRAME) {
				this.at = 0;
				this.playing++;
			}
		}
		return true;
	}
}

registerProcessor('hywt-deepfilter', DeepFilter);
