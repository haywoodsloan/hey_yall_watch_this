// The rules for the stage's chips (ui/room-view.js): how far a tile's words and controls move
// to stay clear of them, and where focus goes when something focused goes. Boxes are
// {left, top, right, bottom}, as `getBoundingClientRect` gives them.

export const CHIP_GAP = 8;

const meets = (a, b, down) => a.left < b.right && b.left < a.right
	&& a.top + down < b.bottom && b.top < a.bottom + down;

// How far up a box at the bottom of a tile (its bar, or Reset zoom) moves to meet no chip.
export const liftOver = (box, chips) => {
	let up = 0;
	for (;;) {
		const hit = chips.filter((chip) => meets(box, chip, -up));
		if (!hit.length) return up;
		up = box.bottom - Math.min(...hit.map((chip) => chip.top)) + CHIP_GAP;
	}
};

// How far down the boxes at the top of a tile (its name and badges) move to meet no chip.
export const dropUnder = (boxes, chips) => {
	let down = 0;
	for (;;) {
		let next = down;
		for (const box of boxes) {
			if (!box) continue;
			for (const chip of chips) {
				if (meets(box, chip, down)) next = Math.max(next, chip.bottom - box.top + CHIP_GAP);
			}
		}
		if (next === down) return down;
		down = next;
	}
};

// Where focus goes: the tile's Pop out button (its picture where tile bars are hidden), else
// the next chip, else the toolbar's Full screen button. Each is an element or nothing.
export const pickFocus = ({button, picture, barsHidden, nextChip, full}) =>
	(barsHidden ? picture : button || picture) || nextChip || full || null;
