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
// arrives (`seq`, `at`), before it waits.
//
// Each message records `who` sent it: the sender's person ID from its card (cards.js), or,
// until a card arrives, a tag for this visit, `~<4 characters>.<member id>`, which the card
// replaces. Its name line is always the sender's name now (`nameOf`).
//
// The server cannot read the text, so cleaning it (`cleanChat`) is the page's alone.

import {LATER, openChat, randomBytes, sealChat, toBase64Url} from './crypto/keys.js';
import {serial} from './cards.js';
import {MAX_MESSAGES, MESSAGE_ID, trimMessages} from './chat-store.js';
import {MAX_CHAT_BOX_LENGTH, MAX_TEXT_BOX_LENGTH} from './net/protocol.js';
import {noSignals, notePad} from './pad.js';

export const MAX_CHAT_LENGTH = 1000;
// How long, and how many, boxes wait for a secret this page does not hold yet.
export const WAIT_MS = 15000, MAX_WAITING_BOXES = 32;
// The chat's own queue of them is longer: a vote waits in it too, and the server cannot tell a
// vote from a message. At most so many characters in all, the oldest going first.
export const MAX_WAITING_CHATS = 128, MAX_WAITING_CHARACTERS = 262144;
// How many members who left are remembered, for a message of theirs still on its way.
const MAX_GONE = 64;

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
	// personOf(id), store, catchingUp?, queue?, clock?}. `keys` is the room's RoomKeys, `member` a roster
	// entry or undefined, `members` the whole roster (this page's own entry too), `store` a
	// ChatStore, `queue` the queue shared with the cards, and `clock` Date.now unless a test
	// gives another.
	constructor(env) {
		this.env = env;
		this.store = env.store;
		this.queue = env.queue || serial();
		this.clock = env.clock || Date.now;
		this.code = '';
		// Oldest first: {id, who, name, text, at, note?} or {gap: true, at}.
		this.messages = [];
		this.ids = new Set();
		// A sender -> the last name this page knew them by.
		this.people = {};
		this.version = 0;
		// Sent and not passed back yet, oldest first: {id, text, sent, note}.
		this.waiting = [];
		// Boxes waiting for a secret: {from, box, at, seq, sender, again}.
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
		// sent again after a resume): the room's chat sound.
		this.onHeard = () => {};
		this.onChange = () => {};
		this.onRefused = () => {};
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
		this.messages = kept.messages;
		this.people = kept.people;
		this.ids = new Set(this.messages.filter((entry) => !entry.gap).map((entry) => entry.id));
		this.boxes = [];
		this.tags.clear();
		this.gone.clear();
		const last = this.messages[this.messages.length - 1];
		if (last && !last.gap) {
			this.messages.push({gap: true, at: this.clock()});
			this.save();
		}
		this.changed();
	}

	// Any welcome: what still waits goes again, under the same id.
	welcomed() {
		for (const item of this.waiting) {
			item.sent = false;
			this.seal(item);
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
		const item = {id: newMessageId(), text: clean, sent: false, note: note && !noSignals()};
		this.waiting.push(item);
		this.seal(item);
		return '';
	}

	seal(item) {
		this.queue(async () => {
			const keys = this.env.keys;
			if (!this.waiting.includes(item) || !keys.ready || !this.env.connected) return;
			const id = keys.current;
			const payload = {id: item.id, text: item.text};
			if (item.note) Object.assign(payload, {note: true, pad: notePad(item.text)});
			const box = await sealChat(id, keys.secrets.get(id), this.code, this.env.me, payload);
			// Not reached by 1000 characters; a box the server would refuse is never sent.
			if (box.length > MAX_TEXT_BOX_LENGTH) {
				this.waiting = this.waiting.filter((each) => each !== item);
				return;
			}
			item.sent = !!this.env.send({type: 'chat', box});
		});
	}

	// The server did not take a message: the oldest still waiting comes back to its writer, or,
	// a note, is dropped. In the queue's order, so an earlier message's echo is opened first and
	// is no longer waiting.
	refused(reason) {
		return this.queue(() => {
			const item = this.waiting.find((each) => each.sent) || this.waiting[0];
			if (!item) return;
			this.waiting = this.waiting.filter((each) => each !== item);
			if (!item.note) this.onRefused(reason, item.text);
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
		if (!payload || typeof payload !== 'object' || typeof payload.id !== 'string'
			|| !MESSAGE_ID.test(payload.id) || typeof payload.text !== 'string'
			|| entry.box.length > MAX_TEXT_BOX_LENGTH) return;
		const me = entry.from === this.env.me;
		if (me) this.waiting = this.waiting.filter((item) => item.id !== payload.id);
		const text = cleanChat(payload.text);
		if (!text || this.ids.has(payload.id)) return;
		// The roster's entry now, or as it was when the member left.
		const sender = this.env.member(entry.from) || entry.sender;
		const left = this.gone.get(entry.from);
		const who = me ? this.env.person.id
			: this.env.personOf(entry.from) || (left && left.who) || this.tag(entry.from);
		const message = {id: payload.id, who, name: sender.name, text, at: entry.at};
		if (payload.note === true && !noSignals()) message.note = true;
		this.ids.add(message.id);
		this.people[who] = sender.name;
		this.messages.push(message);
		this.messages = trimMessages(this.messages);
		// The ids of messages long gone from the list are let go with them.
		if (this.ids.size > 4 * MAX_MESSAGES) {
			this.ids = new Set(this.messages.filter((each) => !each.gap).map((each) => each.id));
		}
		this.save();
		this.onMessage(message);
		if (!me && !entry.again && !message.note) this.onHeard();
		this.changed();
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
		const boxes = this.boxes, now = this.clock(), membership = this.membership;
		this.boxes = [];
		for (const entry of boxes) {
			if (now - entry.at <= WAIT_MS) this.queue(() => this.open(entry, membership));
		}
		for (const item of this.waiting) if (!item.sent) this.seal(item);
	}

	// Member `id`'s card arrived: its messages under a visit tag become the person's.
	known(id, person) {
		const tag = this.tags.get(id);
		if (tag) {
			this.tags.delete(id);
			for (const message of this.messages) if (message.who === tag) message.who = person;
			delete this.people[tag];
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

	// Each tick: boxes that waited too long for a secret are dropped.
	tick(now = this.clock()) {
		if (this.boxes.length) this.boxes = this.boxes.filter((entry) => now - entry.at <= WAIT_MS);
	}

	save() {
		if (this.code) this.store.save(this.code, this.messages, this.people);
	}

	changed() {
		this.version++;
		this.onChange();
	}
}
