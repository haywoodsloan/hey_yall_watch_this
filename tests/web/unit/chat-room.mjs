// Pages that only share a message hub, with the real room keys, cards, and chat: what the
// server would pass along, minus the server.

import {Cards, serial} from '../../../web/js/cards.js';
import {Chat} from '../../../web/js/chat.js';
import {ChatStore} from '../../../web/js/chat-store.js';
import {newIdentity} from '../../../web/js/crypto/keys.js';
import {ASKED, PollSync} from '../../../web/js/poll-sync.js';
import {loadPerson} from '../../../web/js/crypto/person.js';
import {RoomKeys} from '../../../web/js/room-keys.js';
import {FakeStorage} from './fake-storage.mjs';

export const ROOM = 'HYWT22';

// With `sync`, pages catch up on polls as room.js has them do.
export const hub = ({sync = false} = {}) => {
	const pages = new Map();
	// The roster as the server holds it: id -> {id, name, pub, away}.
	const roster = new Map();
	const sent = [];
	const clock = {now: 1000};
	const rules = {lose: () => false, hold: () => false, refuse: () => false};
	const held = [];
	const present = () => [...pages.values()].filter((page) => !page.gone);
	const owner = () => Math.min(...present().map((page) => page.id));
	const others = (page) => [...roster.values()].filter((member) => member.id !== page.id);
	// A page's welcome, as room.js tells the catching up.
	const asks = (page) => {
		if (!sync) return;
		const members = others(page);
		page.sync.welcomed(clock.now, {polls: page.chat.askable(ASKED),
			present: members.filter((member) => !member.away).map((member) => member.id),
			away: members.filter((member) => member.away).map((member) => member.id)});
	};
	const settle = async () => {
		for (let round = 0; round < 10; round++) {
			await Promise.all(present().flatMap((page) => [page.keys.chain, page.queue.idle()]));
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	};
	const deliver = (from, message) => {
		const sender = roster.get(from);
		if (message.type === 'chat') {
			const page = pages.get(from);
			if (rules.refuse(message)) return page.chat.refused('chat_too_fast');
			for (const each of present()) {
				if (!each.away) each.chat.received(from, message.box);
			}
			return;
		}
		if (message.type === 'key_request') {
			const to = pages.get(owner());
			if (to) to.keys.requested(sender);
			return;
		}
		const to = pages.get(message.to);
		if (!to || to.gone || to.away) return;
		if (message.type === 'key') to.keys.received(sender, message.box);
		else if (message.type === 'card') to.cards.received(sender, message.box);
	};
	const room = {
		pages, roster, sent, clock, rules, settle,
		// Sends on what `hold` kept back.
		release() {
			for (const [from, message] of held.splice(0)) deliver(from, message);
		},
		async join(id, name, {person, storage} = {}) {
			const identity = await newIdentity();
			const queue = serial();
			const page = {id, identity, queue, gone: false, away: false, messages: [],
				refused: [], heard: 0, catching: false, held: new Set(), storage: storage || new FakeStorage()};
			page.person = person || await loadPerson(new FakeStorage());
			const send = (message) => {
				if (page.away) return false;
				sent.push({from: id, ...message});
				if (rules.lose({from: id, ...message})) return true;
				if (rules.hold({from: id, ...message})) held.push([id, message]);
				else deliver(id, message);
				return true;
			};
			page.keys = new RoomKeys(identity, send);
			page.cards = new Cards({person: page.person, identity, queue, send,
				clock: () => clock.now, get kex() { return page.keys.kex; }});
			page.chat = new Chat({person: page.person, keys: page.keys, queue, send,
				store: new ChatStore(page.storage, () => clock.now), clock: () => clock.now,
				get me() { return id; },
				get connected() { return !page.away; },
				get catchingUp() {
					return page.catching || (sync && page.sync.catchingUp(clock.now));
				},
				held: (poll) => page.held.has(poll) || (sync && page.sync.held(poll, clock.now)),
				member: (member) => roster.get(member),
				members: () => [...roster.values()],
				personOf: (member) => page.cards.personOf(member)});
			page.keys.onChange = () => page.chat.keysChanged();
			if (sync) {
				const pollOf = (poll) => page.chat.pollOf(poll);
				page.sync = new PollSync({
					isCreator: (member, poll) => !!pollOf(poll)
						&& page.chat.whoOf(member) === pollOf(poll).who,
					has: (poll) => !!pollOf(poll),
					mine: (poll) => page.chat.mine(pollOf(poll)),
					closed: (poll) => pollOf(poll).poll.closed});
				page.cards.askPolls = (member) => page.sync.ask(member, clock.now);
				page.cards.pollAnswer = (poll) => page.chat.answerBox(poll);
				page.cards.onAskPolls = (member, polls) => page.sync.asked(member, polls, clock.now);
				page.cards.onPollAnswer = (member, value) => page.chat.answered(member, value,
					(poll, closed) => page.sync.answer(member, poll, closed, clock.now));
			}
			page.cards.onChange = (member, who) => page.chat.known(member, who);
			page.chat.onMessage = (message) => page.messages.push(message);
			page.chat.onHeard = () => { page.heard++; };
			page.chat.onRefused = (reason, text) => page.refused.push([reason, text]);
			pages.set(id, page);
			roster.set(id, {id, name, pub: identity.pub, away: false});
			page.keys.begin(ROOM, id, owner(), null);
			page.cards.begin(ROOM, id);
			page.chat.begin(ROOM, false);
			page.keys.roster(owner(), others(page), others(page), false);
			asks(page);
			page.cards.welcomed(others(page));
			page.chat.welcomed();
			for (const each of present()) {
				if (each === page) continue;
				each.keys.roster(owner(), others(each), [roster.get(id)], false);
				if (sync) each.sync.forget(id);
				each.cards.joined(roster.get(id));
			}
			await settle();
			return page;
		},
		async leave(id) {
			const entry = roster.get(id);
			pages.get(id).gone = true;
			roster.delete(id);
			for (const each of present()) {
				each.keys.roster(owner(), others(each), [], true);
				each.chat.left(entry);
				each.cards.left(id);
				if (sync) each.sync.forget(id);
			}
			await settle();
		},
		async rename(id, name) {
			roster.get(id).name = name;
			for (const each of present()) each.chat.namesChanged();
			await settle();
		},
		async away(id) {
			pages.get(id).away = true;
			pages.get(id).chat.dropped();
			roster.get(id).away = true;
			await settle();
		},
		// The place is taken back: a resumed welcome, then what was said meanwhile again.
		async back(id, replay = []) {
			const page = pages.get(id);
			page.away = false;
			roster.get(id).away = false;
			asks(page);
			page.cards.welcomed(others(page), true);
			page.chat.welcomed();
			for (const [from, box] of replay) page.chat.received(from, box, true);
			for (const each of present()) {
				if (each === page) continue;
				if (sync) each.sync.back(id, clock.now);
				each.cards.away(id, false);
			}
			await settle();
		},
		async tick(ms) {
			clock.now += ms;
			for (const page of present()) {
				if (page.away) continue;
				page.cards.tick(clock.now);
				if (sync) {
					const {answers, closes} = page.sync.tick(clock.now);
					for (const {to, poll} of answers) page.cards.post(to, 'poll', {poll});
					for (const poll of closes) page.chat.closeHeard(poll);
				}
				page.chat.tick();
			}
			await settle();
		},
	};
	return room;
};
