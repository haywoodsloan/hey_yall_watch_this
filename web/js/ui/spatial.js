// Where a TV remote's arrows go: the control nearest to the focused one in the direction pressed.

// How much worse a step sideways is than one straight on, so that the arrows keep to a column
// or a row where there is one.
const ASIDE = 5;

// The distance between two spans [start, end] on one axis: 0 where they overlap.
const apart = (start, end, from, to) => Math.max(0, start - to, from - end);

// The index in `boxes` ({left, top, right, bottom}) of the one to go to from `from`, or -1 with
// none that way. `direction` is 'left', 'right', 'up', or 'down'. A box counts only where its
// middle lies past the middle of `from`, so one that is merely larger is never both ways at once.
// One in line with `from` (in its row for left and right, its column for up and down) comes
// before any that is not: a box as wide as the page in the next row would otherwise count as
// nearer than the button right beside this one.
export const nextIn = (from, boxes, direction) => {
	const flat = direction === 'left' || direction === 'right';
	const [start, end, low, high] = flat ? ['left', 'right', 'top', 'bottom']
		: ['top', 'bottom', 'left', 'right'];
	const sign = direction === 'right' || direction === 'down' ? 1 : -1;
	const middle = (box) => (box[start] + box[end]) / 2;
	let best = -1, least = Infinity, inLine = false;
	boxes.forEach((box, index) => {
		const ahead = (middle(box) - middle(from)) * sign;
		if (ahead <= 0) return;
		const aside = apart(box[low], box[high], from[low], from[high]);
		const lined = aside === 0, score = ahead + ASIDE * aside;
		if (lined === inLine ? score < least : lined) {
			best = index;
			least = score;
			inLine = lined;
		}
	});
	return best;
};
