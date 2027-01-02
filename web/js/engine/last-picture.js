// The newest picture of a captured track, kept so that a screen where nothing moves can still be
// encoded again (encoder.worker.js's `refresh`) and looked at (`lookAt`).
//
// It is a copy of this worker's own, never the captured frame itself or a clone of it. Chromium
// lets a page have two pictures of a shared screen or window open at once, counted over all its
// readers, and gives no more until one closes. Now and then, as a reader starts, it loses one
// itself, which comes back only with a garbage collection. A captured picture kept here was
// then the other: no new one could come, so this one was never let go, and everyone was left
// with a still picture. The copy costs little beside the bitmaps made of every picture.
//
// A frame whose pixels cannot be read (`copyTo` refuses it) is kept as a clone after all.

// Buffers kept for the next copies: two pictures may be on their way at once.
const SPARES = 2;

export class LastPicture {
	constructor() {
		// How many pictures came, and which of them is kept: copies may finish out of order.
		this.came = 0;
		this.turn = 0;
		this.kept = null;
		this.spares = [];
		this.closed = false;
	}

	get any() {
		return !!this.kept;
	}

	// Copies `frame`, which must stay open until this resolves. It never rejects.
	async keep(frame) {
		const turn = ++this.came;
		try {
			const {format, visibleRect, displayWidth, displayHeight, colorSpace} = frame;
			const size = frame.allocationSize();
			const at = this.spares.findIndex((spare) => spare.byteLength === size);
			const data = at < 0 ? new ArrayBuffer(size) : this.spares.splice(at, 1)[0];
			const layout = await frame.copyTo(data);
			this.put(turn, {data, init: {format, codedWidth: visibleRect.width,
				codedHeight: visibleRect.height, displayWidth, displayHeight, colorSpace, layout,
				timestamp: 0}});
		} catch (e) {
			try {
				this.put(turn, {frame: frame.clone()});
			} catch (gone) { /* a frame already closed: the last one stays */ }
		}
	}

	put(turn, picture) {
		if (this.closed || turn < this.turn) return this.drop(picture);
		const old = this.kept;
		this.kept = picture;
		this.turn = turn;
		if (old) this.drop(old);
	}

	drop({data, frame}) {
		if (frame) frame.close();
		else if (!this.closed) {
			// The newest sizes: after a change of quality the old ones are of no more use.
			this.spares.push(data);
			if (this.spares.length > SPARES) this.spares.shift();
		}
	}

	// The picture as a new VideoFrame, which the caller closes, or null while there is none.
	open() {
		if (!this.kept) return null;
		const {data, init, frame} = this.kept;
		try {
			return frame ? frame.clone() : new VideoFrame(data, init);
		} catch (e) {
			return null;
		}
	}

	close() {
		this.closed = true;
		this.spares = [];
		if (this.kept) this.drop(this.kept);
		this.kept = null;
	}
}
