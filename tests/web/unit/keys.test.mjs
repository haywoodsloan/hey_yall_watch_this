import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	LATER, OPEN_KEX, SECRET_BYTES, fromBase64Url, mediaKey, newIdentity, newKeyId, openBox, openChat,
	openMark, passwordKeys, randomBytes, sealBox, sealChat, sealMark, toBase64, toBase64Url,
} from '../../../web/js/crypto/keys.js';

const ROOM = 'HYWT22';

test('base64url round-trips every byte value', () => {
	const bytes = Uint8Array.from({length: 256}, (_, index) => index);
	assert.deepEqual(fromBase64Url(toBase64Url(bytes)), bytes);
	assert.doesNotMatch(toBase64Url(bytes), /[+/=]/);
});

test('a key id is never zero and never one already taken', () => {
	const taken = [];
	for (let i = 0; i < 200; i++) {
		const id = newKeyId(taken);
		assert.ok(id > 0 && id <= 0xFFFFFFFF && !taken.includes(id));
		taken.push(id);
	}
});

test('a password gives the server a verifier and keeps a second secret from it', async () => {
	const one = await passwordKeys('correct horse', ROOM);
	const same = await passwordKeys('correct horse', ROOM);
	assert.equal(one.auth, same.auth);
	assert.deepEqual(one.kex, same.kex);
	assert.equal(one.auth.length, 43);
	assert.equal(one.kex.length, SECRET_BYTES);
	assert.notEqual(one.auth, toBase64Url(one.kex), 'the verifier does not reveal the kex');
	// The room code salts it: the same password elsewhere is another verifier.
	assert.notEqual((await passwordKeys('correct horse', 'HYWT33')).auth, one.auth);
	assert.notEqual((await passwordKeys('correct horsf', ROOM)).auth, one.auth);
});

test('each stream gets its own media key from a room secret', async () => {
	const secret = randomBytes(SECRET_BYTES);
	const key = toBase64(await mediaKey(secret, 'screen', 1));
	assert.equal((await mediaKey(secret, 'screen', 1)).length, 32);
	assert.equal(toBase64(await mediaKey(secret, 'screen', 1)), key);
	assert.notEqual(toBase64(await mediaKey(secret, 'mic', 1)), key);
	assert.notEqual(toBase64(await mediaKey(secret, 'screen', 2)), key);
	assert.notEqual(toBase64(await mediaKey(randomBytes(SECRET_BYTES), 'screen', 1)), key);
});

test('a join box opens only for its member, in its room, with the right password', async () => {
	const owner = await newIdentity(), member = await newIdentity(), other = await newIdentity();
	const {kex} = await passwordKeys('correct horse', ROOM);
	const payload = {epoch: 3, current: 7, keys: [[7, 'abc']]};
	const box = await sealBox(owner, member.pub, ROOM, 1, 2, {kex}, payload);
	const open = (who, room, from, to, salt) =>
		openBox(who, who === owner ? member.pub : owner.pub, room, from, to, salt, new Map(), box);
	assert.deepEqual(await open(member, ROOM, 1, 2, kex), payload);
	assert.equal(await open(member, ROOM, 1, 2, (await passwordKeys('wrong', ROOM)).kex), null);
	assert.equal(await open(member, ROOM, 1, 2, OPEN_KEX), null);
	assert.equal(await open(member, 'HYWT33', 1, 2, kex), null, 'another room');
	assert.equal(await open(member, ROOM, 1, 3, kex), null, 'another member id');
	assert.equal(await open(member, ROOM, 2, 1, kex), null, 'the other direction');
	// Someone else's key pair derives another secret, whatever they know.
	assert.equal(await openBox(other, owner.pub, ROOM, 1, 2, kex, new Map(), box), null);
	// A changed byte fails the seal.
	const bytes = fromBase64Url(box);
	bytes[bytes.length - 1] ^= 1;
	assert.equal(await openBox(member, owner.pub, ROOM, 1, 2, kex, new Map(),
		toBase64Url(bytes)), null);
	assert.equal(await openBox(member, owner.pub, ROOM, 1, 2, kex, new Map(), '!!'), null);
});

test('a rekey box opens with a room secret already held, not with the password', async () => {
	const owner = await newIdentity(), member = await newIdentity();
	const secret = randomBytes(SECRET_BYTES);
	const box = await sealBox(owner, member.pub, ROOM, 1, 2, {id: 41, secret}, {epoch: 4});
	const held = new Map([[41, secret]]);
	assert.deepEqual(await openBox(member, owner.pub, ROOM, 1, 2, OPEN_KEX, held, box),
		{epoch: 4});
	assert.equal(await openBox(member, owner.pub, ROOM, 1, 2, OPEN_KEX, new Map(), box), null);
	assert.equal(await openBox(member, owner.pub, ROOM, 1, 2, OPEN_KEX,
		new Map([[41, randomBytes(SECRET_BYTES)]]), box), null);
});

test('a mark opens only as its sender\'s mark, in its room', async () => {
	const secret = randomBytes(SECRET_BYTES), secrets = new Map([[7, secret]]);
	const box = await sealMark(7, secret, ROOM, 3, {n: 1});
	assert.deepEqual(await openMark(secrets, ROOM, 3, box), {n: 1});
	assert.equal(await openMark(secrets, ROOM, 4, box), null, 'as another member');
	assert.equal(await openMark(secrets, 'HYWT33', 3, box), null, 'in another room');
	assert.equal(await openMark(new Map(), ROOM, 3, box), LATER, 'a secret not held yet');
	const chat = await sealChat(7, secret, ROOM, 3, {n: 1});
	assert.equal(await openMark(secrets, ROOM, 3, chat), null, 'a chat box is no mark');
	assert.equal(await openChat(secrets, ROOM, 3, box), null, 'a mark is no chat');
	assert.equal(await openMark(secrets, ROOM, 3, '!!'), null);
});
