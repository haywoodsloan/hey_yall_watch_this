// A poll's rules, as functions over the `poll` of the chat message that carries it: cleaning and
// checking what is written and what arrives, counting votes, adding choices, closing, the
// timer, letting go of who voted for what, and the form the browser keeps.
//
// A poll is {question, choices, others, ms, ends, mineEnds, n, pending, votes, closed,
// closedAt, final}:
// - `ms` is its timer, 0 for none. `ends` is when that runs out on this page's `Date.now`, and
//   `mineEnds` when this page stops taking its own person's vote: sooner only for a poll that
//   arrived after a resume.
// - `n` is the highest vote number this person has used in it, and `pending` their vote not
//   passed back yet, {n, choice}.
// - `votes` is who voted for what: {who: [n, index of the choice]}, `who` as on a message.
// - `closedAt` is when it closed here, and `final` the counts kept once the others' votes are
//   let go of.

import {cleanText} from './net/protocol.js';

export const MAX_QUESTION = 200, MAX_CHOICE = 60, MAX_CHOICES = 10, MAX_VOTERS = 200;
export const MAX_MINUTES = 120;
// Votes count this long past the timer, and others' votes are kept this long past the close.
export const GRACE_MS = 5000, LET_GO_MS = 60000;
export const MAX_VOTE_N = 2147483647;
const MINUTE = 60000;
// A poll's id is its message's, and a sender is a person ID or a tag (chat-store.js).
const ID = /^[A-Za-z0-9_-]{1,32}$/;
const WHO = /^(?:[A-Za-z0-9_-]{22}|~[A-Za-z0-9]{4}\.\d{1,10})$/;

const oneLine = (text) => (typeof text === 'string'
	? text.replace(/\r\n|[\t\n\v\f\r\u0085\u2028\u2029]/g, ' ') : '');

// A question and a choice as they are sent and shown: one line of plain text, cleaned as a
// topic is, and brought to one Unicode form before it is cut.
export const cleanQuestion = (text) => cleanText(oneLine(text).normalize('NFC'), MAX_QUESTION);
export const cleanChoice = (text) => cleanText(oneLine(text).normalize('NFC'), MAX_CHOICE);
// How many characters a text is once cleaned, uncut: nothing is cut while someone writes.
export const textLength = (text) => [...cleanText(oneLine(text).normalize('NFC'), Infinity)]
	.length;

// Whether two cleaned choices are one.
export const sameChoice = (a, b) => a.toLowerCase() === b.toLowerCase();
export const findChoice = (poll, text) => poll.choices.findIndex((each) => sameChoice(each, text));

const whole = (value, least, most) => Number.isInteger(value) && value >= least && value <= most;

// What the form holds, {question, choices, others, timer: 'off', '1', '5' or 'custom',
// minutes}, as {poll: {question, choices, others, ms?}}, or {problem, field} for the first
// thing wrong: `field` is 'question', 'minutes', or the index of a choice box.
export const checkDraft = ({question, choices, others, timer, minutes}) => {
	const wrong = (problem, field) => ({problem, field});
	const asked = cleanQuestion(question);
	if (!asked) return wrong('Write a question.', 'question');
	if (textLength(question) > MAX_QUESTION) {
		return wrong(`A question holds ${MAX_QUESTION} characters.`, 'question');
	}
	const written = choices.map((text, box) => ({box, text: cleanChoice(text), long: text}))
		.filter((each) => each.text);
	if (!others && written.length < 2) {
		const empty = choices.findIndex((text) => !cleanChoice(text));
		return wrong('Write at least two choices.', empty < 0 ? 0 : empty);
	}
	const long = written.find((each) => textLength(each.long) > MAX_CHOICE);
	if (long) return wrong(`A choice holds ${MAX_CHOICE} characters.`, long.box);
	const twice = written.find((each, i) => written.slice(0, i)
		.some((other) => sameChoice(other.text, each.text)));
	if (twice) return wrong('Two choices are the same.', twice.box);
	let ms = 0;
	if (timer === 'custom') {
		const text = String(minutes).trim();
		if (!/^\d+$/.test(text) || !whole(Number(text), 1, MAX_MINUTES)) {
			return wrong(`Set the timer from 1 to ${MAX_MINUTES} minutes.`, 'minutes');
		}
		ms = Number(text) * MINUTE;
	} else if (timer !== 'off') {
		ms = Number(timer) * MINUTE;
	}
	const poll = {question: asked, choices: written.map((each) => each.text).slice(0, MAX_CHOICES),
		others: !!others};
	if (ms) poll.ms = ms;
	return {poll};
};

// A poll box's `poll` as {question, choices, others, ms?}, cleaned on the way in, or null for
// one that does not fit.
export const readPoll = (value) => {
	if (!value || typeof value !== 'object' || !Array.isArray(value.choices)
		|| value.choices.length > MAX_CHOICES || typeof value.others !== 'boolean'
		|| (value.ms !== undefined && !whole(value.ms, MINUTE, MAX_MINUTES * MINUTE))) return null;
	const question = cleanQuestion(value.question);
	const choices = [];
	for (const each of value.choices) {
		const text = cleanChoice(each);
		if (!text) return null;
		if (!choices.some((other) => sameChoice(other, text))) choices.push(text);
	}
	if (!question || (!value.others && choices.length < 2)) return null;
	const poll = {question, choices, others: value.others};
	if (value.ms !== undefined) poll.ms = value.ms;
	return poll;
};

// A vote box's `vote` as {poll, n, choice}, or null.
export const readVote = (value) => {
	if (!value || typeof value !== 'object' || typeof value.poll !== 'string'
		|| !ID.test(value.poll) || !whole(value.n, 1, MAX_VOTE_N)) return null;
	const choice = cleanChoice(value.choice);
	return choice ? {poll: value.poll, n: value.n, choice} : null;
};

// A catch-up answer's `poll` as {id, n, choice, at, closed}, or null. One who has not voted
// says `n` 0 and no choice.
export const readAnswer = (value) => {
	if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !ID.test(value.id)
		|| typeof value.closed !== 'boolean') return null;
	const {id, closed} = value;
	if (value.n === 0) return {id, n: 0, choice: '', at: 0, closed};
	const choice = cleanChoice(value.choice);
	return whole(value.n, 1, MAX_VOTE_N) && choice && whole(value.at, 0, MAX_CHOICES - 1)
		? {id, n: value.n, choice, at: value.at, closed} : null;
};

// What `me` answers about the poll of message `id`.
export const answerOf = (id, poll, me) => {
	const vote = Object.hasOwn(poll.votes, me) ? poll.votes[me] : null;
	return vote ? {id, n: vote[0], choice: poll.choices[vote[1]], at: vote[1], closed: poll.closed}
		: {id, n: 0, closed: poll.closed};
};

// A poll that arrived at `at`. `dropped` is when the connection dropped, for one sent again
// after a resume.
export const newPoll = ({question, choices, others, ms = 0}, at, dropped = 0) => {
	const ends = ms ? at + ms : 0;
	return {question, choices: [...choices], others, ms, ends,
		mineEnds: ms && dropped ? Math.min(ends, dropped + ms) : ends,
		n: 0, pending: null, votes: {}, closed: false, closedAt: 0, final: null};
};

// `who`'s vote {n, choice}, the choice cleaned. Gives 'counted'; 'old' for one that a vote
// already counted outranks (the higher `n`, and with equal ones the choice that sorts first);
// 'full' for a choice or a person past the most a poll holds; and 'unknown' for a choice that
// is not there and cannot be added. `at` is where an added choice goes, if not last.
export const countVote = (poll, who, {n, choice}, at = MAX_CHOICES) => {
	if (poll.final) return 'old';
	let index = findChoice(poll, choice);
	if (index < 0 && !poll.others) return 'unknown';
	const held = Object.hasOwn(poll.votes, who) ? poll.votes[who] : null;
	if (held) {
		const [before, was] = held;
		if (n < before || (n === before && !(choice < poll.choices[was]))) return 'old';
	} else if (Object.keys(poll.votes).length >= MAX_VOTERS) {
		return 'full';
	}
	if (index < 0) {
		if (poll.choices.length >= MAX_CHOICES) return 'full';
		index = Math.max(0, Math.min(at, poll.choices.length));
		poll.choices.splice(index, 0, choice);
		for (const vote of Object.values(poll.votes)) if (vote[1] >= index) vote[1]++;
	}
	poll.votes[who] = [n, index];
	return 'counted';
};

// How many votes each choice has, in the choices' order.
export const counts = (poll) => {
	if (poll.final) return poll.choices.map((choice, i) => poll.final[i] || 0);
	const each = poll.choices.map(() => 0);
	for (const [, index] of Object.values(poll.votes)) each[index]++;
	return each;
};
export const total = (poll) => counts(poll).reduce((sum, count) => sum + count, 0);

export const closePoll = (poll, at) => {
	if (poll.closed) return false;
	poll.closed = true;
	poll.closedAt = at;
	poll.pending = null;
	return true;
};

// Whether a vote that arrived at `at` is past the timer and the seconds after it.
export const late = (poll, at) => poll.ends > 0 && at > poll.ends + GRACE_MS;
// Whether the timer has run out for this page's own person, and for closing the poll.
export const timeUp = (poll, now) => poll.mineEnds > 0 && now >= poll.mineEnds;
export const overdue = (poll, now) => poll.ends > 0 && now >= poll.ends + GRACE_MS;

// Keeps the counts of a closed poll, and of who voted for what only `me`'s own.
export const letGo = (poll, me) => {
	if (poll.final) return false;
	poll.final = counts(poll);
	poll.votes = Object.hasOwn(poll.votes, me) ? {[me]: poll.votes[me]} : {};
	return true;
};

// The votes under a visit tag become `person`'s, and the higher `n` stays.
export const moveVote = (poll, tag, person) => {
	if (!Object.hasOwn(poll.votes, tag)) return false;
	const vote = poll.votes[tag];
	delete poll.votes[tag];
	if (!Object.hasOwn(poll.votes, person) || vote[0] > poll.votes[person][0]) {
		poll.votes[person] = vote;
	}
	return true;
};

// Votes still under a tag go: its card can no longer come.
export const dropTags = (poll) => {
	let dropped = false;
	for (const who of Object.keys(poll.votes)) {
		if (who.startsWith('~')) {
			delete poll.votes[who];
			dropped = true;
		}
	}
	return dropped;
};

// A poll as it goes to storage: without what this page holds of it for its own run, the order
// boxes arrived in and the time since it closed.
export const storedPoll = ({closeSeq, openFor, undo, closing, ...kept}) => kept;

const time = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0
	? value : 0);

// A poll as the browser kept it, every part of it checked, or null.
export const readStored = (value) => {
	if (!value || typeof value !== 'object' || typeof value.question !== 'string'
		|| !Array.isArray(value.choices) || value.choices.length > MAX_CHOICES) return null;
	const question = cleanQuestion(value.question);
	const choices = value.choices.map(cleanChoice);
	if (!question || choices.some((choice) => !choice)) return null;
	const n = whole(value.n, 1, MAX_VOTE_N) ? value.n : 0;
	const poll = {question, choices, others: value.others === true, ms: time(value.ms),
		ends: time(value.ends), mineEnds: time(value.mineEnds), n, pending: null, votes: {},
		closed: value.closed === true, closedAt: time(value.closedAt), final: null};
	const pending = value.pending;
	if (pending && whole(pending.n, 1, MAX_VOTE_N) && cleanChoice(pending.choice)) {
		poll.pending = {n: pending.n, choice: cleanChoice(pending.choice)};
		poll.n = Math.max(n, pending.n);
	}
	if (value.votes && typeof value.votes === 'object') {
		for (const [who, vote] of Object.entries(value.votes).slice(0, MAX_VOTERS)) {
			if (WHO.test(who) && Array.isArray(vote) && whole(vote[0], 1, MAX_VOTE_N)
				&& whole(vote[1], 0, choices.length - 1)) poll.votes[who] = [vote[0], vote[1]];
		}
	}
	if (Array.isArray(value.final)) {
		poll.final = choices.map((choice, i) => (whole(value.final[i], 0, MAX_VOTERS)
			? value.final[i] : 0));
	}
	return poll;
};
