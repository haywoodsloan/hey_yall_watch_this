// The room's messages on this page, one Chat for each Room (room.js): what is sent, what
// arrives, what waits, and whose name each message shows.
//
// A message is sealed with the room's current secret (keys.js's sealChat) as {id, text} and
// sent over the signaling socket. One marked `note: true` is a status note (status.js): its
// text is padded (pad.js), it makes no sound, and if the server refuses it, it is dropped, not
// given back. A message waits in `waiting` until the server passes it back, so the sender sees
// it where everyone else does, in the server's order; after any welcome whatever still waits is
// sealed and sent again under the same id, and an id already shown is never shown twice. A
// message sealed under a secret this page does not hold yet waits up to WAIT_MS for the keys
// to change. So boxes can open out of the server's order: each is numbered and timed as it
// arrives (`seq`, `at`), before it waits. A new list of secrets (room-keys.js's `cut`)
// sends whatever still waits again, also what was sent: the others may not open what was sealed
// before it. Not as the password is removed: what
// was written under one comes back to its writer instead.
//
// Each message records `who` sent it: the sender's person ID from its card (cards.js), or,
// until a card arrives, a tag for this visit, `~<4 characters>.<member id>`, which the card
// replaces. Its name line is always the sender's name now (`nameOf`).
//
// Polls go the same way (polls.js has their rules). A poll is a message with a `poll`; a vote
// and a close are boxes of their own with no `text`, and change that message. Votes and closes
// count by the order their boxes arrived in, whenever they open. A vote not passed back yet is
// kept with the poll, so a reload sends it again.
//
// A pasted picture is a box of its bytes (chat-picture-file.js), and its message holds
// `picture`, with the text "Picture". Its bytes are kept in memory only.
//
// The server cannot read the text, so cleaning it (`cleanChat`) is the page's alone.

import {packPicture, sound, unpackPicture} from './chat-picture-file.js';
import {
	LATER, OPEN_KEX, fromBase64Url, openChat, randomBytes, sealChat, sealChatBytes, toBase64Url,
} from './crypto/keys.js';
import {serial} from './cards.js';
import {MAX_MESSAGES, MESSAGE_ID, trimMessages} from './chat-store.js';
import {MAX_CHAT_BOX_LENGTH, MAX_TEXT_BOX_LENGTH} from './net/protocol.js';
import {answerPad, noSignals, notePad, votePad} from './pad.js';
import {
	GRACE_MS, LET_GO_MS, MAX_CHOICE, MAX_CHOICES, MAX_VOTERS, MAX_VOTE_N, answerOf, cleanChoice,
	closePoll, countVote, dropTags, findChoice, late, letGo, moveVote, newPoll, overdue, readAnswer,
	readPoll, readVote, sameChoice, textLength, timeUp,
} from './polls.js';
import {sameBytes} from './room-keys.js';

export const MAX_CHAT_LENGTH = 1000;
// How long, and how many, boxes wait for a secret this page does not hold yet.
export const WAIT_MS = 15000, MAX_WAITING_BOXES = 32;
// The chat's own queue of them is longer: a vote waits in it too, and the server cannot tell a
// vote from a message. At most so many characters in all, the oldest going first.
export const MAX_WAITING_CHATS = 128, MAX_WAITING_CHARACTERS = 262144;
// How many members who left are remembered, for a message of theirs still on its way.
const MAX_GONE = 64;
// What a poll's line tells the person concerned.
export const VOTE_REFUSED = "Your vote wasn't counted. Wait a moment and try again.";
export const CLOSE_REFUSED = 'The poll is still open. Wait a moment and try again.';
export const VOTE_LOST = "Your vote wasn't counted.";
export const POLL_FULL = 'This poll is full.';

// Control characters other than the tab and the line break, and the marks that override or
// isolate the text's direction.
const DROPPED = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
// Half of a surrogate pair without its other half.
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const ALPHANUMERIC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

// A message as it is written, before any cut: line breaks as `\n`, tabs kept (pasted code keeps
// its indent), without other control characters, lone surrogates, or direction marks, at most
// two line breaks in a row, and nothing blank at either end.
const tidy = (text) => String(text || '').replace(/\r\n/g, '\n').replace(/[\u2028\u2029]/g, '\n')
	.replace(DROPPED, '').replace(LONE, '').replace(/\n{3,}/g, '\n\n').trim();

// A message as it is sent and shown: tidied, and at most MAX_CHAT_LENGTH characters, cut
// between two characters, never through one. '' when nothing is left. The box never sends a
// longer one (`send` says 'long'), so the cut only ever meets a message someone else's page
// made longer.
export const cleanChat = (text) => [...tidy(text)].slice(0, MAX_CHAT_LENGTH).join('').trim();

// How many characters `text` is once tidied, uncut: what the box's count shows.
export const chatLength = (text) => [...tidy(text)].length;

// A page that sends and reads no polls or pictures, as one from before them: for the tests.
export const noExtras = () => !!globalThis.__hywtMediaNoExtras;

export const newMessageId = () => toBase64Url(randomBytes(12));
// A tag's four characters, each as likely as any other: a random byte's low six bits pick one
// of the 62, and the two values past them are drawn again (a byte taken modulo 62 would favour
// the first eight).
export const tagLetters = () => {
	let letters = '';
	while (letters.length < 4) {
		for (const byte of randomBytes(8)) {
			const index = byte & 63;
			if (index < ALPHANUMERIC.length && letters.length < 4) letters += ALPHANUMERIC[index];
		}
	}
	return letters;
};
const newTag = (member) => `~${tagLetters()}.${member}`;

export class Chat {
	// `env` is the room (room.js): {me, person, keys, connected, send, member(id), members(),
	// personOf(id), store, catchingUp?, held?(poll id), queue?, clock?}. `catchingUp` is true
	// for the first seconds after a welcome, and `held` names a poll not to vote on meanwhile. `keys` is the room's RoomKeys, `member` a roster
	// entry or undefined, `members` the whole roster (this page's own entry too), `store` a
	// ChatStore, `queue` the queue shared with the cards, and `clock` Date.now unless a test
	// gives another.
	constructor(env) {
		this.env = env;
		this.store = env.store;
		this.queue = env.queue || serial();
		this.clock = env.clock || Date.now;
		this.code = '';
		// Oldest first: {id, who, name, text, at, note?, poll?} or {gap: true, at}. A poll whose
		// time was up when it was loaded is `over`: its close is not news.
		this.messages = [];
		this.ids = new Set();
		// A sender -> the last name this page knew them by.
		this.people = {};
		this.version = 0;
		// Sent and not passed back yet, oldest first: {id, kind, sent}, with `text` and `note`,
		// `locked` (written or
		// sealed under a password), a poll's `spec`, a vote's `poll`, `n` and `choice`, or a close's `poll`.
		this.waiting = [];
		// Closes from a member whose card has not come yet: {tag, poll, seq, again, at}.
		this.closes = [];
		// A poll's message id -> what its line tells this person.
		this.lines = new Map();
		// When the connection last dropped, and whether it is still down.
		this.droppedAt = 0;
		this.down = false;
		this.tickedAt = 0;
		// Boxes waiting for a secret: {from, box, at, seq, sender, again}.
		// The list of secrets the ones sent were sealed under.
		this.cut = undefined;
		// Boxes waiting for a secret: {from, box, at}.
		this.boxes = [];
		// How many boxes have arrived, which numbers them in the server's order.
		this.seq = 0;
		// member id -> its visit tag, while it has no card.
		this.tags = new Map();
		// member id -> {id, name, who} for members who left during this membership: the server
		// sends a room's last messages again after a resume, and one of theirs is still theirs.
		this.gone = new Map();
		this.membership = 0;
		this.onMessage = () => {};
		// A live message from someone else was shown (not one this page sent, nor one the server
		// sent again after a resume), with that message: the room's chat sound.
		this.onHeard = () => {};
		this.onChange = () => {};
		this.onRefused = () => {};
		// This page's poll was passed back (its id), or refused (reason, spec, id).
		this.onPosted = () => {};
		this.onRefusedPoll = () => {};
		// A picture was refused: (reason, what `sendPicture` was given).
		this.onRefusedPicture = () => {};
		// A poll closed while this page watched: its message.
		this.onPollClosed = () => {};
		// Words for this person alone, to be spoken.
		this.onSay = () => {};
	}

	// Whether a message can be sent now: the socket is connected and the room's keys are here.
	get ready() {
		return !!this.env.connected && this.env.keys.ready;
	}

	// A new membership of room `code`: what is kept for the room shows again, with a line where
	// this page was away, unless this page created the room, which has no past.
	begin(code, created) {
		this.membership++;
		this.code = code;
		if (created) this.store.forget(code);
		const kept = this.store.load(code);
		// The store holds no picture's bytes: this page still has those it had.
		const pictures = new Map(this.messages.filter((each) => typeof each.picture === 'object')
			.map((each) => [each.id, each.picture]));
		this.messages = kept.messages.map((each) => (each.picture && pictures.has(each.id)
			? {...each, picture: pictures.get(each.id)} : each));
		this.people = kept.people;
		this.ids = new Set(this.messages.filter((entry) => !entry.gap).map((entry) => entry.id));
		// A vote under a visit tag stays under it for good: its card cannot come now.
		for (const message of this.messages) {
			if (!message.poll) continue;
			dropTags(message.poll);
			if (timeUp(message.poll, this.clock())) message.over = true;
		}
		this.boxes = [];
		this.closes = [];
		this.lines.clear();
		this.tags.clear();
		this.gone.clear();
		const last = this.messages[this.messages.length - 1];
		if (last && !last.gap) {
			this.messages.push({gap: true, at: this.clock()});
			this.save();
		}
		this.changed();
	}

	// The connection went down. A poll sent again after it counts from `heard`, when the server
	// was last heard: a dead socket takes seconds to be noticed.
	dropped(heard = this.clock()) {
		if (this.down) return;
		this.down = true;
		this.droppedAt = Math.min(heard, this.clock());
	}

	// Any welcome: what still waits goes again, under the same id. A vote waits for `tick`,
	// which knows whether its poll is held.
	welcomed() {
		this.down = false;
		// A vote no longer pending was only kept for a refusal, which cannot come now.
		this.waiting = this.waiting.filter((item) => {
			if (item.kind !== 'vote') return true;
			const message = this.pollOf(item.poll);
			return !!message && !!message.poll.pending && message.poll.pending.n === item.n;
		});
		this.giveBack();
		for (const item of this.waiting) {
			item.sent = false;
			if (item.kind === 'vote') item.dropped = true;
			else this.seal(item);
		}
		this.namesChanged();
	}

	// Sends `text`: '' once it is on its way, 'empty' for nothing to send, 'long' for more than
	// MAX_CHAT_LENGTH characters (it is never cut here), and 'offline' while the socket is down
	// or the room's keys are not here. `note` marks it a status note.
	send(text, {note = false} = {}) {
		const clean = cleanChat(text);
		if (!clean) return 'empty';
		if (chatLength(text) > MAX_CHAT_LENGTH) return 'long';
		if (!this.ready) return 'offline';
		this.post({kind: 'text', text: clean, note: note && !noSignals()});
		return '';
	}

	// Sends a picture made by chat-picture.js, `source` being what it was made from: '' once
	// on its way, or 'offline'.
	sendPicture(picture, source = null) {
		if (!this.ready || noExtras()) return 'offline';
		this.post({kind: 'picture', picture, source});
		return '';
	}

	// How many are here to receive what is sent, this page too.
	present() {
		return this.env.members().filter((member) => !member.away).length || 1;
	}

	post(item) {
		const posted = {id: newMessageId(), sent: false, locked: this.locked, ...item};
		this.waiting.push(posted);
		this.seal(posted);
		return posted.id;
	}

	// Posts a poll (polls.js's `checkDraft` gives its `spec`): its id, or '' while it cannot be
	// sent.
	postPoll(spec) {
		return this.ready && !noExtras() ? this.post({kind: 'poll', spec}) : '';
	}

	// The message carrying poll `id`, or undefined.
	pollOf(id) {
		return this.messages.find((message) => message.id === id && !!message.poll);
	}

	held(id) {
		return !!(this.env.held && this.env.held(id));
	}

	// Whether this person can vote on `message`'s poll now.
	canVote(message) {
		const poll = message.poll;
		return this.ready && !noExtras() && !poll.closed && !poll.pending
			&& !timeUp(poll, this.clock()) && !this.held(message.id);
	}

	// Votes for `choice` on poll `id`, adding it where the poll takes added ones. '' once it is
	// on its way, 'no' where this person cannot vote, 'same' for the choice they have, 'empty',
	// 'long' for an added choice past its length, or 'full'.
	vote(id, choice) {
		const message = this.pollOf(id);
		if (!message || !this.canVote(message)) return 'no';
		const poll = message.poll;
		let text = cleanChoice(choice);
		if (!text) return 'empty';
		const index = findChoice(poll, text);
		if (index >= 0) text = poll.choices[index];
		else if (!poll.others) return 'no';
		else if (textLength(choice) > MAX_CHOICE) return 'long';
		const mine = poll.votes[this.env.person.id];
		if (mine && mine[1] === index) return 'same';
		if ((index < 0 && poll.choices.length >= MAX_CHOICES)
			|| (!mine && Object.keys(poll.votes).length >= MAX_VOTERS)) {
			this.tell(id, POLL_FULL);
			return 'full';
		}
		poll.n = Math.min(MAX_VOTE_N, Math.max(poll.n, mine ? mine[0] : 0) + 1);
		// Kept before it goes, so a reload sends it again.
		poll.pending = {n: poll.n, choice: text};
		this.lines.delete(id);
		this.save();
		this.post({kind: 'vote', poll: id, n: poll.n, choice: text});
		this.changed();
		return '';
	}

	// Closes poll `id`, which only its creator can.
	close(id) {
		const message = this.pollOf(id);
		if (!message || !this.mine(message) || message.poll.closed || !this.ready || noExtras()
			|| this.waiting.some((item) => item.kind === 'close' && item.poll === id)) return false;
		this.lines.delete(id);
		this.post({kind: 'close', poll: id});
		this.changed();
		return true;
	}

	tell(id, words) {
		this.lines.set(id, words);
		this.onSay(words);
		this.changed();
	}

	// Whether the room's keys are under a password now.
	get locked() {
		return !sameBytes(this.env.keys.kex, OPEN_KEX);
	}

	// The password was removed: what waits from under it is never sent without one. Text and
	// pictures come back to their writer, a vote is lost, and a note or a close is dropped.
	giveBack() {
		if (this.locked) return;
		const back = this.waiting.filter((item) => item.locked);
		if (!back.length) return;
		this.waiting = this.waiting.filter((item) => !item.locked);
		const text = [];
		for (const item of back) {
			if (item.kind === 'text' && !item.note) text.push(item.text);
			else if (item.kind === 'poll') text.push(item.spec.question);
			else if (item.kind === 'picture') this.onRefusedPicture('password_removed', item);
			else if (item.kind === 'vote') {
				const message = this.pollOf(item.poll);
				if (!message) continue;
				message.poll.pending = null;
				this.save();
				this.tell(item.poll, VOTE_LOST);
			}
		}
		if (text.length) this.onRefused('password_removed', text.join('\n'));
	}

	seal(item) {
		item.sealing = true;
		this.queue(async () => {
			item.sealing = false;
			const keys = this.env.keys;
			if (!this.waiting.includes(item) || !keys.ready || !this.env.connected) return;
			if (item.kind === 'vote') {
				const message = this.pollOf(item.poll);
				// `sendVotes` clears one that can no longer go.
				if (!message || message.poll.closed || timeUp(message.poll, this.clock())
					|| this.held(item.poll)) return;
			}
			const id = keys.current, cut = keys.cut, kex = keys.kex;
			item.locked ||= this.locked;
			const picture = item.kind === 'picture';
			const box = await (picture ? sealChatBytes : sealChat)(id, keys.secrets.get(id),
				this.code, this.env.me, this.payload(item));
			// The password changed meanwhile: the new list seals it again.
			if (keys.cut !== cut || keys.kex !== kex) return;
			// Not reached by 1000 characters, nor by a picture shrunk to fit; a box the server
			// would refuse is never sent.
			if (box.length > (picture ? MAX_CHAT_BOX_LENGTH : MAX_TEXT_BOX_LENGTH)) {
				this.waiting = this.waiting.filter((each) => each !== item);
				return;
			}
			item.sent = !!this.env.send({type: 'chat', box});
		});
	}

	// What `item`'s box holds.
	payload({id, kind, text, note, spec, poll, n, choice, picture}) {
		if (kind === 'picture') return packPicture({id: fromBase64Url(id), ...picture});
		if (kind === 'poll') return {id, text: `Poll: ${spec.question}`, poll: spec};
		if (kind === 'close') return {id, close: poll};
		if (kind === 'vote') {
			const vote = {poll, n, choice};
			return {id, vote, pad: votePad(vote)};
		}
		return note ? {id, text, note: true, pad: notePad(text)} : {id, text};
	}

	// The server did not take a message: the oldest still waiting comes back to its writer, or,
	// a note, is dropped. In the queue's order, so an earlier message's echo is opened first and
	// is no longer waiting.
	refused(reason) {
		return this.queue(() => {
			const item = this.waiting.find((each) => each.sent) || this.waiting[0];
			if (!item) return;
			this.waiting = this.waiting.filter((each) => each !== item);
			// Closed, or its time up: there is nothing to try again.
			const asked = item.poll && this.pollOf(item.poll);
			const closed = !!asked && asked.poll.closed;
			const over = closed || (!!asked && timeUp(asked.poll, this.clock()));
			if (item.kind === 'poll') this.onRefusedPoll(reason, item.spec, item.id);
			else if (item.kind === 'picture') this.onRefusedPicture(reason, item);
			else if (item.kind === 'close') {
				if (!closed) this.tell(item.poll, CLOSE_REFUSED);
			} else if (item.kind === 'vote') {
				const message = this.pollOf(item.poll);
				if (message && message.poll.pending && message.poll.pending.n === item.n) {
					message.poll.pending = null;
					this.save();
				}
				this.tell(item.poll, over ? VOTE_LOST : VOTE_REFUSED);
			} else if (!item.note) {
				this.onRefused(reason, item.text);
			}
		});
	}

	// A sealed message the server passed on from member `from`, this page's own too. `again`
	// marks one it sent again after a resume.
	received(from, box, again = false) {
		const sender = this.env.member(from) || this.gone.get(from);
		const most = noExtras() ? MAX_TEXT_BOX_LENGTH : MAX_CHAT_BOX_LENGTH;
		if (!sender || typeof box !== 'string' || box.length > most) return;
		const entry = {from, box, at: this.clock(), seq: ++this.seq, sender, again};
		const membership = this.membership;
		this.queue(() => this.open(entry, membership));
	}

	async open(entry, membership) {
		if (membership !== this.membership) return;
		const payload = await openChat(this.env.keys.secrets, this.code, entry.from, entry.box);
		if (membership !== this.membership) return;
		if (payload === LATER) {
			this.hold(entry);
			return;
		}
		this.accept(entry, payload);
	}

	// Keeps a box for the secret it names.
	hold(entry) {
		this.boxes.push(entry);
		let characters = this.boxes.reduce((sum, each) => sum + each.box.length, 0);
		while (this.boxes.length > MAX_WAITING_CHATS || characters > MAX_WAITING_CHARACTERS) {
			characters -= this.boxes.shift().box.length;
		}
	}

	accept(entry, payload) {
		if (payload instanceof Uint8Array) return this.acceptPicture(entry, payload);
		if (!payload || typeof payload !== 'object' || typeof payload.id !== 'string'
			|| !MESSAGE_ID.test(payload.id) || entry.box.length > MAX_TEXT_BOX_LENGTH) return;
		const me = entry.from === this.env.me;
		let posted = false;
		if (me) {
			posted = this.waiting.some((item) => item.id === payload.id && item.kind === 'poll');
			this.waiting = this.waiting.filter((item) => item.id !== payload.id);
		}
		if (!noExtras() && payload.vote !== undefined) return this.acceptVote(entry, payload);
		if (!noExtras() && payload.close !== undefined) return this.acceptClose(entry, payload);
		if (typeof payload.text !== 'string') return;
		let text = cleanChat(payload.text), poll = null;
		if (!noExtras() && payload.poll !== undefined) {
			const spec = readPoll(payload.poll);
			if (!spec) return;
			text = `Poll: ${spec.question}`;
			poll = newPoll(spec, entry.at, entry.again ? this.droppedAt : 0);
		}
		if (!text) return;
		if (posted) this.onPosted(payload.id);
		if (this.ids.has(payload.id)) return;
		const who = this.senderOf(entry);
		// The roster's entry now, or as it was when the member left.
		const sender = this.env.member(entry.from) || entry.sender;
		const message = {id: payload.id, who, name: sender.name, text, at: entry.at};
		if (payload.note === true && !noSignals()) message.note = true;
		if (poll) message.poll = poll;
		if (entry.again) message.again = true;
		this.add(message);
		if (!me && !entry.again && !message.note) this.onHeard(message);
		this.changed();
	}

	// A picture's bytes are walked, never decoded, before it is kept.
	acceptPicture(entry, bytes) {
		const picture = !noExtras() && unpackPicture(bytes);
		if (!picture) return;
		const id = toBase64Url(picture.id);
		const me = entry.from === this.env.me;
		if (me) this.waiting = this.waiting.filter((item) => item.id !== id);
		if (this.ids.has(id)) return;
		const {type, width, height, color, file} = picture;
		const sender = this.env.member(entry.from) || entry.sender;
		const message = {id, who: this.senderOf(entry), name: sender.name, text: 'Picture',
			at: entry.at, picture: sound(type, file, width, height)
				? {type, width, height, color, file} : {broken: true}};
		if (entry.again) message.again = true;
		this.add(message);
		if (!me && !entry.again) this.onHeard(message);
		this.changed();
	}

	add(message) {
		this.ids.add(message.id);
		this.people[message.who] = message.name;
		this.messages.push(message);
		this.messages = trimMessages(this.messages);
		// The ids of messages long gone from the list are let go with them.
		if (this.ids.size > 4 * MAX_MESSAGES) {
			this.ids = new Set(this.messages.filter((each) => !each.gap).map((each) => each.id));
		}
		this.save();
		this.onMessage(message);
	}

	// Who sent a box: this person, the sender's person ID, or their tag for this visit.
	senderOf(entry) {
		if (entry.from === this.env.me) return this.env.person.id;
		const left = this.gone.get(entry.from);
		return this.env.personOf(entry.from) || (left && left.who) || this.tag(entry.from);
	}

	// Whether a box that arrived before this one still waits for a key.
	waitsBefore(seq) {
		return this.boxes.some((each) => each.seq < seq);
	}

	// The poll a vote or a close is for; one not here yet may be in a box that arrived before
	// it, so the box waits for that.
	target(entry, id) {
		const message = typeof id === 'string' ? this.pollOf(id) : undefined;
		if (!message && this.waitsBefore(entry.seq)) this.hold(entry);
		return message;
	}

	// The newest `most` polls whose votes are not let go of, newest first: what this page asks
	// about after a welcome.
	askable(most) {
		return this.messages.filter((message) => message.poll && !message.poll.final)
			.slice(-most).reverse().map((message) => message.id);
	}

	// The box that answers a member asking about poll `id`, or null where it is not here.
	answerBox(id) {
		const message = this.pollOf(id);
		if (!message || noExtras()) return null;
		const poll = answerOf(id, message.poll, this.env.person.id);
		return {poll, pad: answerPad(poll)};
	}

	// Member `from`'s catch-up answer, `value` its box's `poll`, once `taken` says it counts.
	answered(from, value, taken) {
		const answer = readAnswer(value);
		if (!answer || noExtras() || !taken(answer.id, answer.closed)) return;
		const message = this.pollOf(answer.id), sender = this.env.member(from);
		if (!message || !sender || !answer.n) return;
		const poll = message.poll, who = this.senderOf({from, sender});
		if (countVote(poll, who, answer, answer.at) !== 'counted') return;
		if (who === this.env.person.id) poll.n = Math.max(poll.n, answer.n);
		this.save();
		this.changed();
	}

	// Others say poll `id` closed while this page was away.
	closeHeard(id) {
		const message = this.pollOf(id);
		if (!message || message.poll.closed) return;
		this.finish(message, this.clock(), this.seq + 1);
		this.save();
		this.changed();
	}

	acceptVote(entry, payload) {
		const vote = readVote(payload.vote);
		const message = vote && this.target(entry, vote.poll);
		if (!message) return;
		const poll = message.poll, me = this.env.person.id, who = this.senderOf(entry);
		// After a close, by the order of arrival; one loaded closed takes no live votes.
		if (poll.closed && !(entry.seq < poll.closeSeq)) return;
		// Sent again after a resume, it was sent while the timer still ran.
		if (!entry.again && late(poll, entry.at)) return;
		// A close waiting for its key, or for its sender's card, may turn out to have come
		// first: what arrives meanwhile is noted, to count again without it.
		const log = poll.undo || (this.waitsBefore(entry.seq)
			|| this.closes.some((close) => close.poll === vote.poll && close.seq < entry.seq)
			? {votes: [], base: new Map(), added: new Set()} : null);
		const added = findChoice(poll, vote.choice) < 0;
		if (log && !log.base.has(who)) {
			const held = Object.hasOwn(poll.votes, who) ? poll.votes[who] : null;
			log.base.set(who, held && {n: held[0], choice: poll.choices[held[1]]});
		}
		const result = countVote(poll, who, vote);
		if (who === me) {
			poll.n = Math.max(poll.n, vote.n);
			if (poll.pending && vote.n >= poll.pending.n) poll.pending = null;
			if (result === 'full') this.tell(vote.poll, POLL_FULL);
			else if (result === 'counted') this.lines.delete(vote.poll);
		}
		if (log) {
			poll.undo = log;
			log.votes.push({seq: entry.seq, who, vote});
			if (added && findChoice(poll, vote.choice) >= 0) log.added.add(vote.choice);
		}
		this.save();
		this.changed();
	}

	// Takes back the votes that arrived after a close at `seq`: whoever cast one has their vote
	// counted again from those before it.
	takeBack(poll, seq) {
		const log = poll.undo;
		delete poll.undo;
		if (!log) return;
		const back = new Set(log.votes.filter((each) => each.seq >= seq).map((each) => each.who));
		if (!back.size) return;
		// Every vote from before it counts again, whoever cast it: one since taken back may have
		// filled the poll. One already counted changes nothing.
		const before = log.votes.filter((each) => each.seq < seq);
		for (const who of back) {
			const held = log.base.get(who);
			const index = held ? findChoice(poll, held.choice) : -1;
			if (index >= 0) poll.votes[who] = [held.n, index];
			else delete poll.votes[who];
		}
		for (const choice of log.added) {
			const index = findChoice(poll, choice);
			const votes = Object.values(poll.votes);
			if (index < 0 || votes.some((vote) => vote[1] === index)
				|| before.some((each) => sameChoice(each.vote.choice, choice))) continue;
			poll.choices.splice(index, 1);
			for (const vote of votes) if (vote[1] > index) vote[1]--;
		}
		for (const {who, vote} of before.sort((a, b) => a.seq - b.seq)) {
			countVote(poll, who, vote);
		}
	}

	acceptClose(entry, payload) {
		const message = this.target(entry, payload.close);
		if (!message) return;
		const who = this.senderOf(entry);
		if (who === message.who) {
			this.closeBy(message, entry);
		} else if (who.startsWith('~')) {
			// It waits for the card that says whether this is the creator.
			this.closes.push({tag: who, poll: message.id, seq: entry.seq, at: entry.at,
				again: entry.again});
			if (this.closes.length > MAX_WAITING_BOXES) this.closes.shift();
		}
	}

	// The creator's close, which arrived as `entry` did.
	closeBy(message, {seq, at, again}) {
		const poll = message.poll;
		if (poll.closed && !(seq < poll.closeSeq)) return;
		const was = poll.closed;
		this.takeBack(poll, seq);
		this.finish(message, at, seq);
		this.save();
		if (!was) {
			// An earlier box may hold a vote: the result is said once it has opened, or never will.
			if (this.waitsBefore(seq)) poll.closing = again ? 'quiet' : 'say';
			else if (!again) this.onPollClosed(message);
		}
		this.changed();
	}

	// Says the closes that no earlier box holds up any more, and lets go of what was noted to
	// count again.
	settle() {
		for (const message of this.messages) {
			const poll = message.poll;
			if (!poll) continue;
			if (poll.undo && !this.boxes.length
				&& !this.closes.some((close) => close.poll === message.id)) delete poll.undo;
			if (!poll.closing || this.waitsBefore(poll.closeSeq)) continue;
			const news = poll.closing === 'say';
			delete poll.closing;
			if (news) this.onPollClosed(message);
			this.changed();
		}
	}

	// `message`'s poll closed at `at`: boxes that arrived after `seq` count no more.
	finish(message, at, seq) {
		const poll = message.poll;
		const lost = this.waiting.find((item) => item.kind === 'vote' && item.poll === message.id
			&& item.dropped && !item.sent);
		closePoll(poll, at);
		poll.closeSeq = seq;
		// A vote already said to be lost still is.
		if (this.lines.get(message.id) !== VOTE_LOST) this.lines.delete(message.id);
		if (lost) {
			this.waiting = this.waiting.filter((item) => item !== lost);
			this.tell(message.id, VOTE_LOST);
		}
	}

	tag(member) {
		if (!this.tags.has(member)) this.tags.set(member, newTag(member));
		return this.tags.get(member);
	}

	// `member` (its roster entry) left the room: who it was is kept for a message of theirs that
	// arrives after. Called while its card is still held (cards.js).
	left(member) {
		if (!member) return;
		this.gone.delete(member.id);
		this.gone.set(member.id, {id: member.id, name: member.name, who: this.whoOf(member.id)});
		if (this.gone.size > MAX_GONE) this.gone.delete(this.gone.keys().next().value);
	}

	// The room's keys changed: boxes that waited for a secret are tried again, and a message
	// that could not be sealed yet is sent.
	keysChanged() {
		const boxes = this.boxes.sort((a, b) => a.seq - b.seq), now = this.clock(), membership = this.membership;
		this.boxes = [];
		for (const entry of boxes) {
			if (now - entry.at <= WAIT_MS) this.queue(() => this.open(entry, membership));
		}
		if (this.env.keys.cut !== this.cut) {
			this.cut = this.env.keys.cut;
			for (const item of this.waiting) item.sent = false;
		}
		this.giveBack();
		for (const item of this.waiting) if (!item.sent && !item.sealing) this.seal(item);
	}

	// Member `id`'s card arrived: its messages under a visit tag become the person's.
	known(id, person) {
		const tag = this.tags.get(id);
		if (tag) {
			this.tags.delete(id);
			for (const message of this.messages) {
				if (message.who === tag) message.who = person;
				if (!message.poll) continue;
				moveVote(message.poll, tag, person);
				const log = message.poll.undo;
				if (!log) continue;
				for (const each of log.votes) if (each.who === tag) each.who = person;
				if (log.base.has(tag) && !log.base.has(person)) log.base.set(person, log.base.get(tag));
			}
			delete this.people[tag];
			const closes = this.closes.filter((close) => close.tag === tag);
			this.closes = this.closes.filter((close) => close.tag !== tag);
			for (const close of closes) {
				const message = this.pollOf(close.poll);
				if (message && message.who === person) this.closeBy(message, close);
			}
		}
		this.namesChanged();
		if (tag) this.save();
	}

	// A name may have changed (a rename, a card, a welcome): each sender present is remembered
	// by the name they have now.
	namesChanged() {
		let changed = false;
		for (const member of this.env.members()) {
			const who = this.whoOf(member.id);
			if (who && this.people[who] !== member.name) {
				this.people[who] = member.name;
				changed = true;
			}
		}
		if (changed && this.messages.length) this.save();
		this.changed();
	}

	whoOf(id) {
		if (id === this.env.me) return this.env.person.id;
		return this.env.personOf(id) || this.tags.get(id) || '';
	}

	// The name a message's sender has now: a member here with its `who`, else the last name this
	// page knew them by, else the name it came with.
	nameOf(message) {
		if (!message || message.gap) return '';
		for (const member of this.env.members()) {
			if (this.whoOf(member.id) === message.who) return member.name;
		}
		return this.people[message.who] || message.name;
	}

	// Whether this person sent `message`.
	mine(message) {
		return !!message && !message.gap && message.who === this.env.person.id;
	}

	// Each tick: boxes that waited too long for a secret are dropped, polls whose time is up
	// close, votes still waiting go, and who voted in a closed poll is let go of.
	tick(now = this.clock()) {
		if (this.boxes.length) this.boxes = this.boxes.filter((entry) => now - entry.at <= WAIT_MS);
		// Time counts towards letting go a second a tick at most: not time asleep or offline.
		const passed = Math.min(1000, Math.max(0, now - this.tickedAt));
		this.tickedAt = now;
		const polls = this.messages.filter((message) => message.poll && !message.poll.final);
		if (!polls.length) return;
		const settled = this.env.connected && !this.env.catchingUp;
		if (settled && polls.some(({poll}) => !poll.closed && overdue(poll, now))) {
			// Behind what is still being opened.
			this.queue(() => this.closeOverdue(now));
		}
		// Behind what is still being opened, too.
		if (polls.some(({poll}) => poll.closing || poll.undo)) this.queue(() => this.settle());
		for (const message of polls) {
			const poll = message.poll;
			if (!settled || !poll.closed || poll.closing) continue;
			poll.openFor = (poll.openFor || 0) + passed;
			if (poll.openFor < LET_GO_MS) continue;
			letGo(poll, this.env.person.id);
			delete poll.undo;
			this.save();
		}
		if (polls.some(({poll}) => poll.pending)) this.queue(() => this.sendVotes());
	}

	closeOverdue(now) {
		for (const message of this.messages) {
			const poll = message.poll;
			if (!poll || poll.closed || !overdue(poll, now)
				|| this.boxes.some((each) => each.at <= poll.ends + GRACE_MS)) continue;
			this.finish(message, now, this.seq + 1);
			this.save();
			if (!message.over) this.onPollClosed(message);
			this.changed();
		}
	}

	// A vote not passed back yet goes, once its poll is not held; one that can no longer count
	// is cleared, its number still used.
	sendVotes() {
		if (!this.ready) return;
		for (const message of this.messages) {
			const poll = message.poll;
			if (!poll || !poll.pending || this.held(message.id)) continue;
			const item = this.waiting.find((each) => each.kind === 'vote'
				&& each.poll === message.id && each.n === poll.pending.n);
			if (poll.closed || timeUp(poll, this.clock())) {
				poll.pending = null;
				// One sent stays until its echo or refusal, which would else be another's.
				if (item && !item.sent) {
					this.waiting = this.waiting.filter((each) => each !== item);
					if (item.dropped) this.tell(message.id, VOTE_LOST);
				}
				this.save();
				this.changed();
			} else if (!item) {
				this.post({kind: 'vote', poll: message.id, ...poll.pending});
			} else if (!item.sent && !item.sealing) {
				this.seal(item);
			}
		}
	}

	save() {
		if (this.code) this.store.save(this.code, this.messages, this.people);
	}

	changed() {
		this.version++;
		this.onChange();
	}
}
