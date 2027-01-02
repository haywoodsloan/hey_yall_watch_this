// Overlays at rest: one timer for a window, the room's (ui/immersive.js) or a pop-out's
// (ui/popouts.js). After IDLE_MS without the pointer moving, the window's root gets the class
// `idle`, and app.css fades what its tiles draw over their pictures, and the stage's chips.
//
// A tile keeps its overlays while the keyboard's focus is in it (CSS), and with the class
// `kept` (a tap, or a zoom or pan key) or `dragging` (a drag under way). While the pointer is on
// an overlay, a drag is under way, or a note is open, the window does not come to rest.
//
// A touch screen has no pointer to move: a tap shows the overlays for IDLE_MS. A tap on a
// control that is not showing only shows it.

import {clearTimer} from './dom.js';

export const IDLE_MS = 2500;
// What a tile draws over its picture, and the stage's chips. A click on one of these does not
// count as a tap on the picture.
export const OVERLAY = '.chip, .tile-frame > :not(canvas, video, .tile-view, .tile-marks), .tip.acts';
// The controls among them that a tap must not reach while they are out of sight.
const CONTROLS = '.tile-bar button, .tile-bar input, .tile-badges > *, .tile-corner > *, .chip';
// How far a finger moves before it is a drag or a pinch rather than a tap.
const TAP_PX = 10;

export class Rest {
	// `root` takes the class `idle` in the window `win`. `busy()` says whether anything else
	// keeps it awake, and `rested()` runs when the pointer has come to rest.
	constructor(root, {win = window, busy = () => false, rested = () => {}} = {}) {
		this.root = root;
		this.win = win;
		this.busy = busy;
		this.rested = rested;
		this.timer = 0;
		// Where the pointer was last, the touch under way, and each held tile's timer.
		this.at = [-1, -1];
		this.tap = null;
		this.holds = new Map();
		this.dragged = null;
		root.addEventListener('pointermove', (event) => this.moved(event));
		root.addEventListener('pointerdown', (event) => this.pressed(event), true);
		root.addEventListener('click', (event) => this.clicked(event), true);
		for (const type of ['pointerup', 'pointercancel']) {
			win.addEventListener(type, (event) => this.released(event), true);
		}
		this.wake();
	}

	wake() {
		this.root.classList.remove('idle');
		this.win.clearTimeout(this.timer);
		this.timer = this.win.setTimeout(() => {
			this.rested();
			if (this.busy() || this.pointing()) this.wake();
			else this.root.classList.add('idle');
		}, IDLE_MS);
	}

	stop() {
		clearTimer(this.win, this.timer);
		for (const timer of this.holds.values()) clearTimer(this.win, timer);
		this.holds.clear();
		this.root.classList.remove('idle');
	}

	// The pointer is on an overlay (only a pointer that rests somewhere: a finger's `:hover`
	// stays where it last tapped), a drag is under way, or a note is open.
	pointing() {
		const on = this.win.matchMedia('(hover: hover)').matches ? ':hover, ' : '';
		return !!this.root.querySelector(`:is(${OVERLAY}):is(${on}[aria-expanded="true"]), `
			+ `:is(${OVERLAY}) [aria-expanded="true"], .tile.dragging`);
	}

	// Shows a tile's overlays for IDLE_MS, for a tap or a zoom or pan key.
	hold(tile) {
		tile.classList.add('kept');
		this.win.clearTimeout(this.holds.get(tile));
		this.holds.set(tile, this.win.setTimeout(() => {
			this.holds.delete(tile);
			tile.classList.remove('kept');
		}, IDLE_MS));
	}

	// A tile that leaves this window takes no hold of its with it.
	drop(tile) {
		clearTimer(this.win, this.holds.get(tile));
		this.holds.delete(tile);
	}

	moved(event) {
		if (event.pointerType === 'touch') {
			const {tap} = this;
			if (tap && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > TAP_PX) {
				tap.moved = true;
			}
			return;
		}
		// A browser may repeat a still pointer's place when what lies under it changes.
		if (event.clientX === this.at[0] && event.clientY === this.at[1]) return;
		this.at = [event.clientX, event.clientY];
		this.wake();
	}

	pressed(event) {
		if (event.pointerType !== 'touch') {
			this.tap = null;
			this.wake();
			// A drag that starts on an overlay (a volume slider's) keeps its tile's overlays.
			const overlay = event.target.closest && event.target.closest(OVERLAY);
			const tile = overlay && overlay.closest('.tile');
			if (tile) this.drag(tile);
			return;
		}
		// A second finger makes it a pinch, not a tap.
		if (this.tap && !event.isPrimary) {
			this.tap.moved = true;
			return;
		}
		// What is out of sight is looked up now, before anything here changes: the browser's
		// mouse events follow a tap, and must still find those controls out of reach. So
		// nothing is shown until the click.
		const {clientX: x, clientY: y} = event;
		const hidden = this.hiddenAt(x, y);
		const tile = (hidden || event.target).closest('.tile');
		this.tap = {x, y, hidden: !!hidden, tile, moved: false};
		// A finger that drags a control that shows (the volume slider) keeps its tile's
		// overlays, as a mouse does.
		if (tile && !hidden && event.target.closest(OVERLAY)) this.drag(tile);
	}

	drag(tile) {
		this.dragged = tile;
		tile.classList.add('dragging');
	}

	released(event) {
		const tile = this.dragged;
		this.dragged = null;
		if (!tile) return;
		tile.classList.remove('dragging');
		// A finger has no pointer left behind to keep them.
		if (event.pointerType === 'touch') this.hold(tile);
	}

	// The control under a point that is not showing, or null.
	hiddenAt(x, y) {
		for (const control of this.root.querySelectorAll(CONTROLS)) {
			const box = control.getBoundingClientRect();
			if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
			// The overlay it belongs to is what fades: a bar, the badges, or itself.
			const faded = control.closest('.tile-bar, .tile-badges, .tile-corner') || control;
			// A button for marks in a tile's corner fades by itself.
			if ([faded, control].some((node) => this.win.getComputedStyle(node).opacity === '0')) {
				return control;
			}
		}
		return null;
	}

	clicked(event) {
		const {tap} = this;
		this.tap = null;
		// A key's or a screen reader's click always acts.
		if (!tap || event.detail === 0 || tap.moved) return;
		this.wake();
		if (tap.tile) this.hold(tap.tile);
		if (!tap.hidden) return;
		event.stopPropagation();
		event.preventDefault();
	}
}
