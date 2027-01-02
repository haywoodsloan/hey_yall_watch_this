// A room's messages kept in the browser (chat-store.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	ChatStore, MAX_AGE_MS, MAX_CHARACTERS, MAX_MESSAGES, MAX_ROOMS,
} from '../../../web/js/chat-store.js';
import {loadPerson} from '../../../web/js/crypto/person.js';
import {countVote, newPoll} from '../../../web/js/polls.js';
import {FakeStorage} from './fake-storage.mjs';

const ANA = 'A'.repeat(22);
const message = (index, text = `message ${index}`) =>
	({id: `id${index}`, who: ANA, name: 'Ana', text, at: 1000 + index});
const many = (count, text) => Array.from({length: count}, (_, index) => message(index, text));

test('a room keeps its newest messages, by count and by characters', () => {
	const store = new ChatStore(new FakeStorage(), () => 5000);
	store.save('ROOM1', many(MAX_MESSAGES + 50), {[ANA]: 'Ana'});
	const kept = store.load('ROOM1');
	assert.equal(kept.messages.length, MAX_MESSAGES);
	assert.equal(kept.messages[0].id, 'id50');
	assert.equal(kept.messages.at(-1).id, `id${MAX_MESSAGES + 49}`);
	assert.deepEqual(kept.people, {[ANA]: 'Ana'});
	const long = 'x'.repeat(1000);
	store.save('ROOM1', many(150, long), {});
	const byText = store.load('ROOM1').messages;
	assert.equal(byText.length, MAX_CHARACTERS / 1000);
	assert.equal(byText.at(-1).id, 'id149');
	// A gap line left first by the cut goes too.
	store.save('ROOM1', [message(0), {gap: true, at: 9}, ...many(MAX_MESSAGES - 1)], {});
	assert.ok(!store.load('ROOM1').messages[0].gap);
});

test('only senders of kept messages keep their names', () => {
	const store = new ChatStore(new FakeStorage(), () => 5000);
	store.save('ROOM1', [message(1)], {[ANA]: 'Ana B', ['B'.repeat(22)]: 'Ben'});
	assert.deepEqual(store.load('ROOM1').people, {[ANA]: 'Ana B'});
});

test('the browser keeps a few rooms for a week, the one written longest ago going first', () => {
	const storage = new FakeStorage();
	let now = 0;
	const store = new ChatStore(storage, () => now);
	for (let room = 0; room < MAX_ROOMS + 2; room++) {
		now = room * 1000;
		store.save(`ROOM${room}`, [message(room)], {});
	}
	const codes = () => [...storage.items.keys()].map((key) => key.slice('hywt.chat.v1.'.length))
		.sort();
	assert.equal(codes().length, MAX_ROOMS);
	assert.deepEqual(store.load('ROOM0').messages, []);
	assert.deepEqual(store.load('ROOM1').messages, []);
	assert.equal(store.load('ROOM7').messages.length, 1);
	// Writing a room again makes it the newest.
	now = 100000;
	store.save('ROOM2', [message(2), message(3)], {});
	now = 101000;
	store.save('ROOM8', [message(8)], {});
	assert.ok(codes().includes('ROOM2'));
	assert.ok(!codes().includes('ROOM3'));
	// A week after it was last written, a room is gone.
	now = 100000 + MAX_AGE_MS + 1;
	assert.deepEqual(store.load('ROOM2').messages, []);
	assert.equal(store.load('ROOM8').messages.length, 1);
	store.save('ROOM9', [message(9)], {});
	assert.deepEqual(codes(), ['ROOM8', 'ROOM9']);
});

test('a room is forgotten', () => {
	const storage = new FakeStorage();
	const store = new ChatStore(storage, () => 0);
	store.save('ROOM1', [message(1)], {});
	store.save('ROOM2', [message(2)], {});
	store.forget('ROOM1');
	assert.deepEqual(store.load('ROOM1'), {messages: [], people: {}});
	assert.equal(store.load('ROOM2').messages.length, 1);
});

test('anything stored that is not the right shape is skipped, entry by entry', () => {
	const storage = new FakeStorage();
	const store = new ChatStore(storage, () => 0);
	const put = (value) => storage.items.set('hywt.chat.v1.ROOM1',
		typeof value === 'string' ? value : JSON.stringify(value));
	for (const junk of ['{', 'null', '[]', '7', {v: 2, at: 0, messages: [message(1)]},
		{v: 1, messages: [message(1)]}]) {
		put(junk);
		assert.deepEqual(store.load('ROOM1'), {messages: [], people: {}}, JSON.stringify(junk));
	}
	put({v: 1, at: 0, people: {[ANA]: 'Ana', __proto__x: 'x', ['B'.repeat(22)]: 7}, messages: [
		message(1), null, 'text', {gap: true}, {gap: true, at: 5}, {...message(2), id: 'bad id'},
		{...message(3), who: '<b>'}, {...message(4), text: 7}, {...message(5), text: ''},
		{...message(6), at: 'now'}, {...message(7), name: undefined}, message(8),
		{...message(9), text: 'x'.repeat(2001)}, {...message(10), extra: 'dropped'},
	]});
	const kept = store.load('ROOM1');
	assert.deepEqual(kept.messages.map((entry) => entry.id || 'gap'),
		['id1', 'gap', 'id8', 'id10']);
	assert.deepEqual(kept.messages[3], message(10));
	assert.deepEqual(kept.people, {[ANA]: 'Ana'});
	assert.equal(Object.getPrototypeOf(kept.people), Object.prototype);
	put({v: 1, at: 0, messages: 'many'});
	assert.deepEqual(store.load('ROOM1').messages, []);
});

test('a full storage drops the oldest rooms first, then keeps a room in memory', () => {
	const storage = new FakeStorage({quota: 1500});
	let now = 0;
	const store = new ChatStore(storage, () => now);
	const text = 'y'.repeat(300);
	for (let room = 0; room < 3; room++) {
		now = room;
		store.save(`ROOM${room}`, [message(room, text)], {});
	}
	assert.equal(storage.items.size, 3);
	now = 10;
	store.save('ROOM3', [message(3, text), message(4, text)], {});
	assert.ok(!storage.items.has('hywt.chat.v1.ROOM0'), 'the oldest went');
	assert.ok(storage.items.has('hywt.chat.v1.ROOM3'));
	// Too much for the whole storage: every other room goes, and this one is in memory.
	store.save('ROOM4', many(10, text), {});
	assert.equal(storage.items.size, 0);
	assert.equal(store.load('ROOM4').messages.length, 10);
	// Once it fits again, it is written.
	store.save('ROOM4', [message(1)], {});
	assert.ok(storage.items.has('hywt.chat.v1.ROOM4'));
	assert.equal(store.load('ROOM4').messages.length, 1);
});

test('a browser that refuses storage keeps messages for the page load', () => {
	const storage = new FakeStorage();
	storage.broken = true;
	const store = new ChatStore(storage, () => 0);
	assert.deepEqual(store.load('ROOM1'), {messages: [], people: {}});
	store.save('ROOM1', [message(1)], {[ANA]: 'Ana'});
	assert.equal(store.load('ROOM1').messages.length, 1);
	store.forget('ROOM1');
	assert.deepEqual(store.load('ROOM1').messages, []);
	assert.deepEqual(new ChatStore(null).load('ROOM1').messages, []);
});

const BEN = 'B'.repeat(22);
const pollMessage = (index, me, {ms = 0, closed = false, at = 1000} = {}) => {
	const poll = newPoll({question: 'q', choices: ['a', 'b'], others: false, ms}, at);
	countVote(poll, me, {n: 1, choice: 'a'});
	countVote(poll, BEN, {n: 1, choice: 'b'});
	if (closed) Object.assign(poll, {closed: true, closedAt: at});
	return {...message(index, 'Poll: q'), poll};
};
const storedPolls = (storage) => JSON.parse(storage.items.get('hywt.chat.v1.ROOM1'))
	.messages.map((entry) => entry.poll);

test('a poll is kept with its votes, and counts toward the room\'s characters', () => {
	const store = new ChatStore(new FakeStorage(), () => 5000);
	const kept = pollMessage(1, ANA);
	kept.poll.openFor = 5;
	kept.poll.closeSeq = 9;
	store.save('ROOM1', [kept], {});
	const back = store.load('ROOM1').messages[0].poll;
	assert.deepEqual(back.votes, {[ANA]: [1, 0], [BEN]: [1, 1]});
	assert.deepEqual([back.openFor, back.closeSeq], [undefined, undefined]);
	const size = JSON.stringify(back).length + 'Poll: q'.length;
	const filler = message(2, 'x'.repeat(1999));
	store.save('ROOM1', [kept, ...Array.from({length: 50}, () => filler)], {});
	assert.ok(size > 100000 - 50 * 1999, 'only with its entry is it too large');
	assert.equal(store.load('ROOM1').messages.filter((entry) => entry.poll).length, 0);
});

test('a picture is marked and its bytes are never written', () => {
	const storage = new FakeStorage();
	const store = new ChatStore(storage, () => 5000);
	const picture = {type: 1, width: 3, height: 2, color: [1, 2, 3], bytes: new Uint8Array([7, 7])};
	store.save('ROOM1', [{...message(1, 'Picture'), picture, again: true}], {});
	const [entry] = JSON.parse(storage.items.get('hywt.chat.v1.ROOM1')).messages;
	assert.deepEqual([entry.picture, entry.again], [true, undefined]);
	assert.equal(store.load('ROOM1').messages[0].picture, true);
});

test('loading the site lets go of the votes of polls long over, and keeps the room\'s age',
	async () => {
		const storage = new FakeStorage();
		const me = (await loadPerson(storage)).id;
		let now = 1000;
		const store = new ChatStore(storage, () => now);
		const save = () => store.save('ROOM1', [pollMessage(1, me, {closed: true}),
			pollMessage(2, me, {ms: 60000}), pollMessage(3, me, {ms: 600000}),
			pollMessage(4, me)], {});
		save();
		now = 1000 + 60000;
		await store.clean();
		assert.deepEqual(storedPolls(storage).map((poll) => Object.keys(poll.votes).length),
			[2, 2, 2, 2], 'not yet a minute over');
		now = 61000 + 60001;
		await store.clean();
		assert.deepEqual(storedPolls(storage).map((poll) => Object.keys(poll.votes)),
			[[me], [me], [me, BEN], [me, BEN]]);
		assert.deepEqual(storedPolls(storage).map((poll) => poll.final),
			[[1, 1], [1, 1], null, null]);
		assert.equal(storedPolls(storage)[1].closed, true);
		const {at} = JSON.parse(storage.items.get('hywt.chat.v1.ROOM1'));
		assert.equal(at, 1000);
		now = 1000 + MAX_AGE_MS + 1;
		await store.clean();
		assert.equal(storage.items.has('hywt.chat.v1.ROOM1'), false,
			'the open poll with no timer goes with its room');
	});
