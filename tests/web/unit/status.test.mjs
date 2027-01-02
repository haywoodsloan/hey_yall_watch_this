import assert from 'node:assert/strict';
import {afterEach, beforeEach, test} from 'node:test';

import {FakeStorage} from './fake-storage.mjs';
import {MAX_STATUS_TEXT, STATUSES, cleanStatus, customStatus, noteText, recallPrivate,
	recallStatus, rememberStatus,
	statusMessage, statusOf} from '../../../web/js/status.js';

beforeEach(() => {
	globalThis.sessionStorage = new FakeStorage();
});
afterEach(() => {
	delete globalThis.sessionStorage;
});

test('the list is fixed, Here first and without a sign, every other with one', () => {
	assert.deepEqual(STATUSES.map((status) => status.label),
		['Here', 'Away', 'Bathroom', 'Eating', 'Busy', 'Noisy room']);
	assert.equal(STATUSES[0].sign, '');
	assert.ok(STATUSES.slice(1).every((status) => status.sign));
	assert.equal(new Set(STATUSES.map((status) => status.code)).size, STATUSES.length);
});

test('anything not on the list is Here', () => {
	for (const bad of [undefined, null, 5, {}, '', 'AWAY', 'away ', '__proto__']) {
		assert.equal(cleanStatus(bad), 'here');
	}
	assert.equal(cleanStatus('bath'), 'bath');
	assert.equal(statusOf('nope').label, 'Here');
});

test('a message of one\'s own is one short line, and nothing to see is Here', () => {
	assert.equal(customStatus('  back\u00A0in 5\n  '), 'custom:back in 5');
	assert.deepEqual([statusOf('custom:brb').code, statusOf('custom:brb').label], ['custom', 'brb']);
	assert.equal([...statusOf(customStatus('\u{1F355}'.repeat(100))).label].length, MAX_STATUS_TEXT);
	for (const empty of ['', '   ', '\u200B\u200B']) assert.equal(customStatus(empty), 'here');
	assert.equal(cleanStatus('custom'), 'here');
	rememberStatus('ROOM1', 'custom:brb');
	assert.equal(recallStatus('ROOM1'), 'custom:brb');
});

test('a tab keeps its status for a reload into the same room only', () => {
	rememberStatus('ROOM1', 'eat');
	assert.equal(recallStatus('ROOM1'), 'eat');
	assert.equal(recallStatus('ROOM2'), 'here');
	assert.equal(globalThis.sessionStorage.length, 1);
	rememberStatus('ROOM1', 'here');
	assert.equal(recallStatus('ROOM1'), 'here');
	assert.equal(globalThis.sessionStorage.length, 0);
	rememberStatus('ROOM1', 'busy');
	rememberStatus('', 'here');
	assert.equal(recallStatus('ROOM1'), 'here');
});

test('a stored value that is damaged, or storage that refuses, gives Here', () => {
	globalThis.sessionStorage.setItem('hywt.status', '{not json');
	assert.equal(recallStatus('ROOM1'), 'here');
	globalThis.sessionStorage.setItem('hywt.status', JSON.stringify({room: 'ROOM1', status: 'x'}));
	assert.equal(recallStatus('ROOM1'), 'here');
	globalThis.sessionStorage.broken = true;
	rememberStatus('ROOM1', 'away');
	assert.equal(recallStatus('ROOM1'), 'here');
});

test('a typed message keeps its words apart, and is refused rather than cut', () => {
	for (const text of [' Back\nat 3', 'Back\tat 3', 'Back\r\nat 3', 'Back\u2028at 3', '\u00A0Back at 3 ']) {
		assert.deepEqual(statusMessage(text), {status: 'custom:Back at 3'}, JSON.stringify(text));
	}
	for (const empty of ['', '   ', '\n\t', '\u200B\u200B']) {
		assert.deepEqual(statusMessage(empty), {error: 'Type a message after /status.'});
	}
	assert.deepEqual(statusMessage('\u{1F355}'.repeat(32)),
		{status: `custom:${'\u{1F355}'.repeat(32)}`});
	assert.deepEqual(statusMessage('a'.repeat(33)), {error: 'A status holds 32 characters.'});
});

test('the note a status posts', () => {
	assert.deepEqual(STATUSES.map(({code}) => noteText(code)), ['is back', 'is away',
		'is in the bathroom', 'is eating', 'is busy', 'is in a noisy room']);
	assert.equal(noteText('custom:Back at 3'), 'set their status: Back at 3');
});

test('a reload remembers that a status was typed under a password', () => {
	rememberStatus('ROOM1', 'custom:brb', true);
	assert.ok(recallPrivate('ROOM1'));
	assert.ok(!recallPrivate('ROOM2'));
	rememberStatus('ROOM1', 'custom:brb');
	assert.ok(!recallPrivate('ROOM1'));
});
