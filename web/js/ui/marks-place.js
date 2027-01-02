// Where marks go on a tile (ui/marks-layer.js, ui/marks-input.js): between shares of the
// picture (0 to UNIT across and down) and the frame's pixels, the crosshair's steps, and the
// name labels' places. A box is {left, top, width, height}, the whole picture in the frame's
// own pixels (`placed` in ui/zoom.js).

import {UNIT} from '../marks.js';

// The arrow keys move the crosshair by these parts of what is in view.
export const STEP = .02, BIG_STEP = .1;
// Between a mark and its label.
export const LABEL_GAP = 8;

// What of `view` (marks.js's, or null) shows while Focus quiets other people's points
// (`ripples`) or lines (`drawings`). This person's own always show, and a mark's name goes with
// it. What is held is not touched.
export const shownMarks = (view, me, {ripples, drawings}) => {
	const mine = (mark) => mark.from === me;
	return view && {...view,
		points: ripples ? view.points.filter(mine) : view.points,
		lines: drawings ? view.lines.filter(mine) : view.lines};
};

export const toFrame = (u, v, box) =>
	({x: box.left + u / UNIT * box.width, y: box.top + v / UNIT * box.height});

const share = (at, start, size) => Math.round(Math.min(1, Math.max(0, (at - start) / size)) * UNIT);

// The share of the picture at frame point (x, y), held to its edges; `inside` says whether the
// point is on the picture at all.
export const toShare = (x, y, box) => ({u: share(x, box.left, box.width),
	v: share(y, box.top, box.height),
	inside: x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height});

// The part of the picture the frame shows, in frame pixels.
export const inView = (box, frame) => {
	const left = Math.max(0, box.left), top = Math.max(0, box.top);
	return {left, top, width: Math.min(frame.width, box.left + box.width) - left,
		height: Math.min(frame.height, box.top + box.height) - top};
};

export const middle = (box, frame) => {
	const view = inView(box, frame);
	return toShare(view.left + view.width / 2, view.top + view.height / 2, box);
};

// The crosshair after a step of `dx`, `dy` (each -1, 0, or 1), and how far the picture has to
// move so that it stays in view, in frame pixels ({x, y}, 0 where it is).
export const stepCross = (cross, dx, dy, big, box, frame) => {
	const view = inView(box, frame), part = big ? BIG_STEP : STEP;
	const at = toFrame(cross.u, cross.v, box);
	const next = toShare(at.x + dx * view.width * part, at.y + dy * view.height * part, box);
	const to = toFrame(next.u, next.v, box);
	const move = (where, room) => (where < 0 ? -where : where > room ? room - where : 0);
	return {u: next.u, v: next.v, move: {x: move(to.x, frame.width), y: move(to.y, frame.height)}};
};

const meets = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height
	&& b.y < a.y + a.height;

// Where a label of `size` goes beside the mark at `anchor`: to its right, or to its left where
// that would leave `view`, moved down rather than cover a label already `taken`. Null while the
// mark is out of view.
export const labelPlace = (anchor, size, view, taken) => {
	const right = view.left + view.width, bottom = view.top + view.height;
	if (anchor.x < view.left || anchor.x > right || anchor.y < view.top || anchor.y > bottom) {
		return null;
	}
	let x = anchor.x + LABEL_GAP;
	if (x + size.width > right) x = anchor.x - LABEL_GAP - size.width;
	x = Math.max(view.left, Math.min(x, right - size.width));
	const clamp = (y) => Math.max(view.top, Math.min(y, bottom - size.height));
	let y = clamp(anchor.y - size.height / 2);
	for (let tries = 0; tries < taken.length; tries++) {
		const hit = taken.find((other) => meets({x, y, ...size}, other));
		if (!hit) break;
		y = hit.y + hit.height + 1;
	}
	// No room below: it goes where it would have, over another rather than out of sight.
	return {x, y: clamp(y)};
};
