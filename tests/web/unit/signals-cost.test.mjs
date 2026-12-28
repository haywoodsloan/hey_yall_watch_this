// What the signals cost the server's allowances (limits.py), with rooms of 16 and 64 pages that
// only share a message hub, every box counted.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {ASK_MS, MOST_A_SECOND} from '../../../web/js/cards.js';
import {openCard} from '../../../web/js/crypto/keys.js';
import {ROOM, hub} from './hub.mjs';

// What the server passes on for each box sent: what a page sends and what it receives.
const bytes = (messages) => messages.reduce((total, {from, to, box}) => total
	+ JSON.stringify({type: 'card', to, box}).length
	+ JSON.stringify({type: 'card', from, box}).length, 0);
const read = (room, message) => {
	const from = room.pages.get(message.from), to = room.pages.get(message.to);
	return openCard(to.identity, from.identity.pub, ROOM, message.from, message.to, to.kex,
		message.box);
};
// Ticks until nothing waits to be sent.
const drain = async (room) => {
	for (let i = 0; i < 40; i++) {
		if (room.present().every((page) => !page.cards.pending.size)) return;
		await room.tick(250);
	}
	assert.fail('boxes still waiting');
};
const filled = async (count) => {
	const room = hub();
	for (let id = 1; id <= count; id++) await room.join(id);
	await drain(room);
	room.pages.get(1).cards.saveTopic('Chapter 4 practice questions, 1 to 10', 'Ana');
	room.pages.get(2).cards.raiseHand();
	await drain(room);
	await room.tick(ASK_MS * 2);
	await drain(room);
	return room;
};
const current = (room) => {
	for (const page of room.present()) {
		assert.equal(page.cards.topic.text, 'Chapter 4 practice questions, 1 to 10');
		assert.equal(page.cards.queueOf().length, 1);
		for (const member of page.cards.members.values()) {
			assert.ok(member.person && !member.stale, `page ${page.id} lacks ${member.id}`);
		}
	}
};

test('16 pages: a password change sends nothing, unless cards were lost', async () => {
	const room = await filled(16);
	current(room);
	let before = room.sent.length;
	for (const page of room.present()) page.cards.kexChanged();
	await room.tick(ASK_MS * 2);
	assert.equal(room.sent.length, before);
	// The worst: every page's card from every other was lost on it.
	before = room.sent.length;
	for (const page of room.present()) {
		for (const other of room.others(page)) page.cards.received(other, 'A'.repeat(64));
	}
	await room.settle();
	for (const page of room.present()) page.cards.kexChanged();
	await room.settle();
	for (let i = 0; i < 6; i++) {
		await room.tick(ASK_MS);
		await drain(room);
	}
	const sent = room.sent.slice(before);
	assert.ok(sent.length <= 480, `${sent.length} boxes`);
	assert.ok(bytes(sent) <= 450000, `${bytes(sent)} bytes`);
	current(room);
});

test('64 pages: never more than 32 boxes a second, one topic box for a newcomer, few asks', async () => {
	const room = await filled(63);
	const newcomer = await room.join(64);
	await drain(room);
	await room.tick(1000);
	await drain(room);
	let topics = 0;
	for (const message of room.sent.filter((each) => each.to === 64)) {
		if ((await read(room, message)).topic) topics++;
	}
	assert.equal(topics, 1);
	assert.equal(newcomer.cards.topic.text, 'Chapter 4 practice questions, 1 to 10');

	await room.tick(2000);
	room.pages.get(3).cards.setStatus('busy');
	await room.settle();
	await drain(room);

	const wants = async (from, since) => {
		let count = 0;
		for (const message of room.sent.slice(since).filter((each) => each.from === from)) {
			if ((await read(room, message)).want === true) count++;
		}
		return count;
	};
	await room.tick(2000);
	await room.away(5);
	let before = room.sent.length;
	await room.back(5);
	await drain(room);
	await room.tick(ASK_MS * 2);
	await drain(room);
	assert.equal(await wants(5, before), 0, 'the server noticed: nobody is asked');

	await room.tick(2000);
	before = room.sent.length;
	await room.back(6, {noticed: false});
	for (let i = 0; i < 4; i++) {
		await room.tick(ASK_MS);
		await drain(room);
	}
	const asked = await wants(6, before);
	assert.ok(asked <= 63, `${asked} asks`);

	for (const page of room.present()) {
		const times = room.sent.filter((message) => message.from === page.id)
			.map((message) => message.at);
		for (const at of times) {
			assert.ok(times.filter((each) => each > at - 1000 && each <= at).length <= MOST_A_SECOND,
				`page ${page.id} at ${at}`);
		}
	}
});
