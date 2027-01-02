// The wait before a status is posted as a note (status-note.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {NOTE_WAIT_MS, StatusNote} from '../../../web/js/status-note.js';

test('a status that stays is posted once, after three seconds', () => {
	const note = new StatusNote();
	note.change('here', 'eat', 1000, true);
	assert.equal(note.tick(1000 + NOTE_WAIT_MS - 1, true), null);
	assert.equal(note.tick(1000 + NOTE_WAIT_MS, true), 'eat');
	assert.equal(note.tick(1000 + NOTE_WAIT_MS * 3, true), null);
});

test('only the last of a quick run is posted, and each change starts the wait over', () => {
	const note = new StatusNote();
	for (const [at, from, to] of [[0, 'here', 'away'], [500, 'away', 'bath'], [1000, 'bath', 'eat'],
		[1500, 'eat', 'busy'], [2000, 'busy', 'noisy']]) note.change(from, to, at, true);
	assert.equal(note.tick(4999, true), null);
	assert.equal(note.tick(5000, true), 'noisy');
});

test('a run that ends where it began posts nothing', () => {
	const note = new StatusNote();
	note.change('here', 'away', 0, true);
	note.change('away', 'here', 1000, true);
	assert.equal(note.tick(10000, true), null);
	// And what comes after counts from there.
	note.change('here', 'away', 11000, true);
	assert.equal(note.tick(14000, true), 'away');
});

test('a note waits while chat cannot send', () => {
	const note = new StatusNote();
	note.change('here', 'away', 0, true);
	assert.equal(note.tick(5000, false), null);
	assert.equal(note.tick(60000, true), 'away');
});

test('a change that posts nothing cancels the note waiting', () => {
	const note = new StatusNote();
	note.change('here', 'away', 0, true);
	note.change('away', 'eat', 1000, false);
	assert.equal(note.tick(10000, true), null);
});
