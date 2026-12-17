// What this person set for other people (person-prefs.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {DEFAULTS, MAX_PEOPLE, PersonPrefs} from '../../../web/js/person-prefs.js';
import {FakeStorage} from './fake-storage.mjs';

const KEY = 'hywt.people.v1';
const person = (index) => `P${String(index).padStart(21, '0')}`;
const ANA = person(1);
const DAY = 24 * 3600 * 1000;

test('only what differs from the defaults is stored, and an emptied entry goes', () => {
	const storage = new FakeStorage();
	const prefs = new PersonPrefs(storage, () => 1000);
	assert.deepEqual(prefs.get(ANA, 'mic'), DEFAULTS);
	prefs.set(ANA, 'mic', {level: 1, muted: false, off: false});
	assert.equal(storage.getItem(KEY), null, 'defaults alone write nothing');
	prefs.set(ANA, 'mic', {level: 1.5, muted: false, off: true});
	prefs.set(ANA, 'screen', {level: 1, muted: false, off: true});
	assert.deepEqual(JSON.parse(storage.getItem(KEY)),
		{[ANA]: {at: 1000, mic: {level: 1.5}, screen: {off: true}}});
	assert.deepEqual(prefs.get(ANA, 'mic'), {level: 1.5, muted: false, off: false});
	assert.ok(prefs.has(ANA, 'screen') && !prefs.has(person(2), 'screen'));
	// A new page reads the same.
	assert.deepEqual(new PersonPrefs(storage).get(ANA, 'screen'), {...DEFAULTS, off: true});
	prefs.set(ANA, 'mic', DEFAULTS);
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {[ANA]: {at: 1000, screen: {off: true}}});
	prefs.set(ANA, 'screen', {});
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {});
	// Not a person ID, or not a stream kind: nothing.
	prefs.set('someone', 'mic', {muted: true});
	prefs.set(ANA, 'camera', {muted: true});
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {});
});

test('`at` is refreshed at most once a day', () => {
	const storage = new FakeStorage();
	let now = 0;
	const prefs = new PersonPrefs(storage, () => now);
	prefs.set(ANA, 'mic', {muted: true});
	now = DAY - 1;
	prefs.seen(ANA);
	prefs.set(ANA, 'mic', {muted: true, level: 2});
	assert.equal(JSON.parse(storage.getItem(KEY))[ANA].at, 0);
	now = DAY;
	prefs.seen(ANA);
	assert.equal(JSON.parse(storage.getItem(KEY))[ANA].at, DAY);
});

test('at most MAX_PEOPLE are kept, the one seen longest ago going first', () => {
	const storage = new FakeStorage();
	let now = 0;
	const prefs = new PersonPrefs(storage, () => now);
	for (let index = 0; index < MAX_PEOPLE; index++) {
		now = index * 2 * DAY;
		prefs.set(person(index), 'mic', {muted: true});
	}
	now += 2 * DAY;
	prefs.seen(person(0));
	now += 2 * DAY;
	prefs.set(person(MAX_PEOPLE), 'mic', {muted: true});
	const stored = JSON.parse(storage.getItem(KEY));
	assert.equal(Object.keys(stored).length, MAX_PEOPLE);
	assert.ok(stored[person(0)], 'seen lately');
	assert.ok(!stored[person(1)], 'seen longest ago');
	assert.ok(stored[person(MAX_PEOPLE)]);
});

test('junk stored is skipped, and a browser that refuses storage remembers for the page', () => {
	const storage = new FakeStorage();
	storage.setItem(KEY, JSON.stringify({[ANA]: {at: 5, mic: {level: 9, muted: 'yes'},
		screen: {level: 0.5, off: true, muted: false}}, bad: {mic: {muted: true}},
	[person(2)]: 'x', [person(3)]: {mic: {level: 1}}}));
	const prefs = new PersonPrefs(storage, () => 0);
	assert.deepEqual(prefs.read(), {[ANA]: {at: 5, screen: {level: 0.5, off: true}}});
	storage.setItem(KEY, '{');
	assert.deepEqual(prefs.read(), {});
	const broken = new FakeStorage();
	broken.broken = true;
	const memory = new PersonPrefs(broken, () => 0);
	assert.deepEqual(memory.get(ANA, 'mic'), DEFAULTS);
	memory.set(ANA, 'mic', {muted: true});
	assert.equal(memory.get(ANA, 'mic').muted, true);
	// And so does one that is full.
	const full = new PersonPrefs(new FakeStorage({quota: 10}), () => 0);
	full.set(ANA, 'screen', {off: true});
	assert.equal(full.get(ANA, 'screen').off, true);
});
