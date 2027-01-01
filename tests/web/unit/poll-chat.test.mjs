// Polls through the chat: posting, voting, adding choices, closing, the timer, and refusals,
// played out between pages that only share a message hub (chat.js, polls.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {WAIT_MS, CLOSE_REFUSED, POLL_FULL, VOTE_LOST, VOTE_REFUSED} from '../../../web/js/chat.js';
import {sealChat, fromBase64Url} from '../../../web/js/crypto/keys.js';
import {votePad} from '../../../web/js/pad.js';
import {counts, total} from '../../../web/js/polls.js';
import {ROOM, hub} from './chat-room.mjs';

const SPEC = {question: 'What next?', choices: ['Loops', 'Functions'], others: false};

const three = async () => {
	const room = hub();
	const ann = await room.join(1, 'Ann');
	const bo = await room.join(2, 'Bo');
	const cy = await room.join(3, 'Cy');
	for (const page of [ann, bo, cy]) {
		page.said = [];
		page.closedPolls = [];
		page.posted = [];
		page.refusedPolls = [];
		page.chat.onSay = (words) => page.said.push(words);
		page.chat.onPollClosed = (message) => page.closedPolls.push(message.poll.question);
		page.chat.onPosted = (id) => page.posted.push(id);
		page.chat.onRefusedPoll = (reason, spec) => page.refusedPolls.push([reason, spec]);
	}
	return {room, ann, bo, cy};
};
const post = async (room, page, spec = SPEC) => {
	const id = page.chat.postPoll(spec);
	await room.settle();
	return id;
};
const poll = (page, id) => page.chat.pollOf(id).poll;
const vote = async (room, page, id, choice) => {
	const result = page.chat.vote(id, choice);
	await room.settle();
	return result;
};
const all = (pages, id) => pages.map((page) => counts(poll(page, id)));

// A box of `from`'s, sealed with `secret` under key `keyId`.
const boxOf = (keyId, secret, from, payload) => sealChat(keyId, secret, ROOM, from, payload);
const sealed = async (page, payload, from = page.id) => boxOf(page.keys.current,
	page.keys.secrets.get(page.keys.current), from, payload);

test('a poll shows for everyone with counts at 0, and its creator hears it was posted',
	async () => {
		const {room, ann, bo, cy} = await three();
		const id = await post(room, ann);
		assert.deepEqual(ann.posted, [id]);
		for (const page of [ann, bo, cy]) {
			const message = page.chat.pollOf(id);
			assert.equal(message.text, 'Poll: What next?');
			assert.deepEqual([message.poll.choices, counts(message.poll)],
				[['Loops', 'Functions'], [0, 0]]);
		}
		assert.deepEqual([ann.heard, bo.heard, cy.heard], [0, 1, 1]);
	});

test('a vote counts for everyone, moving it keeps the total, and it is quiet', async () => {
	const {room, ann, bo, cy} = await three();
	const id = await post(room, ann);
	const shown = bo.messages.length;
	assert.equal(await vote(room, bo, id, 'Loops'), '');
	assert.deepEqual(all([ann, bo, cy], id), [[1, 0], [1, 0], [1, 0]]);
	assert.equal(poll(bo, id).pending, null);
	assert.equal(await vote(room, bo, id, 'Loops'), 'same');
	assert.equal(await vote(room, bo, id, 'functions'), '');
	assert.deepEqual(all([ann, bo, cy], id), [[0, 1], [0, 1], [0, 1]]);
	assert.deepEqual([bo.messages.length, bo.heard, cy.heard], [shown, 1, 1]);
});

test('one vote waits at a time, and a poll held or ended takes none', async () => {
	const {room, ann, bo} = await three();
	const id = await post(room, ann);
	room.rules.hold = (message) => message.from === 2 && message.type === 'chat';
	assert.equal(await vote(room, bo, id, 'Loops'), '');
	assert.equal(await vote(room, bo, id, 'Functions'), 'no');
	assert.equal(poll(bo, id).pending.choice, 'Loops');
	room.release();
	await room.settle();
	assert.equal(poll(bo, id).pending, null);
	bo.held.add(id);
	assert.equal(bo.chat.canVote(bo.chat.pollOf(id)), false);
});

test('only the creator closes, and a vote passed on after the close counts nowhere', async () => {
	const {room, ann, bo, cy} = await three();
	const id = await post(room, ann);
	await vote(room, bo, id, 'Loops');
	assert.equal(cy.chat.close(id), false);
	cy.chat.received(2, await sealed(bo, {id: 'forged', close: id}, 2));
	await room.settle();
	assert.equal(poll(cy, id).closed, false);
	room.rules.hold = (message) => message.from === 3 && message.type === 'chat';
	await vote(room, cy, id, 'Functions');
	assert.equal(ann.chat.close(id), true);
	await room.settle();
	room.release();
	await room.settle();
	assert.deepEqual(all([ann, bo, cy], id), [[1, 0], [1, 0], [1, 0]]);
	for (const page of [ann, bo, cy]) {
		assert.equal(poll(page, id).closed, true);
		assert.equal(page.chat.canVote(page.chat.pollOf(id)), false);
		assert.deepEqual(page.closedPolls, ['What next?']);
	}
	assert.equal(poll(cy, id).pending, null);
});

test('someone who reloads, or has two tabs, has one vote', async () => {
	const {room, ann, bo} = await three();
	const id = await post(room, ann);
	await vote(room, bo, id, 'Loops');
	await room.leave(2);
	const again = await room.join(4, 'Bo', {person: bo.person, storage: bo.storage});
	assert.equal(await vote(room, again, id, 'Functions'), '');
	assert.deepEqual(counts(poll(ann, id)), [0, 1]);
	// A second tab of the same browser: the same person, and the same vote.
	const tab = await room.join(5, 'Bo', {person: bo.person, storage: bo.storage});
	assert.equal(await vote(room, tab, id, 'Loops'), '');
	assert.deepEqual([counts(poll(ann, id)), counts(poll(again, id)), total(poll(ann, id))],
		[[1, 0], [1, 0], 1]);
});

test('a vote not passed back is sent again after a reload, and the next one outranks it',
	async () => {
		const {room, ann, bo} = await three();
		const id = await post(room, ann);
		// The vote never arrives, and the page reloads.
		room.rules.lose = (message) => message.from === 2 && message.type === 'chat';
		await vote(room, bo, id, 'Loops');
		await room.leave(2);
		room.rules.lose = () => false;
		const again = await room.join(4, 'Bo', {person: bo.person, storage: bo.storage});
		assert.equal(poll(again, id).pending.choice, 'Loops');
		await room.tick(100);
		assert.deepEqual(counts(poll(ann, id)), [1, 0]);
		assert.equal(await vote(room, again, id, 'Functions'), '');
		assert.deepEqual(counts(poll(ann, id)), [0, 1]);
	});

test('a refused vote says so, is not sent after a reload, and the next one counts', async () => {
	const {room, ann, bo} = await three();
	const id = await post(room, ann);
	room.rules.refuse = (message) => message.type === 'chat';
	await vote(room, bo, id, 'Loops');
	assert.deepEqual([bo.said, bo.chat.lines.get(id)], [[VOTE_REFUSED], VOTE_REFUSED]);
	assert.deepEqual([poll(bo, id).pending, poll(bo, id).n], [null, 1]);
	room.rules.refuse = () => false;
	await room.leave(2);
	const again = await room.join(4, 'Bo', {person: bo.person, storage: bo.storage});
	const before = room.sent.filter((message) => message.type === 'chat').length;
	await room.tick(100);
	assert.equal(room.sent.filter((message) => message.type === 'chat').length, before);
	await vote(room, again, id, 'Functions');
	assert.equal(poll(ann, id).votes[again.person.id][0], 2);
});

test('a refused poll and a refused close each say so where they were asked', async () => {
	const {room, ann} = await three();
	room.rules.refuse = (message) => message.type === 'chat';
	await post(room, ann);
	assert.deepEqual(ann.refusedPolls, [['chat_too_fast', SPEC]]);
	assert.deepEqual(ann.refused, [], 'a refused poll is not a message given back');
	room.rules.refuse = () => false;
	const id = await post(room, ann);
	room.rules.refuse = (message) => message.type === 'chat';
	ann.chat.close(id);
	await room.settle();
	assert.equal(ann.chat.lines.get(id), CLOSE_REFUSED);
	assert.equal(poll(ann, id).closed, false);
});

test('a vote from a member whose card comes late counts once', async () => {
	const {room, ann, bo} = await three();
	const id = await post(room, ann);
	await room.leave(2);
	room.rules.lose = (message) => message.type === 'card' && message.from === 4;
	const late = await room.join(4, 'Bo', {person: bo.person, storage: bo.storage});
	await vote(room, late, id, 'Loops');
	const who = Object.keys(poll(ann, id).votes);
	assert.match(who[0], /^~/);
	room.rules.lose = () => false;
	for (let i = 0; i < 4; i++) await room.tick(3000);
	assert.deepEqual(Object.keys(poll(ann, id).votes), [bo.person.id]);
	assert.deepEqual(counts(poll(ann, id)), [1, 0]);
});

test('an added choice shows for everyone with its vote, and is one whatever its case',
	async () => {
		const {room, ann, bo, cy} = await three();
		const id = await post(room, ann, {...SPEC, others: true});
		room.rules.hold = (message) => message.type === 'chat';
		await vote(room, bo, id, 'Caf\u00e9');
		await vote(room, cy, id, 'cafe\u0301');
		room.release();
		await room.settle();
		room.rules.hold = () => false;
		for (const page of [ann, bo, cy]) {
			assert.deepEqual([poll(page, id).choices, counts(poll(page, id))],
				[['Loops', 'Functions', 'Caf\u00e9'], [0, 0, 2]]);
		}
		await vote(room, ann, id, 'loops');
		assert.deepEqual(poll(cy, id).choices.length, 3);
		assert.deepEqual(counts(poll(cy, id)), [1, 0, 2]);
		assert.equal(ann.chat.vote(id, 'x'.repeat(61)), 'long');
	});

test('with the switch off, a vote for an unknown choice changes nothing', async () => {
	const {room, ann, bo} = await three();
	const id = await post(room, ann);
	assert.equal(bo.chat.vote(id, 'Classes'), 'no');
	ann.chat.received(2, await sealed(bo, {id: 'v', vote: {poll: id, n: 1, choice: 'Classes'}}));
	await room.settle();
	assert.deepEqual([poll(ann, id).choices, counts(poll(ann, id))],
		[['Loops', 'Functions'], [0, 0]]);
});

test('a choice past the tenth is full, and its sender is told', async () => {
	const {room, ann, bo} = await three();
	const id = await post(room, ann, {question: 'q', choices: Array.from({length: 9},
		(_, i) => `c${i}`), others: true});
	room.rules.hold = (message) => message.from === 2 && message.type === 'chat';
	await vote(room, bo, id, 'mine');
	await vote(room, ann, id, 'theirs');
	room.release();
	await room.settle();
	assert.equal(poll(bo, id).choices.length, 10);
	assert.deepEqual([bo.said, bo.chat.lines.get(id)], [[POLL_FULL], POLL_FULL]);
	assert.equal(bo.chat.vote(id, 'another'), 'full');
});

test('a vote half a second before the end counts, and the poll closes five seconds after it',
	async () => {
		const {room, ann, bo, cy} = await three();
		const id = await post(room, ann, {...SPEC, ms: 60000});
		await room.tick(59500);
		assert.equal(await vote(room, bo, id, 'Loops'), '');
		await room.tick(1000);
		assert.equal(cy.chat.canVote(cy.chat.pollOf(id)), false, 'time is up');
		assert.equal(poll(cy, id).closed, false);
		await room.tick(4500);
		for (const page of [ann, bo, cy]) {
			assert.deepEqual([poll(page, id).closed, counts(poll(page, id))], [true, [1, 0]]);
			assert.deepEqual(page.closedPolls, ['What next?']);
		}
	});

test('a page offline or catching up at the end closes once it has caught up', async () => {
	const {room, ann, bo} = await three();
	const id = await post(room, ann, {...SPEC, ms: 60000});
	bo.catching = true;
	await room.tick(70000);
	assert.equal(poll(ann, id).closed, true);
	assert.equal(poll(bo, id).closed, false);
	// A vote sent again after a resume counts whatever the timer says.
	bo.chat.received(3, await sealed(bo, {id: 'v', vote: {poll: id, n: 1, choice: 'Loops'}}, 3),
		true);
	await room.settle();
	bo.catching = false;
	await room.tick(100);
	assert.deepEqual([poll(bo, id).closed, counts(poll(bo, id))], [true, [1, 0]]);
});

test('a poll sent again after a resume ends its own vote from when the connection dropped',
	async () => {
		const {room, ann, bo} = await three();
		room.clock.now = 100000;
		bo.chat.dropped();
		room.clock.now += 20000;
		bo.chat.received(1, await sealed(ann,
			{id: 'p1', text: 'Poll: What next?', poll: {...SPEC, ms: 60000}}, 1), true);
		await room.settle();
		assert.deepEqual([poll(bo, 'p1').mineEnds, poll(bo, 'p1').ends], [160000, 180000]);
		assert.equal(bo.chat.pollOf('p1').again, true);
	});

// A key this page does not have yet.
const OTHER_KEY = 999;
const secretOf = () => crypto.getRandomValues(new Uint8Array(32));

test('a vote whose key is late counts though the close opened first', async () => {
	const {room, ann, bo, cy} = await three();
	const id = await post(room, ann);
	const secret = secretOf();
	const voteBox = await boxOf(OTHER_KEY, secret, 2,
		{id: 'v1', vote: {poll: id, n: 1, choice: 'Loops'}});
	const after = await boxOf(OTHER_KEY, secret, 3,
		{id: 'v2', vote: {poll: id, n: 1, choice: 'Functions'}});
	cy.chat.received(2, voteBox);
	cy.chat.received(1, await sealed(ann, {id: 'c1', close: id}, 1));
	cy.chat.received(3, after);
	await room.settle();
	assert.equal(poll(cy, id).closed, true);
	cy.keys.secrets.set(OTHER_KEY, secret);
	cy.chat.keysChanged();
	await room.settle();
	assert.deepEqual(counts(poll(cy, id)), [1, 0]);
	assert.deepEqual(counts(poll(bo, id)), [0, 0]);
});

test('a close whose key is late takes back the votes that arrived after it', async () => {
	const {room, ann, cy} = await three();
	const id = await post(room, ann, {...SPEC, others: true});
	const secret = secretOf();
	await vote(room, cy, id, 'Loops');
	cy.chat.received(1, await boxOf(OTHER_KEY, secret, 1, {id: 'c1', close: id}));
	cy.chat.received(3, await sealed(cy, {id: 'v2', vote: {poll: id, n: 2, choice: 'Added'}}, 3));
	await room.settle();
	assert.deepEqual(counts(poll(cy, id)), [0, 0, 1]);
	cy.keys.secrets.set(OTHER_KEY, secret);
	cy.chat.keysChanged();
	await room.settle();
	assert.deepEqual([poll(cy, id).closed, poll(cy, id).choices, counts(poll(cy, id))],
		[true, ['Loops', 'Functions'], [1, 0]]);
});

test('a poll waits for a key that never comes no longer than fifteen seconds', async () => {
	const {room, ann, cy} = await three();
	const id = await post(room, ann, {...SPEC, ms: 60000});
	room.clock.now += 64000;
	cy.chat.received(2, await boxOf(OTHER_KEY, secretOf(), 2,
		{id: 'v', vote: {poll: id, n: 1, choice: 'Loops'}}));
	await room.tick(2000);
	assert.equal(poll(cy, id).closed, false, 'it waits');
	await room.tick(WAIT_MS - 2000);
	assert.equal(poll(cy, id).closed, false);
	await room.tick(100);
	assert.equal(poll(cy, id).closed, true);
});

test('a hundred votes waiting for one key all count once it comes', async () => {
	const {room, ann, cy} = await three();
	const id = await post(room, ann);
	const secret = secretOf();
	// Senders under many member ids, each a person of its own by tag.
	const roster = room.roster;
	for (let i = 0; i < 100; i++) {
		roster.set(100 + i, {id: 100 + i, name: `m${i}`, pub: '', away: true});
		cy.chat.received(100 + i, await boxOf(OTHER_KEY, secret, 100 + i,
			{id: `v${i}`, vote: {poll: id, n: 1, choice: 'Loops'}}));
	}
	await room.settle();
	cy.keys.secrets.set(OTHER_KEY, secret);
	cy.chat.keysChanged();
	await room.settle();
	assert.deepEqual(counts(poll(cy, id)), [100, 0]);
});

test('a vote or a close twice over, or under another sender, changes nothing', async () => {
	const {room, ann, bo, cy} = await three();
	const id = await post(room, ann);
	const box = await sealed(bo, {id: 'v', vote: {poll: id, n: 1, choice: 'Loops'}}, 2);
	cy.chat.received(2, box);
	cy.chat.received(2, box);
	cy.chat.received(3, box);
	const close = await sealed(ann, {id: 'c', close: id}, 1);
	cy.chat.received(2, close);
	await room.settle();
	assert.deepEqual([counts(poll(cy, id)), total(poll(cy, id)), poll(cy, id).closed],
		[[1, 0], 1, false]);
});

test('a vote waiting as the connection drops goes again, or says it was not counted', async () => {
	const {room, ann, bo} = await three();
	const id = await post(room, ann);
	room.rules.lose = (message) => message.from === 2 && message.type === 'chat';
	await vote(room, bo, id, 'Loops');
	await room.away(2);
	room.rules.lose = () => false;
	await room.back(2);
	await room.tick(100);
	assert.deepEqual(counts(poll(ann, id)), [1, 0]);

	room.rules.lose = (message) => message.from === 2 && message.type === 'chat';
	await vote(room, bo, id, 'Functions');
	await room.away(2);
	room.rules.lose = () => false;
	ann.chat.close(id);
	await room.settle();
	bo.held.add(id);
	await room.back(2, [[1, await sealed(ann, {id: 'c', close: id}, 1)]]);
	await room.tick(100);
	assert.deepEqual([poll(bo, id).closed, poll(bo, id).pending], [true, null]);
	assert.equal(bo.chat.lines.get(id), VOTE_LOST);
});

test('a held poll sends no vote until it is let go', async () => {
	const {room, ann, bo} = await three();
	const id = await post(room, ann);
	room.rules.lose = (message) => message.from === 2 && message.type === 'chat';
	await vote(room, bo, id, 'Loops');
	room.rules.lose = () => false;
	await room.away(2);
	bo.held.add(id);
	await room.back(2);
	await room.tick(100);
	assert.deepEqual(counts(poll(ann, id)), [0, 0]);
	bo.held.clear();
	await room.tick(100);
	assert.deepEqual(counts(poll(ann, id)), [1, 0]);
});

test('every vote box is the same length', async () => {
	const {ann} = await three();
	const lengths = [];
	for (const choice of ['a', '\u{1f600}'.repeat(60), 'added one', '"'.repeat(60)]) {
		const vote = {poll: 'AAAAAAAAAAAAAAAA', n: 1, choice};
		const box = await sealed(ann, {id: 'BBBBBBBBBBBBBBBB', vote, pad: votePad(vote)});
		lengths.push(fromBase64Url(box).length);
	}
	assert.equal(new Set(lengths).size, 1, String(lengths));
});

test('a vote after a close that waits for its sender\'s card is taken back once the card comes',
	async () => {
		const {room, ann, bo, cy} = await three();
		const id = await post(room, ann);
		await room.leave(3);
		// Back with the poll kept, and no card from Ann: her close comes from a tag.
		room.rules.lose = (message) => message.type === 'card' && message.from === 1
			&& message.to === 4;
		const late = await room.join(4, 'Cy', {person: cy.person, storage: cy.storage});
		room.rules.hold = (message) => message.from === 2 && message.type === 'chat';
		await vote(room, bo, id, 'Loops');
		ann.chat.close(id);
		await room.settle();
		room.release();
		await room.settle();
		assert.equal(poll(late, id).closed, false, 'the close waits');
		room.rules.lose = () => false;
		for (let i = 0; i < 4; i++) await room.tick(3000);
		assert.deepEqual([poll(late, id).closed, counts(poll(late, id))], [true, [0, 0]]);
		assert.deepEqual(counts(poll(ann, id)), [0, 0]);
	});

test('the connection dropped when the socket was last heard, not when that was noticed',
	async () => {
		const {room, ann, bo} = await three();
		room.clock.now = 100000;
		bo.chat.dropped(91000);
		bo.chat.received(1, await sealed(ann,
			{id: 'p1', text: 'Poll: What next?', poll: {...SPEC, ms: 60000}}, 1), true);
		await room.settle();
		assert.equal(poll(bo, 'p1').mineEnds, 151000);
	});

test('a close is not announced while an earlier box waits, then once with the count', async () => {
	const {room, ann, cy} = await three();
	const id = await post(room, ann);
	const said = [];
	cy.chat.onPollClosed = (message) => said.push(counts(message.poll));
	const secret = secretOf();
	cy.chat.received(2, await boxOf(OTHER_KEY, secret, 2,
		{id: 'v', vote: {poll: id, n: 1, choice: 'Loops'}}));
	cy.chat.received(1, await sealed(ann, {id: 'c', close: id}, 1));
	await room.settle();
	await room.tick(100);
	assert.deepEqual([poll(cy, id).closed, poll(cy, id).closing, said], [true, 'say', []]);
	cy.keys.secrets.set(OTHER_KEY, secret);
	cy.chat.keysChanged();
	await room.tick(100);
	assert.deepEqual([said, poll(cy, id).closing], [[[1, 0]], undefined]);

	// With the key never coming, it is said once the wait is over.
	const next = await post(room, ann);
	cy.chat.received(2, await boxOf(OTHER_KEY + 1, secretOf(), 2,
		{id: 'w', vote: {poll: next, n: 1, choice: 'Loops'}}));
	cy.chat.received(1, await sealed(ann, {id: 'd', close: next}, 1));
	await room.tick(WAIT_MS - 100);
	assert.equal(said.length, 1);
	await room.tick(200);
	assert.deepEqual(said, [[1, 0], [0, 0]]);
});

test('taking back a later vote leaves the earlier one that opened after it', async () => {
	const {room, ann, cy} = await three();
	const id = await post(room, ann);
	const first = secretOf(), second = secretOf();
	cy.chat.received(2, await boxOf(998, first, 2,
		{id: 'a', vote: {poll: id, n: 1, choice: 'Loops'}}));
	cy.chat.received(1, await boxOf(999, second, 1, {id: 'c', close: id}));
	cy.chat.received(2, await sealed(cy,
		{id: 'b', vote: {poll: id, n: 2, choice: 'Functions'}}, 2));
	await room.settle();
	assert.deepEqual(counts(poll(cy, id)), [0, 1]);
	cy.keys.secrets.set(998, first);
	cy.chat.keysChanged();
	await room.settle();
	cy.keys.secrets.set(999, second);
	cy.chat.keysChanged();
	await room.settle();
	assert.deepEqual([poll(cy, id).closed, counts(poll(cy, id))], [true, [1, 0]]);
});

test('a refusal of a vote whose time has since run out is not pinned on a later message',
	async () => {
		const {room, ann, bo} = await three();
		const id = await post(room, ann, {...SPEC, ms: 60000});
		room.rules.lose = (message) => message.from === 2 && message.type === 'chat';
		await vote(room, bo, id, 'Loops');
		await room.tick(61000);
		assert.equal(poll(bo, id).pending, null);
		bo.chat.send('hello');
		await room.settle();
		bo.chat.refused('chat_too_fast');
		await room.settle();
		assert.deepEqual(bo.refused, []);
		assert.equal(bo.chat.lines.get(id), VOTE_LOST);
	});

test('what arrived before a late close is all counted again, whoever cast it', async () => {
	const {room, ann, bo, cy} = await three();
	const id = await post(room, ann, {question: 'q', choices: Array.from({length: 9},
		(_, i) => `c${i}`), others: true});
	const first = secretOf(), second = secretOf();
	cy.chat.received(2, await boxOf(998, first, 2,
		{id: 'a', vote: {poll: id, n: 1, choice: 'before'}}));
	cy.chat.received(1, await boxOf(999, second, 1, {id: 'c', close: id}));
	// After the close, and opened first: it takes the last place.
	cy.chat.received(3, await sealed(cy,
		{id: 'b', vote: {poll: id, n: 1, choice: 'after'}}, 3));
	await room.settle();
	cy.keys.secrets.set(998, first);
	cy.chat.keysChanged();
	await room.settle();
	cy.keys.secrets.set(999, second);
	cy.chat.keysChanged();
	await room.settle();
	assert.equal(poll(cy, id).choices[9], 'before');
	assert.equal(total(poll(cy, id)), 1);
	assert.ok(poll(cy, id).votes[bo.person.id]);
});

test('a refusal that comes after the poll closed says what is still true', async () => {
	const {room, ann, bo} = await three();
	const id = await post(room, ann);
	room.rules.hold = (message) => message.type === 'chat';
	ann.chat.close(id);
	await vote(room, bo, id, 'Loops');
	// Closed meanwhile, as by a catch-up, on both pages.
	ann.chat.closeHeard(id);
	bo.chat.closeHeard(id);
	ann.chat.refused('chat_too_fast');
	bo.chat.refused('chat_too_fast');
	await room.settle();
	assert.equal(ann.chat.lines.get(id), undefined);
	assert.equal(bo.chat.lines.get(id), VOTE_LOST);
});

test('the line that a vote was not counted stays when the poll then closes', async () => {
	const {room, ann, bo} = await three();
	const id = await post(room, ann, {...SPEC, ms: 60000});
	bo.held.add(id);
	room.rules.lose = (message) => message.from === 2 && message.type === 'chat';
	bo.held.clear();
	await vote(room, bo, id, 'Loops');
	await room.away(2);
	room.rules.lose = () => false;
	bo.held.add(id);
	await room.back(2);
	bo.held.clear();
	bo.catching = true;
	await room.tick(61000);
	assert.equal(bo.chat.lines.get(id), VOTE_LOST);
	bo.catching = false;
	await room.tick(5000);
	assert.deepEqual([poll(bo, id).closed, bo.chat.lines.get(id)], [true, VOTE_LOST]);
});
