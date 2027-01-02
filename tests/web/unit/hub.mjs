// Pages of a room that only share a message hub: what the server would pass along, minus the
// server (cards.js). Each page may have a clock that is off by `offset` milliseconds.

import {Cards} from '../../../web/js/cards.js';
import {OPEN_KEX, newIdentity} from '../../../web/js/crypto/keys.js';
import {loadPerson} from '../../../web/js/crypto/person.js';
import {FakeStorage} from './fake-storage.mjs';

export const ROOM = 'HYWT22';

export const hub = () => {
	const pages = new Map();
	const sent = [];
	const clock = {now: 1000};
	// Return true to lose a message on its way.
	let lose = () => false;
	const present = () => [...pages.values()].filter((page) => !page.gone);
	const entry = (page) => ({id: page.id, pub: page.identity.pub, away: page.away});
	const others = (page) => [...pages.values()].filter((each) => each !== page && !each.gone)
		.map(entry);
	const settle = async () => {
		for (let round = 0; round < 8; round++) {
			await Promise.all([...pages.values()].map((page) => page.cards.queue.idle()));
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	};
	const room = {
		pages, sent, clock, settle, others, present,
		// The member the server names as the owner.
		owner: 1,
		lose(filter) {
			lose = filter;
		},
		async join(id, {kex = OPEN_KEX, era = '', older = false, offset = 0} = {}) {
			const identity = await newIdentity();
			const person = await loadPerson(new FakeStorage());
			const page = {id, identity, person, gone: false, away: false, kex, era,
				removed: false, waiting: false, known: [], offset};
			page.cards = new Cards({person, identity, clock: () => clock.now + page.offset,
				get kex() { return page.kex; },
				get era() { return older ? undefined : page.era; },
				get removed() { return page.removed; },
				get waiting() { return page.waiting; },
				get owner() { return room.owner; },
				get connected() { return !page.away; },
				send(message) {
					sent.push({from: id, at: clock.now, ...message});
					const to = pages.get(message.to);
					if (message.type !== 'card' || !to || to.gone || to.away
						|| lose({from: id, ...message})) return true;
					to.cards.received(entry(page), message.box);
					return true;
				}});
			page.cards.onChange = (member, who) => page.known.push([member, who]);
			pages.set(id, page);
			page.cards.begin(ROOM, id);
			page.cards.welcomed(others(page));
			for (const each of present()) {
				if (each !== page && !each.away) each.cards.joined(entry(page));
			}
			await settle();
			return page;
		},
		async leave(id) {
			pages.get(id).gone = true;
			for (const each of present()) each.cards.left(id);
			await settle();
		},
		async away(id) {
			pages.get(id).away = true;
			for (const each of present()) if (each.id !== id) each.cards.away(id, true);
			await settle();
		},
		// The page's place is taken back: a resumed welcome for it, and, where the server had
		// marked it away, `member_away` false for the others.
		async back(id, {noticed = true} = {}) {
			const page = pages.get(id);
			page.away = false;
			page.cards.welcomed(others(page), true);
			if (noticed) {
				for (const each of present()) {
					if (each !== page && !each.away) each.cards.away(id, false);
				}
			}
			await settle();
		},
		async tick(ms) {
			clock.now += ms;
			for (const page of present()) if (!page.away) page.cards.tick(clock.now + page.offset);
			await settle();
		},
	};
	return room;
};
