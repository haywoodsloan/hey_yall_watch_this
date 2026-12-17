// The lasting person and the cards that prove it (crypto/person.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {fromBase64Url, newIdentity, toBase64Url} from '../../../web/js/crypto/keys.js';
import {loadPerson, makeCard, personId, readCard} from '../../../web/js/crypto/person.js';
import {FakeStorage} from './fake-storage.mjs';

const ROOM = 'HYWT22';
const KEY = 'hywt.person.v1';

test('a person is kept across loads, and its ID is the hash of its public key', async () => {
	const storage = new FakeStorage();
	const first = await loadPerson(storage);
	assert.ok(first.kept);
	assert.match(first.id, /^[A-Za-z0-9_-]{22}$/);
	assert.equal(first.id, await personId(first.pub));
	const stored = JSON.parse(storage.getItem(KEY));
	assert.equal(stored.v, 1);
	assert.equal(stored.pub, first.pub);
	assert.equal(typeof stored.key, 'string');
	// The key used is one that cannot be exported.
	assert.equal(first.key.extractable, false);
	const again = await loadPerson(storage);
	assert.equal(again.id, first.id);
	assert.equal(again.pub, first.pub);
	// Empty storage is a new person.
	assert.notEqual((await loadPerson(new FakeStorage())).id, first.id);
});

test('a browser that refuses storage gets a person for the page load only', async () => {
	const storage = new FakeStorage();
	storage.broken = true;
	const one = await loadPerson(storage), two = await loadPerson(storage);
	assert.ok(!one.kept && !two.kept);
	assert.notEqual(one.id, two.id);
	// A card still works.
	const session = await newIdentity();
	assert.equal(await readCard(await makeCard(one, ROOM, 1, session.pub), ROOM, 1, session.pub),
		one.id);
	assert.ok(!(await loadPerson(null)).kept, 'nor does no storage at all');
});

test('a stored value that does not work is replaced by a new person', async () => {
	const kept = await loadPerson(new FakeStorage());
	const other = await loadPerson(new FakeStorage());
	const junk = ['{', '[]', '{"v":2}', JSON.stringify({v: 1, key: 'AAAA', pub: kept.pub}),
		JSON.stringify({v: 1, key: other.pub, pub: other.pub}),
		JSON.stringify({v: 1, key: 7, pub: kept.pub})];
	const storage = new FakeStorage();
	for (const value of junk) {
		storage.items.set(KEY, value);
		const person = await loadPerson(storage);
		assert.ok(person.kept);
		assert.notEqual(person.id, kept.id);
		assert.equal(JSON.parse(storage.getItem(KEY)).pub, person.pub, 'and written over');
	}
	// Two halves that each import, of different people.
	const a = new FakeStorage(), b = new FakeStorage();
	await loadPerson(a);
	const bPerson = await loadPerson(b);
	const mixed = new FakeStorage();
	mixed.items.set(KEY, JSON.stringify({v: 1, key: JSON.parse(a.getItem(KEY)).key,
		pub: bPerson.pub}));
	assert.notEqual((await loadPerson(mixed)).id, bPerson.id);
});

test('a card proves its person for its member, room, and session key only', async () => {
	const person = await loadPerson(new FakeStorage());
	const session = await newIdentity(), other = await newIdentity();
	const card = await makeCard(person, ROOM, 4, session.pub);
	assert.deepEqual(Object.keys(card).sort(), ['pub', 'sig']);
	assert.equal(await readCard(card, ROOM, 4, session.pub), person.id);
	assert.equal(await readCard(card, ROOM, 5, session.pub), '', 'another member');
	assert.equal(await readCard(card, 'HYWT33', 4, session.pub), '', 'another room');
	assert.equal(await readCard(card, ROOM, 4, other.pub), '', 'another session key');
	assert.equal((await makeCard(person, ROOM, 4, session.pub, true)).want, true);
	// Someone else's key under this person's pub proves nothing.
	const thief = await loadPerson(new FakeStorage());
	const forged = {...await makeCard(thief, ROOM, 4, session.pub), pub: person.pub};
	assert.equal(await readCard(forged, ROOM, 4, session.pub), '');
	const sig = fromBase64Url(card.sig);
	sig[0] ^= 1;
	assert.equal(await readCard({...card, sig: toBase64Url(sig)}, ROOM, 4, session.pub), '');
	for (const junk of [null, 'card', 7, [], {}, {pub: card.pub}, {sig: card.sig},
		{pub: 1, sig: card.sig}, {pub: card.pub, sig: 'x'.repeat(86)},
		{pub: 'A'.repeat(87), sig: card.sig}, {pub: card.pub, sig: card.sig + 'A'}]) {
		assert.equal(await readCard(junk, ROOM, 4, session.pub), '', JSON.stringify(junk));
	}
	assert.equal(await readCard(card, ROOM, 4, undefined), '');
});
