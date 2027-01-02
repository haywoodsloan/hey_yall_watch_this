// The form behind Settings' "Report an issue or feedback": what the person writes becomes an
// issue on GitHub (feedback.js), with their connection details unless they turn that off. It opens
// over Settings. What was written stays in it until it's sent, so closing it loses nothing.

import {FEEDBACK_URL} from '../config.js';
import {formAddress, sendNote} from '../feedback.js';
import {MAX_FEEDBACK_LENGTH} from '../net/protocol.js';
import {browserName} from '../report.js';
import {$, set} from './dom.js';
import {addSwitch} from './settings-dialog.js';

const LABELS = {problem: 'What went wrong?', idea: 'What\'s on your mind?'};
const IN_ROOM = 'Your browser, and how each stream reached you. No names and no room code.';
const IN_LOBBY = 'Which browser and system you use.';
const EMPTY = 'Write something first.';

export class FeedbackDialog {
	// `room()` is the room this page is in, or null.
	constructor({room}) {
		this.room = room;
		this.dialog = $('feedback-dialog');
		this.text = $('feedback-text');
		this.withDetails = true;
		// The details as they were when the form was opened, soon after whatever went wrong.
		this.details = '';
		this.inRoom = false;
		this.sending = false;
		this.sent = false;
		this.text.maxLength = MAX_FEEDBACK_LENGTH;
		this.switch = addSwitch($('feedback-details'), {
			id: 'feedback-with-details',
			label: 'Include connection details',
			note: () => (this.inRoom ? IN_ROOM : IN_LOBBY),
			get: () => this.withDetails,
			set: (on) => { this.withDetails = on; },
		});
		$('feedback-form').addEventListener('submit', (event) => {
			event.preventDefault();
			if (this.sent) this.dialog.close();
			else this.send();
		});
		$('feedback-cancel').addEventListener('click', () => this.dialog.close());
		for (const choice of this.choices()) choice.addEventListener('change', () => this.show());
		this.text.addEventListener('input', () => this.fail(''));
		// Filled in as it's followed, so it has what was written last.
		$('feedback-github').addEventListener('click', (event) => {
			event.currentTarget.href = formAddress(this.note());
		});
	}

	choices() {
		return [...this.dialog.querySelectorAll('input[name="feedback-kind"]')];
	}

	note() {
		return {kind: this.choices().find((choice) => choice.checked).value, text: this.text.value,
			details: this.withDetails ? this.details : ''};
	}

	open() {
		if (this.dialog.open) return;
		const room = this.room();
		this.inRoom = !!room;
		this.details = room ? room.report() : `${browserName()}. Not in a room.`;
		this.sent = false;
		this.fail('');
		this.switch.refresh();
		this.show();
		this.dialog.showModal();
		this.text.focus();
	}

	async send() {
		if (this.sending) return;
		if (!this.text.value.trim()) {
			this.fail(EMPTY);
			this.text.focus();
			return;
		}
		this.sending = true;
		this.fail('');
		this.show();
		const {url, error} = await sendNote(this.note(), FEEDBACK_URL);
		this.sending = false;
		if (url) {
			this.sent = true;
			this.text.value = '';
			$('feedback-issue').href = url;
		} else this.fail(error, true);
		this.show();
		if (this.sent && this.dialog.open) $('feedback-send').focus();
	}

	// Says what is wrong, with GitHub's own form as the way around it where there is one.
	fail(words, around = false) {
		set($('feedback-error-text'), 'textContent', words);
		set($('feedback-around'), 'hidden', !around);
		set($('feedback-error'), 'hidden', !words);
	}

	show() {
		const kind = this.note().kind;
		set($('feedback-label'), 'textContent', LABELS[kind]);
		set($('feedback-writing'), 'hidden', this.sent);
		set($('feedback-sent'), 'hidden', !this.sent);
		set($('feedback-cancel'), 'hidden', this.sent);
		set(this.text, 'readOnly', this.sending);
		const send = $('feedback-send');
		set(send, 'disabled', this.sending);
		set(send, 'textContent', this.sent ? 'Done' : this.sending ? 'Sending…' : 'Send');
	}
}
