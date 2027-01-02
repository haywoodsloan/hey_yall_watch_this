// The front page: a name, then create a room or join one by its code or invite link. A room
// that has a password asks for it once the server says so, or before anything is sent where
// the link says so itself (`linkAsks`), which never joins without one.
//
// An invite link opened with a name remembered, and Settings' "Always ask" off, joins at once
// without the form (`straight`): when the page loads on one, and when the address changes to
// one while the lobby waits with that name in the form. Never on the way back from a room, so
// one that fails cannot loop.

import {canWatch, codecHelp, mayShareScreen, settingsAddress} from '../browser.js';
import {engine} from '../engine/index.js';
import {cleanName, cleanRoomCode, linkAsks, validRoomCode} from '../net/protocol.js';
import {errorText} from '../room.js';
import {settings} from '../settings.js';
import {onTv} from '../tv.js';
import {$, el} from './dom.js';
import {toast} from './toast.js';

// The name a TV joins as until someone gives it another: typing with a remote is slow.
const TV_NAME = 'TV';
const remembered = () => cleanName(settings.get('name')) || (onTv ? TV_NAME : '');
const NEEDS_PASSWORD = ['password_required', 'wrong_password', 'try_later'];
// The refusals that are about the code, which the person then changes.
const WRONG_CODE = ['room_not_found', 'invalid_join'];

export class Lobby {
	// `enter({name, room, password, straight})` joins or creates and resolves once in the room;
	// it rejects with an Error whose message is the server's reason. `straight` is true for a
	// join no one pressed a button for.
	constructor(enter) {
		this.enter = enter;
		this.root = $('lobby');
		this.form = $('lobby-form');
		this.name = $('lobby-name');
		this.code = $('lobby-code');
		this.password = $('lobby-password');
		this.error = $('lobby-error');
		this.join = $('lobby-join');
		this.create = $('lobby-create');
		this.busy = false;
		this.invited = '';
		// Asked before every join: resolves false when the person did not agree to the room rules
		// (rules.js; set in main.js).
		this.gate = null;
		// Whether the link the lobby is on says its room has a password.
		this.linked = false;
		this.name.value = remembered();
		this.form.addEventListener('submit', (event) => {
			event.preventDefault();
			this.submit(true);
		});
		this.create.addEventListener('click', () => this.submit(false));
		$('lobby-other').addEventListener('click', () => this.invite(''));
		this.code.addEventListener('input', () => {
			this.linked = linkAsks(this.code.value);
			this.askPassword(this.linked);
			this.say('');
		});
		// An invite link opened in this tab while the lobby waits is opened as a link is. With
		// another name typed in the form than the one remembered, the person is in the middle
		// of saying who they are: the link fills the form in and they press Join.
		window.addEventListener('hashchange', () => {
			if (this.root.hidden || this.busy) return;
			this.invite(cleanRoomCode(location.hash), linkAsks(location.hash));
			if (cleanName(this.name.value) === remembered()) this.straight();
		});
		// A browser that cannot even watch is turned away; one that can do everything but share
		// a screen is told so before it joins, and one that cannot decode AV1 what its watching
		// large costs the room.
		if (!canWatch) {
			$('lobby-unsupported').hidden = false;
			this.join.disabled = true;
			this.create.disabled = true;
		} else if (!mayShareScreen) {
			$('lobby-no-screen').hidden = false;
		}
		if (canWatch) {
			engine.decodesStrong().then((able) => { $('lobby-no-av1').hidden = able; });
		}
		this.codecHelp();
	}

	// What the person could do so that this browser uses the stronger codecs, where there is
	// something (browser.js's `codecFix`): Edge on Windows is offered Microsoft's HEVC
	// extensions, by a link that opens the Store on them, and a browser whose graphics
	// acceleration is off is told where its switch is. Each can be put away for good.
	codecHelp() {
		const notices = {hevc: $('lobby-get-hevc'), gpu: $('lobby-gpu-off')};
		const show = (fix) => {
			for (const [name, notice] of Object.entries(notices)) notice.hidden = name !== fix;
		};
		const address = settingsAddress(navigator);
		$('lobby-gpu-address').textContent = address;
		$('lobby-gpu-copy').addEventListener('click', async () => {
			try {
				await navigator.clipboard.writeText(address);
				toast('Address copied. Paste it into a new tab.');
			} catch (e) {
				// No clipboard here (an insecure page, or the browser said no): show it to copy.
				window.prompt('Copy this address into a new tab:', address);
			}
		});
		for (const hide of this.root.querySelectorAll('.notice-hide')) {
			hide.addEventListener('click', () => {
				settings.set('codecHelp', false);
				show('');
			});
		}
		if (settings.get('codecHelp')) codecHelp.then(show);
	}

	// Shows the lobby, with `message` if the person was just sent back here. `opened` is true
	// when the page was opened rather than sent back: an invite link then may join at once.
	show(message, opened = false) {
		this.root.hidden = false;
		this.setBusy(false);
		this.joining(null);
		this.invite(cleanRoomCode(location.hash), linkAsks(location.hash));
		this.say(message || '');
		if (opened && this.straight()) return;
		// A TV that can't play streams starts on the way to what would change that, where it has
		// one (ui/tv-view.js).
		const update = $('lobby-update');
		const next = this.linked ? this.password : this.invited ? this.join : this.code;
		(!update.hidden ? update : this.name.value ? next : this.name).focus();
	}

	// The name changed in Settings.
	rename(name) {
		this.name.value = name;
	}

	// Joins the invited room under the remembered name, without asking, where the person has
	// not asked to be asked. Returns whether it started.
	straight() {
		const name = remembered();
		if (!this.invited || this.linked || !name || settings.get('askName') || !canWatch || this.busy) return false;
		this.name.value = name;
		this.attempt({name, room: this.invited, password: '', asking: false, straight: true});
		return true;
	}

	// While joining straight from a link: one line saying where to and as whom, in place of the
	// form. Null puts the form back.
	joining(where) {
		const line = $('lobby-joining');
		line.hidden = !where;
		this.form.hidden = !!where;
		$('lobby-tagline').hidden = !!where;
		if (where) {
			line.replaceChildren('Joining room ', el('code', {text: where.room}), ' as ',
				el('strong', {text: where.name}), '…');
		}
	}

	hide() {
		this.root.hidden = true;
		this.password.value = '';
		this.askPassword(false);
	}

	// An invite link's room: the form becomes "join this room", with creating one a step away.
	// `linked` where the link says the room has a password.
	invite(code, linked = false) {
		this.invited = validRoomCode(code) ? code : '';
		$('lobby-invited').hidden = !this.invited;
		$('lobby-invited-code').textContent = this.invited;
		$('lobby-code-field').hidden = !!this.invited;
		$('lobby-or').hidden = !!this.invited;
		this.create.hidden = !!this.invited;
		this.join.textContent = this.invited ? `Join room ${this.invited}` : 'Join room';
		if (this.invited) this.code.value = this.invited;
		else if (location.hash) history.replaceState(null, '', location.pathname + location.search);
		this.linked = !!this.invited && linked;
		this.askPassword(this.linked);
	}

	askPassword(on) {
		$('lobby-password-field').hidden = !on;
		// On a TV the password takes the tagline's place, so that all of it still fits the screen.
		this.root.classList.toggle('asking', on);
		$('lobby-link-password').hidden = !(on && this.linked);
		if (!on) this.password.value = '';
	}

	say(text) {
		this.error.textContent = text;
		this.error.hidden = !text;
	}

	setBusy(busy) {
		this.busy = busy;
		this.join.disabled = busy || !canWatch;
		this.create.disabled = busy || !canWatch;
	}

	async submit(joining) {
		if (this.busy || !canWatch) return;
		const name = cleanName(this.name.value);
		if (!name) {
			this.say('Enter a name so people know who you are.');
			this.name.focus();
			return;
		}
		const room = joining ? cleanRoomCode(this.invited || this.code.value) : '';
		if (joining && !validRoomCode(room)) {
			// A remote pastes nothing.
			this.say(onTv ? 'Enter the room code.'
				: 'Enter the room code or paste the invite link you were sent.');
			this.code.focus();
			return;
		}
		const asking = !$('lobby-password-field').hidden;
		if (joining && asking && !this.password.value) {
			this.say('Enter the room password.');
			this.password.focus();
			return;
		}
		await this.attempt({name, room, password: joining && asking ? this.password.value : '',
			asking});
	}

	// Joins `room` (or with '' creates one) as `name`. A join straight from a link that fails
	// shows the form, asking for what is missing.
	async attempt({name, room, password, asking, straight = false}) {
		const joining = !!room;
		if (this.gate && !await this.gate()) {
			// Back from the rules of a join nobody pressed a button for: the form, as after a refusal.
			if (straight) this.join.focus();
			return;
		}
		settings.set('name', name);
		this.say('');
		// The button that was pressed loses the focus while it can't be pressed.
		const from = document.activeElement;
		this.setBusy(true);
		if (straight) this.joining({room, name});
		try {
			await this.enter({name, room, password, straight});
		} catch (error) {
			const reason = error && error.message;
			// A paste brings spaces along, which don't count against anyone.
			const trimmed = password.trim();
			if (reason === 'wrong_password' && trimmed && trimmed !== password) {
				return this.attempt({name, room, password: trimmed, asking, straight});
			}
			this.setBusy(false);
			this.joining(null);
			if (joining && NEEDS_PASSWORD.includes(reason)) {
				this.askPassword(true);
				this.password.focus();
				// The first ask is a question, not a mistake.
				this.say(reason === 'password_required' && !asking ? '' : errorText(reason));
				return;
			}
			this.say(errorText(reason));
			// The focus goes where the person carries on: a keyboard or a remote can't act without one.
			if (joining && WRONG_CODE.includes(reason) && !this.invited) this.code.focus();
			else if (straight) this.join.focus();
			else if (from && this.root.contains(from)) from.focus();
		}
	}
}
