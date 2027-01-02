// What the Chat section makes of a message without a page (ui/chat-view.js): which messages
// share a name line, the time's words, the preview a toast shows, and the unread count's words.
// What a message's markdown makes is in markdown.test.mjs.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	GROUP_MS, PREVIEW_LENGTH, previewText, startsGroup, timeWords, unreadWords,
} from '../../../web/js/ui/chat-view.js';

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

test('what comes back as the password is removed goes before a draft, and a refusal does not', async () => {
	const {ChatView} = await import('../../../web/js/ui/chat-view.js');
	const back = (draft, reason) => {
		const view = {plain: {value: draft}, error: {}, fit() {}, measure() {}};
		ChatView.prototype.refused.call(view, reason, 'from before');
		assert.match(view.error.textContent, /./);
		return view.plain.value;
	};
	assert.equal(back('', 'password_removed'), 'from before');
	assert.equal(back('half typed', 'password_removed'), 'from before\nhalf typed');
	assert.equal(back('half typed', 'chat_too_fast'), 'half typed');
});
