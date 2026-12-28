// The pointer and the keys on a tile's picture that make marks (ui/tiles.js): a click points,
// and with Draw on a drag draws. Nothing here starts a timer. A click waits CLICK_MS for a
// second one, a time `check` looks at from the window's frames and the upkeep tick, so nothing
// is left in a window that closed.

import {audioContext} from '../engine/audio.js';
import {middle, stepCross, toShare} from './marks-place.js';
import {DRAG_PX} from './zoom.js';

export const CLICK_MS = 300;
// A press that begins this soon after its window gains focus, or this soon before the window
// says it did, only brings the window forward.
export const FOCUS_AFTER_MS = 200, FOCUS_BEFORE_MS = 50;
// A finger's line waits this long, so that a second finger can make it a pinch.
export const TOUCH_HOLD_MS = 300;
// What a press closes rather than points through.
const OPEN = '.tip:not([hidden]), .menu:not([hidden]), .chat-commands:not([hidden])';

const ARROWS = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};

// What a press finds before the page's own handlers change it, and when each window last
// gained focus.
const seen = new WeakMap();
const watch = (win) => {
	// A window that is gone has nothing to watch.
	if (!win) return {open: false, silent: false, focused: -Infinity};
	let noted = seen.get(win);
	if (noted) return noted;
	noted = {open: false, silent: false, focused: -Infinity};
	seen.set(win, noted);
	win.addEventListener('pointerdown', () => {
		noted.open = !!win.document.querySelector(OPEN);
		const context = audioContext();
		noted.silent = !!context && context.state !== 'running';
	}, true);
	win.addEventListener('focus', (event) => {
		if (event.target === win) noted.focused = performance.now();
	});
	return noted;
};

// Listens on `view`, a picture's frame. `host` is the tile:
// {marks(), sharer(), drawing(), setDraw(on), canDraw(), ready(), box(), frameSize(),
//  cross, pan(dx, dy), used(), notice(why), barHidden()}.
export const marksInput = (view, host) => {
	// The press under way, the pointers down, the click that waits, and the keyboard's line.
	let press = null, waiting = null, keys = null;
	const down = new Set();
	// Whether this press or the one before it was a drag: their double click is stopped.
	let dragged = false, draggedBefore = false;

	const windowOf = () => view.ownerDocument.defaultView;
	const local = (event) => {
		const box = view.getBoundingClientRect();
		return {x: event.clientX - box.left, y: event.clientY - box.top};
	};
	const shareAt = (spot) => toShare(spot.x, spot.y, host.box());
	// Whether a mark can be made now; says why not.
	const may = () => {
		if (!host.ready() || !host.marks().takes(host.sharer())) return false;
		const why = host.marks().why();
		if (why) host.notice(why);
		return !why;
	};

	const endLine = () => {
		if (press && press.line) press.line.end();
		if (press) press.line = null;
	};
	const endKeys = () => {
		if (keys) keys.end();
		keys = null;
	};
	const reset = () => {
		endLine();
		endKeys();
		press = null;
		waiting = null;
		down.clear();
	};

	const prepare = () => watch(windowOf());

	view.addEventListener('pointerdown', (event) => {
		if (event.button !== 0) return;
		const noted = prepare();
		// A mouse that drew nothing may have been let go where this never heard of it.
		if (press && press.mouse && !press.line) down.delete(press.id);
		down.add(event.pointerId);
		// A second finger makes a pinch of it.
		if (press && press.id !== event.pointerId && down.size > 1) {
			if (press.line) {
				if (performance.now() - press.at < TOUCH_HOLD_MS) press.line.drop();
				else press.line.end();
				press.line = null;
			}
			press.moved = true;
			press.pinch = true;
			waiting = null;
			return;
		}
		down.clear();
		down.add(event.pointerId);
		const spot = local(event), touch = event.pointerType === 'touch';
		const at = performance.now(), on = shareAt(spot);
		draggedBefore = dragged;
		dragged = false;
		press = {id: event.pointerId, x: spot.x, y: spot.y, at, on, touch, moved: false,
			mouse: event.pointerType === 'mouse',
			line: null, draws: host.drawing(),
			dull: noted.open || noted.silent || !on.inside
				|| (touch && !host.drawing() && (host.barHidden()
					|| !!view.closest('.room.immersive')))};
		// Capture at once, so that a line that leaves the tile never loses its press.
		if (press.draws && on.inside) view.setPointerCapture(event.pointerId);
	});

	view.addEventListener('pointermove', (event) => {
		if (!press || press.over || press.id !== event.pointerId) return;
		if (!(event.buttons & 1)) return up(event);
		const spot = local(event);
		if (!press.moved) {
			if (Math.hypot(spot.x - press.x, spot.y - press.y) < DRAG_PX) return;
			press.moved = true;
			dragged = true;
			waiting = null;
			if (press.draws && press.on.inside && !press.pinch && host.drawing() && may()) {
				press.line = host.marks().startLine(host.sharer(), press.on.u, press.on.v,
					{hold: press.touch ? TOUCH_HOLD_MS : 0});
			}
		}
		if (press.line) {
			const {u, v} = shareAt(spot);
			press.line.add(u, v);
		}
	});

	function up(event) {
		down.delete(event.pointerId);
		if (!press || press.id !== event.pointerId) return;
		// The click that follows still reads it, and no later move is part of it.
		press.over = true;
		endLine();
	}
	view.addEventListener('pointerup', up);
	for (const type of ['pointercancel', 'lostpointercapture']) {
		view.addEventListener(type, (event) => {
			up(event);
			if (type === 'pointercancel') press = null;
		});
	}

	view.addEventListener('click', (event) => {
		// A key's click is not a press on the picture.
		if (event.detail === 0 || !press) return;
		const was = press;
		if (was.moved) {
			event.stopPropagation();
			event.preventDefault();
			return;
		}
		if (waiting || (event.detail > 1 && !draggedBefore)) {
			waiting = null;
			return;
		}
		if (was.dull || !host.ready()) return;
		waiting = {due: performance.now() + CLICK_MS, downAt: was.at, u: was.on.u, v: was.on.v,
			sharer: host.sharer()};
	});
	view.addEventListener('dblclick', (event) => {
		waiting = null;
		// Two quick strokes are not a request for full screen.
		if (!dragged && !draggedBefore) return;
		event.stopPropagation();
		event.preventDefault();
	});

	const point = (u, v) => {
		if (may()) host.marks().point(host.sharer(), u, v);
	};

	view.addEventListener('keydown', (event) => {
		if (event.ctrlKey || event.altKey || event.metaKey) return;
		const {key} = event;
		if (key === 'd' || key === 'D') {
			if (!host.canDraw() && !host.drawing()) return;
			event.preventDefault();
			if (!event.repeat) host.setDraw(!host.drawing());
			return;
		}
		if (!host.drawing()) return;
		if (Object.hasOwn(ARROWS, key)) {
			event.preventDefault();
			const [dx, dy] = ARROWS[key];
			const next = stepCross(host.crosshair(), dx, dy, event.shiftKey, host.box(),
				host.frameSize());
			host.cross = {u: next.u, v: next.v};
			if (next.move.x || next.move.y) host.pan(next.move.x, next.move.y);
			if (keys) keys.add(next.u, next.v);
			host.used();
		} else if (key === 'Enter') {
			event.preventDefault();
			const cross = host.crosshair();
			if (!event.repeat) point(cross.u, cross.v);
			host.used();
		} else if (key === ' ') {
			event.preventDefault();
			if (event.repeat) return;
			const cross = host.crosshair();
			if (keys && keys.alive()) endKeys();
			else {
				keys = may() ? host.marks().startLine(host.sharer(), cross.u, cross.v) : null;
			}
			host.used();
		}
	});
	view.addEventListener('blur', endKeys);

	return {
		prepare,
		reset,
		// From each frame and each tick: a click that has waited long enough points.
		check() {
			if (!waiting || performance.now() < waiting.due) return;
			const {downAt, u, v, sharer} = waiting;
			waiting = null;
			const {focused} = prepare();
			const after = downAt - focused;
			if (after <= FOCUS_AFTER_MS && after >= -FOCUS_BEFORE_MS) return;
			if (sharer === host.sharer()) point(u, v);
		},
		// The crosshair starts in the middle of what is in view.
		middle: () => {
			const {u, v} = middle(host.box(), host.frameSize());
			return {u, v};
		},
	};
};
