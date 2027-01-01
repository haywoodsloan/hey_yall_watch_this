// Catching up on polls: the rules by themselves (poll-sync.js), and pages with the real chat and
// cards that reload, drop, and come back.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {CUSTOM, customStatus} from '../../../web/js/status.js';
import {
	ANSWER_MS, ASK_AGAIN_MS, CATCH_UP_MS, LATER_MS, PollSync,
} from '../../../web/js/poll-sync.js';
import {counts} from '../../../web/js/polls.js';
import {hub} from './chat-room.mjs';

const env = (more = {}) => ({isCreator: (member) => member === 1, has: () => true,
	mine: () => false, closed: () => false, ...more});
const started = (more, facts = {}) => {
	const sync = new PollSync(env(more));
	sync.welcomed(0, {polls: ['c', 'b', 'a', 'older'], present: [1, 2], away: [3], ...facts});
	return sync;
};

test('the newest three polls are asked about, of each member present, every three seconds', () => {
	const sync = started();
	assert.deepEqual(sync.ask(1, 0), ['c', 'b', 'a']);
	assert.deepEqual(sync.ask(1, ASK_AGAIN_MS - 1), []);
	assert.equal(sync.answer(1, 'b', false, 100), true);
	assert.deepEqual(sync.ask(1, ASK_AGAIN_MS), ['c', 'a']);
	assert.deepEqual(sync.ask(1, CATCH_UP_MS), [], 'the window is over');
	assert.deepEqual(sync.ask(3, 0), [], 'away');
	assert.deepEqual(sync.ask(9, 0), [], 'joined since');
});

test('one away at the welcome is asked once when back, and that holds nothing up', () => {
	const sync = started();
	sync.back(3, 20000);
	assert.deepEqual(sync.ask(3, 20000), ['c', 'b', 'a']);
	assert.equal(sync.catchingUp(20000), false);
	assert.equal(sync.held('c', 20000), false);
	sync.tick(40000);
	sync.back(3, 50000);
	assert.deepEqual(sync.ask(3, 50000), [], 'only once');
	// A page that never left has nobody to ask.
	const fresh = new PollSync(env());
	fresh.back(1, 0);
	assert.deepEqual(fresh.ask(1, 0), []);
});

test('answers count only when asked for, about a poll asked about, inside the window', () => {
	const sync = started();
	assert.equal(sync.answer(1, 'a', true, 0), false, 'not asked yet');
	sync.ask(1, 0);
	assert.equal(sync.answer(2, 'a', true, 0), false, 'that member not asked');
	assert.equal(sync.answer(1, 'older', true, 0), false);
	assert.equal(sync.answer(1, 'a', true, CATCH_UP_MS), false, 'too late');
	assert.equal(sync.answer(1, 'a', true, CATCH_UP_MS - 1), true);
});

test('the creator\'s word on closing counts alone, and with none anyone\'s does', () => {
	const sync = started();
	sync.ask(1, 0);
	sync.ask(2, 0);
	// Poll a: the creator says open. Poll b: only member 2 says closed. Poll c: nobody.
	sync.answer(1, 'a', false, 1);
	sync.answer(2, 'a', true, 1);
	sync.answer(2, 'b', true, 1);
	sync.answer(2, 'c', false, 1);
	assert.deepEqual(sync.tick(CATCH_UP_MS - 1).closes, []);
	assert.deepEqual(sync.tick(CATCH_UP_MS).closes, ['b']);
	assert.deepEqual(sync.tick(CATCH_UP_MS + 1).closes, []);
});

test('a poll is held until the creator says it is open, or the window ends', () => {
	const sync = started();
	assert.equal(sync.held('a', 0), true);
	assert.equal(sync.held('older', 0), false, 'not asked about');
	sync.ask(2, 0);
	sync.answer(2, 'a', false, 1);
	assert.equal(sync.held('a', 1), true, 'not the creator');
	sync.ask(1, 0);
	sync.answer(1, 'a', false, 1);
	assert.equal(sync.held('a', 1), false);
	assert.equal(sync.held('b', CATCH_UP_MS - 1), true);
	assert.equal(sync.held('b', CATCH_UP_MS), false);
	assert.equal(started({}, {present: []}).held('a', 0), false, 'nobody to ask');
});

test('a member is answered two seconds apart, and a minute apart after three', () => {
	const sync = new PollSync(env());
	const sent = [];
	for (let now = 0; now < 300000; now += 1000) {
		sync.asked(7, ['a'], now);
		if (sync.tick(now).answers.length) sent.push(now);
	}
	assert.equal(sent.length, 7, String(sent));
	assert.deepEqual(sent.slice(0, 4), [0, ANSWER_MS, ANSWER_MS * 2, ANSWER_MS * 2 + LATER_MS]);
	// One back from away, or joined anew, starts over.
	sync.back(7, 300000);
	sync.asked(7, ['a'], 300000);
	assert.equal(sync.tick(300000).answers.length, 1);
});

test('a creator catching up answers once done, if the asker is still waiting', () => {
	const sync = started({mine: () => true, isCreator: () => false});
	sync.asked(7, ['a'], 500);
	assert.deepEqual(sync.tick(500).answers, []);
	sync.asked(8, ['a'], CATCH_UP_MS - 9000);
	assert.deepEqual(sync.tick(CATCH_UP_MS - 1).answers, []);
	assert.deepEqual(sync.tick(CATCH_UP_MS).answers, [{to: 8, poll: 'a'}], 'not 7: too early');
});

const SPEC = {question: 'What next?', choices: ['Loops', 'Functions'], others: false};
const three = async () => {
	const room = hub({sync: true});
	const ann = await room.join(1, 'Ann');
	const bo = await room.join(2, 'Bo');
	const cy = await room.join(3, 'Cy');
	return {room, ann, bo, cy};
};
const pass = async (room, ms, step = 1000) => {
	for (let i = 0; i < ms; i += step) await room.tick(step);
};
const post = async (room, page, spec = SPEC) => {
	const id = page.chat.postPoll(spec);
	await room.settle();
	return id;
};
const vote = async (room, page, id, choice) => {
	page.chat.vote(id, choice);
	await room.settle();
};
const poll = (page, id) => page.chat.pollOf(id).poll;

test('a reload right after a close shows it closed with the others\' counts, each time', async () => {
	const {room, ann, bo, cy} = await three();
	await pass(room, CATCH_UP_MS);
	const id = await post(room, ann);
	await vote(room, cy, id, 'Loops');
	cy.cards.setStatus(customStatus('brb'));
	await room.tick(1000);
	assert.equal(bo.cards.statusOf(3).startsWith(CUSTOM), true);
	// Bo goes; a vote is cast and the poll is closed.
	await room.leave(2);
	await vote(room, ann, id, 'Functions');
	ann.chat.close(id);
	await room.settle();
	let again = bo;
	for (let n = 4; n < 7; n++) {
		again = await room.join(n, 'Bo', {person: bo.person, storage: again.storage});
		await pass(room, 12000);
		assert.deepEqual([poll(again, id).closed, counts(poll(again, id))], [true, [1, 1]], `${n}`);
		// An answer says nothing of its sender: Cy's status stays as its card said.
		assert.equal(again.cards.statusOf(3).startsWith(CUSTOM), true);
		await room.leave(n);
	}
});

test('the same after the creator has left', async () => {
	const {room, ann, bo, cy} = await three();
	await pass(room, CATCH_UP_MS);
	const id = await post(room, ann);
	await vote(room, cy, id, 'Loops');
	await room.leave(2);
	ann.chat.close(id);
	await room.settle();
	await room.leave(1);
	const again = await room.join(4, 'Bo', {person: bo.person, storage: bo.storage});
	await pass(room, 12000);
	assert.deepEqual([poll(again, id).closed, counts(poll(again, id))], [true, [1, 0]]);
});

test('an answerer that has let go still answers with its own vote', async () => {
	const {room, ann, bo, cy} = await three();
	await pass(room, CATCH_UP_MS);
	const id = await post(room, ann);
	await room.away(2);
	await vote(room, cy, id, 'Loops');
	ann.chat.close(id);
	await room.settle();
	await pass(room, 120000);
	assert.ok(poll(cy, id).final && poll(ann, id).final);
	assert.equal(poll(bo, id).closed, false);
	await room.back(2);
	await pass(room, 12000);
	assert.deepEqual([poll(bo, id).closed, counts(poll(bo, id))], [true, [1, 0]]);
});

test('a poll with no votes is asked about, and its close learned', async () => {
	const {room, ann, bo} = await three();
	await pass(room, CATCH_UP_MS);
	const id = await post(room, ann);
	await room.away(2);
	ann.chat.close(id);
	await room.settle();
	await room.back(2);
	await pass(room, 12000);
	assert.equal(poll(bo, id).closed, true);
});

test('an answer a page did not ask for changes nothing on one that stayed', async () => {
	const {room, ann, bo, cy} = await three();
	await pass(room, CATCH_UP_MS);
	const id = await post(room, ann);
	await room.leave(1);
	bo.cards.pollAnswer = () => ({poll: {id, n: 1, choice: 'Loops', at: 0, closed: true},
		pad: ''});
	await room.away(2);
	await room.back(2);
	bo.cards.post(3, 'poll', {poll: id});
	await pass(room, 12000);
	assert.deepEqual([poll(cy, id).closed, counts(poll(cy, id))], [false, [0, 0]]);
	// Cy never left, so it asks nobody.
	assert.equal(cy.sync.windows.size, 0);
	assert.deepEqual(cy.sync.ask(2, room.clock.now), []);
	assert.ok(ann.gone);
});

test('the creator\'s open outweighs another member\'s closed', async () => {
	const {room, ann, bo, cy} = await three();
	await pass(room, CATCH_UP_MS);
	const id = await post(room, ann);
	cy.cards.pollAnswer = () => ({poll: {id, n: 0, closed: true}, pad: ''});
	await room.away(2);
	await room.back(2);
	await pass(room, 12000);
	assert.equal(poll(bo, id).closed, false);
});

test('a vote pressed or still waiting on a poll that closed unseen counts nowhere', async () => {
	const {room, ann, bo, cy} = await three();
	await pass(room, CATCH_UP_MS);
	const id = await post(room, ann);
	room.rules.lose = (message) => message.from === 2 && message.type === 'chat';
	await vote(room, bo, id, 'Loops');
	await room.away(2);
	room.rules.lose = () => false;
	ann.chat.close(id);
	await room.settle();
	await room.back(2);
	assert.equal(bo.chat.vote(id, 'Functions'), 'no', 'held while catching up');
	await pass(room, 12000);
	for (const page of [ann, bo, cy]) assert.deepEqual(counts(poll(page, id)), [0, 0]);
	assert.equal(poll(bo, id).pending, null);
});

test('a page offline over the end of a timed poll ends with everyone\'s counts', async () => {
	const {room, ann, bo, cy} = await three();
	await pass(room, CATCH_UP_MS);
	const id = await post(room, ann, {...SPEC, ms: 60000});
	await vote(room, cy, id, 'Loops');
	await pass(room, 50000);
	await room.away(2);
	// A vote Bo had counted is moved while Bo is away.
	await vote(room, cy, id, 'Functions');
	await pass(room, 20000);
	assert.equal(poll(bo, id).closed, false);
	await room.back(2);
	assert.equal(poll(bo, id).closed, false, 'not before it has caught up');
	await pass(room, 12000);
	for (const page of [ann, bo, cy]) {
		assert.deepEqual([poll(page, id).closed, counts(poll(page, id))], [true, [0, 1]]);
	}
});

test('a later window does not delay closing', async () => {
	const {room, ann, bo, cy} = await three();
	await pass(room, CATCH_UP_MS);
	const id = await post(room, ann, {...SPEC, ms: 60000});
	await room.away(3);
	await room.away(2);
	await room.back(2);
	await pass(room, 60000);
	await room.back(3);
	await pass(room, 6000);
	assert.equal(poll(bo, id).closed, true);
	assert.equal(poll(ann, id).closed, true);
	assert.equal(cy.gone, false);
});

test('the creator\'s word stays theirs after they leave, and one whose card comes late counts',
	() => {
		let creator = 1;
		const sync = started({isCreator: (member) => member === creator});
		sync.ask(1, 0);
		sync.ask(2, 0);
		sync.answer(1, 'a', false, 1);
		// Gone: nobody is known by that member id now.
		creator = 0;
		sync.answer(2, 'a', true, 2);
		assert.equal(sync.held('a', 2), false);
		assert.deepEqual(sync.tick(CATCH_UP_MS).closes, []);

		// The card comes after the answer, and they leave before the window ends.
		creator = 0;
		const late = started({isCreator: (member) => member === creator});
		late.ask(1, 0);
		late.ask(2, 0);
		late.answer(1, 'a', false, 1);
		late.answer(2, 'a', true, 1);
		creator = 1;
		late.known();
		creator = 0;
		assert.deepEqual(late.tick(CATCH_UP_MS).closes, []);
	});
