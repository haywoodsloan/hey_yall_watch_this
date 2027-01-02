// The topic line under the top bar (topic.js): its text and who wrote it, Edit, and the editor,
// which opens in the bar. With no topic there is no bar, only Add a topic in the top bar. In full
// screen the bar is hidden with the top bar; a hidden status line still says each change.
//
// Enter saves and Escape cancels; clicking away does neither, so a draft is never lost. Someone
// else's save while editing leaves the draft, and a line says who changed it.

import {noSignals} from '../pad.js';
import {MAX_TOPIC_LENGTH, cleanTopic} from '../topic.js';
import {$, set} from './dom.js';

const points = (text) => [...text].length;
// A held key acts once: the focus moves between the box and the buttons that open it.
const once = (event) => {
	if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
};

export class TopicBar {
	constructor() {
		this.room = null;
		this.add = $('room-topic-add');
		this.bar = $('topic');
		this.view = $('topic-view');
		this.text = $('topic-text');
		this.by = $('topic-by');
		this.edit = $('topic-edit');
		this.form = $('topic-form');
		this.input = $('topic-input');
		this.conflict = $('topic-conflict');
		this.cut = $('topic-cut');
		this.said = $('topic-said');
		this.editing = false;
		// The mark of the topic the editor opened on, and of the last one said aloud.
		this.from = '';
		this.announced = '';
		// Whether a topic with text was said here, so that its removal is worth saying.
		this.saidText = false;
		this.bind();
	}

	open(room) {
		this.room = room;
		this.editing = false;
		this.announced = '';
		this.saidText = false;
		this.said.textContent = '';
		this.render();
	}

	close() {
		this.room = null;
		this.editing = false;
		this.said.textContent = '';
	}

	bind() {
		this.add.addEventListener('click', () => this.startEditing());
		this.edit.addEventListener('click', () => this.startEditing());
		this.add.addEventListener('keydown', once);
		this.edit.addEventListener('keydown', once);
		$('topic-cancel').addEventListener('click', () => this.stopEditing());
		this.form.addEventListener('submit', (event) => {
			event.preventDefault();
			this.save();
		});
		const input = this.input;
		input.addEventListener('keydown', (event) => {
			if (event.isComposing || event.keyCode === 229) return;
			if (event.key === 'Enter') {
				event.preventDefault();
				if (!event.repeat) this.save();
			} else if (event.key === 'Escape') {
				event.preventDefault();
				// Not also the way out of a full window (immersive.js).
				event.stopPropagation();
				this.stopEditing();
			}
		});
		// The box stops at MAX_TOPIC_LENGTH characters, counted by code point, which `maxLength`
		// would not.
		input.addEventListener('beforeinput', (event) => {
			if (event.isComposing || !event.data) return;
			if (this.spare() < points(event.data)) event.preventDefault();
		});
		input.addEventListener('input', (event) => {
			set(this.cut, 'hidden', true);
			if (!event.isComposing) this.trim();
		});
		input.addEventListener('compositionend', () => this.trim());
		// An input joins the lines of a paste before any event sees them, so they are turned into
		// spaces here, and the text goes in so that undo takes it out again.
		input.addEventListener('paste', (event) => {
			event.preventDefault();
			const pasted = event.clipboardData.getData('text/plain')
				.replace(/\r\n|[\t\n\v\f\r\u0085\u2028\u2029]/g, ' ');
			const fits = [...pasted].slice(0, Math.max(0, this.spare())).join('');
			if (fits) document.execCommand('insertText', false, fits);
			set(this.cut, 'hidden', fits === pasted);
		});
	}

	// How many more characters the box takes, what is selected giving way.
	spare() {
		const {value, selectionStart, selectionEnd} = this.input;
		return MAX_TOPIC_LENGTH - points(value) + points(value.slice(selectionStart, selectionEnd));
	}

	trim() {
		const value = this.input.value;
		if (points(value) > MAX_TOPIC_LENGTH) {
			this.input.value = [...value].slice(0, MAX_TOPIC_LENGTH).join('');
		}
	}

	startEditing() {
		const room = this.room;
		if (!room) return;
		const topic = room.topic;
		this.editing = true;
		this.from = topic ? `${topic.rev}:${topic.by}` : '';
		this.input.value = topic ? topic.text : '';
		set(this.cut, 'hidden', true);
		this.render();
		this.input.focus();
	}

	save() {
		const room = this.room;
		if (!room || !this.editing) return;
		this.trim();
		room.saveTopic(cleanTopic(this.input.value));
		this.stopEditing();
	}

	// Closes the editor, with the focus on Edit, or on Add a topic where there is no topic.
	stopEditing() {
		this.editing = false;
		this.render();
		const topic = this.room && this.room.topic;
		(topic && topic.text ? this.edit : this.add).focus();
	}

	// Who wrote the topic, as this person reads it.
	writer(topic) {
		return topic.by === this.room.me ? 'you' : topic.name;
	}

	render() {
		const room = this.room;
		if (!room) return;
		const off = noSignals();
		const topic = off ? null : room.topic;
		const text = topic ? topic.text : '';
		// Read before anything is hidden, which drops the focus.
		const focus = document.activeElement;
		set(this.add, 'hidden', off || this.editing || !!text);
		set(this.bar, 'hidden', !this.editing && !text);
		set(this.view, 'hidden', this.editing);
		set(this.form, 'hidden', !this.editing);
		set(this.text, 'textContent', text);
		set(this.by, 'textContent', text ? `written by ${this.writer(topic)}` : '');
		// Someone else added or removed the topic under the focus: it moves to the other button.
		if (!this.editing && focus === this.add && text) this.edit.focus();
		else if (!this.editing && focus === this.edit && !text && !off) this.add.focus();
		const mark = topic ? `${topic.rev}:${topic.by}` : '';
		const changed = this.editing && mark !== this.from && topic.by !== room.me;
		set(this.conflict, 'hidden', !changed);
		set(this.conflict, 'textContent', !changed ? '' : text
			? `${topic.name} changed the topic: ${text}` : `${topic.name} removed the topic.`);
		if (mark !== this.announced) {
			this.announced = mark;
			if (text) this.said.textContent = `Topic: ${text}, written by ${this.writer(topic)}`;
			else if (this.saidText) this.said.textContent = 'The topic was removed.';
			this.saidText = !!text;
		}
	}
}
