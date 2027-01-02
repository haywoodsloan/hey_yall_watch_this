import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {
	MAX_NAME_LENGTH, NAME_DROPPED, NAME_SPACES, NAME_UNSEEN, cleanName, cleanRoomCode, linkAsks,
	validRoomCode,
} from '../../../web/js/net/protocol.js';

// Names the page and the server are both held to (the server by test_protocol_drift.py).
const NAMES = JSON.parse(readFileSync(new URL('../../names.json', import.meta.url), 'utf8'));
const SPACE = 0x20, LAST = 0x10ffff;
// The code points of a list like NAME_DROPPED.
const listed = (list) => new Set(list.split(' ').flatMap((span) => {
	const [first, last = first] = span.split('-').map((hex) => parseInt(hex, 16));
	return Array.from({length: last - first + 1}, (_, index) => first + index);
}));
const DROPPED = listed(NAME_DROPPED), SPACES = listed(NAME_SPACES), UNSEEN = listed(NAME_UNSEEN);
// The server's rule (`valid_name`), spelled again from the lists the page mirrors.
const taken = (name) => {
	const points = [...name].map((char) => char.codePointAt(0));
	return points.length >= 1 && points.length <= MAX_NAME_LENGTH
		&& points[0] !== SPACE && points.at(-1) !== SPACE
		&& !points.some((point) => DROPPED.has(point) || SPACES.has(point))
		&& points.some((point) => point !== SPACE && !UNSEEN.has(point));
};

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
	assert.equal(cleanName(null), '');
	assert.equal(cleanName(7), '7');
});

test('a name is cleaned to what the server takes, and one it would refuse never comes out', () => {
	assert.ok(NAMES.names.length > 20);
	for (const {typed, clean, why} of NAMES.names) {
		assert.equal(cleanName(typed), clean, why);
		assert.equal(cleanName(clean), clean, `${why}, cleaned twice`);
		assert.equal(taken(clean), clean !== '', why);
		assert.equal(taken(typed), typed === clean && clean !== '', why);
	}
	for (const name of NAMES.refused) assert.ok(!taken(name), JSON.stringify(name));
});

test('every character is kept, dropped or turned into a space as the lists say', () => {
	for (let point = 0; point <= LAST; point++) {
		const char = String.fromCodePoint(point);
		const expected = DROPPED.has(point) ? 'aa' : SPACES.has(point) ? 'a a' : `a${char}a`;
		if (cleanName(`a${char}a`) !== expected) assert.fail(`U+${point.toString(16)}`);
		// By itself it is a name only when there is something to see.
		const alone = DROPPED.has(point) || SPACES.has(point) || UNSEEN.has(point) || point === SPACE;
		if (cleanName(char) !== (alone ? '' : char)) assert.fail(`U+${point.toString(16)} alone`);
	}
});

test('whatever is typed, what comes out is nothing or a name the server takes', () => {
	// The same strings every run: a small generator, seeded.
	let seed = 20261212;
	const random = (below) => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed % below;
	};
	// Mostly the characters at the edges of the lists, where a mistake would be.
	const edges = [NAME_DROPPED, NAME_SPACES, NAME_UNSEEN].flatMap((list) => list.split(' '))
		.flatMap((span) => span.split('-').map((hex) => parseInt(hex, 16)))
		.flatMap((point) => [point - 1, point, point + 1])
		.filter((point) => point >= 0 && point <= LAST);
	const pool = [...edges, SPACE, SPACE, SPACE, 0x41, 0x61, 0xe9, 0x1f600, 0x1f469, 0x1f4bb];
	for (let round = 0; round < 20000; round++) {
		const typed = Array.from({length: random(45)}, () =>
			String.fromCodePoint(pool[random(pool.length)])).join('');
		const clean = cleanName(typed);
		if (clean !== '' && !taken(clean)) assert.fail(JSON.stringify(typed));
		if (cleanName(clean) !== clean) assert.fail(`twice: ${JSON.stringify(typed)}`);
	}
});

test('a link that says its room has a password gives the code all the same', () => {
	for (const link of ['#-HYWT22', 'https://example.test/#-HYWT22', ' https://x.test/#-hywt22 ']) {
		assert.equal(cleanRoomCode(link).trim(), 'HYWT22', link);
		assert.ok(linkAsks(link), link);
	}
	for (const text of ['#HYWT22', 'HYWT22', '-HYWT22', 'abc-de 2', '', undefined]) {
		assert.ok(!linkAsks(text), String(text));
	}
});
