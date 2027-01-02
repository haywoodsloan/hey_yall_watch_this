// The windows that screens are popped out into, one for each screen at most. The screen's own
// tile (ui/tiles.js) is moved into popout.html, a page with no script of its own, and moved
// back when the window goes, so nothing has two copies to keep current: this page drives it.
//
// The window draws the picture from its own animation frames, rests its overlays by its own
// pointer, holds its own wake lock, and says by its own visibility whether the screen is away
// (engine/watch.js's views). Everything else comes from this page's upkeep tick (`tick`),
// which goes on while the page is hidden: nothing here waits on a timer of a hidden page.

import {windowLock} from '../awake.js';
import {focusMode} from '../focus.js';
import {
	dropView, holdFocus, newView, pageFocused, releaseFocus, settleFocus, viewWatched,
} from '../engine/watch.js';
import {Rest} from './rest.js';
import {closeTipsIn, listenTips} from './tip.js';

// How long a window may take to load popout.html before it is given up.
const OPEN_MS = 10000;
// The narrowest a window opens, where the monitor allows, and the most of the monitor's width.
const NARROWEST = 480, MOST = .6, TALLEST = .9;

// The window's size for a picture of `width` by `height` on a monitor: the picture's shape.
export const windowSize = (width, height, screen) => {
	const aspect = width > 16 ? width / height : 16 / 9;
	let wide = Math.max(Math.min(width, screen.availWidth * MOST), NARROWEST);
	wide = Math.min(wide, screen.availWidth);
	const tall = Math.min(wide / aspect, screen.availHeight * TALLEST);
	return {width: Math.round(Math.min(wide, tall * aspect)), height: Math.round(tall)};
};

// Sets Focus's Motion on a window's document, as focus.js does on the page's own.
const keepStill = (doc) => doc.documentElement.toggleAttribute('data-still', focusMode.value.motion);

// Whether the window holds popout.html yet: 'ready', 'wait', or 'failed'. A window whose page
// could not be loaded shows the browser's own error page, which this page may not read.
const loaded = (win) => {
	if (win.closed) return 'failed';
	try {
		const doc = win.document;
		if (!win.location.pathname.endsWith('/popout.html') || doc.readyState !== 'complete') {
			return 'wait';
		}
		return doc.body.classList.contains('popout') ? 'ready' : 'failed';
	} catch (e) {
		return 'failed';
	}
};

export class Popouts {
	// `changed()` draws the stage again after a screen moved, and `opened(key)` says that a
	// screen is now in its window (`held` when the keyboard's focus went with it).
	constructor({changed, opened}) {
		this.changed = changed;
		this.opened = opened;
		this.pops = new Map();
		// Windows told to close and not yet gone, each holding a blur back until it is.
		this.closing = [];
		window.addEventListener('hywt-theme', () => {
			for (const {win, ready} of this.pops.values()) {
				if (ready && !win.closed && win.hywtTheme) win.hywtTheme.set(window.hywtTheme.get());
			}
		});
		window.addEventListener('pagehide', () => this.closeAll());
		// A window is a document of its own, so Focus's Motion is set on each.
		focusMode.onChange(() => {
			for (const {win, doc, ready} of this.pops.values()) {
				if (ready && !win.closed) keepStill(doc);
			}
		});
	}

	// Whether `key`'s screen is in its window, or on its way there.
	has(key) {
		return this.pops.has(key);
	}

	// Whether `key`'s screen is in its window.
	shows(key) {
		const pop = this.pops.get(key);
		return !!pop && pop.ready;
	}

	get any() {
		return this.pops.size > 0;
	}

	// Opens a window for `tile`'s screen, from inside a click; false when the browser blocked it.
	open(key, tile, title) {
		if (this.pops.has(key)) return true;
		const canvas = tile.watcher.canvas;
		const size = windowSize(canvas.width, canvas.height, window.screen);
		// The window takes focus as it opens, before its own page can say it has it.
		holdFocus();
		const win = window.open('popout.html', '', `popup,width=${size.width},height=${size.height}`);
		if (!win) {
			releaseFocus();
			return false;
		}
		this.pops.set(key, {key, win, tile, title, ready: false, since: performance.now(),
			view: null, rest: null, lock: null, frame: 0, shape: ''});
		win.addEventListener('load', () => this.check(this.pops.get(key)));
		return true;
	}

	// A new tile for a screen that already has a window (a new watcher): it goes there.
	adopt(key, tile) {
		const pop = this.pops.get(key);
		if (!pop) return;
		pop.tile = tile;
		pop.shape = '';
		if (pop.ready) this.place(pop);
	}

	rename(key, title) {
		const pop = this.pops.get(key);
		if (!pop || pop.title === title) return;
		pop.title = title;
		// The document kept, not the window's: that one throws once it has gone to another site.
		if (pop.ready) pop.doc.title = title;
	}

	// Gives up on a window that has not loaded, or takes the screen of one that has.
	check(pop, now = performance.now()) {
		if (!pop || pop.ready || this.pops.get(pop.key) !== pop) return;
		const state = loaded(pop.win);
		if (state === 'ready') this.ready(pop, now);
		else if (state === 'failed' || now - pop.since >= OPEN_MS) this.close(pop.key);
	}

	ready(pop, now) {
		const {win} = pop, doc = win.document;
		pop.ready = true;
		pop.doc = doc;
		doc.documentElement.lang = document.documentElement.lang;
		doc.title = pop.title;
		// An icon's <use> finds symbols in its own document only.
		doc.body.prepend(doc.importNode(document.querySelector('svg.sprite'), true));
		// A browser that refuses storage could not tell the window which theme was chosen.
		if (win.hywtTheme) win.hywtTheme.set(window.hywtTheme.get());
		keepStill(doc);
		pop.view = newView(!doc.hidden, now, () => !win.closed && doc.hasFocus());
		pop.rest = new Rest(doc.body, {win});
		pop.lock = windowLock(win);
		listenTips(doc);
		win.addEventListener('focus', () => pageFocused(true));
		win.addEventListener('blur', () => pageFocused(false));
		doc.addEventListener('visibilitychange', () => {
			if (this.pops.get(pop.key) === pop) viewWatched(pop.view, !doc.hidden);
		});
		// Closed, reloaded, or gone elsewhere: the screen comes back.
		win.addEventListener('pagehide', () => {
			if (this.pops.get(pop.key) === pop) this.close(pop.key);
		});
		const held = pop.tile.root.contains(document.activeElement);
		this.place(pop);
		releaseFocus();
		const draw = () => {
			if (this.pops.get(pop.key) !== pop) return;
			pop.tile.watcher.show();
			pop.tile.markFrame();
			win.requestAnimationFrame(draw);
		};
		win.requestAnimationFrame(draw);
		this.changed();
		this.opened(pop.key, held);
	}

	place(pop) {
		const {tile} = pop;
		pop.win.document.body.append(tile.root);
		tile.moved(true);
		tile.rest = pop.rest;
		tile.watcher.view = pop.view;
	}

	// Closes `key`'s window and hands the screen back: the stage puts the tile in place.
	close(key, {quiet = false} = {}) {
		const pop = this.pops.get(key);
		if (!pop) return;
		this.pops.delete(key);
		const {win, tile} = pop;
		if (!pop.ready) releaseFocus();
		else {
			closeTipsIn(pop.doc);
			pop.rest.stop();
			pop.lock.release();
			dropView(pop.view);
			tile.watcher.view = null;
			tile.moved(false);
			// Out of the window now: it may be gone before the stage is drawn.
			tile.root.remove();
			document.adoptNode(tile.root);
		}
		holdFocus();
		this.closing.push(win);
		win.close();
		if (!quiet) this.changed();
	}

	closeAll() {
		for (const key of [...this.pops.keys()]) this.close(key, {quiet: true});
	}

	// Once a tick, hidden or not.
	tick(now) {
		for (const pop of [...this.pops.values()]) {
			if (!pop.ready) this.check(pop, now);
			else if (pop.win.closed) this.close(pop.key);
			else {
				pop.lock.tick(now);
				this.measure(pop);
				pop.tile.markFrame();
			}
		}
		this.closing = this.closing.filter((win) => {
			if (!win.closed) {
				win.close();
				return true;
			}
			releaseFocus();
			return false;
		});
		settleFocus(now);
	}

	// A popped-out tile is in no layout of this page's: a new picture shape, window size, or
	// pixel ratio draws its zoom again and weighs which picture it asks for.
	measure(pop) {
		const {win, tile} = pop, canvas = tile.watcher.canvas;
		const shape = `${canvas.width}x${canvas.height}|${win.innerWidth}x${win.innerHeight}|`
			+ `${win.devicePixelRatio}`;
		if (shape === pop.shape) return;
		pop.shape = shape;
		tile.drawZoom();
		tile.sized(0, 0);
		tile.keepFocus();
	}
}
