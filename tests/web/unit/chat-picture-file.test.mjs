// A pasted picture's bytes (chat-picture-file.js): the size a file says, the sealed header, the
// walk through a received file, and what one may take.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	JPEG, PICTURE_BUDGET, WEBP, boxMost, fileMost, packPicture, sizeOf, sizes, sound, unpackPicture,
} from '../../../web/js/chat-picture-file.js';
import {
	CHAT_BURST, CHAT_PER_SECOND, MAX_CHAT_BOX_LENGTH,
} from '../../../web/js/net/protocol.js';
import {LATER, openChat, sealChatBytes, toBase64Url} from '../../../web/js/crypto/keys.js';

const bytes = (...parts) => Uint8Array.from(parts.flatMap((part) => (typeof part === 'string'
	? [...part].map((char) => char.charCodeAt(0)) : Array.isArray(part) ? part : [part])));
const be16 = (value) => [value >> 8, value & 255];
const le16 = (value) => [value & 255, value >> 8];
const le24 = (value) => [value & 255, (value >> 8) & 255, value >> 16];
const le32 = (value) => [...le16(value & 65535), ...le16(value >>> 16)];
const be32 = (value) => [...be16(value >>> 16), ...be16(value & 65535)];

const segment = (marker, data) => [0xff, marker, ...be16(data.length + 2), ...data];
const sof = (width, height) => segment(0xc0, [8, ...be16(height), ...be16(width), 1, 1, 17, 0]);
const scan = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];
const jpeg = (...parts) => bytes([0xff, 0xd8], segment(0xe0, [1, 2]), ...parts, [0xff, 0xd9]);
const good = (width = 40, height = 30) => jpeg(sof(width, height), scan);

const chunk = (name, data) => [...bytes(name), ...le32(data.length), ...data,
	...(data.length % 2 ? [0] : [])];
const riff = (...chunks) => {
	const body = chunks.flat();
	return bytes('RIFF', le32(body.length + 4), 'WEBP', body);
};
const vp8 = (width, height) => chunk('VP8 ', [0x50, 0, 0, 0x9d, 0x01, 0x2a, ...le16(width),
	...le16(height), 1, 2]);
const vp8l = (width, height) => chunk('VP8L',
	[0x2f, ...le32((width - 1) + (height - 1) * 16384), 0]);
const vp8x = (width, height, flags = 0) => chunk('VP8X',
	[flags, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)]);

test('each kind of file says its size before it is decoded', () => {
	const png = bytes([0x89], 'PNG\r\n', [26, 10], be32(13), 'IHDR', be32(640), be32(480), [8]);
	assert.deepEqual(sizeOf(png), {type: 'png', width: 640, height: 480});
	const huge = bytes([0x89], 'PNG\r\n', [26, 10], be32(13), 'IHDR', be32(20000), be32(20000), [8]);
	assert.deepEqual(sizeOf(huge), {type: 'png', width: 20000, height: 20000});
	assert.deepEqual(sizeOf(good(640, 480)), {type: 'jpeg', width: 640, height: 480});
	assert.deepEqual(sizeOf(riff(vp8(64, 32))), {type: 'webp', width: 64, height: 32});
	assert.deepEqual(sizeOf(riff(vp8l(64, 32))), {type: 'webp', width: 64, height: 32});
	assert.deepEqual(sizeOf(riff(vp8x(70, 35), vp8(64, 32))),
		{type: 'webp', width: 70, height: 35});
	// A frame larger than the screen counts, after any extensions.
	const gif = bytes('GIF89a', le16(10), le16(10), [0, 0, 0], [0x21, 0xf9, 4, 0, 0, 0, 0, 0],
		[0x2c, 0, 0, 0, 0], le16(5000), le16(20), [0]);
	assert.deepEqual(sizeOf(gif), {type: 'gif', width: 5000, height: 20});
	const bmp = bytes('BM', le32(0), le32(0), le32(54), le32(40), le32(12), le32(-9 >>> 0), [1, 0]);
	assert.deepEqual(sizeOf(bmp), {type: 'bmp', width: 12, height: 9});
	for (const other of [bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), bytes('RIFF'),
		bytes([0xff, 0xd8, 0, 1]), bytes('GIF89a'), new Uint8Array(0)]) {
		assert.equal(sizeOf(other), null);
	}
});

test('a sound JPEG and a sound WebP are taken, with the header\'s size', () => {
	assert.equal(sound(JPEG, good(), 40, 30), true);
	const progressive = jpeg(segment(0xc2, [8, 0, 30, 0, 40, 1, 1, 17, 0]), scan, scan);
	assert.equal(sound(JPEG, progressive, 40, 30), true);
	assert.equal(sound(WEBP, riff(vp8(40, 30)), 40, 30), true);
	assert.equal(sound(WEBP, riff(vp8l(40, 30)), 40, 30), true);
	assert.equal(sound(WEBP, riff(vp8x(40, 30), vp8(40, 30)), 40, 30), true);
});

test('anything else is never taken', () => {
	const bad = {
		'over 800': [JPEG, good(801, 30), 801, 30],
		'another size than the header': [JPEG, good(40, 30), 41, 30],
		'two frame headers': [JPEG, jpeg(sof(40, 30), sof(40, 30), scan), 40, 30],
		'no frame header': [JPEG, jpeg(scan), 40, 30],
		'DNL': [JPEG, jpeg(sof(40, 30), scan, segment(0xdc, [0, 9])), 40, 30],
		'DHP': [JPEG, jpeg(segment(0xde, [8, 0, 9, 0, 9]), sof(40, 30), scan), 40, 30],
		'cut short': [JPEG, good().slice(0, -2), 40, 30],
		'bytes after the end': [JPEG, bytes([...good()], 0), 40, 30],
		'a WebP cut short': [WEBP, riff(vp8(40, 30)).slice(0, -2), 40, 30],
		'a canvas and frame that differ': [WEBP, riff(vp8x(40, 30), vp8(400, 300)), 40, 30],
		'a frame of another size': [WEBP, riff(vp8(41, 30)), 40, 30],
		'an animation': [WEBP, riff(vp8x(40, 30, 2), chunk('ANIM', [0, 0, 0, 0, 0, 0]),
			chunk('ANMF', vp8(40, 30))), 40, 30],
		'two frames': [WEBP, riff(vp8(40, 30), vp8(40, 30)), 40, 30],
		'a length that is not the file\'s': [WEBP, bytes([...riff(vp8(40, 30))], 0, 0), 40, 30],
		'another type': [3, good(), 40, 30],
		'a PNG as JPEG': [JPEG, bytes([0x89], 'PNG'), 40, 30],
	};
	for (const [name, args] of Object.entries(bad)) assert.equal(sound(...args), false, name);
});

test('a picture\'s header goes with its bytes, and older pages cannot read it as JSON', async () => {
	const id = Uint8Array.from({length: 12}, (_, i) => i + 1);
	const packed = packPicture({id, type: WEBP, width: 300, height: 200, color: [9, 8, 7],
		file: riff(vp8(300, 200))});
	const got = unpackPicture(packed);
	assert.deepEqual([[...got.id], got.type, got.width, got.height, got.color],
		[[...id], WEBP, 300, 200, [9, 8, 7]]);
	assert.equal(sound(got.type, got.file, got.width, got.height), true);
	assert.equal(unpackPicture(packed.subarray(0, 21)), null);
	const secrets = new Map([[1, new Uint8Array(32).fill(5)]]);
	const box = await sealChatBytes(1, secrets.get(1), 'HYWT22', 2, packed);
	assert.deepEqual(await openChat(secrets, 'HYWT22', 2, box), packed);
	assert.equal(await openChat(new Map(), 'HYWT22', 2, box), LATER);
	assert.equal(await openChat(secrets, 'HYWT22', 3, box), null);
	assert.throws(() => JSON.parse(new TextDecoder().decode(packed)));
	assert.equal(toBase64Url(id).length, 16);
});

test('what one may take grows smaller with the people to receive it', () => {
	assert.equal(boxMost(1), 32768);
	assert.equal(boxMost(7), 32768);
	assert.equal(boxMost(16), 14952);
	assert.equal(boxMost(64), 3702);
	assert.ok(fileMost(2) > 24000 && fileMost(16) > 11000 && fileMost(64) < 3000);
	for (const present of [2, 16, 64]) {
		const plain = fileMost(present) + 21;
		const box = Math.ceil((plain + 32) * 4 / 3);
		assert.ok(box <= boxMost(present), `${present}`);
		assert.ok((box + 48) * present <= 240000, `${present}`);
	}
});

test('a copy is never larger than the picture, down to a longest side of 80', () => {
	const tried = sizes(4000, 3000);
	assert.deepEqual(tried[0], {width: 800, height: 600});
	assert.deepEqual(tried.at(-1), {width: 80, height: 60});
	assert.deepEqual(sizes(300, 100)[0], {width: 300, height: 100});
	assert.deepEqual(sizes(1, 1), [{width: 1, height: 1}]);
	assert.deepEqual(sizes(4, 800).at(-1), {width: 1, height: 80});
});

test('a picture\'s budget fits the chat allowance: four at once with room to spare, one a minute',
	() => {
		assert.equal(boxMost(1), MAX_CHAT_BOX_LENGTH);
		// Then a vote and a close still go, in a room of 16.
		assert.ok(CHAT_BURST - 4 * PICTURE_BUDGET > 2 * 16 * 1024);
		assert.ok(PICTURE_BUDGET / CHAT_PER_SECOND <= 60);
	});
