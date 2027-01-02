// The tiles on the stage: one for each screen someone else shares, and one for this person's
// own screen while they choose to see it. Each draws the marks on its screen and has the buttons
// for them.

import {SMALL_TILE_HEIGHT, SMALL_TILE_WIDTH} from '../engine/ladder.js';
import {focusMode, still} from '../focus.js';
import {$, clearTimer, el, icon, iconButton, relabel, set} from './dom.js';
import {DEFAULT_ASPECT, contain} from './grid.js';
import {loweredBadge} from './lowered-badge.js';
import {markButtons} from './marks-controls.js';
import {marksInput} from './marks-input.js';
import {MarksLayer} from './marks-layer.js';
import {shownMarks} from './marks-place.js';
import {plainBadge} from './plain-badge.js';
import {relayBadge} from './relay.js';
import {statusBadge} from './status-badge.js';
import {closeTip} from './tip.js';
import {volumeControl} from './volume.js';
import {fresh, pan, placed, transform, zoomInput} from './zoom.js';

// How long the zoom rests before a screen reader is told its level.
const SAY_MS = 500;
// How long a tile says why a mark was not made.
const NOTICE_MS = 3000;
// A tile this short is small (and in the room, only one this narrow too): no room for Draw.
const SMALL_HEIGHT = 200, SMALL_WIDTH = 320;
const NOTICES = {down: 'Reconnecting. Marks aren\'t sent.', fast: 'Too many marks. Wait a moment.'};

// One tile fills the screen, or with anything already full screen (this tile, or the whole
// stage: ui/immersive.js) leaves it. A tile may be in a window of its own (ui/popouts.js), so
// the document is the tile's.
const toggleFullscreen = (node) => {
	const doc = node.ownerDocument;
	if (doc.fullscreenElement) doc.exitFullscreen().catch(() => {});
	else if (node.requestFullscreen) node.requestFullscreen().catch(() => {});
};

// A tile is a cell of the grid; its frame is the picture's own shape, centred in the cell.
class Tile {
	constructor(className) {
		this.label = el('span', {className: 'tile-label'});
		this.status = statusBadge('tile-status');
		this.relay = relayBadge('tile-relay');
		// The corner's badges, side by side: what a subclass adds goes before Relayed.
		this.badges = el('div', {className: 'tile-badges'}, this.relay.node);
		// What lies over the picture keeps Dark's colors in every theme (css/app.css).
		this.wait = el('div', {className: 'tile-wait'});
		this.bar = el('div', {className: 'tile-bar'});
		this.expand = iconButton('expand', 'Only this screen, full screen',
			() => toggleFullscreen(this.root));
		const name = el('div', {className: 'tile-name'}, this.label, this.status.node);
		for (const node of [name, this.wait, this.bar]) node.dataset.theme = 'dark';
		this.frame = el('div', {className: 'tile-frame'}, this.wait,
			name, this.badges, this.bar);
		this.root = el('div', {className}, this.frame);
		this.root.addEventListener('dblclick', () => toggleFullscreen(this.root));
		// What in the tile has the keyboard's focus. A browser takes the focus off a control
		// that stops showing, so it is remembered: one left while it showed was left on purpose.
		this.had = null;
		this.root.addEventListener('focusin', (event) => {
			this.had = event.target;
		});
		this.root.addEventListener('focusout', (event) => {
			if (event.target.getClientRects().length) this.had = null;
		});
		// Out of its own full screen a tile may be too short for what had the focus.
		this.root.addEventListener('fullscreenchange', () => this.keepFocus());
		// Two quick clicks on a control are two clicks, not a request for full screen.
		this.bar.addEventListener('dblclick', (event) => event.stopPropagation());
	}

	// The marks of `room` on the screen of `sharer()`: the layer over the picture, its input, and
	// the buttons. `screen` outlasts the tile: `draw` is the member this person was when they
	// turned Draw on, and `cross` the keyboard's crosshair.
	markable(room, screen, own) {
		this.room = room;
		this.screen = screen;
		this.own = own;
		this.layer = new MarksLayer();
		this.noticeNode = el('div', {className: 'tile-wait tile-notice'});
		this.noticeNode.dataset.theme = 'dark';
		this.noticeUntil = 0;
		this.live = el('div', {className: 'visually-hidden tile-live'});
		this.live.setAttribute('aria-live', 'polite');
		this.frame.insertBefore(this.layer.node, this.wait);
		this.frame.append(this.noticeNode, this.live);
		const act = {
			draw: () => this.setDraw(!this.drawing()),
			keep: () => this.does((marks) => {
				marks.keep = !marks.keep;
			}),
			clearMine: () => this.does((marks) => marks.clearMine(this.sharer())),
			clearAll: () => this.does((marks) => marks.clearAll()),
			marks: () => this.does((marks) => marks.setOn(!marks.on)),
		};
		this.inBar = markButtons(act);
		this.inCorner = markButtons(act);
		this.bar.prepend(...this.inBar.nodes);
		// Where tile bars are hidden, in full screen. Draw is last, at the far right, so it
		// never moves.
		const [draw, ...others] = this.inCorner.nodes;
		this.corner = el('div', {className: 'tile-corner'}, ...others, this.cornerReset, draw);
		this.corner.dataset.theme = 'dark';
		this.frame.append(this.corner);
		this.input = marksInput(this.view, this);
		this.input.prepare();
	}

	does(act) {
		if (this.room.marks) act(this.room.marks);
		this.markFrame();
	}

	marks() {
		return this.room.marks;
	}

	sharer() {
		return this.own ? this.room.me : this.watcher.sharer;
	}

	drawing() {
		return this.screen.draw !== 0 && this.screen.draw === this.room.me;
	}

	canDraw() {
		return !this.small && this.ready() && this.marks().takes(this.sharer());
	}

	setDraw(on) {
		if (on && !this.canDraw()) return;
		this.screen.draw = on ? this.room.me : 0;
		this.screen.cross = null;
		if (!on) this.input.reset();
		this.markFrame();
		this.drawChanged(on);
	}

	drawChanged() { /* the stage says what Draw changes around the tile */ }

	get cross() {
		return this.screen.cross;
	}

	set cross(cross) {
		this.screen.cross = cross;
	}

	crosshair() {
		if (!this.screen.cross) this.screen.cross = this.input.middle();
		return this.screen.cross;
	}

	box() {
		return placed(this.screen.zoom || fresh(), this.frameSize(), this.aspect);
	}

	frameSize() {
		return {width: this.view.clientWidth, height: this.view.clientHeight};
	}

	barHidden() {
		const win = this.root.ownerDocument.defaultView;
		return win.getComputedStyle(this.bar).opacity === '0';
	}

	notice(why) {
		const words = NOTICES[why];
		if (!words) return;
		this.noticeUntil = performance.now() + NOTICE_MS;
		if (this.noticeNode.textContent === words) return;
		this.noticeNode.textContent = words;
		this.live.textContent = words;
	}

	// Focus on a button that goes: the first of Draw, Marks, the picture, and full screen that
	// shows, else the toolbar's Full screen.
	refocus() {
		const next = [this.inBar.draw, this.inCorner.draw, this.inBar.marks, this.inCorner.marks,
			this.view, this.expand].find((node) => !node.hidden && node.hasAttribute
			&& (node !== this.view || node.hasAttribute('tabindex')) && node.getClientRects().length);
		if (next) next.focus();
		else if (this.root.ownerDocument === document) $('tool-full').focus();
	}

	// Once a frame and once a tick: the buttons as the screen stands, a click that waited, and the
	// marks.
	markFrame() {
		const marks = this.room.marks;
		if (!marks || !this.root.isConnected) return;
		const doc = this.root.ownerDocument, sharer = this.sharer();
		const {clientWidth: width, clientHeight: height} = this.frame;
		const full = !!this.root.closest('.room.immersive');
		this.small = height > 0 && height <= SMALL_HEIGHT && (full || width < SMALL_WIDTH);
		const takes = this.ready() && marks.takes(sharer);
		const off = !this.own && this.ready() && marks.turnedOff(sharer)
			? `${this.name} turned marks off.` : '';
		if (this.drawing() && (!takes || this.small)) {
			this.screen.draw = 0;
			this.screen.cross = null;
			this.input.reset();
			if (off) this.live.textContent = off;
		}
		const drawing = this.drawing();
		this.root.classList.toggle('drawing', drawing);
		this.root.classList.toggle('small', this.small);
		this.layer.node.classList.toggle('thin', height <= SMALL_HEIGHT);
		const state = {
			draw: this.small ? 'gone' : takes ? (drawing ? 'on' : 'off') : off || 'gone',
			label: this.own ? 'Draw on your screen' : `Draw on ${this.name}'s screen`,
			keep: marks.keep,
			clearAll: this.own && takes && !this.small,
			marks: this.own && marks.offered ? (marks.on ? 'on' : 'off') : '',
		};
		const held = doc.activeElement;
		this.nameView(takes, drawing);
		for (const each of [this.inBar, this.inCorner]) each.update(state, () => this.refocus());
		if (held === this.view && !this.view.hasAttribute('tabindex') && this.own) this.refocus();
		if (this.noticeUntil && performance.now() >= this.noticeUntil) {
			this.noticeUntil = 0;
			this.noticeNode.textContent = '';
		}
		this.input.check();
		const cross = drawing && doc.activeElement === this.view
			&& this.view.matches(':focus-visible') ? this.crosshair() : null;
		const seen = this.ready() ? marks.view(sharer) : null;
		this.layer.draw({marks: shownMarks(seen, this.room.me, focusMode.value), box: this.box(),
			frame: this.frameSize(), cross,
			words: (from) => (from === this.room.me ? 'You' : this.room.nameOf(from)),
			still: still(doc.defaultView)});
	}

	// The sharer's status beside their name (status.js); nothing while it is Here.
	showStatus(code, who) {
		this.status.show(code, who);
	}

	// The size the picture is drawn at, in CSS pixels, inside a `width` by `height` cell.
	drawn(width, height) {
		const doc = this.root.ownerDocument;
		if (doc.fullscreenElement === this.root) {
			return contain(this.aspect, doc.defaultView.innerWidth, doc.defaultView.innerHeight);
		}
		return contain(this.aspect, width, height);
	}

	place(width, height) {
		const drawn = contain(this.aspect, width, height);
		this.root.style.width = `${width}px`;
		this.root.style.height = `${height}px`;
		this.frame.style.width = `${Math.floor(drawn.width)}px`;
		this.frame.style.height = `${Math.floor(drawn.height)}px`;
	}

	// Focus on a control that no longer shows goes to the picture, where the tile has a focus
	// stop for it.
	keepFocus() {
		const doc = this.root.ownerDocument;
		const held = doc.activeElement === doc.body && this.had ? this.had : doc.activeElement;
		if (!this.view || !this.root.contains(held) || held.getClientRects().length) return;
		if (this.view.hasAttribute('tabindex')) this.view.focus();
		else this.refocus();
	}

	remove() {
		const doc = this.root.ownerDocument;
		this.input?.reset();
		if (doc.fullscreenElement === this.root) doc.exitFullscreen().catch(() => {});
		this.root.remove();
	}
}

// A screen another member shares.
export class ScreenTile extends Tile {
	// `screen` is what outlasts the tile: {zoom (ui/zoom.js), draw, cross}.
	constructor(watcher, name, changed, screen, room) {
		super('tile');
		this.watcher = watcher;
		this.name = name;
		this.screen = screen;
		this.changed = changed;
		this.seen = false;
		// Who sends this screen, where it came through TURN before (engine/friend.js): words, where
		// Relayed was, that are no control.
		this.via = el('span', {className: 'tile-badge tile-via', hidden: true});
		this.via.dataset.theme = 'dark';
		this.badges.append(this.via);
		// The cell the tile was last sized for, and the timer of the words said of the zoom.
		this.cell = {width: 0, height: 0};
		this.saying = 0;
		this.said = screen.zoom.level;
		this.volume = volumeControl(watcher, `${name}'s screen`, changed);
		this.hide = iconButton('eye-off', `Hide ${name}'s screen`, () => {
			watcher.videoOff = true;
			changed();
		});
		// Out into a window of its own, and back (ui/popouts.js): the stage says what each does.
		this.out = false;
		this.popOut = () => {};
		this.bringBack = () => {};
		this.pop = iconButton('pop-out', `Pop out ${name}'s screen`, () => this.popOut());
		this.pop.classList.add('tile-pop');
		this.back = iconButton('return', `Bring back ${name}'s screen`, () => this.bringBack());
		this.back.classList.add('tile-back');
		this.back.hidden = true;
		// The picture's focus stop, which takes the wheel, the pointer, and the keys of its zoom.
		this.view = el('div', {className: 'tile-view', tabIndex: 0}, watcher.canvas);
		this.view.setAttribute('role', 'application');
		this.frame.prepend(this.view);
		zoomInput(this.view, {
			state: () => this.screen.zoom,
			set: (zoom) => this.setZoom(zoom),
			frame: () => this.frameSize(),
			aspect: () => this.aspect,
			ready: () => this.seen,
			used: () => this.used(),
			dragging: (on) => this.root.classList.toggle('dragging', on),
			draws: () => this.drawing(),
		});
		// The corner badge, while this page gets the screen in less than it could; its note can
		// try the screen at its best again at once.
		this.lowered = loweredBadge('tile-lowered', () => {
			watcher.restore();
			changed();
		});
		this.badges.prepend(this.lowered.node);
		this.level = el('span', {className: 'tile-badge tile-zoom', hidden: true});
		this.badges.append(this.level);
		const reset = (className) => el('button', {type: 'button', className: `button ${className}`,
			text: 'Reset zoom', hidden: true, on: {
				click: (event) => {
					event.stopPropagation();
					this.setZoom(fresh());
				},
				dblclick: (event) => event.stopPropagation(),
			}});
		this.reset = reset('tile-reset');
		// A short tile's bar says only "Reset" (app.css); the button keeps its whole name.
		this.reset.setAttribute('aria-label', 'Reset zoom');
		this.reset.replaceChildren('Reset', el('span', {className: 'reset-more', text: ' zoom'}));
		// Where tile bars are hidden, in full screen, Reset zoom shows alone.
		this.cornerReset = reset('tile-corner-reset');
		this.level.dataset.theme = 'dark';
		this.bar.append(this.volume.node, this.reset, el('span', {className: 'spacer'}), this.hide,
			this.pop, this.back, this.expand);
		this.markable(room, screen, false);
		// A frame that changes size (full screen, a new layout) draws the zoom for it again.
		this.sizes = new ResizeObserver(() => this.drawZoom());
		this.sizes.observe(this.view);
		this.update(name);
		this.drawZoom();
	}

	// The tile has gone into its window (`out`), or come back from it. In the window there is
	// nothing to hide or pop out, and the whole window is its cell.
	moved(out) {
		closeTip();
		// Timers are a window's own: those of the one the tile leaves go with it.
		this.hush();
		this.rest?.drop(this.root);
		this.rest = null;
		this.had = null;
		this.input.reset();
		this.input.prepare();
		this.out = out;
		this.root.classList.remove('kept', 'dragging');
		for (const name of ['--lift', '--drop', '--corner-lift']) this.frame.style.removeProperty(name);
		set(this.hide, 'hidden', out);
		set(this.pop, 'hidden', out);
		set(this.back, 'hidden', !out);
		relabel(this.expand, 'expand', out ? 'Full screen' : 'Only this screen, full screen');
	}

	// A zoom or pan key was used: the overlays show for a moment (ui/rest.js).
	used() {
		if (this.rest) this.rest.hold(this.root);
	}

	ready() {
		return this.seen;
	}

	pan(dx, dy) {
		this.setZoom(pan(this.screen.zoom, dx, dy, this.frameSize(), this.aspect));
	}

	nameView(takes, drawing) {
		const words = drawing ? `${this.name}'s screen, drawing. Arrows move, Enter points, Space `
			+ 'starts and ends a line' : `${this.name}'s screen, zoom with plus and minus`
			+ (takes && !this.small ? ', D to draw' : '');
		if (this.view.getAttribute('aria-label') !== words) {
			this.view.setAttribute('aria-label', words);
		}
	}

	setZoom(zoom) {
		const was = this.screen.zoom;
		if (zoom.level === was.level && zoom.u === was.u && zoom.v === was.v) return;
		this.screen.zoom = zoom;
		this.drawZoom();
		// A small tile zoomed past the small picture asks for the large one, and back.
		if (zoom.level !== was.level) this.sized(this.cell.width, this.cell.height);
		this.say();
		this.changed();
	}

	// Draws the kept zoom on the picture, and shows its level and Reset zoom while zoomed.
	drawZoom() {
		const {zoom} = this.screen, canvas = this.watcher.canvas, frame = this.frameSize();
		const zoomed = zoom.level > 1;
		if (frame.width && frame.height) {
			set(canvas.style, 'transform', transform(zoom, frame, this.aspect));
			set(canvas.style, 'transformOrigin', zoomed ? '0 0' : '');
		}
		set(this.level, 'textContent', `${Math.round(zoom.level * 100)}%`);
		const held = this.root.ownerDocument.activeElement;
		for (const node of [this.level, this.reset, this.cornerReset]) set(node, 'hidden', !zoomed);
		if (!zoomed && (held === this.reset || held === this.cornerReset)) this.view.focus();
		this.frame.classList.toggle('zoomed', zoomed);
	}

	// Tells a screen reader the level once it stops changing, by the timer of the window that
	// shows the tile.
	say() {
		const {level} = this.screen.zoom, win = this.root.ownerDocument.defaultView;
		this.hush();
		this.sayer = win;
		this.saying = win.setTimeout(() => {
			if (level === this.said) return;
			this.said = level;
			this.live.textContent = `${Math.round(level * 100)}%`;
		}, SAY_MS);
	}

	hush() {
		clearTimer(this.sayer, this.saying);
		this.sayer = null;
	}

	place(width, height) {
		super.place(width, height);
		this.drawZoom();
	}

	remove() {
		this.hush();
		this.sizes.disconnect();
		super.remove();
	}

	get aspect() {
		const canvas = this.watcher.canvas;
		return canvas.height > 0 ? canvas.width / canvas.height : DEFAULT_ASPECT;
	}

	// Whether the tile is large enough to ask the sharer for the full-quality picture: one drawn
	// larger than the largest tile left to the small picture.
	sized(width, height) {
		this.cell = {width, height};
		const win = this.root.ownerDocument.defaultView;
		const drawn = this.out ? this.drawn(win.innerWidth, win.innerHeight)
			: this.drawn(width, height);
		const ratio = (win.devicePixelRatio || 1)
			* this.screen.zoom.level;
		this.watcher.full = drawn.width * ratio > SMALL_TILE_WIDTH + 1
			|| drawn.height * ratio > SMALL_TILE_HEIGHT + 1;
	}

	update(name, via = '') {
		const watcher = this.watcher;
		this.name = name;
		set(this.label, 'textContent', name);
		relabel(this.hide, 'eye-off', `Hide ${name}'s screen`);
		relabel(this.pop, 'pop-out', `Pop out ${name}'s screen`);
		relabel(this.back, 'return', `Bring back ${name}'s screen`);
		if (!this.view.hasAttribute('aria-label')) this.nameView(false, false);
		// The badge in the tile's corner, while the screen reaches this person through the relay.
		const relayed = watcher.relayed;
		this.relay.show(name, relayed ? ['screen'] : []);
		this.frame.classList.toggle('relayed', relayed);
		const lowered = watcher.lowered;
		this.lowered.show(name, lowered);
		this.frame.classList.toggle('lowered', !!lowered);
		const friend = relayed ? '' : via;
		set(this.via, 'textContent', friend && `Via ${friend}`);
		set(this.via, 'hidden', !friend);
		this.frame.classList.toggle('via', !!friend);
		// A stream that drops keeps its last picture up while it comes back.
		if (watcher.live) this.seen = true;
		set(this.wait, 'textContent', watcher.live ? '' : this.seen ? 'Reconnecting…' : 'Connecting…');
		set(this.wait, 'hidden', watcher.live);
		set(watcher.canvas, 'hidden', !this.seen);
		this.volume.update(`${name}'s screen`);
	}
}

// This person's own screen: the capture's muted preview.
export class SelfTile extends Tile {
	constructor(capture, hide, screen, room) {
		super('tile mine');
		this.capture = capture;
		// Takes presses for marks, and is a focus stop only while Draw is on.
		this.view = el('div', {className: 'tile-view'}, capture.el);
		this.frame.prepend(this.view);
		set(this.label, 'textContent', 'Your screen');
		this.watching = el('span', {className: 'tile-badge tile-watching'});
		// The corner badge, while this screen goes out as H.264 because someone watching needs it.
		this.plain = plainBadge('tile-plain');
		this.badges.prepend(this.plain.node);
		this.bar.append(icon('screen'), this.watching, el('span', {className: 'spacer'}),
			iconButton('eye-off', 'Stop showing my own screen here', hide), this.expand);
		this.markable(room, screen, true);
	}

	ready() {
		return this.capture.el.videoWidth > 0;
	}

	pan() { /* the preview is never zoomed */ }

	used() {
		if (this.rest) this.rest.hold(this.root);
	}

	nameView(takes, drawing) {
		const view = this.view;
		if (drawing) {
			view.tabIndex = 0;
			view.setAttribute('role', 'application');
			view.setAttribute('aria-label', 'Your screen, drawing. Arrows move, Enter points, Space '
				+ 'starts and ends a line');
		} else {
			for (const name of ['tabindex', 'role', 'aria-label']) view.removeAttribute(name);
		}
	}

	get aspect() {
		const video = this.capture.el;
		return video.videoHeight > 0 ? video.videoWidth / video.videoHeight : DEFAULT_ASPECT;
	}

	sized() { /* nothing to ask for: the picture is already here */ }

	// `plain` while the share goes out as H.264; `plainFor` names who cannot play its stronger
	// codec (`codec`, 'AV1' or 'HEVC'), and `behindFor` whose computers cannot keep up with it.
	update(viewers, sound, plain, plainFor, behindFor, codec) {
		this.plain.show(!!plain, plainFor, behindFor, codec);
		this.frame.classList.toggle('plain', !!plain);
		const watching = viewers === 1 ? '1 person watching' : `${viewers} people watching`;
		set(this.watching, 'textContent', `${watching}${sound ? '' : ' · no sound sent'}`);
		// The preview stops playing when it is moved between the stage and the parking spot.
		if (this.capture.el.paused && !this.capture.stopped) this.capture.el.play().catch(() => {});
	}

	remove() {
		this.plain.show(false);
		super.remove();
	}
}
