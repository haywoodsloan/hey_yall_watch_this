// The page on a TV (tv.js): the same lobby and room, for a remote with four arrows, OK, and
// Back. A person there only watches and listens, so the lobby only joins, and the room is the
// screens alone, edge to edge, as in full screen (ui/immersive.js).
//
// In a room OK opens the menu: what each screen is playing at, the room's voices on or off,
// People (ui/tv-people.js: hide a screen, or block someone), and the way out. Left and right go through the screens where several are shared: all of them
// together, then each alone. Back leaves, once it is pressed twice; in the menu it closes that.
// In the lobby the arrows go to the nearest control and Back is the app's, which closes.
//
// The keys are taken before anything else on the page sees them: full screen's own Escape would
// bring the toolbar back, which has nothing for a remote.

import {canWatch} from '../browser.js';
import {resumeAudio} from '../engine/audio.js';
import {codecName, familyOf} from '../engine/ladder.js';
import {settings} from '../settings.js';
import {app} from '../tv.js';
import {$, el, set, swap} from './dom.js';
import {nextIn} from './spatial.js';
import {toast} from './toast.js';
import {TvPeople} from './tv-people.js';
import {TvRules} from './tv-rules.js';

// How long a first Back waits for the second, and how long its words and the room's first ones
// stay up (ms).
const LEAVE_MS = 4000, HINT_MS = 7000;
// How long a picture's rate is counted over (ms).
const RATE_MS = 1000;
// How long a TV that is the room's owner waits before it tries again to hand the room on (ms).
const HAND_MS = 15000;
// How long a key that went down counts as held without another word of it (ms). A held key comes
// again after 400 ms or so at first, which a TV's settings can lengthen, then many times a second.
export const HELD_MS = 2000;
const ARROWS = {ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down'};
// A remote's Back: the app calls `__hywtBack` itself, a keyboard has Escape, and TV browsers send
// a key of their own (LG's 461 and Samsung's 10009).
const BACK_KEYS = ['Escape', 'GoBack', 'BrowserBack', 'XF86Back'], BACK_CODES = [461, 10009];
const isBack = (event) => BACK_KEYS.includes(event.key) || BACK_CODES.includes(event.keyCode);
const TYPED = 'input[type="text"]';

// "Ann", "Ann and Bo", "Ann, Bo, and Cy".
export const listed = (names) => (names.length < 3 ? names.join(' and ')
	: `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`);

// The next of `choices` (the sharers, 0 for all the screens together) from `now`, `step` along,
// around the ends.
export const turnTo = (choices, now, step) => {
	const at = Math.max(0, choices.indexOf(now));
	return choices[(at + step + choices.length) % choices.length];
};

// Who a TV that finds itself the room's owner hands the room to: of `others` (room.js's members),
// whoever is here, is no TV, and has been longest. Undefined with nobody like that.
export const heir = (others) => others.filter((member) => !member.away && !member.tv)
	.sort((a, b) => a.id - b.id)[0];

// What a screen is playing at, for the menu: "1440p, 60 fps, AV1". `stats` is the watch's own
// (engine/index.js) and `rate` the pictures a second it showed, null until counted.
export const playing = (stats, rate) => {
	if (!stats || !(stats.height > 0)) return 'Connecting…';
	const parts = [`${stats.height}p`];
	if (rate !== null) parts.push(`${Math.round(rate)} fps`);
	const name = codecName(familyOf(stats.codec));
	if (name) parts.push(name);
	return parts.join(', ');
};

export class TvView {
	// `view` is the room's (ui/room-view.js).
	constructor(view) {
		this.view = view;
		this.room = null;
		// The sharer whose screen fills the TV, 0 for all of them, and how many screens there were
		// when the person was last told they can go through them.
		this.only = 0;
		this.told = 0;
		this.backAt = -Infinity;
		// Key -> when it last went down, for the keys held now.
		this.held = new Map();
		// Whether the app was told to keep the TV awake, and when the room was last handed on.
		this.awake = false;
		this.handedAt = -Infinity;
		// Sharer -> {frames, at, rate}: how fast each screen shows pictures, for the menu.
		this.rates = new Map();
		this.menu = $('tv-menu');
		document.documentElement.classList.add('tv');
		$('lobby-tagline').textContent = 'Watch a friend\'s screen on this TV. Enter the code of the '
			+ 'room they are in.';
		// A TV that can't play streams is told what would change that, in the tagline's place. Where
		// the app can show Google Play's page for the TV's WebView (`updates`, which an app from
		// before 1.3 doesn't have), the way there takes Join room's place.
		const jump = !canWatch && app('updates') === true;
		$('lobby').classList.toggle('unable', !canWatch);
		$('lobby-unsupported').textContent = !globalThis.HywtTV ? 'This TV\'s browser cannot play streams.'
			: `This TV cannot play streams yet. Update Android System WebView${
				jump ? '' : ' in the TV\'s app store'}, then open this app again.`;
		$('lobby-update').hidden = !jump;
		$('lobby-join').hidden = jump;
		$('lobby-update').addEventListener('click', () => app('update'));
		$('lobby-code').placeholder = 'The code at the top of their page';
		$('stage-sound').lastElementChild.textContent = 'Press OK to turn sound on';
		// The room rules, agreed to before the first room (`Lobby.gate`, set in main.js).
		this.rules = new TvRules();
		// Hiding a screen, and blocking someone.
		this.people = new TvPeople(() => {
			this.tick();
			this.render();
			this.view.render();
			this.view.layout(true);
		});
		view.hush = (message) => this.people.blocksMessage(message);
		view.leftOut = () => this.screens().length - this.shown().length;
		$('tv-who').addEventListener('click', () => this.people.show('people'));
		$('tv-stay').addEventListener('click', () => this.close());
		$('tv-voices').addEventListener('click', () => {
			settings.set('tvVoices', !settings.get('tvVoices'));
			this.tick();
			this.render();
		});
		$('tv-again').addEventListener('click', () => {
			for (const watcher of this.screens()) watcher.restore();
			this.close();
		});
		$('tv-leave').addEventListener('click', () => this.room && this.room.leave(true));
		// A remote that is also a pointer, and a mouse: a click on the pictures is OK.
		$('stage').addEventListener('click', (event) => {
			if (!event.target.closest('button, #password-question')) this.open();
		});
		window.addEventListener('keydown', (event) => this.key(event), true);
		window.addEventListener('keyup', (event) => this.held.delete(event.key), true);
		for (const gone of ['blur', 'pagehide']) window.addEventListener(gone, () => this.held.clear());
		// In the app a box takes typing from OK on it until the focus leaves it. Otherwise Android
		// brings its keyboard up for every box the arrows pass through, and that takes the arrows.
		if (globalThis.HywtTV) {
			for (const input of document.querySelectorAll('#lobby input, #password-question input')) {
				input.readOnly = true;
				input.addEventListener('blur', () => { input.readOnly = true; });
			}
		}
		// The app asks what Back does here: true where the page took it.
		window.__hywtBack = () => this.back();
	}

	// The room opened: the screens alone, and how to get about.
	// Before `room` is joined: each watch is marked as it is made, so that nothing of someone
	// left out shows or sounds before the upkeep gets to it.
	joining(room) {
		this.only = 0;
		this.people.opened(room);
		room.onWatcher = (watcher) => { watcher.aside = this.asideFor(watcher); };
	}

	opened(room) {
		this.room = room;
		this.told = 0;
		this.rates.clear();
		this.view.immersive.set(true);
		if (document.activeElement) document.activeElement.blur();
		toast('Press OK for the menu, or Back twice to leave.', false, HINT_MS);
		this.tick();
	}

	closed() {
		this.wake(false);
		this.close();
		this.people.closed();
		$('toasts').replaceChildren();
		this.room = null;
		this.backAt = -Infinity;
	}

	// The screens shared now, in the order their sharers joined.
	screens() {
		return !this.room ? [] : this.room.streams.remote('screen')
			.sort((a, b) => a.sharer - b.sharer);
	}

	// Whether the TV leaves a watch out for now: what the person there left out (People), the
	// streams of someone whose card has yet to say they are not blocked (`unsure`), a screen while
	// another one fills the TV, and a voice while the TV plays none.
	asideFor(watcher) {
		const id = watcher.sharer;
		if (this.people.leavesOut(id, watcher.kind) || this.people.unsure(id)) return true;
		return watcher.voice ? !settings.get('tvVoices') : !!this.only && id !== this.only;
	}

	// Those of them this TV may show: not a hidden one, and none of someone blocked.
	shown() {
		return this.screens().filter((watcher) => !this.people.leavesOut(watcher.sharer, 'screen'));
	}

	// The app keeps the TV awake while it shows a screen, and no longer: a TV left in a room where
	// nothing is shared goes to its screen saver like any other (Google's TV-BY), and voices
	// alone keep nothing on. A TV's own browser has the room-long wake lock (awake.js).
	wake(on) {
		if (on === this.awake) return;
		this.awake = on;
		app('awake', on);
	}

	// A TV can do none of the owner's work (the password, kicking, picking a new owner), so one
	// that is left with the room hands it to whoever else has been there longest.
	handOn(now) {
		const room = this.room;
		if (!room.canHandOver || room.keys.waiting || now - this.handedAt < HAND_MS) return;
		// Only to someone who has shown that they have the room's password, where it has one.
		const next = heir(room.others().filter((member) => !room.cards.lacksProof(member.id)));
		if (!next) return;
		this.handedAt = now;
		this.room.setOwner(next.id);
	}

	// With the room's upkeep: which screens and voices are left out for now. A screen that fills
	// the TV and ends gives way to the others.
	tick(now = performance.now()) {
		if (!this.room) return;
		this.handOn(now);
		this.people.tick();
		const screens = this.shown();
		this.wake(screens.length > 0);
		if (!screens.some((watcher) => watcher.sharer === this.only)) this.only = 0;
		// Every watch, one of a stream that has stopped too: it may start again before the next tick.
		for (const watcher of this.room.streams.watchers.values()) {
			watcher.aside = this.asideFor(watcher);
		}
		if (screens.length > 1 && !this.told) {
			this.told = screens.length;
			toast('Press left or right to show one screen at a time.', false, HINT_MS);
		}
	}

	// A few times a second: the menu, while it is open, and the rates it gives.
	refresh(now = performance.now()) {
		for (const watcher of this.screens()) {
			const frames = watcher.stats ? watcher.stats.frames : 0;
			const was = this.rates.get(watcher.sharer);
			if (!was || frames < was.frames) {
				this.rates.set(watcher.sharer, {frames, at: now, rate: null});
			} else if (now - was.at >= RATE_MS) {
				this.rates.set(watcher.sharer, {frames, at: now,
					rate: (frames - was.frames) * 1000 / (now - was.at)});
			}
		}
		this.people.refresh();
		this.render();
	}

	// Shows the next screen alone, or all of them again.
	turn(step) {
		const screens = this.shown();
		if (screens.length < 2) return;
		this.only = turnTo([0, ...screens.map((watcher) => watcher.sharer)], this.only, step);
		this.tick();
		this.view.render();
		this.view.layout(true);
		// The names show for a moment, so the person sees whose screen it is.
		this.view.immersive.wake();
	}

	open() {
		if (!this.room || !this.menu.hidden) return;
		this.render(true);
		// The hints have done their work.
		$('toasts').replaceChildren();
		this.menu.hidden = false;
		$('tv-stay').focus();
	}

	close() {
		this.menu.hidden = true;
		this.people.show('');
		if (document.activeElement) document.activeElement.blur();
	}

	render(opening = false) {
		const room = this.room;
		if (!room || (this.menu.hidden && !opening)) return;
		set($('tv-room'), 'textContent', `Room ${room.code}`);
		const others = room.others().map((member) => member.name);
		set($('tv-people'), 'textContent', others.length ? `With ${listed(others)}`
			: 'Nobody else is here right now.');
		const screens = this.screens(), lines = screens.map((watcher) => {
			const rate = this.rates.get(watcher.sharer);
			return [`${room.nameOf(watcher.sharer)}'s screen`,
				this.people.blocks(watcher.sharer) ? 'Blocked'
					: this.people.leavesOut(watcher.sharer, 'screen') ? 'Hidden'
						: watcher.aside ? 'Not shown now' : playing(watcher.stats, rate ? rate.rate : null)];
		});
		const list = $('tv-screens');
		if (list.dataset.lines !== JSON.stringify(lines)) {
			list.dataset.lines = JSON.stringify(lines);
			list.replaceChildren(...lines.map(([who, what]) => el('li', {}, el('span', {text: who}),
				el('span', {className: 'tv-playing', text: what}))));
		}
		set($('tv-turn'), 'hidden', this.shown().length < 2);
		// A button that goes while it has the focus hands it on.
		if (!room.others().length && document.activeElement === $('tv-who')) $('tv-stay').focus();
		set($('tv-who'), 'hidden', !room.others().length);
		const behind = screens.some((watcher) => !watcher.aside && watcher.lowered
			&& watcher.lowered.cause === 'behind');
		if (!behind && document.activeElement === $('tv-again')) $('tv-stay').focus();
		set($('tv-again'), 'hidden', !behind);
		const voices = settings.get('tvVoices');
		swap($('tv-voices-icon'), voices ? 'sound' : 'sound-off');
		set($('tv-voices-text'), 'textContent', voices ? 'Mute voices' : 'Turn voices on');
	}

	// Back: closes the menu, or leaves the room on its second press. In the lobby it closes the
	// room rules, and is otherwise the app's (false).
	back() {
		if (!this.room) return this.rules.back();
		if (!this.menu.hidden) {
			if (!this.people.back()) this.close();
			return true;
		}
		const now = performance.now();
		if (now - this.backAt < LEAVE_MS) {
			this.room.leave(true);
			return true;
		}
		this.backAt = now;
		toast('Press Back again to leave the room.', false, LEAVE_MS);
		return true;
	}

	key(event) {
		const target = event.target, typed = !!target.matches && target.matches(TYPED);
		// A key held down is one press. Android's WebView sends the same key again without marking
		// it, so a key that went down and never came up is the one held. A key whose release went
		// missing counts as held only for a while. The times are the remote's own, not when a busy
		// page got to each press: a stick can be half a second late.
		const now = event.timeStamp;
		const again = event.repeat || now - (this.held.get(event.key) ?? -Infinity) < HELD_MS;
		this.held.set(event.key, now);
		const taken = this.take(event, typed, again);
		if (!taken) return;
		event.preventDefault();
		event.stopPropagation();
	}

	// Whether a key was the page's to act on.
	take(event, typed, again = event.repeat) {
		// A browser that held the sound back lets it go on any key.
		if (this.room) resumeAudio();
		// OK held a moment too long would open the menu and press its first button, and Back would
		// leave at once.
		if (again && (event.key === 'Enter' || isBack(event))) return true;
		if (isBack(event)) return this.back();
		const direction = ARROWS[event.key];
		// While the room's new password is asked for, the arrows go to the question, and so does
		// OK on what is in it.
		const asking = !!this.room && this.menu.hidden && this.view.question.asking;
		if (this.room && this.menu.hidden
			&& !(asking && (direction || this.view.question.form.contains(event.target)))) {
			if (direction === 'left' || direction === 'right') {
				if (!again) this.turn(direction === 'right' ? 1 : -1);
			} else if (event.key === 'Enter') {
				this.open();
			} else if (direction) this.view.immersive.wake();
			else return false;
			return true;
		}
		// OK on a box brings the TV's keyboard up. While the box takes typing, Android keeps OK for
		// that itself, so an Enter that gets here is the keyboard's own, and it sends the form.
		if (typed && event.key === 'Enter') {
			if (!event.target.readOnly) return false;
			event.target.readOnly = false;
			event.target.focus();
			// The keyboard takes the key's release, and its own Enter is a press of its own.
			this.held.delete(event.key);
			return true;
		}
		if (!direction) return false;
		// Left and right move within what is typed.
		if (typed && (direction === 'left' || direction === 'right') && event.target.value) return false;
		this.move(direction);
		return true;
	}

	// Puts the focus on the nearest control that way.
	move(direction) {
		const question = this.room && this.menu.hidden && this.view.question;
		const root = !this.room ? $('lobby') : question && question.asking ? question.form
			: this.menu;
		const controls = [...root.querySelectorAll('button, input')].filter((node) => !node.disabled
			&& node.getClientRects().length);
		const now = document.activeElement;
		if (!controls.includes(now)) {
			if (controls.length) controls[0].focus();
			return;
		}
		const others = controls.filter((node) => node !== now);
		const next = nextIn(now.getBoundingClientRect(),
			others.map((node) => node.getBoundingClientRect()), direction);
		if (next >= 0) others[next].focus();
	}
}
