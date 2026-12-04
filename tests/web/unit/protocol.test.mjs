import assert from 'node:assert/strict';
import {test} from 'node:test';

import {cleanName, cleanRoomCode, validRoomCode} from '../../../web/js/net/protocol.js';

test('a room code is read from what people paste', () => {
	assert.equal(cleanRoomCode(' abc-de 2 '), 'ABCDE2');
	assert.equal(cleanRoomCode('https://example.test/#HYWT22'), 'HYWT22');
	assert.equal(cleanRoomCode('#hywt22'), 'HYWT22');
	assert.equal(cleanRoomCode(''), '');
});

test('room codes use only the unambiguous letters and digits', () => {
	assert.ok(validRoomCode('HYWT22'));
	assert.ok(!validRoomCode('ROOM22'), 'no letter O');
	assert.ok(!validRoomCode('HYW1'), 'too short, and no digit 1');
	assert.ok(!validRoomCode('ABCDEFGHJKMNP'), 'too long');
	assert.ok(!validRoomCode(null));
});

test('a name is trimmed, stripped of control characters and cut to length', () => {
	assert.equal(cleanName('  Ana\u0007 \n'), 'Ana');
	assert.equal(cleanName('x'.repeat(50)).length, 32);
	// Cut by character, never through the middle of one.
	assert.equal([...cleanName('😀'.repeat(40))].length, 32);
	assert.equal(cleanName('   '), '');
});
