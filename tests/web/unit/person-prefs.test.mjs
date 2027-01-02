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

test('a voice\'s place: a chosen center is kept, none removes it, and only tens count', () => {
	const storage = new FakeStorage();
	const prefs = new PersonPrefs(storage, () => 1000);
	const stored = () => JSON.parse(storage.getItem(KEY));
	assert.equal(prefs.place(ANA), null);
	prefs.setPlace(ANA, null);
	assert.equal(storage.getItem(KEY), null, 'nothing to forget writes nothing');
	prefs.setPlace(ANA, 0);
	assert.deepEqual(stored(), {[ANA]: {at: 1000, mic: {place: 0}}});
	assert.equal(new PersonPrefs(storage).place(ANA), 0, 'a place alone survives a read');
	prefs.setPlace(ANA, -100);
	assert.equal(prefs.place(ANA), -100);
	prefs.setPlace(ANA, null);
	assert.deepEqual(stored(), {});
});

test('a junk stored place is dropped, and the rest of the entry kept', () => {
	for (const place of ['10', 'left', 55, 101, -110, 1.5, null, true, {}, [20], 1e9]) {
		const storage = new FakeStorage();
		storage.setItem(KEY, JSON.stringify({[ANA]: {at: 1, mic: {place, muted: true}}}));
		const prefs = new PersonPrefs(storage);
		assert.equal(prefs.place(ANA), null, JSON.stringify(place));
		assert.equal(prefs.get(ANA, 'mic').muted, true);
	}
	const storage = new FakeStorage();
	const prefs = new PersonPrefs(storage);
	for (const place of [5, -101, '0', NaN]) prefs.setPlace(ANA, place);
	assert.equal(storage.getItem(KEY), null);
});

test('volume and mute keep the place, and a place alone is nothing set for the mic', () => {
	const storage = new FakeStorage();
	const prefs = new PersonPrefs(storage, () => 1000);
	prefs.setPlace(ANA, 30);
	assert.equal(prefs.has(ANA, 'mic'), false, 'so a volume changed before the card stays');
	prefs.set(ANA, 'mic', {level: 2, muted: true, place: -50});
	assert.equal(prefs.place(ANA), 30, 'set never changes a place');
	assert.equal(prefs.has(ANA, 'mic'), true);
	prefs.set(ANA, 'mic', DEFAULTS);
	assert.equal(prefs.place(ANA), 30);
	assert.equal(new PersonPrefs(storage).place(ANA), 30, 'back at 100%, the place survives');
	prefs.setPlace(ANA, null);
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {});
	// Forgetting a place keeps the rest.
	prefs.set(ANA, 'mic', {muted: true});
	prefs.setPlace(ANA, 10);
	prefs.setPlace(ANA, null);
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {[ANA]: {at: 1000, mic: {muted: true}}});
});

test('own cleanup settings are kept with both off, and by volume, mute, and place changes', () => {
	const storage = new FakeStorage();
	const prefs = new PersonPrefs(storage, () => 1000);
	const off = {gate: false, denoise: false};
	assert.equal(prefs.own(ANA), null);
	prefs.setOwn(ANA, off);
	assert.deepEqual(prefs.own(ANA), off, 'both off differs from none');
	assert.equal(prefs.has(ANA, 'mic'), false, 'so a volume changed before the card stays');
	prefs.set(ANA, 'mic', {level: 2, muted: true});
	prefs.setPlace(ANA, 30);
	prefs.set(ANA, 'mic', DEFAULTS);
	assert.deepEqual(prefs.own(ANA), off);
	assert.deepEqual(new PersonPrefs(storage).own(ANA), off);
	prefs.setPlace(ANA, null);
	prefs.setOwn(ANA, {gate: true, denoise: false, extra: 1});
	assert.deepEqual(prefs.own(ANA), {gate: true, denoise: false});
	prefs.setOwn(ANA, null);
	assert.equal(prefs.own(ANA), null);
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {});
});

test('own settings of a wrong shape are ignored, and so is a bad person', () => {
	const storage = new FakeStorage();
	for (const own of [true, 1, 'on', [], {gate: true}, {gate: 'yes', denoise: false}, null]) {
		storage.setItem(KEY, JSON.stringify({[ANA]: {at: 1, mic: {own, muted: true}}}));
		const prefs = new PersonPrefs(storage);
		assert.equal(prefs.own(ANA), null, JSON.stringify(own));
		assert.equal(prefs.get(ANA, 'mic').muted, true);
	}
	const prefs = new PersonPrefs(new FakeStorage());
	prefs.setOwn('nobody', {gate: true, denoise: true});
	assert.equal(prefs.own('nobody'), null);
});

test('a block is kept by itself, beside the other choices, and goes when it is taken off', () => {
	const storage = new FakeStorage();
	const prefs = new PersonPrefs(storage, () => 1000);
	assert.equal(prefs.blocked(ANA), false);
	prefs.block(ANA, true);
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {[ANA]: {at: 1000, blocked: true}});
	assert.equal(new PersonPrefs(storage).blocked(ANA), true, 'a new page reads the same');
	// A stream's choice comes and goes beside it.
	prefs.set(ANA, 'mic', {level: 0.5});
	prefs.set(ANA, 'mic', DEFAULTS);
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {[ANA]: {at: 1000, blocked: true}});
	prefs.set(ANA, 'screen', {off: true});
	prefs.block(ANA, false);
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {[ANA]: {at: 1000, screen: {off: true}}});
	prefs.set(ANA, 'screen', {});
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {});
	// Not a person ID, or anything but true in storage: nobody is blocked.
	prefs.block('someone', true);
	assert.deepEqual(JSON.parse(storage.getItem(KEY)), {});
	storage.setItem(KEY, JSON.stringify({[ANA]: {at: 1, blocked: 'yes'}}));
	assert.equal(prefs.blocked(ANA), false);
	assert.deepEqual(prefs.read(), {});
});

test('a block outlasts every other choice when the list is full', () => {
	const storage = new FakeStorage();
	let now = 1000;
	const prefs = new PersonPrefs(storage, () => now);
	prefs.block(ANA, true);
	for (let index = 2; index <= MAX_PEOPLE + 5; index++) {
		now += 1;
		prefs.set(person(index), 'mic', {level: 0.5});
	}
	const kept = JSON.parse(storage.getItem(KEY));
	assert.equal(Object.keys(kept).length, MAX_PEOPLE);
	assert.equal(prefs.blocked(ANA), true, 'the oldest entry, and still kept');
	assert.equal(prefs.has(person(2), 'mic'), false, 'the oldest choice went instead');
	assert.deepEqual([...prefs.blockedPeople()], [ANA]);
});
