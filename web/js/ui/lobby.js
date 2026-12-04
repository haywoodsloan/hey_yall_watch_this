// The front page: a name, then create a room or join one by its code or invite link. A room
// that has a password asks for it once the server says so.

import {canWatch, mayShareScreen} from '../browser.js';
import {cleanName, cleanRoomCode, validRoomCode} from '../net/protocol.js';
import {errorText} from '../room.js';
import {settings} from '../settings.js';
import {$} from './dom.js';

const NEEDS_PASSWORD = ['password_required', 'wrong_password', 'try_later'];

export class Lobby {
	// `enter({name, room, password})` joins or creates and resolves once in the room; it
	// rejects with an Error whose message is the server's reason.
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
		this.name.value = settings.get('name');
		this.form.addEventListener('submit', (event) => {
			event.preventDefault();
			this.submit(true);
		});
		this.create.addEventListener('click', () => this.submit(false));
		$('lobby-other').addEventListener('click', () => this.invite(''));
		this.code.addEventListener('input', () => {
			this.askPassword(false);
			this.say('');
		});
		window.addEventListener('hashchange', () => {
			if (!this.root.hidden) this.invite(cleanRoomCode(location.hash));
		});
		// A browser that cannot even watch is turned away; one that can do everything but share
		// a screen is told so before it joins.
		if (!canWatch) {
			$('lobby-unsupported').hidden = false;
			this.join.disabled = true;
			this.create.disabled = true;
		} else if (!mayShareScreen) {
			$('lobby-no-screen').hidden = false;
		}
	}

	// Shows the lobby, with `message` if the person was just sent back here.
	show(message) {
		this.root.hidden = false;
		this.setBusy(false);
		this.invite(cleanRoomCode(location.hash));
		this.say(message || '');
		(this.name.value ? (this.invited ? this.join : this.code) : this.name).focus();
	}

	hide() {
		this.root.hidden = true;
		this.password.value = '';
		this.askPassword(false);
	}

	// An invite link's room: the form becomes "join this room", with creating one a step away.
	invite(code) {
		this.invited = validRoomCode(code) ? code : '';
		$('lobby-invited').hidden = !this.invited;
		$('lobby-invited-code').textContent = this.invited;
		$('lobby-code-field').hidden = !!this.invited;
		$('lobby-or').hidden = !!this.invited;
		this.create.hidden = !!this.invited;
		this.join.textContent = this.invited ? `Join room ${this.invited}` : 'Join room';
		if (this.invited) this.code.value = this.invited;
		else if (location.hash) history.replaceState(null, '', location.pathname + location.search);
		this.askPassword(false);
	}

	askPassword(on) {
		$('lobby-password-field').hidden = !on;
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
			this.say('Enter the room code or paste the invite link you were sent.');
			this.code.focus();
			return;
		}
		const asking = !$('lobby-password-field').hidden;
		if (joining && asking && !this.password.value) {
			this.say('Enter the room password.');
			this.password.focus();
			return;
		}
		settings.set('name', name);
		this.say('');
		this.setBusy(true);
		try {
			await this.enter({name, room, password: joining && asking ? this.password.value : ''});
		} catch (error) {
			const reason = error && error.message;
			this.setBusy(false);
			if (joining && NEEDS_PASSWORD.includes(reason)) {
				this.askPassword(true);
				this.password.focus();
				// The first ask is a question, not a mistake.
				this.say(reason === 'password_required' && !asking ? '' : errorText(reason));
				return;
			}
			this.say(errorText(reason));
		}
	}
}
