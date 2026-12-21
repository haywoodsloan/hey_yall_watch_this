import assert from 'node:assert/strict';
import {afterEach, beforeEach, test} from 'node:test';

import {FakeStorage} from './fake-storage.mjs';
import {STATUSES, cleanStatus, recallStatus, rememberStatus, statusOf}
	from '../../../web/js/status.js';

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
