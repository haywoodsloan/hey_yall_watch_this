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
		async join(id, {kex = OPEN_KEX, era = '', older = false} = {}) {
			const identity = await newIdentity();
			const person = await loadPerson(new FakeStorage());
			const page = {id, identity, person, gone: false, away: false, kex, era,
				removed: false, waiting: false, known: []};
			page.cards = new Cards({person, identity, clock: () => clock.now,
				get kex() { return page.kex; },
				get era() { return older ? undefined : page.era; },
				get removed() { return page.removed; },
				get waiting() { return page.waiting; },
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

const PASSWORD = new Uint8Array(32).fill(5);
const inside = {kex: PASSWORD, era: 'first'};

test('with a password, only a card of the present key and era is proof', async () => {
	const room = hub();
	const ana = await room.join(1, inside), ben = await room.join(2, inside);
	assert.ok(ana.cards.proven(2) && !ana.cards.lacksProof(2));
	// A new era of the same password: what Ben said before proves nothing now.
	const replayed = cards(room).find((message) => message.from === 2 && message.to === 1);
	ana.era = 'second';
	assert.ok(!ana.cards.proven(2) && ana.cards.lacksProof(2));
	ana.cards.received({id: 2, pub: ben.identity.pub}, replayed.box);
	await room.settle();
	assert.ok(!ana.cards.proven(2), 'nor does the same card again');
	// Ben takes the era, and says so to everyone here.
	ben.era = 'second';
	ben.cards.eraChanged(room.clock.now, false);
	await room.settle();
	assert.ok(ana.cards.proven(2));
});

test('a card with a bad signature proves nothing', async () => {
	const room = hub();
	const ana = await room.join(1, inside);
	room.lose((message) => message.from === 2);
	const ben = await room.join(2, inside);
	const {makeCard} = await import('../../../web/js/crypto/person.js');
	const {sealCard} = await import('../../../web/js/crypto/keys.js');
	const card = await makeCard(ben.person, ROOM, 2, ben.identity.pub, false);
	// Signed for another member's id: it opens, and does not check out.
	const forged = await makeCard(ben.person, ROOM, 9, ben.identity.pub, false);
	for (const value of [{...forged, era: 'first'}]) {
		ana.cards.received({id: 2, pub: ben.identity.pub}, await sealCard(ben.identity,
			ana.identity.pub, ROOM, 2, 1, PASSWORD, value));
	}
	await room.settle();
	assert.ok(!ana.cards.proven(2) && ana.cards.lacksProof(2));
	ana.cards.received({id: 2, pub: ben.identity.pub}, await sealCard(ben.identity,
		ana.identity.pub, ROOM, 2, 1, PASSWORD, {...card, era: 'first'}));
	await room.settle();
	assert.ok(ana.cards.proven(2));
});

test('an older page\'s card counts without an era, as does any card where the owner has none', async () => {
	const room = hub();
	const ana = await room.join(1, inside);
	await room.join(2, {kex: PASSWORD, older: true});
	assert.ok(ana.cards.proven(2));
	ana.era = 'second';
	assert.ok(!ana.cards.proven(2), 'but not once the era moved on');
	const plain = hub();
	const cy = await plain.join(1, {kex: PASSWORD});
	await plain.join(2, {kex: PASSWORD, era: 'another'});
	assert.ok(cy.cards.proven(2));
});

test('who has not typed it is named only once their card is late, and asked for it', async () => {
	const room = hub();
	const ana = await room.join(1, inside);
	await room.join(2);
	assert.ok(ana.cards.lacksProof(2) && !ana.cards.unproven(2, room.clock.now));
	assert.ok(ana.cards.unproven(2, room.clock.now + ASK_MS));
	const sent = cards(room).length;
	await room.tick(ASK_MS);
	assert.ok(cards(room).length > sent);
	// Nobody in a room without a password.
	const open = hub();
	const cy = await open.join(1);
	await open.join(2, {kex: PASSWORD});
	assert.ok(!cy.cards.unproven(2, open.clock.now + ASK_MS * 4));
	// After a removal the page that made it still wants proof: a card of the open room's.
	cy.removed = true;
	assert.ok(cy.cards.unproven(2, open.clock.now + ASK_MS * 4));
});

test('the longest card fits the server\'s box', async () => {
	const room = hub();
	const ana = await room.join(1, {kex: PASSWORD, era: 'A'.repeat(22) + '=='});
	ana.cards.setStatus(customStatus('\u{1F4AC}'.repeat(32)));
	await room.join(2, {kex: PASSWORD, era: 'A'.repeat(22) + '=='});
	await room.tick(STATUS_GAP_MS);
	const box = cards(room).filter((message) => message.from === 1).at(-1).box;
	assert.ok(box.length <= MAX_CARD_BOX_LENGTH, `${box.length}`);
	assert.ok(room.pages.get(2).cards.proven(1));
});

test('a card that names no era counts as an older page\'s does, but not after a removal', async () => {
	const room = hub();
	const ana = await room.join(1, inside);
	// Someone who started the room over was never told an era, and names ''.
	await room.join(2, {kex: PASSWORD, era: ''});
	assert.ok(ana.cards.proven(2));
	ana.era = 'second';
	assert.ok(!ana.cards.proven(2), 'but not once the era moved on');
	const removed = hub();
	const cy = await removed.join(1, {era: 'first'});
	cy.removed = true;
	await removed.join(2, {era: ''});
	assert.ok(cy.cards.lacksProof(2));
});

test('a page that waits for the password sends nobody its card', async (t) => {
	const room = hub();
	const ana = await room.join(1, inside);
	ana.waiting = true;
	const from = () => cards(room).filter((message) => message.from === 1).length;
	const before = from();
	await room.join(2, inside);
	ana.cards.setStatus(customStatus('brb'));
	await room.tick(ASK_MS * 2);
	assert.equal(from(), before);
	// A wait that begins while a card is being signed or sealed stops it too.
	for (const name of ['sign', 'encrypt']) {
		ana.waiting = false;
		const real = crypto.subtle[name].bind(crypto.subtle);
		const mocked = t.mock.method(crypto.subtle, name, async (...args) => {
			ana.waiting = true;
			return real(...args);
		});
		ana.cards.give(2, false);
		await room.settle();
		mocked.mock.restore();
		assert.equal(from(), before, name);
	}
	ana.waiting = false;
	ana.cards.eraChanged(room.clock.now, true);
	await room.settle();
	assert.equal(from(), before + 1);
});

test('a status typed under a password is not sent without one until it is set again', async () => {
	const room = hub();
	const ana = await room.join(1, inside), ben = await room.join(2, inside);
	const own = customStatus('ask me about the surprise');
	ana.cards.setStatus(own);
	await room.settle();
	assert.equal(ben.cards.statusOf(1), own);
	const remove = async () => {
		for (const page of [ana, ben]) Object.assign(page, {kex: OPEN_KEX, era: 'open'});
		ana.cards.eraChanged(room.clock.now, false);
		ben.cards.eraChanged(room.clock.now, false);
		await room.settle();
	};
	await remove();
	assert.equal(ben.cards.statusOf(1), 'here');
	room.clock.now += STATUS_GAP_MS;
	ana.cards.setStatus(own);
	await room.settle();
	assert.equal(ben.cards.statusOf(1), own, 'set again, knowingly');
	// A status from the list says nothing of one's own.
	Object.assign(ana, inside);
	Object.assign(ben, inside);
	room.clock.now += STATUS_GAP_MS;
	ana.cards.setStatus('eat');
	await room.settle();
	await remove();
	assert.equal(ben.cards.statusOf(1), 'eat');
});

test('a status typed while waiting for the password counts as typed under one', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const own = customStatus('ask me about the surprise');
	Object.assign(ana, {kex: OPEN_KEX, waiting: true});
	ana.cards.setStatus(own);
	ana.waiting = false;
	ana.cards.eraChanged(room.clock.now, false);
	await room.settle();
	assert.equal(ben.cards.statusOf(1), 'here');
});
