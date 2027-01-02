// One poll in the chat: its question, a button for each choice with its count and a bar, the box
// for a choice of one's own, and the line under them. Its nodes are made once and updated in
// place, so the focus, and what someone is typing, stay while the room votes. No name is ever
// shown beside a vote or a choice.

import {MAX_CHOICES, cleanChoice, counts, findChoice, timeUp} from '../polls.js';
import {el, icon, set} from './dom.js';

const votesWords = (count) => (count === 1 ? '1 vote' : `${count} votes`);

// The time left, m:ss; with `still` (reduced motion) it changes every ten seconds.
const clockWords = (ms, still) => {
	const seconds = still ? Math.ceil(ms / 10000) * 10 : Math.ceil(ms / 1000);
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

// The line under the choices.
export const footWords = (poll, now, still = false) => {
	const total = counts(poll).reduce((sum, count) => sum + count, 0);
	// Closed, with a vote from before perhaps still to open.
	if (poll.closing) return 'Closing…';
	if (poll.closed) return `Closed · ${total ? votesWords(total) : 'no votes'}`;
	if (timeUp(poll, now)) return 'Closing…';
	const left = poll.mineEnds ? ` · closes in ${clockWords(poll.mineEnds - now, still)}` : '';
	return `${votesWords(total)}${left}`;
};

let made = 0;

export class PollView {
	// `chat` is the room's Chat (chat.js), and `message` the one carrying the poll.
	constructor(chat, message) {
		this.chat = chat;
		this.message = message;
		this.buttons = [];
		// The choice this person added and has not seen passed back.
		this.adding = null;
		const id = `chat-poll-${++made}`;
		this.question = el('p', {id, className: 'chat-poll-question'});
		this.group = el('div', {className: 'chat-poll-choices', role: 'group',
			'aria-labelledby': id});
		this.addButton = el('button', {type: 'button', className: 'chat-poll-add',
			'aria-label': 'Add your own choice', text: '+ Add your own choice',
			on: {click: () => this.writing(true)}});
		this.input = el('input', {type: 'text', autocomplete: 'off',
			'aria-label': 'Your own choice', on: {
				keydown: (event) => this.key(event),
				input: () => this.wrong(''),
			}});
		this.confirm = el('button', {type: 'button', className: 'button', text: 'Add',
			on: {click: () => this.add()}});
		this.cancel = el('button', {type: 'button', className: 'button quiet', text: 'Cancel',
			on: {click: () => this.stop(true)}});
		this.error = el('p', {id: `${id}-error`, className: 'error', role: 'alert', hidden: true});
		this.box = el('div', {className: 'chat-poll-box', hidden: true}, this.input,
			el('div', {className: 'chat-poll-actions'}, this.confirm, this.cancel), this.error);
		this.foot = el('span', {className: 'chat-poll-count'});
		this.close = el('button', {type: 'button', className: 'link chat-poll-close',
			text: 'Close poll', on: {click: () => this.closing()}});
		this.line = el('p', {className: 'chat-poll-line', hidden: true});
		this.node = el('div', {className: 'chat-poll', 'aria-live': 'off', tabIndex: -1},
			this.question, this.group, this.addButton, this.box,
			el('div', {className: 'chat-poll-foot'}, this.foot, this.close), this.line);
	}

	// What a rejoin, which makes the poll's nodes anew, keeps: a choice half written.
	kept() {
		return this.box.hidden ? null : {text: this.input.value, adding: this.adding};
	}

	restore({text, adding}) {
		this.box.hidden = false;
		this.addButton.hidden = true;
		this.input.value = text;
		this.adding = adding;
	}

	get id() {
		return this.message.id;
	}

	key(event) {
		if (event.isComposing) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			this.add();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			// Not also the way out of a full window (immersive.js).
			event.stopPropagation();
			this.stop(true);
		}
	}

	press(index) {
		const button = this.buttons[index];
		if (button.getAttribute('aria-disabled') === 'true') return;
		this.chat.vote(this.id, this.message.poll.choices[index]);
		this.update(this.now, this.still);
	}

	// Opens the box for a choice of one's own.
	writing() {
		if (this.addButton.getAttribute('aria-disabled') === 'true') return;
		this.box.hidden = false;
		this.addButton.hidden = true;
		this.input.value = '';
		this.wrong('');
		this.input.focus();
	}

	// Closes it; `back` gives the focus to the button that opened it.
	stop(back) {
		const held = this.box.contains(document.activeElement);
		this.box.hidden = true;
		this.adding = null;
		this.update(this.now, this.still);
		if (back && held && !this.addButton.hidden) this.addButton.focus();
		else if (held) this.node.focus({preventScroll: true});
	}

	add() {
		if (this.adding || this.confirm.getAttribute('aria-disabled') === 'true') return;
		const text = this.input.value;
		const result = this.chat.vote(this.id, text);
		if (result === 'long') this.wrong('A choice holds 60 characters.');
		else if (result === '') this.adding = text;
		else if (result === 'same') {
			const index = findChoice(this.message.poll, cleanChoice(text));
			this.stop(false);
			if (this.buttons[index]) this.buttons[index].focus();
		} else if (result === 'full') this.stop(false);
		this.update(this.now, this.still);
	}

	wrong(words) {
		set(this.error, 'textContent', words);
		set(this.error, 'hidden', !words);
		if (words) {
			this.input.setAttribute('aria-invalid', 'true');
			this.input.setAttribute('aria-describedby', this.error.id);
		} else {
			this.input.removeAttribute('aria-invalid');
			this.input.removeAttribute('aria-describedby');
		}
	}

	closing() {
		this.chat.close(this.id);
		this.update(this.now, this.still);
	}

	choice(index) {
		const button = el('button', {type: 'button', className: 'chat-choice',
			on: {click: () => this.press(index)}},
		el('span', {className: 'chat-choice-bar', 'aria-hidden': 'true'}), icon('check'),
		el('span', {className: 'chat-choice-text'}), el('span', {className: 'chat-choice-count'}));
		this.buttons.push(button);
		this.group.append(button);
		return button;
	}

	// Brings the nodes in line with the poll. `now` is Date.now's time, and `still` whether
	// motion is to be reduced.
	update(now = Date.now(), still = false) {
		this.now = now;
		this.still = still;
		const chat = this.chat, poll = this.message.poll;
		const each = counts(poll), total = each.reduce((sum, count) => sum + count, 0);
		const mine = poll.votes[chat.env.person.id];
		const open = !poll.closed && !timeUp(poll, now);
		const can = chat.canVote(this.message);
		const pending = poll.pending ? findChoice(poll, poll.pending.choice) : -1;
		// What was added is here: the box goes, and the focus to the new choice.
		let added = -1;
		if (this.adding !== null) {
			if (!poll.pending && mine && poll.choices[mine[1]]
				&& findChoice(poll, cleanChoice(this.adding)) === mine[1]) added = mine[1];
			else if (!poll.pending) this.adding = null;
		}
		set(this.question, 'textContent', poll.question);
		while (this.buttons.length < poll.choices.length) this.choice(this.buttons.length);
		while (this.buttons.length > poll.choices.length) this.buttons.pop().remove();
		this.buttons.forEach((button, index) => {
			const [bar, check, text, count] = button.children;
			const own = !!mine && mine[1] === index;
			set(text, 'textContent', poll.choices[index]);
			set(count, 'textContent', String(each[index]));
			const width = total ? `${each[index] / total * 100}%` : '0%';
			if (bar.style.width !== width) bar.style.width = width;
			check.classList.toggle('shown', own);
			button.classList.toggle('mine', own);
			button.classList.toggle('pending', pending === index);
			button.setAttribute('aria-pressed', String(own));
			button.setAttribute('aria-label', `${poll.choices[index]}, ${votesWords(each[index])}`);
			button.setAttribute('aria-disabled', String(!can));
		});
		const held = document.activeElement;
		const addable = poll.others && open && poll.choices.length < MAX_CHOICES;
		// What has the focus and goes away leaves it to the poll, never to the page.
		const goes = (node, gone) => {
			if (gone && held && node.contains(held)) this.node.focus({preventScroll: true});
		};
		if (added >= 0) {
			const focused = this.box.contains(held);
			this.box.hidden = true;
			this.adding = null;
			if (focused) this.buttons[added].focus();
		}
		if (!this.box.hidden && !addable) {
			goes(this.box, true);
			this.box.hidden = true;
			this.adding = null;
		}
		const showAdd = addable && this.box.hidden;
		goes(this.addButton, !showAdd);
		set(this.addButton, 'hidden', !showAdd);
		this.addButton.setAttribute('aria-disabled', String(!can));
		this.confirm.setAttribute('aria-disabled', String(!can));
		this.input.readOnly = this.adding !== null;
		const closes = !poll.closed && chat.mine(this.message);
		goes(this.close, !closes);
		set(this.close, 'hidden', !closes);
		this.close.setAttribute('aria-label', `Close poll: ${poll.question}`);
		this.close.setAttribute('aria-disabled', String(!chat.ready));
		set(this.foot, 'textContent', footWords(poll, now, still));
		const line = chat.lines.get(this.id) || '';
		set(this.line, 'textContent', line);
		set(this.line, 'hidden', !line);
	}
}
