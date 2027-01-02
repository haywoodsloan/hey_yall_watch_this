// The room page: the stage of tiled screens, the side panel of people and the chat, the bar of
// things this person can share, and the room's code, invite link and password along the top.

import {SCREEN_SHARING_ONLY, mayShareScreen} from '../browser.js';
import {canShareMic, canShareScreen} from '../capture.js';
import {generatePassword} from '../crypto/password.js';
import {audioContext, resumeAudio} from '../engine/audio.js';
import {engine} from '../engine/index.js';
import {RUNGS} from '../engine/ladder.js';
import {ERROR_TEXT} from '../net/protocol.js';
import {noSignals} from '../pad.js';
import {settings} from '../settings.js';
import {streamKey} from '../streams.js';
import {onTv} from '../tv.js';
import {ChatView, previewText, unreadWords} from './chat-view.js';
import {$, el, icon, set, swap} from './dom.js';
import {bestGrid} from './grid.js';
import {HandQueue} from './hand-queue.js';
import {Immersive, TOOLS_EDGE} from './immersive.js';
import {NOTE_MS, SharerNote, noteWords} from './marks-controls.js';
import {micMeter} from './mic-meter.js';
import {Menu} from './menu.js';
import {PasswordQuestion} from './password-question.js';
import {People} from './people.js';
import {ReportDialog} from './report-dialog.js';
import {stageEmpty} from './stage-empty.js';
import {ScreenTile, SelfTile} from './tiles.js';
import {tip, warn} from './tip.js';
import {TopicBar} from './topic-bar.js';
import {dropUnder, liftOver, pickFocus} from './chips.js';
import {Popouts} from './popouts.js';
import {focusMode} from '../focus.js';
import {JOIN_SHOWN_MS, toast} from './toast.js';
import {fresh} from './zoom.js';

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

// Why a capture could not start, or '' when the person just closed the picker.
export const captureTrouble = (error, what) => {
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
		// What a screen keeps while it is on the stage, by stream key: its zoom.
		this.screens = new Map();
		// The screens in windows of their own, and the chip that brings each back.
		this.popouts = new Popouts({changed: () => this.render(), opened: (key, held) => {
			if (held && this.backs.has(key)) this.backs.get(key).focus();
		}});
		this.backs = new Map();
		this.order = '';
		this.laidOut = '';
		this.busy = new Set();
		this.peopleOver = false;
		// The question whether to report someone to the room's owner.
		this.reporting = new ReportDialog();
		this.people = new People($('people-list'), () => this.render(), (id) => this.askOwner(id),
			(id) => this.askKick(id), (id) => this.reporting.ask(this.room, id));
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
		// On a TV (ui/tv-view.js): whether a chat message is from someone blocked there, and how
		// many shared screens the person there left out.
		this.hush = () => false;
		this.leftOut = () => 0;
		// Where a focused Lower that goes away sends the focus: Raise hand, shown in full screen.
		this.hands = new HandQueue(() => {
			$('tool-hand').focus();
			this.immersive.hold('tools');
		});
		// Says that someone marks this person's screen while they are not looking at it.
		this.sharerNote = new SharerNote({
			show: () => this.showMarks(),
			gone: () => this.focusSelfView(),
			changed: () => this.clear(),
		});
		this.topic = new TopicBar();
		this.chat = new ChatView({changed: () => this.render(), preview: (message) => {
			if (document.visibilityState !== 'visible' || this.chatOnScreen() || !this.room
				|| (focusMode.value.notices && !this.room.namesMe(message))
				|| this.hush(message)) {
				return false;
			}
			const plain = !!(message.poll || message.picture);
			return toast(previewText(this.room.chat.nameOf(message), message.text, plain), false,
				undefined, plain);
		}});
		// A switch of Focus's changes what is drawn here, a poll's countdown with it.
		focusMode.onChange(() => this.render());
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
		$('tool-hand').addEventListener('click', () => {
			const room = this.room;
			if (!room) return;
			if (room.handUp) room.lowerHand(room.me);
			else room.raiseHand();
		});
		// A held key acts once.
		$('tool-hand').addEventListener('keydown', (event) => {
			if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
		});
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
			const held = document.activeElement === $('stage-hidden');
			const back = [];
			for (const watcher of this.room.streams.remote('screen')) {
				if (watcher.videoOff) back.push(watcher);
				watcher.videoOff = false;
			}
			this.render();
			// The chip is gone: focus goes to the first screen it brought back.
			back.sort((a, b) => a.sharer - b.sharer);
			if (held && back.length) this.refocus(streamKey(back[0].sharer, 'screen'));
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
		this.hands.open(room);
		this.topic.open(room);
		this.chat.open(room);
		this.question.open(room);
		room.chat.onChange = () => this.render();
		// The sharer's H.264 badge shows on the tile of their own screen and in their own row of
		// the people panel.
		room.badgeInSight = () => settings.get('selfView') || this.chatOnScreen();
		this.root.hidden = false;
		$('room-code').textContent = room.code;
		$('tool-mic').disabled = !canShareMic();
		if (!mayShareScreen) this.screenSharingOff();
		else {
			$('tool-screen').disabled = !canShareScreen();
			if (!canShareScreen()) $('tool-screen').title = 'This browser cannot share a screen.';
		}
		this.render();
	}

	close() {
		this.sharerNote.update('', true);
		this.chat.close();
		this.popouts.closeAll();
		for (const chip of this.backs.values()) chip.remove();
		this.backs.clear();
		this.screens.clear();
		this.hands.close();
		this.topic.close();
		this.room = null;
		this.people.close();
		this.micWaits = false;
		this.question.open(null);
		this.question.render(null);
		for (const tool of [...this.titles.keys()]) this.holdTool(tool, false);
		this.clearTiles();
		this.busy.clear();
		if ($('password-dialog').open) $('password-dialog').close();
		if ($('owner-dialog').open) $('owner-dialog').close();
		if ($('kick-dialog').open) $('kick-dialog').close();
		this.reporting.close();
		// Settings acts on the room it was opened in: with the room gone, it closes too.
		if ($('settings-dialog').open) $('settings-dialog').close();
		this.immersive.exit();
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
		this.reporting.render(room);
		this.renderTools(room);
		this.renderStage(room);
		this.hands.render();
		this.topic.render();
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
	// and before the page's title while the tab is hidden. The raised hands are counted on that
	// button too, whether the panel is out or not, and both are in its name. On a narrow window,
	// where its words are hidden, it is always named.
	renderUnread(room) {
		const unread = this.chat.unread, away = !this.panelOpen();
		const bubble = $('room-chat-unread'), toggle = $('room-people-toggle');
		set(bubble, 'hidden', !(unread && away));
		set(bubble, 'textContent', unread ? unreadWords(unread) : '');
		const hands = room.queue().length;
		set($('room-hands'), 'hidden', !hands);
		const count = $('room-hands');
		if (count.textContent !== (hands ? `\u270b ${hands}` : '')) {
			count.replaceChildren(...(hands
				? [el('span', {className: 'sign-mark', text: '\u270b'}), ` ${hands}`] : []));
		}
		const words = [];
		if (hands) words.push(`${hands} ${hands === 1 ? 'hand' : 'hands'} raised`);
		if (unread && away) words.push(`${unread} unread ${unread === 1 ? 'message' : 'messages'}`);
		const label = words.length || NARROW.matches
			? [$('room-people-count').textContent, ...words].join(', ') : '';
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
		this.marks();
	}

	// Each frame and each tick: the marks on the tiles of this window, and their buttons. A
	// popped-out tile draws from its own window's frames (ui/popouts.js).
	marks() {
		const room = this.room;
		if (!room || !room.marks) return;
		for (const [key, tile] of this.tiles) {
			if (!this.popouts.shows(key)) tile.markFrame();
		}
		const unseen = room.captures.has('screen') && !settings.get('selfView');
		this.sharerNote.update(unseen ? noteWords(room.marks.writers(NOTE_MS)
			.map(({id, line, point}) => ({name: room.nameOf(id), line, point})), focusMode.value) : '',
		!unseen);
	}

	// The note's "Show it": your own screen comes into view, and the focus goes to its Draw.
	showMarks() {
		settings.set('selfView', true);
		this.render();
		const tile = this.tiles.get('me');
		if (!tile) return;
		tile.markFrame();
		const draw = [tile.inBar.draw, tile.inCorner.draw].find((node) => node.getClientRects().length);
		if (draw) draw.focus();
		else tile.refocus();
		this.marks();
	}

	focusSelfView() {
		if (this.immersive.on) this.immersive.hold('tools');
		$('tool-self').focus();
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
		this.renderQuality(room);
		this.renderHand(room);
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

	// Raise hand reads Lower hand, and stands out, while this person's hand is up.
	renderHand(room) {
		const button = $('tool-hand'), up = room.handUp;
		set(button, 'hidden', noSignals());
		button.classList.toggle('raised', up);
		const words = up ? 'Lower hand' : 'Raise hand';
		set($('tool-hand-text'), 'textContent', words);
		if (button.title !== words) {
			button.title = words;
			button.setAttribute('aria-label', words);
		}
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
		// Between a new member's forgetting every watch and the new list of streams (room.js),
		// there is nothing to go by.
		if (room.rebuilding) return;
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
		// Where the keyboard's focus was on something that goes: a chip, or a tile's control.
		let lost = null;
		const again = new Map();
		for (const [key, tile] of [...this.tiles]) {
			const keep = key === 'me' ? tile.capture === mine : wanted.get(key) === tile.watcher;
			if (keep) continue;
			if (key === 'me' && !tile.capture.stopped) this.park.append(tile.capture.el);
			const controls = [...tile.root.querySelectorAll('button, input, [tabindex]')];
			const at = controls.indexOf(tile.root.ownerDocument.activeElement);
			// A new watch of the same screen gets a new tile, and focus goes to the same control
			// of it. A window stays for that, and closes with a screen that is gone.
			if (key !== 'me' && wanted.has(key)) {
				if (at >= 0) again.set(key, at);
			} else {
				// Focus in a window of its own is that window's: this page's stays where it is.
				if (at >= 0 && tile.root.ownerDocument === document) lost = key;
				this.popouts.close(key, {quiet: true});
			}
			tile.remove();
			this.tiles.delete(key);
			// A new tile may take this key in this same draw, as after a rejoin: the grid is put
			// in order and sized again though the same keys make it up.
			this.order = '';
			this.laidOut = '';
		}
		// A zoom is forgotten once the screen is hidden or no longer shared.
		for (const key of this.screens.keys()) if (!wanted.has(key)) this.screens.delete(key);
		for (const [key, watcher] of wanted) {
			const name = room.nameOf(watcher.sharer);
			const tile = this.tiles.get(key);
			if (tile) tile.update(name);
			else {
				if (!this.screens.has(key)) {
					this.screens.set(key, {zoom: fresh(), draw: 0, cross: null});
				}
				const made = new ScreenTile(watcher, name, () => this.render(), this.screens.get(key),
					room);
				made.drawChanged = (on) => this.drawChanged(on);
				made.popOut = () => this.popOut(key);
				made.bringBack = () => this.popouts.close(key);
				this.tiles.set(key, made);
				this.popouts.adopt(key, made);
			}
			const shown = this.tiles.get(key);
			if (!this.popouts.shows(key)) shown.rest = this.immersive.overlays;
			this.popouts.rename(key, `${name}'s screen · Hey Y'all Watch This`);
			this.tiles.get(key).showStatus(room.statusOf(watcher.sharer));
		}
		if (mine && !this.tiles.has('me')) {
			this.tiles.set('me', new SelfTile(mine, () => {
				settings.set('selfView', false);
				this.render();
			}, {draw: 0, cross: null}, room));
			this.tiles.get('me').rest = this.immersive.overlays;
			this.tiles.get('me').drawChanged = (on) => this.drawChanged(on);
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
		const popped = [...this.tiles.keys()].filter((key) => this.popouts.shows(key));
		const keys = [...this.tiles.keys()].filter((key) => !popped.includes(key)).sort((a, b) => (a === 'me' ? 1 : b === 'me' ? -1
			: this.tiles.get(a).watcher.sharer - this.tiles.get(b).watcher.sharer));
		const order = keys.join(',');
		if (order !== this.order) {
			this.order = order;
			// Only a node out of place moves: moving one blurs the focus inside it, and ends a
			// drag on it or its full screen.
			let at = this.grid.firstChild;
			for (const key of keys) {
				const node = this.tiles.get(key).root;
				if (node === at) at = at.nextSibling;
				else this.grid.insertBefore(node, at);
			}
		}
		set($('stage-empty'), 'hidden', asking || keys.length > 0 || popped.length > 0);
		if (!asking && !keys.length && !popped.length) {
			const words = stageEmpty(!!capture, hidden, 0, onTv, this.leftOut());
			set($('stage-empty-title'), 'textContent', words.title);
			set($('stage-empty-hint'), 'textContent', words.hint);
		}
		const chip = $('stage-hidden');
		set(chip, 'hidden', !hidden);
		if (hidden) {
			set(chip, 'textContent', hidden === 1 ? '1 screen hidden · Show'
				: `${hidden} screens hidden · Show all`);
		}
		const chipGone = this.renderBacks(room, popped);
		if (chipGone) lost = chipGone.key;
		this.layout(false);
		this.clear();
		// Only now is a new tile in the page, where it can take focus.
		for (const [key, at] of again) {
			const tile = this.tiles.get(key);
			if (!tile) continue;
			// Its buttons for marks show as the old ones did only once the picture is in.
			tile.markFrame();
			const node = tile.root.querySelectorAll('button, input, [tabindex]')[at];
			node?.focus();
			if (tile.root.ownerDocument.activeElement !== node) tile.refocus();
		}
		// Your own preview gone, the focus goes to what brings it back.
		if (lost === 'me') this.focusSelfView();
		else if (lost !== null) this.refocus(lost, chipGone?.next);
	}

	// A chip for each screen in a window of its own, which brings it back. Where a chip goes with
	// the keyboard's focus on it, returns its {key} and the chip after it that stays, {next}.
	renderBacks(room, popped) {
		let lost = null;
		for (const [key, chip] of this.backs) {
			if (popped.includes(key)) continue;
			if (document.activeElement === chip) {
				const row = [...this.backs];
				const after = row.slice(row.findIndex(([each]) => each === key) + 1)
					.find(([each]) => popped.includes(each));
				lost = {key, next: after && after[1]};
			}
			chip.remove();
			this.backs.delete(key);
		}
		for (const key of popped) {
			const name = room.nameOf(this.tiles.get(key).watcher.sharer);
			let chip = this.backs.get(key);
			if (!chip) {
				chip = el('button', {type: 'button', className: 'chip', on: {
					click: () => this.popouts.close(key),
				}}, icon('return'), el('span'));
				chip.dataset.theme = 'dark';
				$('stage-back').append(chip);
				this.backs.set(key, chip);
			}
			set(chip.lastChild, 'textContent', name);
			const words = `Bring back ${name}'s screen`;
			if (chip.getAttribute('aria-label') !== words) chip.setAttribute('aria-label', words);
		}
		return lost;
	}

	// Focus for what went with `key`'s screen (ui/chips.js).
	refocus(key, next = this.backs.values().next().value) {
		const tile = this.tiles.get(key), full = $('tool-full');
		// Pop out only where it shows: not without a pointer that can hover.
		const button = tile && tile.pop.getClientRects().length ? tile.pop : null;
		const target = pickFocus({button, picture: tile && tile.view,
			barsHidden: this.immersive.on, nextChip: next, full});
		if (target === full && this.immersive.on) this.immersive.hold('tools');
		if (target) target.focus();
	}

	// Puts `key`'s screen in a window of its own, from inside the click that asked.
	popOut(key) {
		const tile = this.tiles.get(key);
		if (!tile || !this.room) return;
		if (document.fullscreenElement === tile.root) document.exitFullscreen().catch(() => {});
		const title = `${this.room.nameOf(tile.watcher.sharer)}'s screen · Hey Y'all Watch This`;
		if (!this.popouts.open(key, tile, title)) {
			toast('Your browser blocked the window. Allow pop-ups for this site, then try again.', true);
		}
	}

	// A finger that turns Draw on in full screen puts the panels away, off the picture.
	drawChanged(on) {
		if (on && this.immersive.touch) this.immersive.putAway();
	}

	// Sizes the tiles so every screen is as large as the stage allows, and tells each stream
	// whether its tile is large enough for the full-quality picture.
	layout(force) {
		if (!this.room) return;
		const tiles = [...this.tiles].filter(([key]) => !this.popouts.shows(key))
			.map(([, tile]) => tile);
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
		this.clear();
	}

	// How far from the bottom of the window the floating toolbar reaches in full screen, out or
	// not (ui/immersive.js).
	toolsPlace() {
		return Math.max(TOOLS_EDGE, $('toolbar').offsetHeight + 16);
	}

	// Moves what a tile draws clear of what may lie over it: the stage's chips (ui/chips.js),
	// and in full screen the floating toolbar's place, which the chips and Reset zoom stay above
	// whether the toolbar is out or not.
	clear() {
		const full = this.immersive.on, place = full ? this.toolsPlace() : 0;
		const row = $('stage-bottom');
		set(row.style, 'bottom', full ? `${place}px` : '');
		const chips = [...$('stage').querySelectorAll('.chip')].map((chip) =>
			chip.getBoundingClientRect()).filter((box) => box.width > 0);
		const top = window.innerHeight - place;
		for (const [key, tile] of this.tiles) {
			if (this.popouts.shows(key)) continue;
			// Full screen and a short tile take controls away, and the focus may be on one.
			tile.keepFocus();
			const frame = tile.frame.style;
			// Where a box would be with nothing moved.
			const unmoved = (node, by) => {
				const box = node.getBoundingClientRect();
				if (!box.width) return null;
				const was = parseFloat(frame.getPropertyValue(by)) || 0;
				const down = by === '--drop' ? -was : was;
				return {left: box.left, right: box.right, top: box.top + down, bottom: box.bottom + down};
			};
			const bar = unmoved(tile.bar, '--lift');
			const corner = tile.corner && unmoved(tile.corner, '--corner-lift');
			const heads = [...tile.frame.querySelectorAll('.tile-name, .tile-badges')]
				.map((node) => unmoved(node, '--drop')).filter(Boolean);
			const lift = bar ? liftOver(bar, chips) : 0;
			const drop = dropUnder(heads, chips);
			let under = 0;
			if (full && corner) {
				under = Math.max(0, tile.frame.getBoundingClientRect().bottom - top);
				under += liftOver({...corner, top: corner.top - under, bottom: corner.bottom - under},
					chips);
			}
			frame.setProperty('--lift', `${lift}px`);
			frame.setProperty('--drop', `${drop}px`);
			frame.setProperty('--corner-lift', `${under}px`);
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
