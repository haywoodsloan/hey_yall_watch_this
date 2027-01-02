// Focus mode's stored choices (focus.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {createFocus, focusMode, NAMES, read, still} from '../../../web/js/focus.js';
import {FakeStorage} from './fake-storage.mjs';

const KEY = 'hywt.focus';
const OFF = {chimes: false, notices: false, ripples: false, drawings: false, reading: false,
	motion: false};
const on = (storage) => {
	const applied = [], events = new EventTarget();
	const focus = createFocus({storage, events, apply: (value) => applied.push(value)});
	return {focus, applied, events};
};
const storedIn = (events, key) => events.dispatchEvent(Object.assign(new Event('storage'), {key}));
const asks = (matches) => ({matchMedia: () => ({matches})});

test('everything starts off, and is applied at once', () => {
	const {focus, applied} = on(new FakeStorage());
	assert.deepEqual(NAMES, Object.keys(OFF));
	assert.deepEqual(focus.value, OFF);
	assert.deepEqual(applied, [OFF]);
});

test('a choice is kept, and read on the next load', () => {
	const storage = new FakeStorage();
	on(storage).focus.set('drawings', true);
	assert.deepEqual(on(storage).focus.value, {...OFF, drawings: true});
});

test('garbled text, and a value that is not true, read as off', () => {
	for (const text of ['{', 'null', '7', '"chimes"', '[true]',
		'{"chimes": 1, "notices": "true", "motion": {}}']) {
		assert.deepEqual(read(text), OFF, text);
	}
	assert.deepEqual(read('{"chimes": true, "extra": true}'), {...OFF, chimes: true});
});

test('All off writes once', () => {
	const storage = new FakeStorage(), {focus} = on(storage);
	focus.set('chimes', true);
	focus.set('motion', true);
	let writes = 0;
	const write = storage.setItem.bind(storage);
	storage.setItem = (key, value) => { writes++; write(key, value); };
	focus.allOff();
	assert.equal(writes, 1);
	assert.deepEqual(focus.value, OFF);
	assert.deepEqual(read(storage.getItem(KEY)), OFF);
});

test('another tab\'s change is followed, and a cleared storage', () => {
	const storage = new FakeStorage(), {focus, applied, events} = on(storage);
	let heard = 0;
	focus.onChange(() => heard++);
	storage.setItem(KEY, '{"reading": true}');
	storedIn(events, 'hywt.settings.v1');
	assert.deepEqual(focus.value, OFF);
	storedIn(events, KEY);
	assert.deepEqual(focus.value, {...OFF, reading: true});
	assert.equal(heard, 1);
	assert.deepEqual(applied.at(-1), focus.value);
	storage.removeItem(KEY);
	storedIn(events, null);
	assert.deepEqual(focus.value, OFF);
});

test('storage that refuses still remembers for this visit', () => {
	const storage = new FakeStorage();
	storage.broken = true;
	const {focus, events} = on(storage);
	focus.set('notices', true);
	assert.equal(focus.value.notices, true);
	storedIn(events, null);
	assert.equal(focus.value.notices, true);
});

test('still is Motion, or the computer asking for less', () => {
	const {focus} = on(new FakeStorage());
	assert.equal(focus.still(asks(false)), false);
	assert.equal(focus.still(asks(true)), true);
	focus.set('motion', true);
	assert.equal(focus.still(asks(false)), true);
});

test('the page\'s own choices load without a document, and apply does nothing', () => {
	assert.equal(typeof globalThis.document, 'undefined');
	focusMode.set('motion', true);
	assert.equal(still(asks(false)), true);
	focusMode.allOff();
	assert.equal(still(asks(false)), false);
});
