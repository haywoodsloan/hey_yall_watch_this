// What the signals add to cards (cards.js, pad.js): padding, pacing, owed answers, catching up
// on what was missed, the raised hand, and the topic.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {ANSWER_MS, ASK_MS, ASK_TRIES, Cards, MOST_A_SECOND, STATUS_GAP_MS} from '../../../web/js/cards.js';
import {STATUSES, customStatus} from '../../../web/js/status.js';
import {MAX_CARD_BOX_LENGTH} from '../../../web/js/net/protocol.js';
import {OPEN_KEX, newIdentity, openCard} from '../../../web/js/crypto/keys.js';
import {loadPerson} from '../../../web/js/crypto/person.js';
import {FakeStorage} from './fake-storage.mjs';
import {ROOM, hub} from './hub.mjs';

afterEach(() => {
	delete globalThis.__hywtMediaNoSignals;
});

const boxes = (room, from, to) => room.sent.filter((message) => message.type === 'card'
	&& (from === undefined || message.from === from) && (to === undefined || message.to === to));
// What a sent box holds, opened as its recipient would.
const read = (room, message) => {
	const from = room.pages.get(message.from), to = room.pages.get(message.to);
	return openCard(to.identity, from.identity.pub, ROOM, message.from, message.to, to.kex,
		message.box);
};
const last = (room, from, to) => boxes(room, from, to).at(-1);
const otherKex = () => new Uint8Array(32).fill(7);

test('cards are as long whatever the preset status, and with a hand up or down', async () => {
	const room = hub();
	const ana = await room.join(1);
	await room.join(2);
	const lengths = new Set();
	for (const {code} of STATUSES) {
		for (const up of [false, true]) {
			room.clock.now += STATUS_GAP_MS;
			ana.cards.setStatus(code);
			room.clock.now += STATUS_GAP_MS;
			if (up) ana.cards.raiseHand();
			else ana.cards.lowerOwn();
			await room.tick(STATUS_GAP_MS);
			lengths.add(last(room, 1, 2).box.length);
		}
	}
	assert.equal(lengths.size, 1, [...lengths].join());
	// With a status of one's own, its length shows, and the hand's share is still padded.
	ana.cards.setStatus(customStatus('brb'));
	await room.tick(STATUS_GAP_MS);
	ana.cards.raiseHand();
	await room.tick(STATUS_GAP_MS);
	const up = last(room, 1, 2).box.length;
	assert.equal((await read(room, last(room, 1, 2))).hand.n > 0, true);
	ana.cards.lowerOwn();
	await room.tick(STATUS_GAP_MS);
	assert.equal(last(room, 1, 2).box.length, up);
});

test('a card with a report, or the answer to one, is as long as any other', async () => {
	const room = hub();
	await room.join(1);
	const ben = await room.join(2);
	await room.join(3);
	const lengths = new Set();
	const told = async (fields) => {
		ben.cards.tell(1, fields);
		await room.settle();
		const sent = last(room, 2, 1), card = await read(room, sent);
		for (const [field, value] of Object.entries(fields)) assert.equal(card[field], value);
		return sent.box.length;
	};
	for (const {code} of STATUSES) {
		for (const up of [false, true]) {
			room.clock.now += STATUS_GAP_MS;
			ben.cards.setStatus(code);
			room.clock.now += STATUS_GAP_MS;
			if (up) ben.cards.raiseHand();
			else ben.cards.lowerOwn();
			await room.tick(STATUS_GAP_MS);
			lengths.add(last(room, 2, 1).box.length);
			for (const fields of [{report: 3}, {report: 3, why: 1}, {heard: 9999, why: 1}]) {
				lengths.add(await told(fields));
			}
		}
	}
	assert.equal(lengths.size, 1, [...lengths].join());
	// With a status of one's own, its length shows, and the report's share is still padded.
	ben.cards.setStatus(customStatus('brb'));
	await room.tick(STATUS_GAP_MS);
	const plain = last(room, 2, 1).box.length;
	assert.equal(await told({report: 3, why: 1}), plain);
	// Two reports in one moment go in a card each, and neither takes the other's place.
	const before = boxes(room, 2, 1).length;
	ben.cards.tell(1, {report: 3});
	ben.cards.tell(1, {report: 1, why: 1});
	await room.settle();
	const reports = [];
	for (const message of boxes(room, 2, 1).slice(before)) {
		const {report, why} = await read(room, message);
		reports.push([report, why]);
	}
	assert.deepEqual(reports, [[3, undefined], [1, 1]]);
});

test('topic boxes are as long whatever the preset status, and the worst boxes fit', async () => {
	const room = hub();
	const ana = await room.join(1);
	await room.join(2);
	const lengths = new Set();
	let n = 0;
	for (const {code} of STATUSES) {
		room.clock.now += STATUS_GAP_MS;
		ana.cards.setStatus(code);
		ana.cards.saveTopic(`topic ${n++}`, 'Ana');
		await room.tick(ANSWER_MS);
		const sent = boxes(room, 1, 2);
		const topic = [];
		for (const message of sent) if ((await read(room, message)).topic) topic.push(message);
		lengths.add(topic.at(-1).box.length);
	}
	assert.equal(lengths.size, 1, [...lengths].join());
	// The longest of everything, in four-byte characters.
	const pizza = '\u{1F355}';
	room.clock.now += STATUS_GAP_MS;
	ana.cards.setStatus(customStatus(pizza.repeat(32)));
	ana.cards.saveTopic(pizza.repeat(100), pizza.repeat(32));
	ana.cards.raiseHand();
	await room.tick(ANSWER_MS);
	const longest = Math.max(...boxes(room).map((message) => message.box.length));
	assert.ok(longest <= MAX_CARD_BOX_LENGTH, `${longest} characters`);
	const ben = room.pages.get(2);
	assert.equal(ben.cards.topic.text, pizza.repeat(100));
	assert.equal(ben.cards.statusOf(1), customStatus(pizza.repeat(32)));
});

test('a page sends at most 32 boxes in any second, and the rest on later ticks', async () => {
	const sent = [], clock = {now: 1000};
	const other = await newIdentity();
	const cards = new Cards({person: await loadPerson(new FakeStorage()),
		identity: await newIdentity(), kex: OPEN_KEX, clock: () => clock.now,
		send: (message) => sent.push({...message, at: clock.now})});
	cards.begin(ROOM, 1);
	const settle = async () => {
		await cards.queue.idle();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await cards.queue.idle();
	};
	cards.welcomed(Array.from({length: 63}, (each, i) => ({id: i + 2, pub: other.pub})));
	await settle();
	assert.equal(sent.length, MOST_A_SECOND);
	for (let i = 0; i < 40 && sent.length < 63; i++) {
		clock.now += 100;
		cards.tick(clock.now);
		await settle();
	}
	assert.equal(sent.length, 63);
	assert.equal(new Set(sent.map((message) => message.to)).size, 63);
	for (const message of sent) {
		assert.ok(sent.filter((each) => each.at > message.at - 1000 && each.at <= message.at).length
			<= MOST_A_SECOND);
	}
});

test('a new membership drops what waited, and nothing is sent while offline', async () => {
	const sent = [], clock = {now: 1000};
	const other = await newIdentity();
	let connected = false;
	const cards = new Cards({person: await loadPerson(new FakeStorage()),
		identity: await newIdentity(), kex: OPEN_KEX, clock: () => clock.now,
		get connected() { return connected; }, send: (message) => sent.push(message)});
	const settle = async () => {
		await cards.queue.idle();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await cards.queue.idle();
	};
	cards.begin(ROOM, 1);
	cards.joined({id: 2, pub: other.pub});
	await settle();
	assert.equal(sent.length, 0);
	connected = true;
	cards.tick(clock.now);
	await settle();
	assert.equal(sent.length, 1, 'once');
	connected = false;
	cards.joined({id: 3, pub: other.pub});
	cards.begin(ROOM, 1);
	connected = true;
	cards.tick(clock.now);
	await settle();
	assert.equal(sent.length, 1);
});

test('an answer the limit blocked is sent when the limit is up', async () => {
	const room = hub();
	await room.join(1);
	const ben = await room.join(2);
	const before = boxes(room, 1, 2).length;
	ben.cards.give(1, {want: true});
	await room.settle();
	assert.equal(boxes(room, 1, 2).length, before + 1);
	ben.cards.give(1, {want: true});
	await room.settle();
	await room.tick(ANSWER_MS - 1);
	assert.equal(boxes(room, 1, 2).length, before + 1);
	await room.tick(1);
	assert.equal(boxes(room, 1, 2).length, before + 2);
	await room.tick(ANSWER_MS * 3);
	assert.equal(boxes(room, 1, 2).length, before + 2);
});

test('a resume the server did not notice asks those still stale after ASK_MS', async () => {
	const room = hub();
	const ana = await room.join(1);
	await room.join(2);
	await room.join(3);
	// Ben's status changes while Ana's box from him is lost.
	room.lose((message) => message.from === 2 && message.to === 1);
	room.clock.now += STATUS_GAP_MS;
	room.pages.get(2).cards.setStatus('busy');
	await room.settle();
	room.lose(() => false);
	const before = boxes(room, 1).length;
	await room.back(1, {noticed: false});
	const given = boxes(room, 1).length - before;
	assert.equal(given, 2, 'a card to each, without want');
	await room.tick(ASK_MS - 1);
	assert.equal(boxes(room, 1).length, before + given);
	await room.tick(1);
	assert.equal(boxes(room, 1).length, before + given + 2);
	assert.equal(ana.cards.statusOf(2), 'busy');
	await room.tick(ASK_MS * 4);
	assert.equal(boxes(room, 1).length, before + given + 2, 'no more once they answered');
});

test('a resume the server noticed asks nobody', async () => {
	const room = hub();
	await room.join(1);
	await room.join(2);
	await room.join(3);
	await room.away(1);
	const before = boxes(room).length;
	await room.back(1);
	await room.tick(ASK_MS * 2);
	for (const message of boxes(room).slice(before)) {
		assert.notEqual((await read(room, message)).want, true);
	}
});

test('a box that does not open marks its sender stale: no ask before ASK_MS, or at a new key', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	await room.tick(ASK_MS * 2);
	ben.kex = otherKex();
	room.clock.now += STATUS_GAP_MS;
	ben.cards.setStatus('eat');
	await room.settle();
	const before = boxes(room, 1, 2).length;
	await room.tick(ASK_MS - 1);
	assert.equal(boxes(room, 1, 2).length, before, 'nothing asked before ASK_MS');
	assert.equal(ana.cards.statusOf(2), 'here');
	ana.kex = otherKex();
	ana.cards.kexChanged();
	await room.settle();
	assert.equal(boxes(room, 1, 2).length, before + 1, 'at once');
	assert.equal((await read(room, last(room, 1, 2))).want, true);
	assert.equal(ana.cards.statusOf(2), 'eat');
	await room.tick(ASK_MS * 4);
	assert.equal(boxes(room, 1, 2).length, before + 1, 'and no longer stale');
});

test('a new key starts the asking of the stale afresh', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	await room.tick(ASK_MS * 2);
	ben.kex = otherKex();
	room.clock.now += STATUS_GAP_MS;
	ben.cards.setStatus('eat');
	await room.settle();
	for (let i = 0; i < ASK_TRIES + 2; i++) await room.tick(ASK_MS);
	const spent = boxes(room, 1, 2).length;
	await room.tick(ASK_MS);
	assert.equal(boxes(room, 1, 2).length, spent, 'the tries ran out');
	ana.cards.kexChanged();
	await room.settle();
	assert.equal(boxes(room, 1, 2).length, spent + 1, 'at once');
	await room.tick(ASK_MS - 1);
	assert.equal(boxes(room, 1, 2).length, spent + 1, 'then not before ASK_MS');
	await room.tick(1);
	assert.equal(boxes(room, 1, 2).length, spent + 2, 'and again, as that brought nothing');
});

test('a topic saved while reconnecting, with another saved meanwhile, ends the same everywhere', async () => {
	for (const noticed of [true, false]) {
		for (const [offline, online] of [[3, 2], [2, 3]]) {
			const room = hub();
			for (const id of [1, 2, 3]) await room.join(id);
			room.pages.get(1).cards.saveTopic('base', 'Ana');
			await room.settle();
			await room.tick(ASK_MS);
			if (noticed) await room.away(offline);
			else room.pages.get(offline).away = true;
			room.pages.get(offline).cards.saveTopic('while away', 'Offline');
			room.pages.get(online).cards.saveTopic('meanwhile', 'Online');
			await room.settle();
			await room.back(offline, {noticed});
			for (let i = 0; i < 4; i++) await room.tick(ASK_MS);
			// Both are the same `rev`, so the higher writer's wins.
			const wins = offline > online ? 'while away' : 'meanwhile';
			assert.deepEqual(room.present().map((page) => page.cards.topic.text), [wins, wins, wins],
				`noticed ${noticed}, ${offline} away`);
		}
	}
});

test('a hand is kept in place by its number, ages on the viewer\'s clock, and goes without it', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2, {offset: 3600000});
	ben.cards.raiseHand();
	await room.settle();
	await room.tick(2000);
	ana.cards.raiseHand();
	await room.settle();
	await room.tick(2000);
	assert.deepEqual(ana.cards.queueOf().map(({id}) => id), [2, 1]);
	assert.deepEqual(ben.cards.queueOf().map(({id}) => id), [2, 1]);
	// A resent card never moves it.
	const at = ana.cards.queueOf()[0].at;
	await room.tick(5000);
	ben.cards.give(1);
	await room.settle();
	assert.equal(ana.cards.queueOf()[0].at, at);
	// A newcomer sees the same order.
	const cy = await room.join(3);
	assert.deepEqual(cy.cards.queueOf().map(({id}) => id), [2, 1]);
	// Lowered and raised again at once: to the back.
	ben.cards.lowerOwn();
	ben.cards.raiseHand();
	await room.tick(STATUS_GAP_MS);
	assert.deepEqual(cy.cards.queueOf().map(({id}) => id), [1, 2]);
	ben.cards.lowerOwn();
	await room.tick(STATUS_GAP_MS);
	assert.deepEqual(cy.cards.queueOf().map(({id}) => id), [1]);
	await room.leave(1);
	assert.deepEqual(cy.cards.queueOf(), []);
});

test('a hand survives a rejoin at its age', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	ben.cards.raiseHand();
	await room.settle();
	await room.tick(4000);
	await room.leave(2);
	ben.gone = false;
	ben.id = 5;
	ben.cards.begin(ROOM, 5);
	room.pages.delete(2);
	room.pages.set(5, ben);
	ben.cards.welcomed(room.others(ben));
	ana.cards.joined({id: 5, pub: ben.identity.pub});
	await room.settle();
	const [entry] = ana.cards.queueOf();
	assert.equal(entry.id, 5);
	assert.ok(Math.abs(room.clock.now - entry.at - 4000) < 10);
});

test('the owner lowers a hand, and nobody else does', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	const lowered = [];
	ben.cards.onLowered = (id) => lowered.push(id);
	ben.cards.raiseHand();
	await room.settle();
	cy.cards.lowerHand(2);
	await room.settle();
	assert.ok(ben.cards.hand);
	assert.equal(ana.cards.queueOf().length, 1);
	ana.cards.lowerHand(2);
	await room.tick(STATUS_GAP_MS);
	assert.equal(ben.cards.hand, null);
	assert.deepEqual(lowered, [1]);
	assert.deepEqual(cy.cards.queueOf(), []);
	assert.deepEqual(ana.cards.queueOf(), []);
});

test('ten outdated lowers within 2 s get one card at once and one later', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const before = boxes(room, 2, 1).length;
	for (let i = 0; i < 10; i++) {
		ana.cards.give(2, {lower: 5});
		await room.settle();
		room.clock.now += 100;
	}
	assert.equal(boxes(room, 2, 1).length, before + 1);
	await room.tick(ANSWER_MS);
	assert.equal(boxes(room, 2, 1).length, before + 2);
	await room.tick(ANSWER_MS * 3);
	assert.equal(boxes(room, 2, 1).length, before + 2);
	assert.equal(ben.cards.hand, null);
});

test('a hand or a lower out of range changes nothing but what the spec says', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	ben.cards.raiseHand();
	await room.settle();
	const n = ben.cards.hand.n;
	for (const lower of [0, -1, 1.5, '1', 2147483648, null]) {
		ana.cards.give(2, {lower});
		await room.settle();
	}
	assert.equal(ben.cards.hand.n, n);
	// A hand with a bad value counts as no hand.
	ben.cards.hand = {n: 2147483648, at: room.clock.now};
	ben.cards.give(1);
	await room.settle();
	assert.deepEqual(ana.cards.queueOf(), []);
});

test('the number of a raise wraps from 99,999,999 to 1', async () => {
	const room = hub();
	const ana = await room.join(1);
	await room.join(2);
	ana.cards.raises = 99999998;
	ana.cards.raiseHand();
	assert.equal(ana.cards.hand.n, 99999999);
	ana.cards.lowerOwn();
	ana.cards.raiseHand();
	assert.equal(ana.cards.hand.n, 1);
});

test('a saved topic reaches everyone, a newcomer gets one box, and the writer can leave', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	assert.equal(ana.cards.saveTopic('Chapter 4', 'Ana'), true);
	assert.equal(ana.cards.saveTopic('  Chapter 4 ', 'Ana'), false, 'the same text');
	await room.settle();
	for (const page of [ben, cy]) {
		assert.deepEqual([page.cards.topic.text, page.cards.topic.name, page.cards.topic.by],
			['Chapter 4', 'Ana', 1]);
	}
	await room.leave(1);
	const before = boxes(room).length;
	const dee = await room.join(4);
	await room.tick(1000);
	assert.equal(dee.cards.topic.text, 'Chapter 4');
	let topics = 0;
	for (const message of boxes(room).slice(before)) if ((await read(room, message)).topic) topics++;
	assert.equal(topics, 1);
});

test('a topic removed stays removed for a newcomer', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	ana.cards.saveTopic('Chapter 4', 'Ana');
	await room.settle();
	await room.tick(ANSWER_MS);
	ben.cards.saveTopic('', 'Ben');
	await room.settle();
	assert.equal(ana.cards.topic.text, '');
	const cy = await room.join(3);
	await room.tick(1000);
	await room.tick(1000);
	assert.equal(cy.cards.topic.text, '');
});

test('two edits at once end with every page on the same one', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	ana.cards.saveTopic('from Ana', 'Ana');
	ben.cards.saveTopic('from Ben', 'Ben');
	await room.settle();
	for (const page of [ana, ben, cy]) assert.equal(page.cards.topic.text, 'from Ben');
});

test('a topic saved while offline goes out on the resume', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	await room.away(1);
	ana.cards.saveTopic('said offline', 'Ana');
	await room.settle();
	assert.equal(ben.cards.topic, null);
	await room.back(1);
	await room.tick(1000);
	assert.equal(ben.cards.topic.text, 'said offline');
});

test('asks for a topic that ran out start again on a resume, with the same mark', async () => {
	const room = hub();
	const ana = await room.join(1);
	await room.join(2);
	let losing = true;
	// Ana's topic boxes are lost: with this text one is shorter than any card.
	room.lose((message) => losing && message.from === 1 && message.to === 2
		&& message.box.length < 340);
	ana.cards.saveTopic('t'.repeat(100), 'Ana');
	await room.settle();
	ana.cards.give(2);
	await room.settle();
	const ben = room.pages.get(2);
	for (let i = 0; i < ASK_TRIES + 3; i++) await room.tick(ASK_MS);
	assert.equal(ben.cards.topic, null);
	losing = false;
	await room.tick(ASK_MS);
	assert.equal(ben.cards.topic, null, 'out of tries');
	await room.back(2, {noticed: false});
	await room.tick(1000);
	assert.equal(ben.cards.topic.text, 't'.repeat(100));
});

test('with signals off, nothing new is sent or read', async () => {
	const room = hub();
	const ana = await room.join(1);
	await room.join(2);
	const ben = room.pages.get(2);
	ana.cards.raiseHand();
	ana.cards.saveTopic('hello', 'Ana');
	await room.settle();
	globalThis.__hywtMediaNoSignals = true;
	await room.join(3);
	const cy = room.pages.get(3);
	ana.cards.give(3);
	await room.settle();
	assert.deepEqual(cy.cards.queueOf(), []);
	assert.equal(cy.cards.topic, null);
	cy.cards.give(2);
	await room.settle();
	const card = await read(room, last(room, 3, 2));
	for (const field of ['hand', 'mark', 'lower', 'pad', 'wantTopic']) assert.ok(!(field in card));
	assert.ok(ben);
});
