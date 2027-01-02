// The slash commands a chat message may start with, and the list of them that opens over the
// chat's box while one is being typed: `/` alone lists every one, and each letter after it keeps
// those that start so. Up and Down move through the list, Tab, Enter, or a press writes the marked
// one in the box, and Escape puts the list away until the text changes.
//
// The focus stays in the box throughout: the list is a listbox the box names
// (`aria-activedescendant`). The reading commands are speech.js's `ttsCommand` (one added there
// needs its line in COMMANDS here), and the status commands are `statusCommand` below. A status
// command without a message, and `/poll`, typed in full, is run by one Enter though the list is
// open.

import {STATUSES, statusMessage} from '../status.js';
import {el, set} from './dom.js';

// Every command, in the order listed. One with `after` only counts behind that command, so
// picked on its own it brings that one along.
export const COMMANDS = [
	{name: '/tts', note: 'Read the message aloud to everyone'},
	{name: '/code-aloud', after: '/tts', note: 'With /tts, read its code blocks too'},
	{name: '/poll', note: 'Ask the room a question'},
	...STATUSES.slice(1).map(({command, label}) => ({name: command,
		note: `Set your status to ${label}`, status: true})),
	{name: '/status', note: 'Set a status of your own', status: true},
	{name: STATUSES[0].command, note: `Set your status to ${STATUSES[0].label}`, status: true},
];

const WHOLE = new Map(STATUSES.map(({code, command}) => [command, code]));

// Whether `text` is a command that takes no message, typed in full and alone.
export const messageless = (text) => WHOLE.has(text.trim().toLowerCase())
	|| text.trim().toLowerCase() === '/poll';

// What `text` does as `/poll`: {question}, what follows it on one line, or null for a message.
export const pollCommand = (text) => {
	const command = /^\s*\/poll(?=\s|$)/i.exec(text);
	return command
		? {question: text.slice(command[0].length).replace(/\s+/g, ' ').trim()} : null;
};

// What `text` does as a status command: {status} to set, {error} saying why `/status` is
// refused, or null for a message to send as it is.
export const statusCommand = (text) => {
	const own = /^\s*\/status(?=\s|$)/i.exec(text);
	if (own) return statusMessage(text.slice(own[0].length));
	const status = WHOLE.get(text.trim().toLowerCase());
	return status ? {status} : null;
};

// The commands that fit what is typed in `text` up to `caret`, as [{name, note, text}]: `text`
// is what stands before the caret once that one is picked. None unless the caret is at the end
// of a command being typed at the message's start, behind nothing but other commands.
export const matching = (text, caret, commands = COMMANDS) => {
	const before = text.slice(0, Math.max(0, caret));
	if (!before.trimStart().startsWith('/') || /^\S/.test(text.slice(before.length))) return [];
	const words = before.trimStart().split(/\s+/);
	const typed = words.pop().toLowerCase();
	if (!typed.startsWith('/')) return [];
	const earlier = words.map((word) => word.toLowerCase());
	const lead = before.slice(0, before.length - typed.length);
	// Each command before this one must be one that counts there.
	if (!earlier.every((name, index) => commands.some((each) => each.name === name
		&& (each.after || '') === (earlier[index - 1] || '')))) return [];
	const last = earlier[earlier.length - 1] || '';
	return commands.filter(({name, after = ''}) => name.startsWith(typed)
		&& (after === last || !last))
		.map(({name, note, after = ''}) => ({name, note,
			text: `${lead}${after && !last ? `${after} ` : ''}${name} `}));
};

export class CommandList {
	// The list for `plain` (a PlainBox), shown at the top edge of `frame`, of `commands`.
	constructor(plain, frame, commands = COMMANDS) {
		this.plain = plain;
		this.commands = commands;
		this.box = plain.element;
		this.found = [];
		this.at = 0;
		// The text the list was put away over with Escape: it stays away until that changes.
		this.away = null;
		// It looks as the toolbar's menus do (app.css's `.menu`).
		this.node = el('div', {id: 'chat-commands', className: 'menu chat-commands', role: 'listbox',
			'aria-label': 'Commands', hidden: true});
		frame.append(this.node);
		this.box.setAttribute('aria-autocomplete', 'list');
		this.box.setAttribute('aria-controls', this.node.id);
		// A press on the list leaves the focus in the box.
		this.node.addEventListener('mousedown', (event) => event.preventDefault());
		this.box.addEventListener('focus', () => this.update());
		this.box.addEventListener('blur', () => this.show([]));
		document.addEventListener('selectionchange', () => this.update());
	}

	get open() {
		return !this.node.hidden;
	}

	// Brings the list in line with the box: its text or its caret may have changed.
	update() {
		if (document.activeElement !== this.box || !this.plain.on) {
			this.show([]);
			return;
		}
		const text = this.plain.value;
		if (text !== this.away) this.away = null;
		const typing = this.away === null && text.trimStart().startsWith('/')
			&& document.getSelection().isCollapsed;
		this.show(typing ? matching(text, this.plain.caret, this.commands) : []);
	}

	show(found) {
		const same = found.length === this.found.length
			&& found.every((each, index) => each.text === this.found[index].text);
		if (same) return;
		this.found = found;
		this.node.replaceChildren(...found.map(({name, note}, index) => el('div',
			{id: `chat-command-${index}`, className: 'menu-item chat-command', role: 'option', on: {
				click: () => this.pick(index),
				pointermove: () => this.mark(index),
			}}, el('span', {className: 'menu-item-name chat-command-name', text: name}),
			el('span', {className: 'menu-item-note chat-command-note', text: note}))));
		set(this.node, 'hidden', !found.length);
		if (found.length) this.mark(0);
		else this.box.removeAttribute('aria-activedescendant');
	}

	// Marks the one Tab and Enter pick.
	mark(at) {
		this.at = at;
		[...this.node.children].forEach((node, index) =>
			node.setAttribute('aria-selected', String(index === at)));
		this.box.setAttribute('aria-activedescendant', `chat-command-${at}`);
	}

	pick(at) {
		const {text} = this.found[at];
		this.plain.complete(text);
		this.update();
	}

	// Takes a key pressed in the box while the list is open. Whether it did: the box then does
	// nothing more with it.
	key(event) {
		if (!this.open || event.isComposing || event.keyCode === 229 || event.shiftKey
			|| event.ctrlKey || event.altKey || event.metaKey) return false;
		// A command typed in full that takes no message: one Enter runs it, so it is the box's.
		if (event.key === 'Enter' && messageless(this.plain.value) && this.commands
			.some((each) => each.name === this.plain.value.trim().toLowerCase())) {
			this.away = this.plain.value;
			this.show([]);
			return false;
		}
		const count = this.found.length;
		if (event.key === 'ArrowDown') this.mark((this.at + 1) % count);
		else if (event.key === 'ArrowUp') this.mark((this.at - 1 + count) % count);
		else if (event.key === 'Tab' || event.key === 'Enter') this.pick(this.at);
		else if (event.key === 'Escape') {
			this.away = this.plain.value;
			this.show([]);
			// Not also the way out of a full window (immersive.js).
			event.stopPropagation();
		} else return false;
		event.preventDefault();
		return true;
	}
}
