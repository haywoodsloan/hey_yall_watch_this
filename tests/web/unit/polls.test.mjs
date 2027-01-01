// A poll's rules by themselves (polls.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	GRACE_MS, checkDraft, closePoll, countVote, counts, dropTags, late, letGo, moveVote, newPoll,
	overdue, readPoll, readStored, readVote, sameChoice, timeUp, total,
} from '../../../web/js/polls.js';

const person = (letter) => letter.repeat(22);
const ANN = person('A'), BO = person('B'), CY = person('C');
const draft = (more = {}) => ({question: 'What next?', choices: ['Loops', 'Functions', ''],
	others: false, timer: 'off', minutes: '', ...more});
const poll = (more = {}, at = 1000, dropped = 0) => newPoll({question: 'What next?',
	choices: ['Loops', 'Functions'], others: false, ...more}, at, dropped);

test('each problem in the form has its words and its box', () => {
	const problem = (more) => {
		const {problem: words, field} = checkDraft(draft(more));
		return [words, field];
	};
	assert.deepEqual(problem({question: '  '}), ['Write a question.', 'question']);
	assert.deepEqual(problem({question: 'q'.repeat(201)}),
		['A question holds 200 characters.', 'question']);
	assert.deepEqual(problem({choices: ['Loops', '', '']}), ['Write at least two choices.', 1]);
	assert.deepEqual(problem({choices: ['a', 'b'.repeat(61)]}),
		['A choice holds 60 characters.', 1]);
	assert.deepEqual(problem({choices: ['Loops', 'x', 'LOOPS']}),
		['Two choices are the same.', 2]);
	for (const minutes of ['', '0', '121', '1.5', 'ten']) {
		assert.deepEqual(problem({timer: 'custom', minutes}),
			['Set the timer from 1 to 120 minutes.', 'minutes'], minutes);
	}
});

test('a good form is a poll, with empty boxes left out and nothing cut', () => {
	assert.deepEqual(checkDraft(draft()).poll,
		{question: 'What next?', choices: ['Loops', 'Functions'], others: false});
	assert.equal(checkDraft(draft({question: 'q'.repeat(200), timer: '5'})).poll.ms, 300000);
	assert.equal(checkDraft(draft({timer: 'custom', minutes: '120'})).poll.ms, 7200000);
	assert.deepEqual(checkDraft(draft({choices: ['', ''], others: true})).poll.choices, []);
	const four = '\u{1f600}'.repeat(60);
	assert.equal(checkDraft(draft({choices: [four, 'b']})).poll.choices[0], four);
});

test('choices are the same when they differ only in case', () => {
	assert.equal(sameChoice('Loops', 'lOOPS'), true);
	assert.equal(sameChoice('Loops', 'Loop'), false);
	// One Unicode form, whichever way it was typed.
	const composed = 'Caf\u00e9', apart = 'cafe\u0301';
	assert.deepEqual(checkDraft(draft({choices: [composed, apart]})).problem,
		'Two choices are the same.');
});

test('what arrives is cleaned, and what does not fit is not taken', () => {
	const dirty = readPoll({question: 'What\nnext?\u202e', choices: ['a\tb', '<b>c</b>'],
		others: false});
	assert.deepEqual([dirty.question, dirty.choices], ['What next?', ['a b', '<b>c</b>']]);
	assert.equal(readPoll({question: 'q'.repeat(300), choices: ['a', 'b'], others: false})
		.question.length, 200);
	for (const bad of [null, {}, {question: '', choices: ['a', 'b'], others: false},
		{question: 'q', choices: ['a'], others: false},
		{question: 'q', choices: ['a', 7], others: false},
		{question: 'q', choices: Array.from({length: 11}, (_, i) => `c${i}`), others: true},
		{question: 'q', choices: ['a', 'b']},
		{question: 'q', choices: ['a', 'b'], others: false, ms: 5},
		{question: 'q', choices: ['a', 'b'], others: false, ms: 121 * 60000}]) {
		assert.equal(readPoll(bad), null, JSON.stringify(bad));
	}
	assert.deepEqual(readVote({poll: 'abc', n: 1, choice: ' x '}), {poll: 'abc', n: 1, choice: 'x'});
	for (const bad of [{poll: 'abc', n: 0, choice: 'x'}, {poll: 'abc', n: 2 ** 31, choice: 'x'},
		{poll: 'abc', n: 1.5, choice: 'x'}, {poll: 'abc', n: 1, choice: ''},
		{poll: 'a b', n: 1, choice: 'x'}]) {
		assert.equal(readVote(bad), null, JSON.stringify(bad));
	}
});

test('one vote each: the higher n counts, and with equal ones the choice sorting first', () => {
	const it = poll();
	assert.equal(countVote(it, ANN, {n: 1, choice: 'Loops'}), 'counted');
	assert.equal(countVote(it, BO, {n: 1, choice: 'functions'}), 'counted');
	assert.deepEqual([counts(it), total(it)], [[1, 1], 2]);
	assert.equal(countVote(it, ANN, {n: 2, choice: 'Functions'}), 'counted');
	assert.deepEqual([counts(it), total(it)], [[0, 2], 2]);
	// Again, or out of order, changes nothing.
	assert.equal(countVote(it, ANN, {n: 2, choice: 'Functions'}), 'old');
	assert.equal(countVote(it, ANN, {n: 1, choice: 'Loops'}), 'old');
	assert.equal(countVote(it, ANN, {n: 2, choice: 'Loops'}), 'old');
	assert.deepEqual(counts(it), [0, 2]);
	const tie = poll();
	countVote(tie, ANN, {n: 3, choice: 'Loops'});
	assert.equal(countVote(tie, ANN, {n: 3, choice: 'Functions'}), 'counted');
	assert.deepEqual(counts(tie), [0, 1]);
	assert.equal(countVote(tie, CY, {n: 1, choice: 'Classes'}), 'unknown');
	assert.deepEqual(counts(tie), [0, 1]);
});

test('added choices come in the order they arrive, up to ten and 200 people', () => {
	const it = poll({others: true});
	countVote(it, ANN, {n: 1, choice: 'Classes'});
	countVote(it, BO, {n: 1, choice: 'classes'});
	assert.deepEqual([it.choices, counts(it)], [['Loops', 'Functions', 'Classes'], [0, 0, 2]]);
	for (let i = it.choices.length; i < 10; i++) {
		countVote(it, ANN, {n: i, choice: `c${i}`});
	}
	assert.equal(countVote(it, BO, {n: 2, choice: 'eleventh'}), 'full');
	assert.equal(it.choices.length, 10);
	assert.deepEqual(it.votes[BO], [1, 2], 'their vote stays where it was');

	const many = poll({others: true});
	for (let i = 0; i < 200; i++) {
		countVote(many, `~aaaa.${i}`, {n: 1, choice: 'Loops'});
	}
	assert.equal(countVote(many, ANN, {n: 1, choice: 'New'}), 'full');
	assert.deepEqual(many.choices, ['Loops', 'Functions'], 'no choice from one not counted');
	assert.equal(countVote(many, '~aaaa.7', {n: 2, choice: 'Functions'}), 'counted');
	assert.equal(total(many), 200);
});

test('an added choice goes where an answer says it stands', () => {
	const it = poll({others: true});
	countVote(it, ANN, {n: 1, choice: 'Second'}, 3);
	countVote(it, BO, {n: 1, choice: 'First'}, 2);
	assert.deepEqual(it.choices, ['Loops', 'Functions', 'First', 'Second']);
	assert.deepEqual([it.votes[ANN][1], it.votes[BO][1]], [3, 2]);
});

test('the timer: votes count five seconds past it, and a late arrival ends its own vote sooner',
	() => {
		const it = poll({ms: 60000}, 1000);
		assert.deepEqual([it.ends, it.mineEnds], [61000, 61000]);
		assert.equal(timeUp(it, 60999), false);
		assert.equal(timeUp(it, 61000), true);
		assert.equal(late(it, 61000 + GRACE_MS), false);
		assert.equal(late(it, 61001 + GRACE_MS), true);
		assert.equal(overdue(it, 60999 + GRACE_MS), false);
		assert.equal(overdue(it, 61000 + GRACE_MS), true);
		const again = poll({ms: 60000}, 50000, 20000);
		assert.deepEqual([again.ends, again.mineEnds], [110000, 80000]);
		const none = poll({}, 1000);
		assert.deepEqual([late(none, 1e12), timeUp(none, 1e12), overdue(none, 1e12)],
			[false, false, false]);
	});

test('closing, and letting go of everyone\'s vote but one\'s own', () => {
	const it = poll();
	countVote(it, ANN, {n: 1, choice: 'Loops'});
	countVote(it, BO, {n: 1, choice: 'Loops'});
	it.pending = {n: 2, choice: 'Functions'};
	assert.equal(closePoll(it, 5), true);
	assert.equal(closePoll(it, 9), false);
	assert.deepEqual([it.closed, it.closedAt, it.pending], [true, 5, null]);
	assert.equal(letGo(it, ANN), true);
	assert.deepEqual([it.votes, counts(it), total(it)], [{[ANN]: [1, 0]}, [2, 0], 2]);
	assert.equal(countVote(it, CY, {n: 1, choice: 'Loops'}), 'old', 'nothing changes them');
	assert.equal(letGo(it, ANN), false);
});

test('a card joins two votes of one person, and votes under a tag can go', () => {
	const it = poll();
	countVote(it, ANN, {n: 1, choice: 'Loops'});
	countVote(it, '~abcd.4', {n: 2, choice: 'Functions'});
	assert.equal(moveVote(it, '~abcd.4', ANN), true);
	assert.deepEqual([it.votes, counts(it)], [{[ANN]: [2, 1]}, [0, 1]]);
	countVote(it, '~abcd.5', {n: 1, choice: 'Loops'});
	moveVote(it, '~abcd.5', ANN);
	assert.deepEqual(it.votes, {[ANN]: [2, 1]}, 'the lower n goes');
	countVote(it, '~abcd.6', {n: 1, choice: 'Loops'});
	assert.equal(dropTags(it), true);
	assert.deepEqual(Object.keys(it.votes), [ANN]);
});

test('a stored poll is read back, and only what is the right shape', () => {
	const it = poll({ms: 60000, others: true}, 1000);
	countVote(it, ANN, {n: 4, choice: 'New'});
	it.n = 5;
	it.pending = {n: 5, choice: 'Loops'};
	assert.deepEqual(readStored(JSON.parse(JSON.stringify(it))), it);
	const odd = readStored({...it, votes: {[ANN]: [1, 7], nobody: [1, 0], [BO]: [0, 0],
		[CY]: [1, 0]}, pending: {n: 'x'}, final: ['a', 2]});
	assert.deepEqual([odd.votes, odd.pending, odd.final], [{[CY]: [1, 0]}, null, [0, 2, 0]]);
	for (const bad of [null, 7, {question: 'q'}, {question: '', choices: []},
		{question: 'q', choices: [1]}]) assert.equal(readStored(bad), null);
});

test('a question is brought to one form before it is cut, as a choice is', () => {
	// Two code points a letter as typed, one once composed.
	const apart = 'e\u0301'.repeat(200);
	assert.equal(checkDraft(draft({question: apart})).poll.question, '\u00e9'.repeat(200));
});
