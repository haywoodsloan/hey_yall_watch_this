// A screen's zoom: the math, and the input that drives it (ui/tiles.js). The state is
// {level, u, v}, where u, v is the point of the picture at the frame's center, as a share of
// the picture, so it means the same in a fitted frame and a letterboxed one. Drawing clamps a
// copy of it (`placed`): only input changes what is kept.

import {contain} from './grid.js';

export const MAX_LEVEL = 8, KEY_STEP = 1.25, PAN_SHARE = .1;
// Zooming out to within this of 100% lands on 100%.
const SNAP = 1.03;
// A wheel notch, the pixels a line counts as, and the delta below which Ctrl+wheel is a pinch.
const NOTCH = 1.2, LINE = 33, PINCH_DELTA = 50;
// How far a press moves before it is a drag rather than a click.
export const DRAG_PX = 4;

export const fresh = () => ({level: 1, u: .5, v: .5});

// Where one side of the picture starts in a frame `room` long: covering it, with no empty edge,
// or centered where it is shorter.
const side = (room, size, point) => (size > room
	? Math.min(0, Math.max(room - size, room / 2 - point * size)) : (room - size) / 2);

// The box the whole picture (`aspect`) is drawn in, in the frame's own pixels.
export const placed = (state, frame, aspect) => {
	const fitted = contain(aspect, frame.width, frame.height);
	const width = fitted.width * state.level, height = fitted.height * state.level;
	return {left: side(frame.width, width, state.u), top: side(frame.height, height, state.v),
		width, height, fitted};
};

// `state` with the picture's left and top moved to `left` and `top`, as far as they may go. A
// centered side keeps its point.
const moved = (state, left, top, box, frame) => {
	const keep = (room, size, start, was) => (size > room + .5
		? (room / 2 - Math.min(0, Math.max(room - size, start))) / size : was);
	return {level: state.level, u: keep(frame.width, box.width, left, state.u),
		v: keep(frame.height, box.height, top, state.v)};
};

// Zooms by `factor` keeping the picture point at `at` (frame pixels, or null for the center).
export const zoomBy = (state, factor, at, frame, aspect) => {
	const level = Math.min(MAX_LEVEL, Math.max(1, state.level * factor));
	if (level === 1 || (factor < 1 && level <= SNAP)) return fresh();
	const before = placed(state, frame, aspect);
	const x = at ? at.x : frame.width / 2, y = at ? at.y : frame.height / 2;
	const next = {level, u: state.u, v: state.v};
	const after = placed(next, frame, aspect);
	return moved(next, x - (x - before.left) / before.width * after.width,
		y - (y - before.top) / before.height * after.height, after, frame);
};

// Moves the picture by `dx`, `dy` frame pixels.
export const pan = (state, dx, dy, frame, aspect) => {
	const box = placed(state, frame, aspect);
	return moved(state, box.left + dx, box.top + dy, box, frame);
};

// The transform that draws an element filling the frame (with the picture fitted inside it) at
// `state`, about its top left corner; '' at 100%, so the page draws as it always did.
export const transform = (state, frame, aspect) => {
	if (state.level === 1) return '';
	const box = placed(state, frame, aspect);
	const x = box.left - (frame.width - box.fitted.width) / 2 * state.level;
	const y = box.top - (frame.height - box.fitted.height) / 2 * state.level;
	return `translate(${x}px, ${y}px) scale(${state.level})`;
};

export const wheelFactor = (event) => {
	const delta = event.deltaMode === 1 ? event.deltaY * LINE
		: event.deltaMode === 2 ? event.deltaY * 100 : event.deltaY;
	if (event.ctrlKey && Math.abs(delta) < PINCH_DELTA) return Math.exp(-delta * .01);
	return Math.exp(-delta * Math.log(NOTCH) / 100);
};

// The keys that zoom and pan a focused picture.
const KEYS = {'+': ['zoom', KEY_STEP], '=': ['zoom', KEY_STEP], '-': ['zoom', 1 / KEY_STEP],
	0: ['reset'], ArrowLeft: ['pan', 1, 0], ArrowRight: ['pan', -1, 0], ArrowUp: ['pan', 0, 1],
	ArrowDown: ['pan', 0, -1]};

// Listens on `node`, the picture's focus stop. `screen` is {state(), set(state), frame(),
// aspect(), ready(), used(), dragging(on), draws()}: the zoom kept, the frame's size now, the
// picture's shape, whether there is a picture to zoom, word of a zoom or pan key and of a drag,
// and whether a drag and the arrows draw (ui/marks-input.js) rather than move the picture.
export const zoomInput = (node, screen) => {
	const apply = (next) => screen.set(next);
	const point = (event) => {
		const box = node.getBoundingClientRect();
		return {x: event.clientX - box.left, y: event.clientY - box.top};
	};
	const by = (factor, at) => apply(zoomBy(screen.state(), factor, at, screen.frame(),
		screen.aspect()));
	const move = (dx, dy) => apply(pan(screen.state(), dx, dy, screen.frame(), screen.aspect()));
	// The pointers pressed on the picture, where each was last; whether this press became a
	// drag, whose click and double click are then swallowed.
	const down = new Map();
	let dragged = false, from = null, touches = 0;
	const spread = () => {
		const [a, b] = [...down.values()];
		return {length: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2};
	};

	node.addEventListener('wheel', (event) => {
		if (!screen.ready()) return;
		event.preventDefault();
		by(wheelFactor(event), point(event));
	}, {passive: false});
	node.addEventListener('pointerdown', (event) => {
		if (event.button !== 0) return;
		if (!down.size) {
			dragged = false;
			from = point(event);
			touches = 0;
		}
		down.set(event.pointerId, point(event));
		if (event.pointerType === 'touch') touches++;
	});
	node.addEventListener('pointermove', (event) => {
		const last = down.get(event.pointerId);
		if (!last || !screen.ready()) return;
		// Let go outside the picture before it was a drag, which would have captured it.
		if (!(event.buttons & 1)) return up(event);
		const now = point(event);
		if (down.size === 2) {
			const was = spread();
			down.set(event.pointerId, now);
			const is = spread();
			dragged = true;
			screen.dragging(true);
			if (was.length > 0) by(is.length / was.length, is);
			move(is.x - was.x, is.y - was.y);
			return;
		}
		if (screen.draws?.()) {
			down.set(event.pointerId, now);
			return;
		}
		if (!dragged) {
			if (Math.hypot(now.x - from.x, now.y - from.y) < DRAG_PX) return;
			dragged = true;
			node.setPointerCapture(event.pointerId);
			screen.dragging(true);
		}
		down.set(event.pointerId, now);
		if (screen.state().level > 1) move(now.x - last.x, now.y - last.y);
	});
	function up(event) {
		if (!down.delete(event.pointerId) || down.size) return;
		screen.dragging(false);
	}
	node.addEventListener('pointerup', up);
	node.addEventListener('pointercancel', up);
	node.addEventListener('lostpointercapture', up);
	for (const type of ['click', 'dblclick']) {
		node.addEventListener(type, (event) => {
			if (!dragged || event.detail === 0) return;
			event.stopPropagation();
			event.preventDefault();
		});
	}
	// Safari on a Mac sends a trackpad pinch as gesture events. With two fingers on the glass
	// the pointers have it, and one pinch zooms once.
	let scale = 1;
	const gesture = (event) => {
		event.preventDefault();
		if (event.type === 'gesturestart') scale = 1;
		screen.dragging(true);
		if (touches >= 2 || !screen.ready()) return;
		by(event.scale / scale, point(event));
		scale = event.scale;
	};
	node.addEventListener('gesturestart', gesture);
	node.addEventListener('gesturechange', gesture);
	node.addEventListener('gestureend', (event) => {
		event.preventDefault();
		screen.dragging(false);
	});
	node.addEventListener('keydown', (event) => {
		const does = Object.hasOwn(KEYS, event.key) ? KEYS[event.key] : null;
		if (!does || event.ctrlKey || event.altKey || event.metaKey || !screen.ready()) return;
		if (does[0] === 'pan' && (screen.state().level === 1 || screen.draws?.())) return;
		event.preventDefault();
		if (does[0] === 'zoom') by(does[1], null);
		else if (does[0] === 'reset') apply(fresh());
		else {
			const frame = screen.frame();
			move(does[1] * frame.width * PAN_SHARE, does[2] * frame.height * PAN_SHARE);
		}
		screen.used();
	});
};
