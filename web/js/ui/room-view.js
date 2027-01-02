// The room page: the stage of tiled screens, the side panel of people and the chat, the bar of
// things this person can share, and the room's code, invite link and password along the top.

import {SCREEN_SHARING_ONLY, mayShareScreen} from '../browser.js';
import {canShareMic, canShareScreen} from '../capture.js';
import {generatePassword} from '../crypto/password.js';
import {audioContext, resumeAudio} from '../engine/audio.js';
import {advancedStatus, advancedStored} from '../engine/deepfilter.js';
import {engine} from '../engine/index.js';
import {RUNGS} from '../engine/ladder.js';
import {ERROR_TEXT} from '../net/protocol.js';
import {settings} from '../settings.js';
import {streamKey} from '../streams.js';
import {onTv} from '../tv.js';
import {ChatView, previewText, unreadWords} from './chat-view.js';
import {$, el, icon, set, swap} from './dom.js';
import {bestGrid} from './grid.js';
import {Immersive} from './immersive.js';
import {micMeter} from './mic-meter.js';
import {Menu} from './menu.js';
import {PasswordQuestion} from './password-question.js';
import {People} from './people.js';
import {stageEmpty} from './stage-empty.js';
import {ScreenTile, SelfTile} from './tiles.js';
import {tip, warn} from './tip.js';
import {JOIN_SHOWN_MS, toast} from './toast.js';

// The space between tiles (app.css's --gap), and in full screen, where they nearly touch.
const GAP = 8, IMMERSIVE_GAP = 4;
// The width below which the people panel lies over the stage (app.css's narrow layout).
const NARROW = window.matchMedia('(max-width: 860px)');
// Whether there is a pointer that can rest somewhere without pressing: a mouse, not a finger.
const HOVERS = window.matchMedia('(hover: hover)');
// The controls for sharing a screen (with its quality), which a browser that may not share
// one shows switched off. The microphone is every browser's to use.
const SCREEN_TOOLS = ['tool-screen', 'tool-quality', 'tool-audio', 'tool-self'];
// What Mic and Share screen say while they wait for the room's password.
const HELD_TITLE = 'Type the room password first';
const QUALITY_TITLE = 'The most your screen is sent at, before or while you share. Viewers get '
	+ 'less when a connection cannot keep up.';
const PLACE_WORDS = {gpu: 'GPU', cpu: 'CPU'};
// Who does the encoding: a quality's tooltip ends `at this quality.`, the button's names one.
const PLACE_WHO = {gpu: 'Your graphics card (GPU)', cpu: 'Your processor (CPU)'};
// Stream audio's note while it is on and the browser gave the share no sound, in Sloan's words
// (2026-12-31).
const NO_SOUND = 'Audio wasn\'t enabled for the current screen share, to enable audio restart the '
	+ 'screen share with audio toggled on';

// The stronger codecs a quality's strong plan can be in here (engine.encodePlaces), by name.
const STRONG_NAMES = {av01: 'AV1', hvc1: 'HEVC'};

// The quality menu's last line, in Sloan's words (2026-12-20): whether a share here starts in
// the stronger codec or is held to H.264, and why. The codec named is the one the quality in
// use (`chosen`) would be in with stronger compression on: AV1, or a GPU's HEVC. Off is the
// person's switch or, with no choice made, the default for want of a GPU encoder (settings.js's
// `strongOn`); not supported is a browser that encodes neither.
const codecLine = (room, places, chosen, strong) => {
	if (!room.strongAvailable) return 'Limited to H.264 compression (AV1/HEVC not supported)';
	const own = places[chosen] && places[chosen].codec;
	const any = places.find((place) => STRONG_NAMES[place.codec]);
	const name = STRONG_NAMES[own] || (any ? STRONG_NAMES[any.codec] : 'AV1');
	return strong ? `${name} (stronger) compression is enabled`
		: `Limited to H.264 compression (${name} toggled off)`;
};

// A quality as the toolbar names it, `1440p · 60 fps`.
const rungName = (rung) => {
	const [size, rate] = rung.id.split('p');
	return `${size}p · ${rate} fps`;
};

// The level noise cancelling is on at, as the toolbar shows it under its name.
const noiseLevelText = () => {
	if (settings.get('noiseLevel') !== 'advanced') return 'Standard';
	const loading = advancedStatus();
	return loading.state === 'loading' ? `Advanced ${Math.floor(loading.fraction * 100)}%`
		: 'Advanced';
};

// Why a capture could not start, or '' when the person just closed the picker.
const captureTrouble = (error, what) => {
	const name = error && error.name;
	if (name === 'NotAllowedError' || name === 'AbortError') {
		return what === 'mic' ? 'The microphone is blocked for this site. Allow it in the '
			+ 'browser\'s address bar and try again.' : '';
	}
	if (name === 'NotFoundError') {
		return what === 'mic' ? 'No microphone was found.' : 'Nothing to share was found.';
	}
	// The microphone opened and the page could not take its sound (capture.js). Firefox before
	// 148 does that when the computer's sound runs at another rate than the page's.
	if (what === 'mic' && error && error.message === 'no sound') {
		return 'This browser could not use the microphone. Updating the browser may fix it.';
	}
	return what === 'mic' ? 'The microphone could not be opened.'
		: 'That could not be shared. Try another window or tab.';
};

export class RoomView {
	constructor() {
		this.room = null;
		this.root = $('room');
		this.grid = $('grid');
		this.park = $('park');
		this.tiles = new Map();
		this.order = '';
		this.laidOut = '';
		this.busy = new Set();
		this.peopleOver = false;
		this.people = new People($('people-list'), () => this.render(), (id) => this.askOwner(id),
			(id) => this.askKick(id));
		// The member the owner is asked about making the new owner, while that is open, and the
		// one they are asked about kicking.
		this.heir = 0;
		this.outcast = 0;
		// The toolbar's microphone fills with how loud this person's own is.
		this.mic = micMeter($('tool-mic-icon').parentNode);
		this.immersive = new Immersive(this.root, {tools: $('toolbar'), people: $('people')}, () => {
			this.render();
			this.layout(true);
		}, () => this.render());
		this.chat = new ChatView({changed: () => this.render(), preview: (message) => {
			if (document.visibilityState !== 'visible' || this.chatOnScreen() || !this.room) return;
			toast(previewText(this.room.chat.nameOf(message), message.text));
		}});
		// The page's title, which carries the unread count while the tab is hidden.
		this.title = document.title;
		this.hinted = false;
		// The password Generate last made and copied, until its dialog closes.
		this.generated = '';
		// Whether the microphone waits to be turned back on after a reload (`greetMic`).
		this.micWaits = false;
		this.question = new PasswordQuestion({tv: onTv, setNew: () => this.openPassword()});
		// The titles of the tools held for the password, to put back.
		this.titles = new Map();
		this.bind();
	}

	bind() {
		$('room-copy').addEventListener('click', () => this.copyLink());
		$('room-lock').addEventListener('click', () => this.openPassword());
		$('room-leave').addEventListener('click', () => this.room && this.room.leave(true));
		$('room-people-toggle').addEventListener('click', () => {
			if (NARROW.matches) this.peopleOver = !this.peopleOver;
			else settings.set('people', !settings.get('people'));
			this.render();
		});
		NARROW.addEventListener('change', () => this.render());
		document.addEventListener('visibilitychange', () => this.render());
		$('tool-screen').addEventListener('click', () => this.toggleScreen());
		$('tool-mic').addEventListener('click', () => this.toggleMic());
		// Noise cancelling: on, one click turns it off; off, a click asks at which level to turn it
		// on, starting at the last one chosen.
		this.noiseMenu = new Menu($('tool-noise'), $('noise-menu'), (level) => {
			if (this.room) this.room.setNoiseCancel(true, level);
		});
		$('tool-noise').addEventListener('click', () => {
			if (!this.room) return;
			if (settings.get('noiseCancel')) {
				this.room.setNoiseCancel(false);
				return;
			}
			if (this.noiseMenu.open) {
				this.noiseMenu.close(false);
				return;
			}
			this.noiseMenu.show(settings.get('noiseLevel'));
			// Advanced says it downloads, until it is kept here.
			$('noise-download').hidden = true;
			advancedStored().then((kept) => { $('noise-download').hidden = kept; });
		});
		$('tool-audio').addEventListener('click', () => {
			if (!this.room || !mayShareScreen) return;
			this.room.setStreamAudio(!settings.get('streamAudio'));
		});
		this.warnSilent = warn($('tool-audio'), () => [el('p', {text: NO_SOUND})]);
		$('tool-self').addEventListener('click', () => {
			if (!mayShareScreen) return;
			settings.set('selfView', !settings.get('selfView'));
			this.render();
		});
		$('tool-full').addEventListener('click', () => this.toggleFull());
		// Quality: a menu of the qualities a screen can be shared at, the one in use checked, each
		// marked with what encodes it on this computer, the GPU or the CPU, once the browser has
		// said (engine.encodePlaces). The mark is for the codec a share starts in: AV1 with
		// stronger compression on where the browser encodes that quality in AV1, else H.264.
		this.places = null;
		this.qualityItems = RUNGS.map((rung, index) => {
			const item = el('button', {type: 'button', className: 'menu-item quality-item'},
				icon('check'), el('span', {className: 'menu-item-name', text: rungName(rung)}),
				el('span', {className: 'place-tag', hidden: true}, icon('gpu'), el('span')));
			item.dataset.level = String(index);
			item.setAttribute('role', 'menuitemradio');
			item.setAttribute('aria-checked', 'false');
			return item;
		});
		$('quality-items').append(...this.qualityItems);
		this.qualityMenu = new Menu($('tool-quality'), $('quality-menu'), (level) => {
			if (this.room) this.room.setQuality(Number(level));
			this.render();
		});
		$('tool-quality').addEventListener('click', () => {
			if (!this.room || !mayShareScreen) return;
			if (this.qualityMenu.open) this.qualityMenu.close(false);
			else this.qualityMenu.show(String(settings.get('quality')));
		});
		if (mayShareScreen) {
			engine.encodePlaces().then((places) => {
				this.places = places.length ? places : null;
				this.render();
			});
		}
		$('stage-hidden').addEventListener('click', () => {
			if (!this.room) return;
			for (const watcher of this.room.streams.remote('screen')) watcher.videoOff = false;
			this.render();
		});
		$('stage-sound').addEventListener('click', () => resumeAudio().then(() => this.render()));
		$('password-form').addEventListener('submit', (event) => {
			event.preventDefault();
			this.savePassword($('password-input').value);
		});
		$('password-generate').addEventListener('click', () => this.generatePassword());
		$('password-remove').addEventListener('click', () => this.savePassword(''));
		$('password-cancel').addEventListener('click', () => $('password-dialog').close());
		$('password-dialog').addEventListener('close', () => {
			this.generated = '';
			$('password-toasts').replaceChildren();
		});
		$('owner-form').addEventListener('submit', (event) => {
			event.preventDefault();
			this.setOwner();
		});
		$('owner-cancel').addEventListener('click', () => $('owner-dialog').close());
		// The browser says so a moment after, when the question may be open again.
		$('owner-dialog').addEventListener('close', () => {
			if (!$('owner-dialog').open) this.heir = 0;
		});
		$('kick-form').addEventListener('submit', (event) => {
			event.preventDefault();
			this.kick();
		});
		$('kick-cancel').addEventListener('click', () => $('kick-dialog').close());
		$('kick-dialog').addEventListener('close', () => {
			if (!$('kick-dialog').open) this.outcast = 0;
		});
		new ResizeObserver(() => this.layout(true)).observe($('stage'));
		document.addEventListener('fullscreenchange', () => this.layout(true));
		// Any click or key in the room starts the sound, where the browser held it back. Firefox
		// does not count a pointerdown as the person's gesture for sound, only the click that
		// follows, so all three are listened to.
		const unlock = () => {
			// Not once the room is left: that click (Leave's own) has stopped the clock already.
			if (!this.room || this.room.connection === 'closed') return;
			const ctx = audioContext();
			if (ctx && ctx.state !== 'running') resumeAudio().then(() => this.render());
		};
		for (const type of ['pointerdown', 'click', 'keydown']) this.root.addEventListener(type, unlock);
	}

	open(room) {
		this.room = room;
		this.peopleOver = false;
		this.clearTiles();
		this.people.open(room);
		this.chat.open(room);
		this.question.open(room);
		room.chat.onChange = () => this.render();
		// The sharer's H.264 badge shows on the tile of their own screen and in their own row of
		// the people panel.
		room.badgeInSight = () => settings.get('selfView') || this.chatOnScreen();
		this.root.hidden = false;
		$('room-code').textContent = room.code;
		$('tool-mic').disabled = !canShareMic();
		$('tool-noise').disabled = !canShareMic();
		if (!mayShareScreen) this.screenSharingOff();
		else {
			$('tool-screen').disabled = !canShareScreen();
			if (!canShareScreen()) $('tool-screen').title = 'This browser cannot share a screen.';
		}
		this.render();
	}

	close() {
		this.chat.close();
		this.room = null;
		this.micWaits = false;
		this.question.open(null);
		this.question.render(null);
		for (const tool of [...this.titles.keys()]) this.holdTool(tool, false);
		this.clearTiles();
		this.busy.clear();
		if ($('password-dialog').open) $('password-dialog').close();
		if ($('owner-dialog').open) $('owner-dialog').close();
		if ($('kick-dialog').open) $('kick-dialog').close();
		// Settings acts on the room it was opened in: with the room gone, it closes too.
		if ($('settings-dialog').open) $('settings-dialog').close();
		this.immersive.exit();
		this.noiseMenu.close(false);
		if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
		this.root.hidden = true;
	}

	clearTiles() {
		for (const tile of this.tiles.values()) tile.remove();
		this.tiles.clear();
		this.park.replaceChildren();
		this.order = '';
		this.laidOut = '';
	}

	// Brings the whole page in line with the room; cheap when nothing changed.
	render() {
		const room = this.room;
		if (!room) return;
		this.renderTop(room);
		this.renderOwner(room);
		this.renderKick(room);
		this.renderTools(room);
		this.renderStage(room);
		this.people.render();
		this.chat.render(this.chatOnScreen());
		this.renderUnread(room);
	}

	// Whether the panel, and with it the chat, is on screen: out beside the stage, or in full
	// screen, in sight.
	panelOpen() {
		return this.immersive.on || (NARROW.matches ? this.peopleOver : settings.get('people'));
	}

	chatOnScreen() {
		return this.immersive.on ? this.immersive.shown.people : this.panelOpen();
	}

	// Messages from other people not seen yet: on the People button while the panel is away,
	// and before the page's title while the tab is hidden.
	renderUnread(room) {
		const unread = this.chat.unread, away = !this.panelOpen();
		const bubble = $('room-chat-unread'), toggle = $('room-people-toggle');
		set(bubble, 'hidden', !(unread && away));
		set(bubble, 'textContent', unread ? unreadWords(unread) : '');
		const label = unread && away ? `${$('room-people-count').textContent}, ${unread} unread `
			+ `${unread === 1 ? 'message' : 'messages'}` : '';
		if ((toggle.getAttribute('aria-label') || '') !== label) {
			if (label) toggle.setAttribute('aria-label', label);
			else toggle.removeAttribute('aria-label');
		}
		const base = `${room.code} · ${this.title}`;
		set(document, 'title', unread && document.visibilityState === 'hidden'
			? `(${unread}) ${base}` : base);
	}

	// A few times a second: what changes without the room saying so (a stream going live, a
	// picture's shape, the viewer count).
	refresh() {
		this.render();
		this.putMicBack();
	}

	// Once in a room. A microphone that was on in this room when the page reloaded comes back on
	// (Sloan, 2026-12-20), as soon as the page's sound runs, which after a reload may wait for
	// the first click, as the stage says. Otherwise a toast says the microphone is off.
	greetMic() {
		const room = this.room;
		if (!room || !canShareMic()) return;
		if (!room.micWasOn) {
			toast('Your mic is currently muted.', false, JOIN_SHOWN_MS);
			return;
		}
		this.micWaits = true;
		this.putMicBack();
	}

	async putMicBack() {
		const room = this.room, ctx = audioContext();
		if (!room || !this.micWaits || this.busy.has('mic') || !ctx || ctx.state !== 'running') return;
		this.micWaits = false;
		this.busy.add('mic');
		try {
			await room.restoreMic();
		} catch (error) {
			if (this.room === room) toast(captureTrouble(error, 'mic'), true);
		} finally {
			this.busy.delete('mic');
		}
	}

	// Once a display frame: the microphone icons fill with how loud each microphone is, the
	// toolbar's with this person's own while the room is sent it.
	frame(now) {
		const room = this.room;
		if (!room) return;
		if (room.captures.has('mic')) this.mic.show(room.loudness(room.me), now);
		else this.mic.clear();
		this.people.frame(now);
	}

	// Whether the room has a password: this page's own secrets say so, or the server does.
	guarded(room) {
		return room.hasPassword || room.locked;
	}

	renderTop(room) {
		const lock = $('room-lock'), owner = room.isOwner;
		// The password is no longer this person's to set.
		if (!owner && $('password-dialog').open) $('password-dialog').close();
		// Only a password this page is using is called one: the server's word alone says no more
		// than that it is needed.
		const guarded = this.guarded(room);
		const secured = room.hasPassword && !room.keys.waiting;
		const needed = !secured && (room.locked || !!room.keys.waiting);
		set(lock, 'hidden', !owner && !guarded);
		set(lock, 'disabled', !owner);
		lock.classList.toggle('locked', secured);
		lock.classList.toggle('needed', needed);
		swap($('room-lock-icon'), secured || needed ? 'lock' : 'unlock');
		set($('room-lock-text'), 'textContent', needed ? 'Password needed'
			: !secured ? 'Set a password' : owner ? 'Password on' : 'Password protected');
		set(lock, 'title', owner ? 'Only people who know the password can join'
			: 'This room needs a password to join');
		set($('room-connection'), 'hidden', room.connection !== 'reconnecting');
		// On a narrow screen the panel covers the stage, so it opens only when asked for. In
		// full screen it is always there, floating out of sight until the pointer calls it.
		const open = this.panelOpen();
		set($('people'), 'hidden', !open);
		$('room-people-toggle').setAttribute('aria-expanded', String(open));
		swap($('room-people-icon'), open ? 'panel-hide' : 'panel-show');
		const count = room.members.size;
		set($('room-people-count'), 'textContent', count > 1 ? `People · ${count}` : 'Just you');
	}

	// The question whether to make someone the owner, while it is open: about them under the name
	// they have now, and gone once they are, or once the room is not this person's to hand on.
	renderOwner(room) {
		const dialog = $('owner-dialog');
		if (!dialog.open) return;
		const member = room.members.get(this.heir);
		if (!member || member.away || !room.canHandOver) {
			dialog.close();
			if (member && member.away) toast(ERROR_TEXT.owner_away);
			return;
		}
		set($('owner-title'), 'textContent', `Make ${member.name} the room owner?`);
		set($('owner-text'), 'textContent', 'They will be able to set the room\'s password and kick '
			+ 'other room members.');
	}

	// The question whether to kick someone, while it is open: about them under the name they have
	// now, and gone once they are, or once kicking them is not this person's to do.
	renderKick(room) {
		const dialog = $('kick-dialog');
		if (!dialog.open) return;
		const member = room.members.get(this.outcast);
		if (!member || member.away || !room.canKick) {
			dialog.close();
			if (member && member.away) toast(ERROR_TEXT.kick_away);
			return;
		}
		set($('kick-title'), 'textContent', `Kick ${member.name} from the room?`);
		set($('kick-text'), 'textContent', 'They will be removed from the room, but you should set or '
			+ 'update the room\'s password to prevent them from joining again.');
	}

	// A tool that cannot be turned on until the password is typed.
	holdTool(tool, held) {
		if (tool.classList.contains('held') === held
			|| tool.classList.contains('unavailable')) return;
		tool.classList.toggle('held', held);
		if (held) {
			this.titles.set(tool, tool.getAttribute('title'));
			tool.setAttribute('aria-disabled', 'true');
			tool.title = HELD_TITLE;
			return;
		}
		tool.removeAttribute('aria-disabled');
		const title = this.titles.get(tool);
		this.titles.delete(tool);
		if (title === null) tool.removeAttribute('title');
		else tool.title = title;
	}

	renderTools(room) {
		const screen = $('tool-screen'), sharing = room.captures.has('screen');
		screen.classList.toggle('sharing', sharing);
		swap($('tool-screen-icon'), sharing ? 'screen-off' : 'screen');
		set($('tool-screen-text'), 'textContent', sharing ? 'Stop sharing' : 'Share screen');
		// A share's sound and its preview here are remembered choices, set before a share (the
		// next one starts with them) or during one (it changes at once). Sound that is on and was
		// not shared in the browser's picker is a warning on its button.
		const audio = settings.get('streamAudio');
		const silent = audio && sharing && !room.captures.get('screen').hasSound;
		$('tool-audio').setAttribute('aria-pressed', String(audio));
		swap($('tool-audio-icon'), silent ? 'warning' : audio ? 'sound' : 'sound-off');
		this.warnSilent(silent);
		// Off, it is red, as a share that is on is: the room cannot hear this person.
		const mic = room.captures.has('mic');
		$('tool-mic').setAttribute('aria-pressed', String(mic));
		$('tool-mic').classList.toggle('muted', !mic && canShareMic());
		swap($('tool-mic-icon'), mic ? 'mic' : 'mic-off');
		const waiting = !!room.keys.waiting;
		this.holdTool($('tool-mic'), waiting && !mic);
		this.holdTool(screen, waiting && !sharing);
		// Set before the microphone is on, or while it is: it switches in place. On, a line under
		// its name says at which level, and how far Advanced has downloaded the first time.
		const quiet = settings.get('noiseCancel'), noise = $('tool-noise');
		noise.setAttribute('aria-pressed', String(quiet));
		if (noise.hasAttribute('aria-haspopup') === quiet) {
			if (quiet) noise.removeAttribute('aria-haspopup');
			else noise.setAttribute('aria-haspopup', 'menu');
		}
		swap($('tool-noise-icon'), quiet ? 'denoise' : 'denoise-off');
		set($('tool-noise-level'), 'hidden', !quiet);
		noise.classList.toggle('two-lines', quiet);
		set($('tool-noise-level'), 'textContent', noiseLevelText());
		this.renderQuality(room);
		const self = settings.get('selfView');
		$('tool-self').setAttribute('aria-pressed', String(self));
		swap($('tool-self-icon'), self ? 'eye' : 'eye-off');
		const full = this.immersive.on;
		swap($('tool-full-icon'), full ? 'shrink' : 'expand');
		set($('tool-full-text'), 'textContent', full ? 'Exit full screen' : 'Full screen');
		set($('tool-full'), 'title', full ? 'Back to the room\'s page'
			: 'Fill the screen with what is being shared');
		const ctx = audioContext();
		set($('stage-sound'), 'hidden', !ctx || ctx.state === 'running');
	}

	// The quality in use, on the button and checked in its menu, and what encodes each quality
	// here: the GPU or the CPU, for the stronger codec (AV1, or a GPU's HEVC) where a share would
	// start in it, else H.264.
	renderQuality(room) {
		const chosen = settings.get('quality'), strong = room.strongWanted();
		const placeOf = (index) => {
			const place = this.places && this.places[index];
			if (!place) return '';
			return strong && place.strong ? place.strong : place.plain;
		};
		this.qualityItems.forEach((item, index) => {
			const on = String(index === chosen);
			if (item.getAttribute('aria-checked') !== on) item.setAttribute('aria-checked', on);
			const place = placeOf(index), tag = item.lastChild;
			set(tag, 'hidden', !place);
			set(item, 'title', place ? `${PLACE_WHO[place]} does the encoding at this quality.` : '');
			if (!place) return;
			set(tag, 'className', `place-tag ${place}`);
			swap(tag.firstChild, place);
			set(tag.lastChild, 'textContent', PLACE_WORDS[place]);
		});
		const quality = $('tool-quality'), place = placeOf(chosen);
		set($('tool-quality-level'), 'textContent', rungName(RUNGS[chosen]));
		// An <svg> has no `hidden` property, only the attribute.
		const mark = $('tool-quality-place');
		if (mark.hasAttribute('hidden') !== !place) mark.toggleAttribute('hidden', !place);
		if (place) {
			swap($('tool-quality-place-icon'), place);
			const look = `icon place-icon ${place}`;
			if (mark.getAttribute('class') !== look) mark.setAttribute('class', look);
		}
		if (!quality.classList.contains('unavailable')) {
			set(quality, 'title', place ? `${QUALITY_TITLE} ${PLACE_WHO[place]} does the encoding `
				+ `at ${rungName(RUNGS[chosen])}.` : QUALITY_TITLE);
		}
		set($('quality-legend'), 'hidden', !this.places);
		set($('quality-legend-codec'), 'textContent', codecLine(room, this.places || [], chosen,
			strong));
	}

	renderStage(room) {
		const wanted = new Map();
		let hidden = 0;
		// While the password is asked for, no screen shows, this person's own neither.
		const asking = this.question.render(room);
		for (const watcher of asking ? [] : room.streams.remote('screen')) {
			if (watcher.videoOff) hidden++;
			else if (!watcher.aside) wanted.set(streamKey(watcher.sharer, 'screen'), watcher);
		}
		const capture = room.captures.get('screen');
		const mine = capture && !asking && settings.get('selfView') ? capture : null;
		for (const [key, tile] of [...this.tiles]) {
			const keep = key === 'me' ? tile.capture === mine : wanted.has(key);
			if (keep) continue;
			if (key === 'me' && !tile.capture.stopped) this.park.append(tile.capture.el);
			tile.remove();
			this.tiles.delete(key);
		}
		for (const [key, watcher] of wanted) {
			const name = room.nameOf(watcher.sharer);
			const tile = this.tiles.get(key);
			if (tile) tile.update(name);
			else this.tiles.set(key, new ScreenTile(watcher, name, () => this.render()));
			this.tiles.get(key).showStatus(room.statusOf(watcher.sharer));
		}
		if (mine && !this.tiles.has('me')) {
			this.tiles.set('me', new SelfTile(mine, () => {
				settings.set('selfView', false);
				this.render();
			}));
		} else if (capture && !mine && capture.el.parentNode !== this.park) {
			// Shared but not shown here: the preview keeps playing out of sight for the encoder.
			this.park.append(capture.el);
		}
		if (capture && capture.el.paused && !capture.stopped) capture.el.play().catch(() => {});
		const me = this.tiles.get('me'), share = room.streams.shares.get('screen');
		if (me) {
			me.showStatus(room.statusOf(room.me));
			const stats = share && share.stats;
			me.update(stats ? stats.viewers : 0, capture.hasSound && settings.get('streamAudio'),
				room.plainSent, room.plainFor, room.behindFor, room.plainCodec, room.heldFor);
		}
		// Other people's screens in the order they joined, this person's own last.
		const keys = [...this.tiles.keys()].sort((a, b) => (a === 'me' ? 1 : b === 'me' ? -1
			: this.tiles.get(a).watcher.sharer - this.tiles.get(b).watcher.sharer));
		const order = keys.join(',');
		if (order !== this.order) {
			this.order = order;
			for (const key of keys) this.grid.append(this.tiles.get(key).root);
		}
		set($('stage-empty'), 'hidden', asking || keys.length > 0);
		if (!asking && !keys.length) {
			const words = stageEmpty(!!capture, hidden, onTv);
			set($('stage-empty-title'), 'textContent', words.title);
			set($('stage-empty-hint'), 'textContent', words.hint);
		}
		const chip = $('stage-hidden');
		set(chip, 'hidden', !hidden);
		if (hidden) {
			set(chip, 'textContent', hidden === 1 ? '1 screen hidden · Show'
				: `${hidden} screens hidden · Show all`);
		}
		this.layout(false);
	}

	// Sizes the tiles so every screen is as large as the stage allows, and tells each stream
	// whether its tile is large enough for the full-quality picture.
	layout(force) {
		if (!this.room) return;
		const tiles = [...this.tiles.values()];
		const width = this.grid.clientWidth, height = this.grid.clientHeight;
		const aspects = tiles.map((tile) => tile.aspect);
		const stamp = `${width}x${height}|${this.order}|${aspects.map((a) => a.toFixed(3)).join(',')}`;
		if (!force && stamp === this.laidOut) return;
		this.laidOut = stamp;
		const cell = bestGrid(aspects, width, height, this.immersive.on ? IMMERSIVE_GAP : GAP);
		const cellWidth = Math.floor(cell.width), cellHeight = Math.floor(cell.height);
		for (const tile of tiles) {
			tile.place(cellWidth, cellHeight);
			tile.sized(cellWidth, cellHeight);
		}
	}

	// Shows the screen sharing controls switched off in a browser that may not share one,
	// each with a note that says why (on hover, focus or a tap). They stay real controls that
	// can be pointed at, or the note would have nothing to open on; their clicks do nothing.
	screenSharingOff() {
		const tools = SCREEN_TOOLS.map($);
		if (tools[0].classList.contains('unavailable')) return;
		for (const tool of tools) {
			tool.setAttribute('aria-disabled', 'true');
			tool.classList.add('unavailable');
			tool.removeAttribute('title');
			tip(tool, () => [el('p', {text: SCREEN_SHARING_ONLY})]);
		}
	}

	// Into full screen and back. The first time, says how to reach what is now out of sight.
	async toggleFull() {
		const entering = !this.immersive.on;
		await this.immersive.toggle();
		if (!entering || this.hinted || !this.immersive.on) return;
		this.hinted = true;
		toast(HOVERS.matches ? 'Move the pointer to the bottom edge for the controls, or to '
			+ 'the right side for the people. Esc leaves full screen.'
			: 'Tap the screen for the controls and the people.');
	}

	async toggleScreen() {
		const room = this.room;
		if (!room || !mayShareScreen || this.busy.has('screen')) return;
		if (room.captures.has('screen')) return room.stopCapture('screen');
		if (room.keys.waiting) return;
		this.busy.add('screen');
		try {
			await room.startScreen();
		} catch (error) {
			const trouble = captureTrouble(error, 'screen');
			if (trouble) toast(trouble, true);
		} finally {
			this.busy.delete('screen');
		}
	}

	async toggleMic() {
		const room = this.room;
		if (!room || this.busy.has('mic')) return;
		// The person decides now, instead of the reload's microphone coming back.
		this.micWaits = false;
		if (room.captures.has('mic')) return room.micOff();
		if (room.keys.waiting) return;
		this.busy.add('mic');
		try {
			await room.startMic();
		} catch (error) {
			toast(captureTrouble(error, 'mic'), true);
		} finally {
			this.busy.delete('mic');
		}
	}

	async copyLink() {
		if (!this.room) return;
		const link = this.room.link;
		try {
			await navigator.clipboard.writeText(link);
			toast(this.guarded(this.room) ? 'Invite link copied. Send the password separately.'
				: 'Invite link copied.');
		} catch (e) {
			// No clipboard here (an insecure page, or the browser said no): show it to copy.
			window.prompt('Copy this invite link:', link);
		}
	}

	// Asks whether to make member `id` the room's owner. Cancel has the focus, so a stray Enter
	// changes nothing.
	askOwner(id) {
		const room = this.room, dialog = $('owner-dialog');
		if (!room || !room.canHandOver || dialog.open) return;
		this.heir = id;
		$('owner-error').hidden = true;
		$('owner-save').disabled = false;
		dialog.showModal();
		this.renderOwner(room);
		$('owner-cancel').focus();
	}

	// Yes: the room is told by the server (`room.handedOver`), and the question goes.
	async setOwner() {
		const room = this.room, id = this.heir, save = $('owner-save');
		if (!room || !id || save.disabled) return;
		save.disabled = true;
		const asked = await room.setOwner(id);
		if (this.room !== room || this.heir !== id) return;
		save.disabled = false;
		if (asked) {
			$('owner-dialog').close();
			this.render();
			return;
		}
		$('owner-error').textContent = 'The server could not be reached. Try again in a moment.';
		$('owner-error').hidden = false;
	}

	// Asks whether to kick member `id` from the room, starting on Cancel as `askOwner` does.
	askKick(id) {
		const room = this.room, dialog = $('kick-dialog');
		if (!room || !room.canKick || dialog.open) return;
		this.outcast = id;
		$('kick-error').hidden = true;
		dialog.showModal();
		this.renderKick(room);
		$('kick-cancel').focus();
	}

	// Yes: the question goes, and the server's word that they are out is said to everyone.
	kick() {
		const room = this.room;
		if (!room || !this.outcast) return;
		if (room.kick(this.outcast)) {
			$('kick-dialog').close();
			return;
		}
		$('kick-error').textContent = 'The server could not be reached. Try again in a moment.';
		$('kick-error').hidden = false;
	}

	openPassword() {
		const room = this.room;
		if (!room || !room.isOwner) return;
		const dialog = $('password-dialog');
		$('password-input').value = '';
		$('password-error').hidden = true;
		const guarded = this.guarded(room);
		$('password-remove').hidden = !guarded;
		$('password-hint').textContent = guarded
			? 'This room has a password. Enter a new one to change it, and everyone here types the '
				+ 'new one to stay connected. Send it outside this room, not in its chat or out loud '
				+ 'here. If you remove it, everyone here has to leave and join again with a new invite '
				+ 'link.'
			: 'Right now anyone with the link can join. Set a password and only people who know it '
				+ 'can get in. Everyone already here types it too. Send it outside this room, not in '
				+ 'its chat or out loud here.';
		dialog.showModal();
		$('password-input').focus();
	}

	// Fills in a strong password and copies it, ready to send to people. Save still sets it.
	async generatePassword() {
		const password = generatePassword();
		$('password-input').value = password;
		$('password-error').hidden = true;
		$('password-save').focus();
		try {
			await navigator.clipboard.writeText(password);
			this.generated = password;
			toast('Password generated and copied. Press Save to use it.');
		} catch (e) {
			// No clipboard here (an insecure page, or the browser said no): show it to copy.
			window.prompt('Copy this password:', password);
		}
	}

	// Sets the room's password, or with '' removes it.
	async savePassword(password) {
		const room = this.room, error = $('password-error');
		if (!room) return;
		if (!password && !this.guarded(room)) {
			error.textContent = 'Enter a password.';
			error.hidden = false;
			return;
		}
		const done = await room.setPassword(password || null);
		if (this.room !== room) return;
		if (!done) {
			error.textContent = 'The server could not be reached. Try again in a moment.';
			error.hidden = false;
			return;
		}
		// Copying the invite link next would push a generated password off the clipboard, and
		// nothing else holds it.
		const copied = password && password === this.generated;
		$('password-dialog').close();
		toast(copied ? 'Password set. It\'s on your clipboard, so send it before you copy a new '
			+ 'invite link.'
			: password ? 'Password set. Send people a new invite link, and the password separately.'
				: 'Password removed. Send everyone a new invite link, so they can leave and join '
					+ 'again.');
	}
}
