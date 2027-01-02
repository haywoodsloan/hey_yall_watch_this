// The dialog `/poll` opens: the question, the choices, whether others may add theirs, and the
// timer. What is in it is the draft: Cancel keeps it, and posting, leaving the room, or a reload
// clears it. Post keeps the dialog open, its boxes locked, until the server passes the poll
// back. A refused one stays with why, or, closed meanwhile, comes back as the draft unless
// another was started.

import {ERROR_TEXT} from '../net/protocol.js';
import {MAX_CHOICES, checkDraft} from '../polls.js';
import {$, el, set} from './dom.js';

const EMPTY = {question: '', choices: [''], others: false, timer: 'off', minutes: ''};

export class PollForm {
	// `post(poll)` sends it and gives its id, '' while it cannot; `done()` takes the focus back
	// once the dialog closes; `failed(words)` says why a poll whose dialog had closed was refused.
	constructor({post, done, failed}) {
		this.send = post;
		this.failed = failed;
		this.dialog = $('poll-dialog');
		this.question = $('poll-question');
		this.list = $('poll-choices');
		this.minutes = $('poll-minutes');
		this.others = $('poll-others');
		this.timers = [...this.dialog.querySelectorAll('input[name="poll-timer"]')];
		this.error = $('poll-error');
		this.status = $('poll-status');
		this.cancel = $('poll-cancel');
		this.button = $('poll-post');
		this.ready = false;
		// The poll on its way with the dialog open, {id, draft}, and those closed over one.
		this.posting = null;
		this.sent = new Map();
		// The box with a problem.
		this.bad = null;
		this.fill(EMPTY);
		$('poll-form').addEventListener('submit', (event) => {
			event.preventDefault();
			this.post();
		});
		this.cancel.addEventListener('click', () => {
			this.leave();
			this.dialog.close();
		});
		// Escape. The browser says `close` a moment after, too late for a refusal meanwhile.
		this.dialog.addEventListener('cancel', () => this.leave());
		this.dialog.addEventListener('close', () => {
			if (this.dialog.open) return;
			this.leave();
			$('poll-toasts').replaceChildren();
			done();
		});
		this.dialog.addEventListener('keydown', (event) => this.key(event));
		this.dialog.addEventListener('input', (event) => {
			if (event.target === this.bad) this.unmark();
			if (event.target.parentNode === this.list) this.choices();
		});
		this.others.addEventListener('click', () => {
			this.others.setAttribute('aria-checked', String(!this.asking));
		});
		for (const radio of this.timers) radio.addEventListener('change', () => this.custom());
	}

	// Closed over a poll on its way: it may still arrive, so the form starts afresh.
	leave() {
		if (!this.posting) return;
		this.sent.set(this.posting.id, this.posting.draft);
		this.posting = null;
		this.fill(EMPTY);
		this.lock(false);
	}

	get asking() {
		return this.others.getAttribute('aria-checked') === 'true';
	}

	get boxes() {
		return [...this.list.children];
	}

	draft() {
		return {question: this.question.value, choices: this.boxes.map((box) => box.value),
			others: this.asking, timer: this.timers.find((radio) => radio.checked).value,
			minutes: this.minutes.value};
	}

	fill({question, choices, others, timer, minutes}) {
		this.unmark();
		this.question.value = question;
		this.list.replaceChildren(...choices.map((value) => this.box(value)));
		this.choices();
		this.others.setAttribute('aria-checked', String(others));
		for (const radio of this.timers) radio.checked = radio.value === timer;
		this.minutes.value = minutes;
		this.custom();
	}

	box(value = '') {
		return el('input', {type: 'text', value, autocomplete: 'off'});
	}

	// One empty box at the end, until there are MAX_CHOICES, and each box's name.
	choices() {
		let boxes = this.boxes;
		while (boxes.length > 1 && !boxes.at(-1).value && !boxes.at(-2).value
			&& document.activeElement !== boxes.at(-1)) {
			boxes.at(-1).remove();
			boxes = this.boxes;
		}
		if (boxes.length < MAX_CHOICES && (!boxes.length || boxes.at(-1).value)) {
			this.list.append(this.box());
		}
		this.boxes.forEach((box, index) => {
			box.setAttribute('aria-label', `Choice ${index + 1}`);
			set(box, 'placeholder', box.value || index < this.boxes.length - 1 ? ''
				: 'Add a choice');
		});
	}

	custom() {
		set($('poll-custom'), 'hidden', !this.timers.some((radio) => radio.checked
			&& radio.value === 'custom'));
	}

	// Enter in a text box goes to the next one, and never posts.
	key(event) {
		if (event.key !== 'Enter' || event.isComposing || !event.target.matches('input')) return;
		if (event.target.type !== 'text') {
			event.preventDefault();
			return;
		}
		event.preventDefault();
		const boxes = [this.question, ...this.boxes];
		if (!$('poll-custom').hidden) boxes.push(this.minutes);
		const next = boxes[boxes.indexOf(event.target) + 1];
		if (next) next.focus();
	}

	// Opens the dialog, with `question` in place of the draft's where one is given.
	open(question = '') {
		if (question) {
			this.question.value = question;
			this.unmark();
		}
		if (!this.dialog.open) this.dialog.showModal();
		this.question.focus();
	}

	// Whether the room can be sent to now.
	render(ready) {
		this.ready = ready;
		this.off(!ready || !!this.posting);
	}

	post() {
		if (this.posting || !this.ready) return;
		this.unmark();
		const draft = this.draft();
		const {poll, problem, field} = checkDraft(draft);
		if (problem) {
			const box = field === 'question' ? this.question
				: field === 'minutes' ? this.minutes : this.boxes[field];
			this.say(problem);
			this.bad = box;
			box.setAttribute('aria-invalid', 'true');
			box.setAttribute('aria-describedby', 'poll-error');
			box.focus();
			return;
		}
		const id = this.send(poll);
		if (!id) return;
		this.posting = {id, draft};
		this.lock(true);
	}

	lock(on) {
		for (const box of [this.question, this.minutes, ...this.boxes]) box.readOnly = on;
		for (const control of [this.others, ...this.timers]) control.disabled = on;
		set(this.status, 'textContent', on ? 'Posting…' : '');
		set(this.cancel, 'textContent', on ? 'Close' : 'Cancel');
		this.off(on || !this.ready);
	}

	// Post looks and reads as off, and keeps the focus it has (`post` does nothing then).
	off(on) {
		this.button.setAttribute('aria-disabled', String(on));
	}

	say(words) {
		set(this.error, 'textContent', words);
		set(this.error, 'hidden', !words);
	}

	unmark() {
		this.say('');
		if (!this.bad) return;
		this.bad.removeAttribute('aria-invalid');
		this.bad.removeAttribute('aria-describedby');
		this.bad = null;
	}

	// The server passed poll `id` back.
	posted(id) {
		this.sent.delete(id);
		if (!this.posting || this.posting.id !== id) return;
		this.posting = null;
		this.lock(false);
		this.fill(EMPTY);
		this.dialog.close();
	}

	// It did not take poll `id`.
	refused(reason, id) {
		const words = ERROR_TEXT[reason] || ERROR_TEXT.unreachable;
		if (this.posting && this.posting.id === id) {
			this.posting = null;
			this.lock(false);
			this.say(words);
			return;
		}
		const draft = this.sent.get(id);
		this.sent.delete(id);
		if (draft && JSON.stringify(this.draft()) === JSON.stringify(EMPTY)) this.fill(draft);
		this.failed(words);
	}

	// The room is left: nothing is kept.
	reset() {
		this.posting = null;
		this.sent.clear();
		this.lock(false);
		this.fill(EMPTY);
		if (this.dialog.open) this.dialog.close();
	}
}
