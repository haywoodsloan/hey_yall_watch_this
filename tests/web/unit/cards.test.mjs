// Who is who, played out between pages that only share a message hub: what the server would
// pass along, minus the server (cards.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {ASK_MS, ASK_TRIES, Cards, STATUS_GAP_MS} from '../../../web/js/cards.js';
import {customStatus} from '../../../web/js/status.js';
import {MAX_CARD_BOX_LENGTH} from '../../../web/js/net/protocol.js';
import {OPEN_KEX, newIdentity} from '../../../web/js/crypto/keys.js';
import {loadPerson} from '../../../web/js/crypto/person.js';
import {FakeStorage} from './fake-storage.mjs';

const ROOM = 'HYWT22';

const hub = () => {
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
		pages, sent, clock, settle, others,
		lose(filter) {
			lose = filter;
		},
		async join(id, {kex = OPEN_KEX} = {}) {
			const identity = await newIdentity();
			const person = await loadPerson(new FakeStorage());
			const page = {id, identity, person, gone: false, away: false, kex, known: []};
			page.cards = new Cards({person, identity, clock: () => clock.now,
				get kex() { return page.kex; },
				send(message) {
					sent.push({from: id, ...message});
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
		// The page's place is taken back: a resumed welcome for it, and `member_away` false for
		// the others.
		async back(id) {
			const page = pages.get(id);
			page.away = false;
			page.cards.welcomed(others(page));
			for (const each of present()) {
				if (each !== page && !each.away) each.cards.away(id, false);
			}
			await settle();
		},
		async tick(ms) {
			clock.now += ms;
			for (const page of present()) if (!page.away) page.cards.tick(clock.now);
			await settle();
		},
	};
	return room;
};
const knows = (page, other) => page.cards.personOf(other.id) === other.person.id;
const cards = (room) => room.sent.filter((message) => message.type === 'card');

test('everyone who joins learns who everyone is, and is learned', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	for (const page of [ana, ben, cy]) {
		for (const other of [ana, ben, cy]) if (other !== page) assert.ok(knows(page, other));
	}
	assert.equal(ana.cards.personOf(9), '');
	assert.deepEqual(ana.known, [[2, ben.person.id], [3, cy.person.id]]);
	// Each pair traded one card each way, and nobody was asked again.
	assert.equal(cards(room).length, 6);
	await room.tick(ASK_MS * 4);
	assert.equal(cards(room).length, 6);
	await room.leave(3);
	assert.equal(ana.cards.personOf(3), '');
});

test('a member back from away and the newcomer it missed learn each other', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	await room.away(2);
	const cy = await room.join(3);
	assert.ok(knows(cy, ana) && knows(ana, cy));
	assert.ok(!knows(cy, ben) && !knows(ben, cy));
	// While Ben is away nobody asks him: the server would send him nothing.
	await room.tick(ASK_MS);
	assert.ok(!cards(room).some((message) => message.to === 2 && message.from === 3));
	await room.back(2);
	assert.ok(knows(cy, ben) && knows(ben, cy));
	assert.ok(knows(ben, ana) && knows(ana, ben));
});

test('a card lost on its way is asked for again, and the answer does not ask back', async () => {
	const room = hub();
	const ana = await room.join(1);
	let lost = 0;
	room.lose((message) => message.from === 2 && message.to === 1 && !lost++);
	const ben = await room.join(2);
	assert.ok(knows(ben, ana));
	assert.ok(!knows(ana, ben));
	const before = cards(room).length;
	await room.tick(ASK_MS - 1);
	assert.equal(cards(room).length, before, 'not before ASK_MS');
	await room.tick(1);
	// Ana asked Ben (with her card), and Ben answered once.
	const asked = cards(room).slice(before);
	assert.deepEqual(asked.map(({from, to}) => [from, to]), [[1, 2], [2, 1]]);
	assert.ok(knows(ana, ben));
	await room.tick(ASK_MS * 5);
	assert.equal(cards(room).length, before + 2, 'no back and forth');
});

test('asking stops after a few tries, and answers to asking are spaced out', async () => {
	const room = hub();
	const ana = await room.join(1);
	// Ben joined with the wrong kex: his cards never open for Ana, nor hers for him.
	const ben = await room.join(2, {kex: new Uint8Array(32).fill(7)});
	assert.ok(!knows(ana, ben) && !knows(ben, ana));
	const before = cards(room).length;
	for (let i = 0; i < ASK_TRIES + 3; i++) await room.tick(ASK_MS);
	const asked = cards(room).slice(before);
	assert.equal(asked.filter((message) => message.from === 1).length, ASK_TRIES);
	assert.equal(asked.filter((message) => message.from === 2).length, ASK_TRIES);
	// Coming back from away starts asking afresh.
	await room.away(2);
	ben.kex = OPEN_KEX;
	await room.back(2);
	await room.tick(ASK_MS);
	assert.ok(knows(ana, ben) && knows(ben, ana));
	// Two asks within ANSWER_MS get one answer.
	const cy = await room.join(3);
	const answers = () => cards(room).filter((message) => message.from === 1 && message.to === 3)
		.length;
	const was = answers();
	for (let i = 0; i < 2; i++) {
		cy.cards.give(1, true);
		await room.settle();
	}
	assert.equal(answers(), was + 1);
	room.clock.now += 2000;
	cy.cards.give(1, true);
	await room.settle();
	assert.equal(answers(), was + 2);
});

test('a status rides the card: a change reaches everyone, a newcomer and a returner learn it', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	assert.equal(ben.cards.statusOf(1), 'here');
	ana.cards.setStatus('eat');
	await room.settle();
	assert.equal(ben.cards.statusOf(1), 'eat');
	// A member who joins later learns it with Ana's card.
	const cy = await room.join(3);
	assert.equal(cy.cards.statusOf(1), 'eat');
	// One away while it changes learns it on coming back.
	await room.away(2);
	room.clock.now += STATUS_GAP_MS;
	ana.cards.setStatus('busy');
	await room.settle();
	assert.equal(ben.cards.statusOf(1), 'eat');
	await room.back(2);
	assert.equal(ben.cards.statusOf(1), 'busy');
	// Back to Here: the card says nothing, which is Here.
	room.clock.now += STATUS_GAP_MS;
	ana.cards.setStatus('here');
	await room.settle();
	assert.equal(cy.cards.statusOf(1), 'here');
	assert.equal(cy.cards.statusOf(9), 'here');
});

test('a status that is not on the list is Here, and quick changes wait for the tick', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const seen = [];
	ben.cards.onStatus = (id, status) => seen.push([id, status]);
	ana.cards.setStatus('nonsense');
	assert.equal(ana.cards.status, 'here');
	room.clock.now += STATUS_GAP_MS;
	ana.cards.setStatus('away');
	await room.settle();
	ana.cards.setStatus('noisy');
	await room.settle();
	// The second change came too soon after the first: it goes at the next tick, as one card.
	assert.deepEqual(seen, [[1, 'away']]);
	await room.tick(STATUS_GAP_MS);
	assert.deepEqual(seen, [[1, 'away'], [1, 'noisy']]);
	assert.equal(cards(room).filter((message) => message.from === 1 && message.to === 2).length, 3);
});

test('a card with the longest status stays well inside what the server passes', async () => {
	const room = hub();
	const ana = await room.join(1);
	await room.join(2);
	ana.cards.setStatus(customStatus('\u{1F355}'.repeat(100)));
	await room.settle();
	const longest = Math.max(...cards(room).map((message) => message.box.length));
	assert.ok(longest < MAX_CARD_BOX_LENGTH / 2, `${longest} characters`);
});

test('a report rides a card to the owner alone, who answers the same way', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	const seen = [];
	for (const page of [ana, ben, cy]) {
		page.cards.onReport = (from, about, why) => seen.push([page.id, 'report', from, about, why]);
		page.cards.onHeard = (from, about, why) => seen.push([page.id, 'heard', from, about, why]);
	}
	const before = cards(room).length;
	ben.cards.give(1, false, {report: 3});
	await room.settle();
	ana.cards.give(2, false, {heard: 3});
	await room.settle();
	assert.deepEqual(seen, [[1, 'report', 2, 3, undefined], [2, 'heard', 1, 3, undefined]]);
	// One card each way, to nobody else, and neither asks for a card back.
	assert.deepEqual(cards(room).slice(before).map(({from, to}) => [from, to]), [[2, 1], [1, 2]]);
	// A graver report says why, and so does its answer (reports.js).
	seen.length = 0;
	ben.cards.give(1, false, {report: 3, why: 1});
	await room.settle();
	ana.cards.give(2, false, {heard: 3, why: 1});
	await room.settle();
	assert.deepEqual(seen, [[1, 'report', 2, 3, 1], [2, 'heard', 1, 3, 1]]);
	seen.length = 0;
	// The card is still the person's own: who they are, and what they are doing.
	assert.ok(knows(ana, ben) && knows(ben, ana));
	// The next card says nothing of it.
	ben.cards.setStatus('away');
	await room.settle();
	assert.equal(seen.length, 0);
});

test('a card says who it reports only with a whole number, and a report keeps the status', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const seen = [];
	ana.cards.onReport = (from, about) => seen.push(about);
	ana.cards.onHeard = (from, about) => seen.push(about);
	ben.cards.setStatus(customStatus('\u{1F355}'.repeat(100)));
	await room.settle();
	for (const report of ['3', 3.5, null, true, [3], {}]) {
		ben.cards.give(1, false, {report, heard: report});
	}
	await room.settle();
	assert.deepEqual(seen, []);
	ben.cards.give(1, false, {report: 2147483647, why: 1});
	await room.settle();
	assert.deepEqual(seen, [2147483647]);
	assert.equal(ana.cards.statusOf(2), ben.cards.status, 'the status it carried is kept');
	// With the longest status and the highest member ID, it stays well inside what the server
	// passes.
	const box = cards(room).at(-1).box.length;
	assert.ok(box < MAX_CARD_BOX_LENGTH * 0.6, `${box} characters`);
});
