// What the stage asks a page that waits for the room's password (`room.keys.waiting`): to type
// it. It is part of the page, not a dialog, and never takes the focus, so someone typing a
// message keeps their place. Once the wait ends, whoever was in it is put on the screens, and
// it is said.

import {$, set} from './dom.js';
import {toast} from './toast.js';

const WRONG = 'That password didn\'t open the room. Check it with the room owner, outside this '
	+ 'room.';
const AGAIN = `${WRONG} If it's right, leave the room. Its connection may not be safe.`;

// The question's words and which of its parts show. `removed` is that the newest box opens with
// no password, `had` that this page was in the room before it had to ask, `box` that there is
// something to try a password on, and `tries` how many did not fit.
export const questionWords = ({owner, tv, removed, had, box, tries}) => {
	const [title, text] = owner
		? ['You\'re the room owner now', 'Type the room password to carry on, or set a new one.']
		: removed ? ['The password may have been removed',
			'Ask the room owner for a new invite link, outside this room. Then leave and open it.']
			: [had ? 'This room has a new password' : 'This room has a password',
				'Type it to keep watching and talking. Your mic and screen are paused until you do.'];
	return {title, text, field: box, setNew: owner && !tv,
		error: !tries ? '' : tries === 1 ? WRONG : AGAIN};
};

export class PasswordQuestion {
	// `setNew` opens the owner's dialog.
	constructor({tv, setNew}) {
		this.tv = tv;
		this.form = $('password-question');
		this.input = $('question-input');
		this.button = $('question-continue');
		this.room = null;
		this.asking = false;
		this.tries = 0;
		this.checking = false;
		// {here} once the wait ended during a try, until the try says what ended it.
		this.ended = null;
		this.form.addEventListener('submit', (event) => {
			event.preventDefault();
			this.submit();
		});
		$('question-new').addEventListener('click', setNew);
	}

	open(room) {
		this.room = room;
		this.tries = 0;
		this.checking = false;
		this.ended = null;
		this.input.value = '';
	}

	// Brings it in line with the room; true while it asks.
	render(room) {
		const waiting = room && room.keys && room.keys.waiting;
		// Read before the question goes, and the focus with it.
		const was = this.asking, here = this.form.contains(document.activeElement);
		this.asking = !!waiting;
		if (!waiting) {
			this.tries = 0;
			if (this.input.value) this.input.value = '';
		}
		const words = waiting ? questionWords({owner: room.isOwner, tv: this.tv,
			removed: waiting.removed, had: room.keys.had, box: !!waiting.box, tries: this.tries})
			: {title: '', text: '', field: false, setNew: false, error: ''};
		// The form stays on the page, empty, so that a screen reader hears words put into it.
		set(this.form, 'className', waiting ? 'empty password-question' : '');
		set($('question-icon'), 'hidden', !waiting);
		set($('question-title'), 'textContent', words.title);
		set($('question-text'), 'textContent', words.text);
		set($('question-field'), 'hidden', !words.field);
		set($('question-new'), 'hidden', !words.setNew);
		set(this.button, 'textContent', this.checking ? 'Checking…' : 'Continue');
		// Not `disabled`, which would drop the focus of whoever pressed it.
		this.button.setAttribute('aria-disabled', String(this.checking));
		const error = $('question-error'), shown = this.checking ? '' : words.error;
		set(error, 'textContent', shown);
		set(error, 'hidden', !shown);
		this.input.setAttribute('aria-invalid', String(!!shown));
		// Over. During a try, only its result says whether the typed password did that.
		if (was && !waiting && room) {
			if (this.checking) this.ended = {here};
			else if (here) this.done(here, false);
		}
		return this.asking;
	}

	async submit() {
		const room = this.room, text = this.input.value;
		if (!room || !text || this.checking) return;
		this.checking = true;
		this.render(room);
		let opened = false;
		try {
			opened = await room.typePassword(text);
		} finally {
			if (this.room === room) {
				if (opened) this.render(room);
				this.checking = false;
				if (!opened) this.tries++;
				this.render(room);
				// By the typed password, or by itself while someone was in the field.
				const ended = this.ended;
				this.ended = null;
				if (ended && (opened || ended.here)) this.done(ended.here, opened);
			}
		}
	}

	done(here, accepted) {
		toast(accepted ? 'Password accepted. You\'re back in the room.'
			: 'You\'re back in the room.');
		const at = document.activeElement;
		if (!here || !(at === document.body || this.form.contains(at))) return;
		// A TV's arrows start from nowhere.
		if (this.tv) at.blur();
		else $('stage').focus();
	}
}
