// Sealing the room's messages and the cards members hand each other (crypto/keys.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	LATER, OPEN_KEX, SECRET_BYTES, fromBase64Url, newIdentity, openBox, openCard, openChat,
	passwordKeys, randomBytes, sealBox, sealCard, sealChat, toBase64Url,
} from '../../../web/js/crypto/keys.js';

const ROOM = 'HYWT22';

const tamper = (box) => {
	const bytes = fromBase64Url(box);
	bytes[bytes.length - 1] ^= 1;
	return toBase64Url(bytes);
};

test('a message opens for the room from its sender, and only so', async () => {
	const secret = randomBytes(SECRET_BYTES);
	const secrets = new Map([[7, secret]]);
	const payload = {id: 'abc', text: 'hello'};
	const box = await sealChat(7, secret, ROOM, 3, payload);
	assert.deepEqual(await openChat(secrets, ROOM, 3, box), payload);
	assert.equal(await openChat(secrets, ROOM, 4, box), null, 'replayed under another sender');
	assert.equal(await openChat(secrets, 'HYWT33', 3, box), null, 'another room');
	assert.equal(await openChat(secrets, ROOM, 3, tamper(box)), null, 'a changed byte');
	assert.equal(await openChat(new Map([[7, randomBytes(SECRET_BYTES)]]), ROOM, 3, box), null);
	assert.equal(await openChat(secrets, ROOM, 3, '!!'), null);
	assert.equal(await openChat(secrets, ROOM, 3, 'AAAA'), null, 'too short');
});

test('a message under a secret not held yet says so, to be tried again', async () => {
	const secret = randomBytes(SECRET_BYTES);
	const box = await sealChat(9, secret, ROOM, 3, {id: 'abc', text: 'hi'});
	assert.equal(await openChat(new Map([[7, secret]]), ROOM, 3, box), LATER);
	// A payload that looks like it is not taken for it.
	const looks = await sealChat(7, secret, ROOM, 3, {later: true});
	const opened = await openChat(new Map([[7, secret]]), ROOM, 3, looks);
	assert.deepEqual(opened, {later: true});
	assert.notEqual(opened, LATER);
});

test('a card box opens only for its member, in its room, with the right kex', async () => {
	const ana = await newIdentity(), ben = await newIdentity(), eve = await newIdentity();
	const {kex} = await passwordKeys('correct horse', ROOM);
	const card = {pub: 'p', sig: 's'};
	const box = await sealCard(ana, ben.pub, ROOM, 1, 2, kex, card);
	assert.deepEqual(await openCard(ben, ana.pub, ROOM, 1, 2, kex, box), card);
	assert.equal(await openCard(ben, ana.pub, ROOM, 1, 2, OPEN_KEX, box), null, 'wrong kex');
	assert.equal(await openCard(ben, ana.pub, 'HYWT33', 1, 2, kex, box), null, 'wrong room');
	assert.equal(await openCard(ben, ana.pub, ROOM, 2, 1, kex, box), null, 'wrong direction');
	assert.equal(await openCard(ben, ana.pub, ROOM, 1, 3, kex, box), null, 'another member');
	assert.equal(await openCard(eve, ana.pub, ROOM, 1, 2, kex, box), null, 'someone else');
	assert.equal(await openCard(ben, ana.pub, ROOM, 1, 2, kex, tamper(box)), null);
	assert.equal(await openCard(ben, ana.pub, ROOM, 1, 2, kex, '!!'), null);
	// An open room's card is sealed under the open kex and opens with it.
	const open = await sealCard(ana, ben.pub, ROOM, 1, 2, OPEN_KEX, card);
	assert.deepEqual(await openCard(ben, ana.pub, ROOM, 1, 2, OPEN_KEX, open), card);
});

test('a card box is not a key box, and a key box is not a card box', async () => {
	const ana = await newIdentity(), ben = await newIdentity();
	const card = await sealCard(ana, ben.pub, ROOM, 1, 2, OPEN_KEX, {pub: 'p', sig: 's'});
	assert.equal(await openBox(ben, ana.pub, ROOM, 1, 2, OPEN_KEX, new Map(), card), null);
	const key = await sealBox(ana, ben.pub, ROOM, 1, 2, {kex: OPEN_KEX}, {epoch: 1});
	assert.equal(await openCard(ben, ana.pub, ROOM, 1, 2, OPEN_KEX, key), null);
});
