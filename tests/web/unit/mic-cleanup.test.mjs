// What this person chose for their own microphone (web/js/mic-cleanup.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {FakeStorage} from './fake-storage.mjs';

globalThis.localStorage = new FakeStorage();
const {createMicCleanup, read} = await import('../../../web/js/mic-cleanup.js');
const {settings} = await import('../../../web/js/settings.js');

const KEY = 'hywt.mic-cleanup';
const START = {gate: {on: false, step: 1}, cough: {on: false}};
const made = (storage) => {
	const events = new EventTarget();
	return {events, cleanup: createMicCleanup({storage, events})};
};
const storedIn = (events, key) => events.dispatchEvent(Object.assign(new Event('storage'), {key}));

test('it starts off and Automatic, and an unknown stored value reads as that', () => {
	assert.deepEqual(read(null), START);
	for (const text of ['', 'x', '7', '{"gate":1}', '{"gate":{"on":1,"step":9}}',
		'{"gate":{"on":"yes","step":1.5}}', '{"cough":{"on":1}}']) {
		assert.deepEqual(read(text), START, text);
	}
	assert.deepEqual(read('{"gate":{"on":true,"step":2},"cough":{"on":true}}'),
		{gate: {on: true, step: 2}, cough: {on: true}});
});

test('a choice is kept, told, and a slider keeps its step while off', () => {
	const storage = new FakeStorage();
	const {cleanup} = made(storage);
	const heard = [];
	const stop = cleanup.onChange((value) => heard.push(value));
	cleanup.set('gate', {step: 2});
	cleanup.set('gate', {on: true});
	assert.deepEqual(cleanup.value.gate, {on: true, step: 2});
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {...START, gate: {on: true, step: 2}});
	assert.equal(heard.length, 2);
	stop();
	cleanup.set('gate', {on: false});
	assert.equal(heard.length, 2, 'no more once stopped');
});

test('another tab is followed, and a settings save leaves the key alone', () => {
	const storage = new FakeStorage();
	const {cleanup, events} = made(storage);
	storage.setItem(KEY, '{"gate":{"on":true,"step":0}}');
	storedIn(events, 'hywt.settings.v1');
	assert.equal(cleanup.value.gate.on, false);
	storedIn(events, KEY);
	assert.deepEqual(cleanup.value.gate, {on: true, step: 0});
	globalThis.localStorage.setItem(KEY, 'mine');
	settings.set('roomSounds', false);
	assert.equal(globalThis.localStorage.getItem(KEY), 'mine');
	storage.removeItem(KEY);
	storedIn(events, null);
	assert.deepEqual(cleanup.value, START);
});

test('refused storage keeps the choice for this page load', () => {
	const storage = new FakeStorage();
	storage.broken = true;
	const {cleanup} = made(storage);
	cleanup.set('gate', {on: true});
	assert.equal(cleanup.value.gate.on, true);
});
