// The Chat section under People in the side panel: the room's messages (chat.js), the box to
// write one in, a button down to the newest while the list is scrolled up, and how many
// messages from other people arrived while the chat was not in view.
//
// A message is shown under its sender's name line, which holds the name they have now and the
// time the first message under it arrived. Messages one person sends within GROUP_MS of each
// other share a name line. A message's text is markdown (markdown.js), drawn from its tree with
// `createElement` and text nodes only, from a fixed list of elements: never as markup. A link
// only ever goes to an http or https address and opens in a new tab. The line that marks an
// absence (chat-store.js) separates what was kept from what arrives now.
//
// A poll (`poll` on a message) is drawn by poll-view.js, whose nodes are kept and updated in
// place. Polls are silent in the log: `#chat-said`, outside the panel, speaks for them once each
// (chat-said.js), and waits while a dialog that it cannot be heard past is open.
//
// A status command (commands.js) sets the status and empties the box instead of sending. A
// status note (`note` on a message) is drawn as one run of italic text and is quiet: no unread
// count, toast, read-aloud, or New messages button, and it never moves a list scrolled up.
//
// The box counts what is in it once that nears MAX_CHAT_LENGTH, and past it says so and sends
// nothing, rather than cutting what was pasted. Enter sends, except inside a code block that is
// still open, where it adds a line.
//
// Send is inside the box, at its bottom right, and never over a word. Every line runs the
// box's full width, except the last, which wraps around Send's icon as text wraps around a
// picture: the box is an editable element (plain-box.js), not a textarea, with a float beside
// its last lines (`fit`). While the text is scrolled up from its end, Send is faint, as lines
// scrolling past run under it, and shows again under the pointer (Sloan, 2026-12-20 and 21).
//
// The room's view redraws several times a second, so `render` does nothing while the list's
// version, whether a message can be sent, whether the chat is on screen, and each poll's line and
// whether it can be voted on are as they were, and only appends when all that changed is that
// messages arrived.

import {MAX_CHAT_LENGTH, chatLength, noExtras} from '../chat.js';
import {ERROR_TEXT} from '../net/protocol.js';
import {noSignals} from '../pad.js';
import {counts} from '../polls.js';
import {settings} from '../settings.js';
import {PictureTray, PictureView} from './chat-picture-view.js';
import {closedSaid, pictureSaid, pollSaid} from './chat-said.js';
import {EDITOR_DATA, fenced} from './code-paste.js';
import {COMMANDS, CommandList, pollCommand, statusCommand} from './commands.js';
import {$, el, iconButton, relabel, set} from './dom.js';
import {linkTitle, openFence, parseMarkdown, plainText} from './markdown.js';
import {PlainBox} from './plain-box.js';
import {PollForm} from './poll-form.js';
import {PollView, footWords} from './poll-view.js';
import {Speaker, canSpeak, preface, ttsCommand, utterances} from './speech.js';
import {focusMode, still} from '../focus.js';

// Messages from one sender this close together share a name line.
export const GROUP_MS = 5 * 60 * 1000;
// How much of a message a preview shows, in characters.
export const PREVIEW_LENGTH = 120;
// The most lines the hidden live region keeps, and the most that wait for a dialog to close:
// past it the oldest is not said.
const SAID_MOST = 5, UNSAID_MOST = 30;
const CONTROLS = 'button, input, a[href]';
// Past this many characters the box shows its count.
export const COUNT_FROM = 900;
// The most lines the box grows to before it scrolls, and the most characters it takes.
const BOX_LINES = 5;
export const BOX_MOST = 20000;
// How near Send's icon the text beside it may come, in CSS pixels: room for the caret.
const SEND_GAP = 3;
// The most /tts messages that wait their turn to be read; past it the oldest is not read.
const QUEUE_MOST = 10;
// The scroll thumb's gap from the box's top edge and from Send, and its shortest length, in
// CSS pixels.
const THUMB_EDGE = 6, THUMB_LEAST = 16;
// A scroll this soon after a key in the box is the browser bringing the caret into view.
const KEY_SCROLL_MS = 150;
// How near the end, in CSS pixels, the list counts as at the newest message.
const NEAR_END = 16;
const PLACEHOLDER = 'Message the room', CONNECTING = 'Connecting…';
const NEEDS_PASSWORD = 'Type the room password to write';
// A heading is a paragraph with a class, so a message never joins the page's heading outline.
const HEADINGS = [1, 2, 3, 4, 5, 6].map((level) => `chat-heading chat-heading-${level}`);
const FORMATS = {strong: 'strong', em: 'em', strike: 's'};

// A message's inline nodes (markdown.js) as elements and text nodes.
const inlineNodes = (nodes) => nodes.map((node) => {
	if (node.type === 'text') return document.createTextNode(node.text);
	if (node.type === 'code') return el('code', {text: node.text});
	if (node.type === 'link') {
		const link = el('a', {href: node.href, target: '_blank', rel: 'noopener noreferrer'},
			...inlineNodes(node.children));
		const title = linkTitle(node);
		if (title) link.title = title;
		return link;
	}
	if (FORMATS[node.type]) return el(FORMATS[node.type], null, ...inlineNodes(node.children));
	return document.createTextNode(plainText([{type: 'paragraph', children: [node]}]));
});

// A message's blocks (markdown.js) as elements.
const blockNodes = (blocks) => blocks.map((block) => {
	if (block.type === 'paragraph') return el('p', null, ...inlineNodes(block.children));
	if (block.type === 'heading') {
		return el('p', {className: HEADINGS[block.level - 1] || HEADINGS[5]},
			...inlineNodes(block.children));
	}
	if (block.type === 'code') return el('pre', null, el('code', {text: block.text}));
	if (block.type === 'quote') return el('blockquote', null, ...blockNodes(block.children));
	if (block.type === 'list') {
		const list = el(block.ordered ? 'ol' : 'ul', null,
			...block.items.map((item) => el('li', null, ...blockNodes(item))));
		if (block.ordered && block.start !== 1) list.start = block.start;
		return list;
	}
	if (block.type === 'rule') return el('hr');
	return el('p', {text: plainText([block])});
});

// A message's text as the elements that show it.
export const messageNodes = (text) => blockNodes(parseMarkdown(text));

// Whether `message` starts a new name line after `previous`: it does after nothing, after the
// line that marks an absence, after another sender, and more than GROUP_MS after the last.
export const startsGroup = (previous, message) => !previous || !!previous.gap || !!message.gap
	|| previous.who !== message.who || message.at - previous.at > GROUP_MS;

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()
	&& a.getDate() === b.getDate();
const formats = new Map();
const format = (locale, options) => {
	const key = `${locale || ''}|${JSON.stringify(options)}`;
	if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat(locale, options));
	return formats.get(key);
};

// The time a message arrived, in the browser's language: the hour and minute, with the month
// and day for a message from another day than `now`'s.
export const timeWords = (at, now = Date.now(), locale = undefined) => {
	const when = new Date(at);
	const clock = {hour: 'numeric', minute: '2-digit'};
	return format(locale, sameDay(when, new Date(now)) ? clock
		: {month: 'short', day: 'numeric', ...clock}).format(when);
};

// A message as a toast shows it: `Name: words` on one line, the words without their markdown
// (`plainText`), cut to PREVIEW_LENGTH characters with `…` where it was cut. A `plain` text, a
// poll's or a picture's, has no markdown.
export const previewText = (name, text, plain = false) => {
	const words = plain ? text : plainText(parseMarkdown(ttsCommand(text).body));
	const line = words.replace(/\s+/g, ' ').trim();
	const characters = [...line];
	const cut = characters.length > PREVIEW_LENGTH
		? `${characters.slice(0, PREVIEW_LENGTH).join('').trimEnd()}…` : line;
	return `${name}: ${cut}`;
};

// The unread count as the People button's bubble shows it.
export const unreadWords = (count) => (count > 99 ? '99+' : String(count));

export class ChatView {
	// `changed` runs when the unread count changes; `preview(message)` decides whether a message
	// from someone else is shown as a toast, and shows it, answering true where the toast can be
	// heard past an open dialog.
	constructor({changed, preview}) {
		this.changed = changed;
		this.preview = preview;
		this.room = null;
		this.list = $('chat-list');
		this.input = $('chat-input');
		this.plain = new PlainBox(this.input, {most: BOX_MOST,
			// Only where the server takes pictures.
			onPicture: (file) => {
				if (!this.room || !this.room.pictures) return;
				this.clearError();
				this.tray.put(file);
			},
			// Pasted code goes in with a fence around it (code-paste.js).
			rework: (text, data, before, after) => fenced(text,
				{editor: data.getData(EDITOR_DATA), before, after})});
		this.send = $('chat-send');
		// The frame around the box and Send; inside it, what scrolls: two floats, then the text,
		// whose last lines wrap around the second (`fit`).
		this.frame = $('chat-box');
		this.scroller = $('chat-scroll');
		this.lead = el('div', {className: 'chat-float lead', 'aria-hidden': 'true'});
		this.beside = el('div', {className: 'chat-float', 'aria-hidden': 'true'});
		this.scroller.prepend(this.lead, this.beside);
		this.placeholder = $('chat-placeholder');
		// The box's own scroll bar is hidden: this thumb shows where the text is scrolled to, in
		// the column above Send, and can be dragged.
		this.thumb = el('div', {className: 'chat-thumb', 'aria-hidden': 'true'});
		this.frame.append(this.thumb);
		// The slash commands that fit what is typed, over the box.
		this.commands = new CommandList(this.plain, this.frame,
			COMMANDS.filter((each) => !(each.status && noSignals())
				&& !(each.name === '/poll' && noExtras())));
		this.form = new PollForm({
			post: (poll) => (this.room ? this.room.chat.postPoll(poll) : ''),
			done: () => this.room && this.plain.focus(),
			failed: (words) => this.fail(words)});
		this.tray = new PictureTray({
			present: () => (this.room ? this.room.chat.present() : 1),
			say: (words) => this.say(words),
			fail: (words) => this.fail(words),
			changed: () => this.sendable(),
			done: () => this.plain.focus()});
		this.frameWidth = 0;
		// When a key was last pressed in the box.
		this.keyAt = -Infinity;
		this.error = $('chat-error');
		this.counter = $('chat-count');
		this.newer = $('chat-new');
		// What is drawn: one entry for each message shown, {message, start}, and each name line,
		// {name, first}.
		this.items = [];
		this.groups = [];
		this.version = -1;
		this.drawn = '';
		// Whether the list follows the newest message, and whether it was on screen last time.
		this.stuck = true;
		this.onScreen = false;
		this.unread = 0;
		// Whether the box had the focus when it was switched off, to give it back after, whether
		// a message can be sent now, and whether what is in the box is too long to send.
		this.refocus = false;
		this.ready = false;
		this.long = false;
		this.boxMost = 0;
		// One message is read aloud at a time: `reading` is that message, `queue` the /tts
		// messages waiting after it, and `buttons` each drawn message's speaker button.
		this.speaker = new Speaker();
		this.reading = null;
		this.queue = [];
		// Reading aloud turned quiet in Focus stops what is being read, pressed or not. Another
		// switch's change must not, and with nothing read the voice's test is left alone.
		let quiet = focusMode.value.reading;
		focusMode.onChange(() => {
			const was = quiet;
			quiet = focusMode.value.reading;
			if (quiet && !was && this.reading) this.hush();
		});
		this.buttons = new WeakMap();
		// A poll's message -> its PollView, kept while the message is.
		this.views = new WeakMap();
		// message id -> what its old view kept, while the list is drawn again.
		this.carried = new Map();
		// Those of pictures, whose canvases are let go as their messages leave the list.
		this.pictures = new Set();
		this.sight = new window.IntersectionObserver((entries) => {
			for (const entry of entries) {
				for (const view of this.pictures) {
					if (view.node === entry.target) view.seen(entry.isIntersecting);
				}
			}
		}, {root: this.list});
		this.said = $('chat-said');
		// Words that wait for a dialog to close, then go SAID_MOST a redraw, so that none leaves
		// the region before it is read.
		this.unsaid = [];
		this.bind();
	}

	// Reads `message` aloud from its markdown tree, then whatever waits.
	read(message) {
		const {code, body} = ttsCommand(message.text);
		this.reading = message;
		this.shown(message);
		const name = this.room ? this.room.chat.nameOf(message) : message.name;
		// A poll is its question and choices, never the counts.
		const blocks = message.poll ? [message.poll.question, ...message.poll.choices]
			.map((text) => ({type: 'paragraph', children: [{type: 'text', text}]}))
			: parseMarkdown(body);
		const list = [preface(name), ...utterances(blocks, {readCode: code})];
		this.speaker.speak(list, () => {
			this.reading = null;
			this.shown(message);
			const next = this.queue.shift();
			if (next) this.read(next);
		}, settings.get('voiceId'), settings.get('ttsVolume'));
	}

	// Stops what is being read, and forgets what waits.
	hush() {
		this.queue = [];
		this.speaker.stop();
	}

	// A /tts message arrived: it is read now, or after those before it.
	announce(message) {
		if (message.poll || message.picture || !canSpeak() || !settings.get('ttsPlay')
			|| !ttsCommand(message.text).tts) return;
		// Focus: only a message that names this person is read by itself.
		if (focusMode.value.reading && !this.room?.namesMe(message)) return;
		if (!this.reading) this.read(message);
		else if (this.queue.push(message) > QUEUE_MOST) this.queue.shift();
	}

	shown(message) {
		const button = this.buttons.get(message);
		if (!button) return;
		const on = this.reading === message;
		relabel(button, on ? 'stop' : 'sound', on ? 'Stop reading' : 'Read aloud', false);
		// It stays in sight while it reads (app.css).
		button.classList.toggle('reading', on);
	}

	// A button for a message: pressed, it reads that message aloud; pressed again, it stops.
	speak(message) {
		const button = iconButton('sound', 'Read aloud', () => {
			const same = this.reading === message;
			this.hush();
			if (!same) this.read(message);
		});
		button.classList.add('chat-speak');
		if (ttsCommand(message.text).tts) button.classList.add('tts');
		this.buttons.set(message, button);
		this.shown(message);
		return button;
	}

	bind() {
		$('chat-form').addEventListener('submit', (event) => {
			event.preventDefault();
			this.submit();
		});
		this.input.addEventListener('keydown', (event) => {
			// The list of commands, while it is open, has Enter and the arrows first.
			if (this.commands.key(event)) return;
			if (event.key !== 'Enter' || event.shiftKey || event.isComposing
				|| event.keyCode === 229) return;
			// Inside a code block still open, Enter adds a line, as it would in the code.
			if (openFence(this.plain.before)) return;
			event.preventDefault();
			this.submit();
		});
		this.input.addEventListener('input', () => {
			this.fit();
			this.measure();
			this.clearError();
			this.commands.update();
		});
		// A press on Send leaves the focus in the box, where the next message is written.
		this.send.addEventListener('mousedown', (event) => event.preventDefault());
		// The caret at the end, brought into view by a key (Ctrl+End, an arrow) or moved there by
		// a click: the end shows, padding and all, so Send stands full size beside the last line
		// again. A scroll by the wheel or the thumb is left where it is.
		this.input.addEventListener('keydown', () => {
			this.keyAt = performance.now();
		});
		this.scroller.addEventListener('scroll', () => {
			if (performance.now() - this.keyAt < KEY_SCROLL_MS) this.toCaret(true);
			this.place();
		});
		document.addEventListener('selectionchange', () => this.toCaret());
		this.bindThumb();
		window.addEventListener('pagehide', () => this.hush());
		// A box of another width (the panel in full screen, a narrow window) breaks its lines
		// elsewhere.
		new ResizeObserver(() => {
			const width = this.frame.clientWidth;
			if (width === this.frameWidth) return;
			this.frameWidth = width;
			this.fit();
		}).observe(this.frame);
		this.list.addEventListener('scroll', () => {
			this.stuck = this.atEnd();
			// What is scrolled past fades under the heading rather than being cut by it.
			this.list.classList.toggle('scrolled', this.list.scrollTop > 0);
			if (this.stuck) set(this.newer, 'hidden', true);
			this.seen();
		});
		this.newer.addEventListener('click', () => {
			this.stuck = true;
			this.toEnd();
			set(this.newer, 'hidden', true);
			this.seen();
		});
		// Shown again, resized, or squeezed by the box growing: still at the newest message.
		new ResizeObserver(() => {
			if (this.stuck) this.toEnd();
		}).observe(this.list);
	}

	open(room) {
		this.hush();
		this.room = room;
		this.items = [];
		this.groups = [];
		this.list.replaceChildren();
		this.dropPictures(new Set());
		this.version = -1;
		this.drawn = '';
		this.stuck = true;
		this.onScreen = false;
		this.unread = 0;
		this.plain.value = '';
		this.fit();
		this.measure();
		this.clearError();
		set(this.newer, 'hidden', true);
		const chat = room.chat;
		chat.onMessage = (message) => this.arrived(message);
		chat.onRefused = (reason, text) => this.refused(reason, text);
		chat.onPosted = (id) => this.form.posted(id);
		chat.onRefusedPoll = (reason, spec, id) => this.form.refused(reason, id);
		chat.onRefusedPicture = (reason, {source, picture}) => {
			this.tray.restore(source, picture);
			this.fail(ERROR_TEXT[reason] || ERROR_TEXT.unreachable);
		};
		chat.onSay = (words) => this.say(words);
		chat.onPollClosed = (message) => this.say(closedSaid(message.poll.question,
			message.poll.choices, counts(message.poll)));
		this.unsaid = [];
		this.said.replaceChildren();
	}

	close() {
		this.hush();
		if (this.room) {
			const chat = this.room.chat;
			chat.onMessage = () => {};
			chat.onRefused = () => {};
			chat.onChange = () => {};
			chat.onPosted = () => {};
			chat.onRefusedPoll = () => {};
			chat.onRefusedPicture = () => {};
			chat.onSay = () => {};
			chat.onPollClosed = () => {};
		}
		this.unsaid = [];
		this.room = null;
		this.form.reset();
		this.tray.clear();
		this.dropPictures(new Set());
		this.unread = 0;
	}

	// Whether the newest message is on screen now.
	get inView() {
		return this.onScreen && this.stuck && document.visibilityState === 'visible';
	}

	// Brings the section in line with the room's messages. `onScreen` is whether the list is
	// on screen: the panel out and, in full screen, in sight.
	render(onScreen) {
		const room = this.room;
		if (!room) return;
		const chat = room.chat, ready = chat.ready;
		if (this.unsaid.length && !document.querySelector('dialog[open]')) {
			for (const words of this.unsaid.splice(0, SAID_MOST)) this.utter(words);
		}
		const now = Date.now(), calm = still(window);
		const polls = this.items.filter(({message}) => message.poll).map(({message}) =>
			`${footWords(message.poll, now, calm)}${chat.canVote(message)}`);
		const waiting = !!(room.keys && room.keys.waiting);
		const drawn = `${chat.version}|${ready}|${waiting}|${onScreen}|${document.visibilityState}|${polls}`;
		if (drawn === this.drawn) return;
		this.drawn = drawn;
		const shown = onScreen && !this.onScreen;
		this.onScreen = onScreen;
		if (chat.version !== this.version) {
			this.version = chat.version;
			this.draw(chat);
		} else if (polls.length) {
			this.inPlace(() => this.updatePolls());
		}
		if (shown) {
			this.fit();
			if (this.stuck) this.toEnd();
		}
		this.box(ready, waiting);
		this.form.render(ready);
		this.seen();
	}

	// The list: appended to when messages only arrived, drawn again when anything before them
	// changed (the oldest went, or a card joined two name lines). Every name line shows its
	// sender's name now.
	draw(chat) {
		const messages = chat.messages;
		const starts = messages.map((message, index) => startsGroup(messages[index - 1], message));
		const kept = this.items.length <= messages.length && this.items.every((item, index) =>
			item.message === messages[index] && item.start === starts[index]);
		// A list scrolled up stays where it is, whatever grows above.
		const held = this.stuck ? null : this.places();
		// Taking the list apart takes the focus with it.
		const focused = this.list.contains(document.activeElement) ? document.activeElement : null;
		// New objects for the same messages (a rejoin) make new nodes: the control that had the
		// focus is found again by its message and its place in it.
		const holder = focused && !kept && this.items.find(({node}) => node.contains(focused));
		const place = holder && {id: holder.message.id, kind: focused.classList[0],
			at: [...holder.node.querySelectorAll(CONTROLS)].indexOf(focused)};
		// A shown picture and a choice half written stay over a rejoin, by message id.
		if (!kept) {
			for (const {message} of this.items) {
				const view = this.views.get(message);
				const state = view && view.kept();
				if (state) this.carried.set(message.id, state);
			}
			this.items = [];
			this.groups = [];
			this.list.replaceChildren();
		}
		const added = messages.length - this.items.length;
		const now = Date.now();
		for (let index = this.items.length; index < messages.length; index++) {
			this.add(messages[index], starts[index], now);
		}
		for (const group of this.groups) {
			set(group.name, 'textContent', chat.nameOf(group.first));
			group.head.classList.toggle('mine', chat.mine(group.first));
		}
		if (focused && focused.isConnected && document.activeElement !== focused) {
			focused.focus({preventScroll: true});
		}
		this.carried.clear();
		this.updatePolls();
		if (!kept) this.dropPictures(new Set(messages));
		for (const view of this.pictures) view.update();
		if (focused && !focused.isConnected) this.refocusIn(place);
		set($('chat-empty'), 'hidden', messages.length > 0);
		if (this.stuck) this.toEnd();
		else if (held) this.holdPlace(held);
		if (!this.stuck && kept && messages.slice(messages.length - added)
			.some((each) => !each.note)) {
			set(this.newer, 'hidden', false);
		}
	}

	// The focus goes to the control at `place` as it is now, else to its poll or picture, else
	// to the chat box: never to the page.
	refocusIn(place) {
		const item = place && this.items.find(({message}) => message.id === place.id);
		const shows = (node) => !!node && !!node.offsetParent
			&& window.getComputedStyle(node).visibility === 'visible';
		if (item) {
			const control = item.node.querySelectorAll(CONTROLS)[place.at];
			const node = [control && control.classList[0] === place.kind ? control : null,
				item.node.querySelector('.chat-cover'), item.node.querySelector('.chat-poll')]
				.find(shows);
			if (node) {
				node.focus({preventScroll: true});
				return;
			}
		}
		this.plain.focus();
		// A box switched off takes it once it is on again (`box`).
		if (document.activeElement !== this.input) {
			this.refocus = true;
			this.list.focus({preventScroll: true});
		}
	}

	// Lets go of the pictures of messages that are not in `kept`.
	dropPictures(kept) {
		for (const view of this.pictures) {
			if (kept.has(view.message)) continue;
			view.gone();
			this.pictures.delete(view);
		}
	}

	updatePolls() {
		const now = Date.now(), calm = still(window);
		for (const {message} of this.items) {
			if (message.poll) this.views.get(message).update(now, calm);
		}
	}

	// Runs `change` with a list scrolled up held where it is, and one at its end kept there.
	inPlace(change) {
		const held = this.stuck ? null : this.places();
		change();
		if (this.stuck) this.toEnd();
		else if (held) this.holdPlace(held);
	}

	// Where the messages from the first one in sight on stand, below the list's top edge, before
	// it is drawn again (the oldest message goes once the list is full).
	places() {
		if (!this.list.offsetParent) return null;
		const top = this.list.getBoundingClientRect().top;
		return this.items.filter(({node}) => node.getBoundingClientRect().bottom > top)
			.map(({message, node}) => ({message, offset: node.getBoundingClientRect().top - top}));
	}

	// Scrolls so the first of them still here stands where it did.
	holdPlace(places) {
		for (const {message, offset} of places) {
			const item = this.items.find((each) => each.message === message);
			if (!item) continue;
			this.list.scrollTop += item.node.getBoundingClientRect().top
				- this.list.getBoundingClientRect().top - offset;
			return;
		}
	}

	add(message, start, now) {
		const item = {message, start, node: null};
		this.items.push(item);
		if (message.gap) {
			item.node = el('div', {className: 'chat-gap'},
				el('span', {text: 'Messages sent while you were away are not shown.'}));
			this.list.append(item.node);
			return;
		}
		// A note is plain text, whatever it holds. A poll's nodes are kept from draw to draw.
		const body = message.poll || message.picture ? this.view(message).node
			: message.note ? el('div', {className: 'chat-text chat-note', text: message.text})
				: el('div', {className: 'chat-text'},
					...messageNodes(ttsCommand(message.text).body));
		// The speaker button sits beside the message's text, not in it: the text holds only
		// what the message's markdown makes.
		const text = el('div', {className: 'chat-line'}, body);
		item.node = text;
		if (canSpeak() && !message.note && !message.picture) text.append(this.speak(message));
		if (start) {
			const name = el('span', {className: 'chat-name'});
			const time = el('time', {className: 'chat-time', text: timeWords(message.at, now)});
			time.dateTime = new Date(message.at).toISOString();
			const head = el('div', {className: 'chat-head'}, name, time);
			const group = el('div', {className: 'chat-group'}, head, text);
			this.groups.push({name, head, first: message});
			this.list.append(group);
		} else {
			this.list.lastElementChild.append(text);
		}
	}

	view(message) {
		let view = this.views.get(message);
		if (view) return view;
		const chat = this.room.chat;
		if (message.picture) {
			view = new PictureView(message, () => chat.nameOf(message), this.sight);
			this.pictures.add(view);
		} else {
			view = new PollView(chat, message);
		}
		this.views.set(message, view);
		const state = this.carried.get(message.id);
		if (state) view.restore(state);
		return view;
	}

	// Says `words` in the hidden live region, or keeps them until no dialog is open.
	say(words) {
		// Behind any still waiting, to keep their order.
		if (this.unsaid.length || document.querySelector('dialog[open]')) {
			this.unsaid.push(words);
			if (this.unsaid.length > UNSAID_MOST) this.unsaid.shift();
		} else {
			this.utter(words);
		}
	}

	utter(words) {
		this.said.append(el('p', {text: words}));
		while (this.said.children.length > SAID_MOST) this.said.firstChild.remove();
	}

	// The box and its button: switched off, saying so, while a message cannot be sent. The
	// box gets the focus back when it is on again, if it had it.
	box(ready, waiting) {
		if (!ready && document.activeElement === this.input) this.refocus = true;
		this.ready = ready;
		// A box that takes no typing is still reached by Tab, and says why, while it waits for
		// the password.
		if (waiting) this.input.setAttribute('tabindex', '0');
		else this.input.removeAttribute('tabindex');
		if (this.plain.on !== ready) this.plain.on = ready;
		this.sendable();
		const words = ready ? PLACEHOLDER : waiting ? NEEDS_PASSWORD : CONNECTING;
		if (this.input.getAttribute('aria-placeholder') !== words) {
			this.input.setAttribute('aria-placeholder', words);
		}
		set(this.placeholder, 'textContent', words);
		if (ready && this.refocus) {
			this.refocus = false;
			// Not from wherever the person has gone since.
			const at = document.activeElement;
			if (!at || [this.list, this.input, document.body].includes(at)) this.plain.focus();
		}
	}

	// Send is off while chat cannot send, the text is too long, or a picture is being made.
	sendable() {
		set(this.send, 'disabled', !this.ready || this.long || this.tray.busy);
	}

	submit() {
		const room = this.room;
		if (!room) return;
		const poll = noExtras() ? null : pollCommand(this.plain.value);
		const command = noSignals() ? null : statusCommand(this.plain.value);
		if (poll) {
			this.empty();
			this.form.open(poll.question);
		} else if (command) {
			this.run(command);
		} else if (!this.tray.empty) {
			this.sendPicture();
		} else if (room.chat.send(this.plain.value) === '') {
			this.empty();
			this.stuck = true;
		}
		if (!poll) this.plain.focus();
		this.commands.update();
	}

	// The tray's picture goes, and the text typed with it as a message of its own after it.
	async sendPicture() {
		const room = this.room, chat = room.chat;
		if (this.tray.busy || !chat.ready || this.long) return;
		const picture = await this.tray.fit();
		if (!picture || this.room !== room || !chat.ready) return;
		if (chat.sendPicture(picture, this.tray.source) !== '') return;
		this.tray.clear();
		this.clearError();
		if (chat.send(this.plain.value) === '') this.empty();
		this.stuck = true;
	}

	// A status command: a refused one stays in the box, with why. A list scrolled up stays
	// where it is.
	run({status, error}) {
		if (error) {
			this.fail(error);
			return;
		}
		this.room.setStatus(status, 'command');
		this.empty();
	}

	empty() {
		this.plain.value = '';
		this.fit();
		this.measure();
		this.clearError();
	}

	// One message arrived live. Another person's counts as unread while the newest message is
	// not in view, and may show as a toast.
	arrived(message) {
		const chat = this.room && this.room.chat;
		if (!chat || message.note) return;
		this.announce(message);
		// A poll or a picture sent again after a resume is not news: it counts as unread, and no
		// more.
		const silent = !!((message.poll || message.picture) && message.again);
		const spoken = silent ? '' : message.poll ? pollSaid(chat.nameOf(message), message.poll)
			: message.picture ? pictureSaid(chat.nameOf(message)) : '';
		if (chat.mine(message)) {
			this.stuck = true;
			if (spoken) this.say(spoken);
			return;
		}
		let heard = false;
		if (!this.inView) {
			this.unread++;
			if (!silent) heard = this.preview(message);
			this.changed();
		}
		// A toast inside an open dialog has said it already.
		if (spoken && !heard) this.say(spoken);
	}

	// The server did not take a message: its text comes back into an empty box, with why.
	refused(reason, text) {
		// What was written before the password went comes first; any other refusal leaves a draft
		// alone.
		const draft = this.plain.value;
		if (!draft || reason === 'password_removed') {
			this.plain.value = draft ? `${text}\n${draft}` : text;
			this.fit();
			this.measure();
		}
		this.fail(ERROR_TEXT[reason] || ERROR_TEXT.unreachable);
	}

	// Why something did not go, under the box.
	fail(words) {
		set(this.error, 'textContent', words);
		set(this.error, 'hidden', false);
	}

	// The count under the box, shown past COUNT_FROM characters; past MAX_CHAT_LENGTH it is in
	// the error colour, the box is marked invalid, and Send is off until the text is shorter.
	measure() {
		const length = chatLength(this.plain.value);
		const long = length > MAX_CHAT_LENGTH;
		set(this.counter, 'hidden', length <= COUNT_FROM);
		if (length > COUNT_FROM) {
			set(this.counter, 'textContent',
				`${length.toLocaleString()} / ${MAX_CHAT_LENGTH.toLocaleString()}`);
		}
		this.counter.classList.toggle('over', long);
		if (long) this.input.setAttribute('aria-invalid', 'true');
		else this.input.removeAttribute('aria-invalid');
		this.long = long;
		this.sendable();
	}

	clearError() {
		set(this.error, 'hidden', true);
	}

	// The newest message is in view: nothing is unread.
	seen() {
		if (!this.unread || !this.inView) return;
		this.unread = 0;
		this.changed();
	}

	atEnd() {
		const list = this.list;
		return list.scrollHeight - list.scrollTop - list.clientHeight <= NEAR_END;
	}

	toEnd() {
		this.list.scrollTop = this.list.scrollHeight;
	}

	// The box grows with what is in it, up to BOX_LINES lines, then scrolls. Its last line
	// wraps around Send's icon: laid out the box's full width first, the text's last line is
	// found, and from its top to the text's end a float as wide as the icon (and SEND_GAP)
	// stands beside it (the other float, with no width, only pushes it down there). The text
	// is laid out again: only those last lines are narrower, so a word that runs into the icon
	// goes to the next line, and comes back up to its line's end once the next word no longer
	// fits there at full width (Sloan chose this over Send stepping down a line, 2026-12-21).
	// While the caret is at the end, the end shows, padding and all, with Send beside it.
	fit() {
		const box = this.input, scroller = this.scroller, frame = this.frame;
		frame.classList.toggle('blank', !box.value);
		// Out of sight it has no size to measure, and one line is what it shows next.
		if (!box.offsetParent) {
			scroller.style.height = '';
			scroller.style.overflowY = '';
			frame.classList.remove('scrolls', 'more-above', 'more-below', 'faint');
			return;
		}
		if (!this.boxMost) {
			const look = getComputedStyle(box);
			this.lineHeight = parseFloat(look.lineHeight) || 20;
			this.boxPad = [parseFloat(look.paddingTop), parseFloat(look.paddingBottom)];
			this.boxMost = this.lineHeight * BOX_LINES + this.boxPad[0] + this.boxPad[1];
		}
		const icon = parseFloat(getComputedStyle(this.send.firstElementChild).width) || 18;
		const send = this.send, beside = this.beside;
		const iconLeft = send.offsetLeft + (send.clientWidth - icon) / 2;
		beside.style.display = 'none';
		const top = Math.max(0, box.offsetHeight - this.boxPad[1] - this.lineHeight);
		this.lead.style.height = `${top}px`;
		beside.style.width = `${Math.max(0, scroller.clientWidth - iconLeft + SEND_GAP)}px`;
		beside.style.height = '100000px';
		beside.style.display = '';
		const wanted = box.offsetHeight;
		beside.style.height = `${Math.max(this.lineHeight, wanted - this.boxPad[1] - top)}px`;
		const scrolls = wanted > this.boxMost;
		scroller.style.height = `${Math.min(wanted, this.boxMost)}px`;
		scroller.style.overflowY = scrolls ? 'auto' : 'hidden';
		frame.classList.toggle('scrolls', scrolls);
		if (scrolls && this.plain.atEnd) scroller.scrollTop = scroller.scrollHeight;
		this.place();
	}

	// While the text scrolls and the caret is at its end, the end shows with the box's padding
	// under the last line: the browser brings the caret into view without it. After a scroll,
	// only where it stopped that short of the end, as bringing the caret into view does.
	toCaret(scrolled = false) {
		const scroller = this.scroller;
		if (document.activeElement !== this.input || !this.frame.classList.contains('scrolls')) return;
		const short = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
		if (short <= 1 || (scrolled && short > this.boxPad[1] + 1)) return;
		if (!this.plain.atEnd) return;
		scroller.scrollTop = scroller.scrollHeight;
	}

	// Where the thumb runs: from just under the box's top edge to just above Send.
	track() {
		const top = THUMB_EDGE;
		return {top, length: this.send.offsetTop - THUMB_EDGE - top};
	}

	// Whether Send is faint: while the text is scrolled up from its end, lines scrolling past
	// run under it. While the text scrolls, also the thumb's length and place, and which edges
	// have more of the text past them: more than the box's padding, which is all that is left
	// below when the caret on the last line scrolled it into view.
	place() {
		const box = this.scroller, frame = this.frame;
		const scrolls = frame.classList.contains('scrolls');
		const most = box.scrollHeight - box.clientHeight;
		frame.classList.toggle('faint', scrolls && most - box.scrollTop > 1);
		if (!scrolls) return;
		const {top, length} = this.track();
		const [padTop, padBottom] = this.boxPad;
		frame.classList.toggle('more-above', box.scrollTop > padTop);
		frame.classList.toggle('more-below', most - box.scrollTop > padBottom + 1);
		const size = Math.max(THUMB_LEAST, Math.round(length * box.clientHeight / box.scrollHeight));
		const at = most > 0 ? (length - size) * box.scrollTop / most : 0;
		this.thumb.style.top = `${top + at}px`;
		this.thumb.style.height = `${size}px`;
	}

	// Dragging the thumb scrolls the text, and leaves the focus where it was.
	bindThumb() {
		const thumb = this.thumb, box = this.scroller;
		let from = null;
		thumb.addEventListener('pointerdown', (event) => {
			if (event.button !== 0) return;
			event.preventDefault();
			thumb.setPointerCapture(event.pointerId);
			thumb.classList.add('held');
			from = {y: event.clientY, scroll: box.scrollTop};
		});
		thumb.addEventListener('pointermove', (event) => {
			if (!from) return;
			const {length} = this.track();
			const free = length - thumb.offsetHeight;
			const most = box.scrollHeight - box.clientHeight;
			if (free > 0) box.scrollTop = from.scroll + (event.clientY - from.y) * most / free;
		});
		const end = () => {
			from = null;
			thumb.classList.remove('held');
		};
		thumb.addEventListener('pointerup', end);
		thumb.addEventListener('pointercancel', end);
		thumb.addEventListener('mousedown', (event) => event.preventDefault());
	}
}
