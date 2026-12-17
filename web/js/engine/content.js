// Whether a shared screen shows a desktop or video, for the strong plan (an AV1 encoder's hint,
// and whether a GPU's HEVC is used at all: encoder.worker.js's `strongPick`): an AV1
// encoder told the picture is text keeps a desktop's letters sharp on under half the data, and
// on video the same hint costs a fifth to a third more, so it is given only to screens.
//
// The share's worker looks at a held picture now and then and counts its flat 16x16 blocks,
// every pixel the same. A desktop is mostly flat (half to two thirds of its blocks, as
// measured), while a game, a cartoon or a film has few flat blocks (a quarter or less; a video
// inside a page, with its page around it, about two fifths). A look at or above SCREEN_SHARE
// says screen and one at or below MOTION_SHARE says video; anything between says nothing.
// AGREE_LOOKS looks in a row against what is decided change it, and never within HOLD_MS of
// the last change: each change restarts the encoder with a keyframe.

export const SCREEN_SHARE = 0.5, MOTION_SHARE = 0.3, AGREE_LOOKS = 3, HOLD_MS = 10000;
const BLOCK = 16;

// The whole BLOCK x BLOCK blocks of `pixels` (RGBA words, row by row, `width` a row) whose
// pixels are all equal, and how many whole blocks there are: {flat, total}.
export const flatBlocks = (pixels, width, height) => {
	const across = Math.floor(width / BLOCK), down = Math.floor(height / BLOCK);
	let flat = 0;
	for (let by = 0; by < down; by++) {
		for (let bx = 0; bx < across; bx++) {
			const corner = by * BLOCK * width + bx * BLOCK, first = pixels[corner];
			let same = true;
			for (let y = 0; y < BLOCK && same; y++) {
				const row = corner + y * width;
				for (let x = 0; x < BLOCK; x++) {
					if (pixels[row + x] !== first) {
						same = false;
						break;
					}
				}
			}
			if (same) flat++;
		}
	}
	return {flat, total: across * down};
};

export class ContentSense {
	constructor() {
		// Whether the picture is taken for a desktop; video until a look says otherwise.
		this.screen = false;
		this.looked = false;
		this.votes = 0;
		this.changedAt = -Infinity;
	}

	// Takes one look: `share` of the picture's blocks are flat, at `now` in ms. Returns whether
	// `screen` changed.
	look(share, now) {
		if (!this.looked) {
			this.looked = true;
			this.screen = share >= SCREEN_SHARE;
			if (this.screen) this.changedAt = now;
			return this.screen;
		}
		const vote = share >= SCREEN_SHARE ? true : share <= MOTION_SHARE ? false : null;
		if (vote === null || vote === this.screen) {
			this.votes = 0;
			return false;
		}
		if (++this.votes < AGREE_LOOKS || now - this.changedAt < HOLD_MS) return false;
		this.votes = 0;
		this.screen = vote;
		this.changedAt = now;
		return true;
	}

	// The encoder's content hint for what the picture is taken for.
	hint() {
		return this.screen ? 'text' : 'motion';
	}
}
