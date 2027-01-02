// Full screen: the stage alone, edge to edge, so one shared screen looks like the monitor it
// came from. The toolbar and the people panel float over the pictures and stay out of sight
// until asked for: the pointer near the bottom edge calls the toolbar in, the pointer far
// enough right to be over most of where the people panel lies calls that panel in, and on a
// touch screen a tap calls both. Keyboard focus inside a panel shows it too, and so does the
// focus in a box being typed in (the chat's), however it got there. While the pointer rests,
// the tiles' overlays (in the room too: ui/rest.js) and the pointer itself go, and so does a
// panel the pointer is not on.
//
// The whole page goes full screen, not the stage, so toasts and dialogs still show. Where
// the browser has no full screen to give (an iPhone), the same layout fills the window.
// The look is app.css's `.room.immersive`; this file only decides what is showing.

import {OVERLAY, Rest} from './rest.js';
import {closeTip} from './tip.js';

const NAMES = ['tools', 'people'];
// How near the bottom edge, in CSS pixels, the pointer calls the toolbar in; how much of the
// people panel's own width, from its right side, calls that panel in (the pointer need not
// reach the screen's edge, and the left quarter of where the panel lies does not answer);
// and how far outside a panel that is out the pointer may stray before the panel goes.
export const TOOLS_EDGE = 96;
const PEOPLE_SHARE = 0.75, MARGIN = 24;
// The pointer stays near an edge this long before its panel comes, so passing by calls
// nothing, and a panel stays this long after the pointer leaves it. The pointer on an overlay
// (ui/rest.js's OVERLAY) is not asking for an edge's panel, which would slide in over the very
// thing reached for.
const DWELL_MS = 100, LINGER_MS = 350;
// What is typed in: focus here holds its panel out, even focus a click left. The chat's box is
// an editable element (plain-box.js).
const TYPED = 'textarea, input[type="text"], [role="textbox"][contenteditable]';
const typing = (node) => !!node && !!node.matches && node.matches(TYPED);

export class Immersive {
	// `panels` is {tools, people}, the two elements that float; `changed` runs when the mode
	// turns on or off, and `shown` when a panel comes into sight or goes.
	constructor(root, panels, changed, shown = () => {}) {
		this.root = root;
		this.panels = panels;
		this.changed = changed;
		this.shownChanged = shown;
		this.on = false;
		// Whether the browser's own full screen is behind the mode, so leaving one leaves both.
		this.native = false;
		this.keyboard = false;
		this.touch = false;
		// Whether a press that began on a picture is under way.
		this.pressing = false;
		// Where the pointer last was, off the page until it moves.
		this.at = [-1, -1];
		this.shown = {tools: false, people: false};
		this.held = {tools: false, people: false};
		this.timers = {tools: 0, people: 0};
		this.overlays = new Rest(root, {busy: () => this.on && (this.shown.tools || this.shown.people),
			rested: () => {
				if (this.on) this.rest();
			}});
		document.addEventListener('fullscreenchange', () => this.fullscreenChanged());
		document.addEventListener('keydown', (event) => {
			this.keyboard = true;
			// With a dialog open, Escape is the dialog's.
			if (this.on && !this.native && event.key === 'Escape'
				&& !document.querySelector('dialog[open]')) this.exit();
		});
		document.addEventListener('pointerdown', (event) => {
			this.keyboard = false;
			this.touch = event.pointerType === 'touch';
			this.pressing = !!event.target.closest?.('.tile-view');
			// A press puts the pointer in charge: focus the keyboard left in a panel holds it
			// out no longer. A box being typed in still does, until the focus leaves it.
			for (const name of NAMES) {
				const focus = document.activeElement;
				this.held[name] = typing(focus) && this.panels[name].contains(focus);
			}
			if (!this.on || this.touch) return;
			this.wake();
			this.point(event.clientX, event.clientY, event.target);
		}, true);
		for (const type of ['pointerup', 'pointercancel']) {
			document.addEventListener(type, () => {
				this.pressing = false;
			}, true);
		}
		document.addEventListener('pointermove', (event) => {
			if (!event.buttons) this.pressing = false;
		}, true);
		document.documentElement.addEventListener('pointerleave', () => {
			if (this.on && !this.touch) this.point(-1, -1, null);
		});
		root.addEventListener('pointermove', (event) => {
			if (!this.on || event.pointerType === 'touch') return;
			// A browser may repeat a still pointer's place when what lies under it changes.
			if (event.clientX === this.at[0] && event.clientY === this.at[1]) return;
			this.wake();
			this.point(event.clientX, event.clientY, event.target);
		});
		root.addEventListener('click', (event) => this.tapped(event));
		for (const name of NAMES) {
			const panel = panels[name];
			panel.addEventListener('focusin', (event) => this.focused(name, true, event.target));
			panel.addEventListener('focusout', (event) => {
				if (!panel.contains(event.relatedTarget)) this.focused(name, false);
			});
		}
	}

	toggle() {
		return this.on ? this.exit() : this.enter();
	}

	// Call it from a click: the browser's full screen needs the gesture.
	async enter() {
		if (this.on) return;
		this.set(true);
		const page = document.documentElement;
		if (typeof page.requestFullscreen !== 'function') return;
		try {
			await page.requestFullscreen({navigationUI: 'hide'});
		} catch (e) { /* refused: the same layout, inside the window */ }
		// Left again before the browser answered (the room closed): nothing to stay full for.
		if (!this.on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
	}

	exit() {
		if (!this.on) return;
		this.set(false);
		if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
	}

	set(on) {
		if (this.on === on) return;
		this.on = on;
		this.native = false;
		this.at = [-1, -1];
		this.root.classList.toggle('immersive', on);
		for (const name of NAMES) {
			clearTimeout(this.timers[name]);
			this.timers[name] = 0;
			this.show(name, on && this.held[name]);
			// The click that came in left its focus on a control that is now out of sight.
			this.release(name);
		}
		this.wake();
		this.changed();
	}

	// Esc, or the browser's own way out of full screen, ends the mode with it.
	fullscreenChanged() {
		const full = document.fullscreenElement === document.documentElement;
		if (full && this.on) this.native = true;
		else if (!full && this.native) this.set(false);
	}

	show(name, on) {
		if (this.shown[name] === on) return;
		this.shown[name] = on;
		// The people panel ends above the toolbar while both are out (app.css reads this).
		if (on && name === 'tools') {
			this.root.style.setProperty('--tools-height', `${this.panels.tools.offsetHeight}px`);
		}
		this.root.classList.toggle(`show-${name}`, on);
		this.release(name);
		this.shownChanged();
	}

	// A control that is out of sight should not still answer the keyboard, and a note pinned
	// open on something in a panel goes with the panel. Outside full screen the panels are
	// part of the page, and nothing is out of sight.
	release(name) {
		if (!this.on || this.shown[name]) return;
		const panel = this.panels[name], focus = document.activeElement;
		if (focus && panel.contains(focus)) focus.blur();
		const noted = panel.querySelector('[aria-expanded="true"]');
		if (noted) closeTip(noted);
	}

	// Brings a panel the pointer or the keyboard is on, and lets one that neither is on go,
	// each after its own short wait. A wait under way always heads for what is wanted now.
	want(name, over) {
		const goal = over || this.held[name];
		if (goal === this.shown[name]) {
			clearTimeout(this.timers[name]);
			this.timers[name] = 0;
		} else if (!this.timers[name]) {
			this.timers[name] = setTimeout(() => {
				this.timers[name] = 0;
				this.show(name, goal);
			}, goal ? DWELL_MS : LINGER_MS);
		}
	}

	// How far right the pointer comes before it calls the people panel: PEOPLE_SHARE of the
	// way across the panel's box from its right side, at any height. The box is the panel's
	// place when out; out of sight it is drawn a little aside (app.css), which its layout
	// does not count.
	reach() {
		const panel = this.panels.people, home = panel.offsetParent;
		if (!home) return Infinity;
		const right = home.getBoundingClientRect().left + home.clientLeft + panel.offsetLeft
			+ panel.offsetWidth;
		return right - panel.offsetWidth * PEOPLE_SHARE;
	}

	// Where the pointer is: near the bottom edge calls the toolbar, far enough right the
	// people panel, and a panel that is out stays while the pointer is anywhere along its
	// side of the screen.
	point(x, y, target) {
		this.at = [x, y];
		const reaching = !!target && !!target.closest && !!target.closest(OVERLAY);
		// A note with a button lives outside the panel whose badge opened it (a warning in a
		// people row: ui/people.js), and may reach past the panel's side: the pointer on it
		// keeps that panel out.
		const note = !!target && !!target.closest && target.closest('.tip.acts');
		// The pointer on a tile that is drawn on asks for no panel, and lets one go. A press
		// that began on a picture brings none, wherever it goes: it is a drag or a line.
		const drawing = !!target && !!target.closest && !!target.closest('.tile.drawing');
		const near = {tools: !reaching && y >= window.innerHeight - TOOLS_EDGE,
			people: !reaching && x >= this.reach()};
		for (const name of NAMES) {
			const panel = this.panels[name];
			let over = near[name] || (!!target && panel.contains(target))
				|| (!!note && !!panel.querySelector(`[aria-controls="${note.id}"]`));
			if (!over && this.shown[name]) {
				const box = panel.getBoundingClientRect();
				over = name === 'tools' ? y >= box.top - MARGIN : x >= box.left - MARGIN;
			}
			if (drawing || (this.pressing && !this.shown[name])) over = false;
			this.want(name, over);
		}
	}

	// A touch screen has no pointer to rest near an edge: a tap on the pictures calls both
	// panels in, and the next sends them away.
	tapped(event) {
		if (!this.on || !this.touch) return;
		const target = event.target;
		if (NAMES.some((name) => this.panels[name].contains(target))) return;
		if (target.closest && target.closest('button, input, select, textarea, a, .tile.drawing')) {
			return;
		}
		const show = !(this.shown.tools || this.shown.people);
		for (const name of NAMES) {
			clearTimeout(this.timers[name]);
			this.timers[name] = 0;
			this.show(name, show);
		}
		this.wake();
	}

	// Sends both panels away, as for a finger that turns Draw on: they would cover the spot.
	putAway() {
		if (!this.on) return;
		for (const name of NAMES) {
			clearTimeout(this.timers[name]);
			this.timers[name] = 0;
			this.held[name] = false;
			this.show(name, false);
		}
	}

	// Focus that the keyboard moved into a panel holds it out; a click's focus does not, or
	// every panel would stay for good once something in it was clicked. Focus in a box being
	// typed in holds it however it came, or the panel would go from under the words.
	focused(name, inside, target) {
		const was = this.held[name];
		this.held[name] = inside && (this.keyboard || typing(target));
		if (this.on && (was || this.held[name])) this.want(name, false);
	}

	// Holds a panel out for focus the page itself moves into it, however the last input came.
	hold(name) {
		if (!this.on) return;
		this.held[name] = true;
		clearTimeout(this.timers[name]);
		this.timers[name] = 0;
		this.show(name, true);
	}

	// Whether the pointer is on a panel, or in the gap between it and the screen's edge.
	beside(name) {
		const box = this.panels[name].getBoundingClientRect(), [x, y] = this.at;
		return x >= box.left - MARGIN && x <= box.right + MARGIN
			&& y >= box.top - MARGIN && y <= box.bottom + MARGIN;
	}

	// The pointer has come to rest: a panel it is not on goes, as the names do. The people
	// panel answers the whole height of the right side, and a pointer left lying there would
	// otherwise keep it over the pictures for good. The keyboard's panel stays, and a touch
	// screen's wait for the next tap.
	rest() {
		if (this.touch) return;
		for (const name of NAMES) {
			if (!this.shown[name] || this.held[name] || this.beside(name)) continue;
			clearTimeout(this.timers[name]);
			this.timers[name] = 0;
			this.show(name, false);
		}
	}

	wake() {
		this.overlays.wake();
	}
}
