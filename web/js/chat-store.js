// A room's messages kept in this browser, so a person who reloads or comes back to the same room
// sees again what they received live. Nothing here is ever sent anywhere.
//
// One localStorage entry a room, `hywt.chat.v1.<CODE>`: {v: 1, at, people, messages}, where
// `people` maps a sender (a person ID) to the last name this page knew them by, and a message
// is {id, who, name, text, at}, with `note: true` for a status note, or the line that marks an
// absence, {gap: true, at}. A poll's message carries its `poll` too (polls.js), and a picture's
// `picture: true` only: a picture's bytes are never written. A room keeps
// its newest MAX_MESSAGES and MAX_CHARACTERS of text, a poll's entry counted with it; the browser keeps MAX_ROOMS rooms, the
// one written longest ago going first, each for MAX_AGE_MS after it was last written.
//
// `clean`, once as the site loads, lets go of who voted in the polls long over and deletes the
// rooms past their age. Nothing is deleted while the site stays closed.
//
// A browser that refuses storage, or is still full once the other rooms are gone, keeps a
// room's messages in memory for this page load only. Anything stored that is not the right
// shape is skipped, entry by entry.

import {knownPersonId} from './crypto/person.js';
import {LET_GO_MS, closePoll, letGo, readStored, storedPoll} from './polls.js';

const PREFIX = 'hywt.chat.v1.';
export const MAX_MESSAGES = 200, MAX_CHARACTERS = 100000, MAX_ROOMS = 6;
export const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
// A message's id as its sender made it (12 random bytes, base64url), and a sender: a person ID
// or a tag for one visit (chat.js).
export const MESSAGE_ID = /^[A-Za-z0-9_-]{1,32}$/;
export const SENDER = /^(?:[A-Za-z0-9_-]{22}|~[A-Za-z0-9]{4}\.\d{1,10})$/;
// The most UTF-16 units a message's text holds: chat.js's MAX_CHAT_LENGTH characters, each of
// at most two.
const MAX_TEXT_UNITS = 2000;

const defaultStorage = () => {
	try {
		return localStorage;
	} catch (e) {
		return null;
	}
};

const isTime = (value) => typeof value === 'number' && Number.isFinite(value);
const isText = (value, most) => typeof value === 'string' && value.length <= most;

// One stored entry as a message or a gap line, or null for anything else.
const message = (entry) => {
	if (!entry || typeof entry !== 'object' || !isTime(entry.at)) return null;
	if (entry.gap === true) return {gap: true, at: entry.at};
	if (typeof entry.id !== 'string' || !MESSAGE_ID.test(entry.id) || typeof entry.who !== 'string'
		|| !SENDER.test(entry.who) || !isText(entry.name, 256)
		|| !isText(entry.text, MAX_TEXT_UNITS) || !entry.text) return null;
	const kept = {id: entry.id, who: entry.who, name: entry.name, text: entry.text, at: entry.at};
	if (entry.note === true) kept.note = true;
	const poll = entry.poll === undefined ? null : readStored(entry.poll);
	if (poll) kept.poll = poll;
	if (entry.picture === true) kept.picture = true;
	return kept;
};

// A message as it is written.
const written = ({again, over, ...entry}) => {
	if (entry.poll) entry.poll = storedPoll(entry.poll);
	if (entry.picture) entry.picture = true;
	return entry;
};

// The newest messages that fit a room's limits, oldest first, no gap line first.
export const trimMessages = (messages) => {
	const kept = [];
	let characters = 0;
	for (let i = messages.length - 1; i >= 0 && kept.length < MAX_MESSAGES; i--) {
		const entry = messages[i];
		const size = entry.gap ? 0 : entry.text.length
			+ (entry.poll ? JSON.stringify(storedPoll(entry.poll)).length : 0);
		if (characters + size > MAX_CHARACTERS) break;
		characters += size;
		kept.push(entry);
	}
	kept.reverse();
	while (kept.length && kept[0].gap) kept.shift();
	return kept;
};

export class ChatStore {
	// `storage` is localStorage unless a test gives another; `clock` gives Date.now's time.
	constructor(storage = defaultStorage(), clock = Date.now) {
		this.storage = storage;
		this.clock = clock;
		// code -> {messages, people}: a room whose last write did not reach storage.
		this.memory = new Map();
	}

	// The stored entry for `code`, checked, or null.
	read(code) {
		let stored;
		try {
			stored = JSON.parse(this.storage.getItem(PREFIX + code));
		} catch (e) {
			return null;
		}
		if (!stored || typeof stored !== 'object' || stored.v !== 1 || !isTime(stored.at)
			|| this.clock() - stored.at > MAX_AGE_MS) return null;
		const messages = Array.isArray(stored.messages)
			? stored.messages.map(message).filter(Boolean) : [];
		const people = {};
		if (stored.people && typeof stored.people === 'object') {
			for (const [who, name] of Object.entries(stored.people)) {
				if (SENDER.test(who) && isText(name, 256)) people[who] = name;
			}
		}
		return {at: stored.at, messages: trimMessages(messages), people};
	}

	// What is kept for room `code`: {messages, people}, empty when nothing is.
	load(code) {
		const held = this.memory.get(code) || this.read(code);
		return held ? {messages: [...held.messages], people: {...held.people}}
			: {messages: [], people: {}};
	}

	// Keeps room `code`'s messages (trimmed to its limits) and the names of their senders.
	save(code, messages, people) {
		const kept = trimMessages(messages);
		const senders = new Set(kept.filter((entry) => !entry.gap).map((entry) => entry.who));
		const names = {};
		for (const who of senders) if (typeof people[who] === 'string') names[who] = people[who];
		const at = this.clock();
		const text = JSON.stringify({v: 1, at, people: names, messages: kept.map(written)});
		const others = this.rooms().filter((room) => room.code !== code);
		// Past the age or the count, a room goes; the oldest go first while storage is full.
		const fresh = others.filter((room) => at - room.at <= MAX_AGE_MS);
		for (const room of others) if (!fresh.includes(room)) this.remove(room.code);
		while (fresh.length >= MAX_ROOMS) this.remove(fresh.shift().code);
		for (;;) {
			try {
				this.storage.setItem(PREFIX + code, text);
				this.memory.delete(code);
				return;
			} catch (e) {
				if (!fresh.length) break;
				this.remove(fresh.shift().code);
			}
		}
		this.memory.set(code, {messages: kept, people: names});
	}

	// Every stored room, once: one past its age goes, and each poll that closed, or whose time
	// ran out, over LET_GO_MS ago keeps its counts and only this person's own vote. A room
	// written back keeps the time it was last written.
	async clean() {
		const me = await knownPersonId(this.storage);
		for (const {code, at} of this.rooms()) {
			const now = this.clock();
			if (now - at > MAX_AGE_MS) {
				this.remove(code);
				continue;
			}
			const stored = this.read(code);
			if (!stored) continue;
			let changed = false;
			for (const {poll} of stored.messages) {
				if (!poll || poll.final) continue;
				const over = poll.closed ? poll.closedAt : poll.ends;
				if (!over || now - over <= LET_GO_MS) continue;
				closePoll(poll, over);
				letGo(poll, me);
				changed = true;
			}
			if (!changed) continue;
			try {
				this.storage.setItem(PREFIX + code, JSON.stringify({v: 1, at: stored.at,
					people: stored.people, messages: stored.messages.map(written)}));
			} catch (e) { /* kept as it was */ }
		}
	}

	// Forgets room `code`: the room is gone, or new.
	forget(code) {
		this.memory.delete(code);
		this.remove(code);
	}

	remove(code) {
		try {
			this.storage.removeItem(PREFIX + code);
		} catch (e) { /* nothing to remove */ }
	}

	// Every room kept in storage, {code, at}, written longest ago first; one that does not read
	// has `at` 0, so it goes first.
	rooms() {
		const rooms = [];
		try {
			for (let i = 0; i < this.storage.length; i++) {
				const key = this.storage.key(i);
				if (!key || !key.startsWith(PREFIX)) continue;
				let at = 0;
				try {
					const stored = JSON.parse(this.storage.getItem(key));
					if (stored && isTime(stored.at)) at = stored.at;
				} catch (e) { /* unreadable: first to go */ }
				rooms.push({code: key.slice(PREFIX.length), at});
			}
		} catch (e) {
			return [];
		}
		return rooms.sort((a, b) => a.at - b.at);
	}
}
