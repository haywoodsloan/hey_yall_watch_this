// Taps a share's sound for its encoder: 960-sample stereo blocks (20 ms at 48 kHz), each with
// the frame it starts at on the sound clock, posted straight to the encoding worker's port.
// A muted tap, or one whose source went quiet, sends silence rather than nothing: the encoder
// stamps its output by counting samples, so a gap in what it is fed would put the sound behind
// the picture by the gap.
// Ported from Untitled Friends Game (scripts/media/web_media_worker_js.gd).

const BLOCK = 960;

class Tap extends AudioWorkletProcessor {
	constructor() {
		super();
		this.out = null;
		this.muted = false;
		this.size = 0;
		this.first = 0;
		this.fresh();
		this.port.onmessage = (event) => {
			const data = event.data || {};
			if ('port' in data) this.out = data.port || null;
			if ('mute' in data) this.muted = !!data.mute;
		};
	}

	fresh() {
		this.left = new Float32Array(BLOCK);
		this.right = new Float32Array(BLOCK);
	}

	process(inputs) {
		if (!this.out) {
			this.size = 0;
			return true;
		}
		const input = inputs[0];
		const silent = this.muted || !input || input.length === 0;
		if (this.size > 0 && currentFrame !== this.first + this.size) this.size = 0;
		const left = silent ? null : input[0], right = silent ? null : input[1] || input[0];
		const length = left ? left.length : 128;
		let offset = 0;
		while (offset < length) {
			if (this.size === 0) this.first = currentFrame + offset;
			const count = Math.min(BLOCK - this.size, length - offset);
			if (left) {
				this.left.set(left.subarray(offset, offset + count), this.size);
				this.right.set(right.subarray(offset, offset + count), this.size);
			}
			this.size += count;
			offset += count;
			if (this.size === BLOCK) {
				this.out.postMessage({frame: this.first, left: this.left, right: this.right},
					[this.left.buffer, this.right.buffer]);
				this.fresh();
				this.size = 0;
			}
		}
		return true;
	}
}

registerProcessor('hywt-media-tap', Tap);
