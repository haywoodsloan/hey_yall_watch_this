// The microphone's noise suppressor, on the audio thread: RNNoise, Xiph.Org's recurrent
// network noise suppression, in the WebAssembly build Jitsi Meet runs
// (web/vendor/rnnoise/README.md). The page compiles the module and hands it over (denoise.js).
//
// RNNoise takes 10 ms frames of 480 samples at 48 kHz, in 16-bit sample units, and the audio
// thread brings 128 at a time, so what comes out is one frame late, and what RNNoise makes of it
// two more: 30 ms. Switched off, the processor passes the sound through one frame late.
//
// Given a `mix`, the share of the uncleaned sound in what comes out (a friend's voice,
// comfort.js), the sound as it came is delayed by the same 30 ms first, or the two would sound
// hollow.

const FRAME = 480;
const SCALE = 32768;
// Room for what waits to go out: a frame ahead, plus a block.
const RING = 1024;
// How far behind the cleaned sound is (samples), and how long a new mix takes to arrive.
const LATE = 1440, RAMP = 480;

// What the build exports and imports, by the names its minifier gave them
// (web/vendor/rnnoise/README.md lists them).
const run = (module) => {
	let memory = null;
	const instance = new WebAssembly.Instance(module, {a: {
		// emscripten_resize_heap: the allocator wants at least `size` bytes of memory.
		a: (size) => {
			const short = (size >>> 0) - memory.buffer.byteLength;
			if (short <= 0) return 1;
			try {
				memory.grow(Math.ceil(short / 65536));
				return 1;
			} catch (e) {
				return 0;
			}
		},
		// emscripten_memcpy_big
		b: (dest, src, count) => {
			new Uint8Array(memory.buffer).copyWithin(dest, src, src + count);
		},
	}});
	const ex = instance.exports;
	memory = ex.c;
	ex.d();
	return {memory, malloc: ex.e, free: ex.f, create: ex.h, destroy: ex.i, process: ex.j};
};

class Denoise extends AudioWorkletProcessor {
	constructor(options) {
		super();
		this.lib = run(options.processorOptions.module);
		this.state = this.lib.create(0);
		this.frame = this.lib.malloc(FRAME * 4);
		if (!this.state || !this.frame) throw new Error('no memory');
		this.on = options.processorOptions.on !== false;
		this.stopped = false;
		this.pending = new Float32Array(FRAME);
		this.count = 0;
		this.ring = new Float32Array(RING);
		this.read = 0;
		// A frame of silence ahead of the first, so a block always has a whole one to read.
		this.write = FRAME;
		// The share of the uncleaned sound, and where it is going; no `mix`, no delay line.
		const {mix} = options.processorOptions;
		this.came = typeof mix === 'number' ? new Float32Array(LATE) : null;
		this.cameAt = 0;
		this.mix = this.to = typeof mix === 'number' ? mix : 0;
		this.step = 0;
		this.port.onmessage = ({data}) => {
			if (data && data.type === 'on') this.on = !!data.on;
			else if (data && data.type === 'mix' && this.came) {
				this.to = data.mix;
				this.step = (this.to - this.mix) / RAMP;
			} else if (data && data.type === 'stop') this.stop();
		};
		this.port.postMessage({type: 'ready'});
	}

	stop() {
		if (this.stopped) return;
		this.stopped = true;
		this.lib.destroy(this.state);
		this.lib.free(this.frame);
	}

	// One whole frame: suppressed, or as it came.
	flush() {
		const pending = this.pending, ring = this.ring;
		if (this.on) {
			const heap = new Float32Array(this.lib.memory.buffer, this.frame, FRAME);
			for (let i = 0; i < FRAME; i++) heap[i] = pending[i] * SCALE;
			this.lib.process(this.state, this.frame, this.frame);
			const out = new Float32Array(this.lib.memory.buffer, this.frame, FRAME);
			for (let i = 0; i < FRAME; i++) {
				ring[this.write] = out[i] / SCALE;
				this.write = (this.write + 1) % RING;
			}
		} else {
			for (let i = 0; i < FRAME; i++) {
				ring[this.write] = pending[i];
				this.write = (this.write + 1) % RING;
			}
		}
		this.count = 0;
	}

	// Puts the share `mix` of the sound as it came, LATE samples ago, into the cleaned one.
	blend(input, output) {
		const came = this.came;
		for (let i = 0; i < output.length; i++) {
			if (this.mix !== this.to) {
				const next = this.mix + this.step;
				this.mix = this.step > 0 ? Math.min(next, this.to) : Math.max(next, this.to);
			}
			const old = came[this.cameAt];
			came[this.cameAt] = input ? input[i] : 0;
			this.cameAt = (this.cameAt + 1) % LATE;
			output[i] += this.mix * (old - output[i]);
		}
	}

	process(inputs, outputs) {
		if (this.stopped) return false;
		const input = inputs[0] && inputs[0][0], output = outputs[0][0];
		for (let i = 0; i < output.length; i++) {
			this.pending[this.count++] = input ? input[i] : 0;
			if (this.count === FRAME) this.flush();
		}
		for (let i = 0; i < output.length; i++) {
			output[i] = this.ring[this.read];
			this.read = (this.read + 1) % RING;
		}
		if (this.came) this.blend(input, output);
		return true;
	}
}

registerProcessor('hywt-denoise', Denoise);
