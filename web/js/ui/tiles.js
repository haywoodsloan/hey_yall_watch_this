// The tiles on the stage: one for each screen someone else shares, and one for this person's
// own screen while they choose to see it.

import {SMALL_TILE_HEIGHT, SMALL_TILE_WIDTH} from '../engine/ladder.js';
import {onTv} from '../tv.js';
import {el, icon, iconButton, set} from './dom.js';
import {DEFAULT_ASPECT, contain} from './grid.js';
import {loweredBadge} from './lowered-badge.js';
import {plainBadge} from './plain-badge.js';
import {relayBadge} from './relay.js';
import {statusBadge} from './status-badge.js';
import {volumeControl} from './volume.js';

const TV_WIDTH = 1920;

// One tile fills the screen, or with anything already full screen (this tile, or the whole
// stage: ui/immersive.js) leaves it.
const toggleFullscreen = (node) => {
	if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
	else if (node.requestFullscreen) node.requestFullscreen().catch(() => {});
};

// A tile is a cell of the grid; its frame is the picture's own shape, centred in the cell.
class Tile {
	constructor(className) {
		this.label = el('span');
		this.status = statusBadge('tile-status');
		this.relay = relayBadge('tile-relay');
		// The corner's badges, side by side: what a subclass adds goes before Relayed.
		this.badges = el('div', {className: 'tile-badges'}, this.relay.node);
		this.wait = el('div', {className: 'tile-wait'});
		this.bar = el('div', {className: 'tile-bar'});
		this.expand = iconButton('expand', 'Only this screen, full screen',
			() => toggleFullscreen(this.root));
		this.frame = el('div', {className: 'tile-frame'}, this.wait,
			el('div', {className: 'tile-name'}, this.label, this.status.node), this.badges, this.bar);
		this.root = el('div', {className}, this.frame);
		this.root.addEventListener('dblclick', () => toggleFullscreen(this.root));
		// Two quick clicks on a control are two clicks, not a request for full screen.
		this.bar.addEventListener('dblclick', (event) => event.stopPropagation());
	}

	// The sharer's status beside their name (status.js); nothing while it is Here.
	showStatus(code) {
		this.status.show(code);
	}

	// The size the picture is drawn at, in CSS pixels, inside a `width` by `height` cell.
	drawn(width, height) {
		if (document.fullscreenElement === this.root) {
			return contain(this.aspect, window.innerWidth, window.innerHeight);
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

	remove() {
		if (document.fullscreenElement === this.root) document.exitFullscreen().catch(() => {});
		this.root.remove();
	}
}

// A screen another member shares.
export class ScreenTile extends Tile {
	constructor(watcher, name, changed) {
		super('tile');
		this.watcher = watcher;
		this.seen = false;
		this.volume = volumeControl(watcher, `${name}'s screen`, changed);
		this.hide = iconButton('eye-off', `Hide ${name}'s screen`, () => {
			watcher.videoOff = true;
			changed();
		});
		this.frame.prepend(watcher.canvas);
		// The corner badge, while this page gets the screen in less than it could; its note can
		// try the screen at its best again at once.
		this.lowered = loweredBadge('tile-lowered', () => {
			watcher.restore();
			changed();
		});
		this.badges.prepend(this.lowered.node);
		this.bar.append(this.volume.node, el('span', {className: 'spacer'}), this.hide, this.expand);
		this.update(name);
	}

	get aspect() {
		const canvas = this.watcher.canvas;
		return canvas.height > 0 ? canvas.width / canvas.height : DEFAULT_ASPECT;
	}

	// Whether the tile is large enough to ask the sharer for the full-quality picture: one drawn
	// larger than the largest tile left to the small picture. A TV's page is often told of fewer
	// pixels than the TV has, and counts as Full HD at least.
	sized(width, height) {
		const drawn = this.drawn(width, height);
		const ratio = Math.max(window.devicePixelRatio || 1, onTv ? TV_WIDTH / window.innerWidth : 0);
		this.watcher.full = drawn.width * ratio > SMALL_TILE_WIDTH + 1
			|| drawn.height * ratio > SMALL_TILE_HEIGHT + 1;
	}

	update(name) {
		const watcher = this.watcher;
		set(this.label, 'textContent', name);
		// The badge in the tile's corner, while the screen reaches this person through the relay.
		const relayed = watcher.relayed;
		this.relay.show(name, relayed ? ['screen'] : []);
		this.frame.classList.toggle('relayed', relayed);
		const lowered = watcher.lowered;
		this.lowered.show(name, lowered);
		this.frame.classList.toggle('lowered', !!lowered);
		// A stream that drops keeps its last picture up while it comes back.
		if (watcher.live) this.seen = true;
		set(this.wait, 'textContent', watcher.live ? '' : this.seen ? 'Reconnecting…' : 'Connecting…');
		set(this.wait, 'hidden', watcher.live);
		set(watcher.canvas, 'hidden', !this.seen);
		this.volume.update();
	}
}

// This person's own screen: the capture's muted preview.
export class SelfTile extends Tile {
	constructor(capture, hide) {
		super('tile mine');
		this.capture = capture;
		this.frame.prepend(capture.el);
		set(this.label, 'textContent', 'Your screen');
		this.note = el('span', {className: 'tile-badge'});
		// The corner badge, while this screen goes out as H.264 because someone watching needs it.
		this.plain = plainBadge('tile-plain');
		this.badges.prepend(this.plain.node);
		this.bar.append(icon('screen'), this.note, el('span', {className: 'spacer'}),
			iconButton('eye-off', 'Stop showing my own screen here', hide), this.expand);
	}

	get aspect() {
		const video = this.capture.el;
		return video.videoHeight > 0 ? video.videoWidth / video.videoHeight : DEFAULT_ASPECT;
	}

	sized() { /* nothing to ask for: the picture is already here */ }

	// `plain` while the share goes out as H.264; `plainFor` names who cannot play its stronger
	// codec (`codec`, 'AV1' or 'HEVC'), and `behindFor` whose computers cannot keep up with it.
	// `heldFor` names those whose TV keeps a 1440p share to 1080p.
	update(viewers, sound, plain, plainFor, behindFor, codec, heldFor) {
		this.plain.show(!!plain, plainFor, behindFor, codec);
		this.frame.classList.toggle('plain', !!plain);
		const watching = viewers === 1 ? '1 person watching' : `${viewers} people watching`;
		const held = heldFor.length ? ` · 1080p for ${heldFor.length > 1 ? `${heldFor.length} TVs`
			: heldFor[0]}` : '';
		set(this.note, 'textContent', `${watching}${held}${sound ? '' : ' · no sound sent'}`);
		// The preview stops playing when it is moved between the stage and the parking spot.
		if (this.capture.el.paused && !this.capture.stopped) this.capture.el.play().catch(() => {});
	}

	remove() {
		this.plain.show(false);
		super.remove();
	}
}
