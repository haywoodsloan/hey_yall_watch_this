// What the Chat section makes of a message without a page (ui/chat-view.js): which messages
// share a name line, the time's words, the preview a toast shows, and the unread count's words.
// What a message's markdown makes is in markdown.test.mjs.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	GROUP_MS, PREVIEW_LENGTH, previewText, startsGroup, timeWords, unreadWords,
} from '../../../web/js/ui/chat-view.js';
import {closedSaid, pictureSaid, pollSaid} from '../../../web/js/ui/chat-said.js';
import {closePoll, countVote, newPoll} from '../../../web/js/polls.js';
import {shownSize} from '../../../web/js/ui/chat-picture-view.js';
import {footWords} from '../../../web/js/ui/poll-view.js';

test('one sender\'s messages within five minutes of each other share a name line', () => {
	const at = 1_000_000;
	const ana = (offset) => ({id: String(offset), who: 'ana', at: at + offset});
	assert.equal(startsGroup(undefined, ana(0)), true);
	assert.equal(startsGroup(ana(0), ana(60_000)), false);
	assert.equal(startsGroup(ana(0), ana(GROUP_MS)), false);
	assert.equal(startsGroup(ana(0), ana(GROUP_MS + 1)), true);
	assert.equal(startsGroup(ana(0), {id: 'b', who: 'ben', at: at + 1}), true);
	// Never across the line that marks an absence.
	assert.equal(startsGroup({gap: true, at}, ana(1)), true);
	assert.equal(startsGroup(ana(0), {gap: true, at: at + 1}), true);
});

test('a time is the hour and minute, with the day for another day', () => {
	const now = new Date(2026, 11, 17, 18, 0).getTime();
	assert.equal(timeWords(new Date(2026, 11, 17, 15, 41).getTime(), now, 'en-US'), '3:41 PM');
	assert.equal(timeWords(new Date(2026, 11, 16, 15, 41).getTime(), now, 'en-US'),
		'Dec 16, 3:41 PM');
	// A 24-hour clock where the language has one.
	assert.equal(timeWords(new Date(2026, 11, 17, 9, 5).getTime(), now, 'en-GB'), '9:05');
});

test('a preview is the name and the text on one line, cut to 120 characters', () => {
	assert.equal(previewText('Ana', 'ok starting the movie'), 'Ana: ok starting the movie');
	assert.equal(previewText('Ana', 'two\nlines\n\nhere'), 'Ana: two lines here');
	const exact = 'x'.repeat(PREVIEW_LENGTH);
	assert.equal(previewText('Ana', exact), `Ana: ${exact}`);
	assert.equal(previewText('Ana', `${exact}y`), `Ana: ${exact}…`);
	// Cut between characters, never through one.
	const faces = '😀'.repeat(PREVIEW_LENGTH + 5);
	assert.equal(previewText('Ben', faces), `Ben: ${'😀'.repeat(PREVIEW_LENGTH)}…`);
});

test('a preview of a formatted message shows its words without the markers', () => {
	assert.equal(previewText('Ana', '**ok** starting _the movie_ ~~now~~'),
		'Ana: ok starting the movie now');
	assert.equal(previewText('Ana', 'watch [the trailer](https://example.com/t) at `8pm`'),
		'Ana: watch the trailer at 8pm');
	assert.equal(previewText('Cy', '# Snacks\n- popcorn\n- *lots* of soda\n\n> bring cups'),
		'Cy: Snacks popcorn lots of soda bring cups');
	assert.equal(previewText('Ben', '```js\nconst a = 1;\n```'), 'Ben: const a = 1;');
	assert.equal(previewText('Ben', '2 * 3 * 4 and snake_case_name'),
		'Ben: 2 * 3 * 4 and snake_case_name');
	// Cut by the words, not by the markers.
	const long = `**${'x'.repeat(PREVIEW_LENGTH)}**`;
	assert.equal(previewText('Ana', long), `Ana: ${'x'.repeat(PREVIEW_LENGTH)}`);
});

test('the unread count goes up to 99, then says 99+', () => {
	assert.equal(unreadWords(1), '1');
	assert.equal(unreadWords(99), '99');
	assert.equal(unreadWords(100), '99+');
});

test('a poll\'s line says its votes and the time left, by the second or by ten', () => {
	const poll = newPoll({question: 'q', choices: ['a', 'b'], others: false, ms: 300000}, 1000);
	assert.equal(footWords(poll, 1000), '0 votes · closes in 5:00');
	countVote(poll, 'A'.repeat(22), {n: 1, choice: 'a'});
	assert.equal(footWords(poll, 1000 + 47500), '1 vote · closes in 4:13');
	assert.equal(footWords(poll, 1000 + 47500, true), '1 vote · closes in 4:20');
	assert.equal(footWords(poll, 301000), 'Closing…');
	closePoll(poll, 306000);
	assert.equal(footWords(poll, 306000), 'Closed · 1 vote');
	const none = newPoll({question: 'q', choices: ['a', 'b'], others: false}, 0);
	assert.equal(footWords(none, 5), '0 votes');
	closePoll(none, 1);
	assert.equal(footWords(none, 5), 'Closed · no votes');
});

test('the words the live region says for a poll and a picture', () => {
	assert.equal(pollSaid('Sam', {question: 'What next?',
		choices: ['Loops', 'Functions', 'Classes']}),
	'Sam\'s poll: What next? 3 choices: Loops, Functions, Classes');
	assert.equal(pictureSaid('Priya'), 'Priya sent a picture');
	assert.equal(closedSaid('What next?', ['Loops', 'Functions'], [3, 1]),
		'Poll closed: What next? Most votes: Loops, 3.');
	assert.equal(closedSaid('What next?', ['Loops', 'Functions', 'Classes'], [2, 2, 2]),
		'Poll closed: What next? Most votes: Loops, Functions, and Classes, 2.');
	assert.equal(closedSaid('What next?', ['Loops', 'Functions'], [0, 0]),
		'Poll closed: What next? No votes.');
});

test('a poll\'s preview keeps its text as it is', () => {
	assert.equal(previewText('Sam', 'Poll: *what* next?', true), 'Sam: Poll: *what* next?');
});

test('a picture is as wide as the chat allows, 320 pixels tall at most, its cover 180 by 64', () => {
	assert.deepEqual(shownSize(800, 600, 268), {frameWidth: 268, frameHeight: 201, width: 268,
		height: 201});
	assert.deepEqual(shownSize(600, 800, 300), {frameWidth: 240, frameHeight: 320, width: 240,
		height: 320});
	assert.deepEqual(shownSize(1, 1, 268), {frameWidth: 180, frameHeight: 64, width: 1, height: 1});
	assert.deepEqual(shownSize(4, 800, 268), {frameWidth: 180, frameHeight: 320, width: 1.6,
		height: 320});
	assert.deepEqual(shownSize(800, 4, 100), {frameWidth: 100, frameHeight: 64, width: 100,
		height: 0.5});
});

test('what comes back as the password is removed goes before a draft, and a refusal does not', async () => {
	const {ChatView} = await import('../../../web/js/ui/chat-view.js');
	const back = (draft, reason) => {
		const view = {plain: {value: draft}, error: {}, fit() {}, measure() {},
			fail: ChatView.prototype.fail};
		ChatView.prototype.refused.call(view, reason, 'from before');
		assert.match(view.error.textContent, /./);
		return view.plain.value;
	};
	assert.equal(back('', 'password_removed'), 'from before');
	assert.equal(back('half typed', 'password_removed'), 'from before\nhalf typed');
	assert.equal(back('half typed', 'chat_too_fast'), 'half typed');
});
