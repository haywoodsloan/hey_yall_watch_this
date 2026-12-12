import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	AGREE_LOOKS, ContentSense, HOLD_MS, MOTION_SHARE, SCREEN_SHARE, flatBlocks,
} from '../../../web/js/engine/content.js';

// A picture of `width` by `height` RGBA words, each `paint(x, y)`.
const picture = (width, height, paint) => {
	const pixels = new Uint32Array(width * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) pixels[y * width + x] = paint(x, y);
	}
	return pixels;
};

test('flat blocks are the whole 16x16 blocks whose pixels are all equal', () => {
	assert.deepEqual(flatBlocks(picture(64, 32, () => 0xff202020), 64, 32), {flat: 8, total: 8});
	// One pixel off in a block spoils that block only.
	const dotted = picture(64, 32, (x, y) => (x === 20 && y === 5 ? 0xff000000 : 0xffffffff));
	assert.deepEqual(flatBlocks(dotted, 64, 32), {flat: 7, total: 8});
	// Grain spoils every block.
	const grain = picture(64, 32, (x, y) => 0xff000000 | ((x * 7919 + y * 104729) & 0xffffff));
	assert.deepEqual(flatBlocks(grain, 64, 32), {flat: 0, total: 8});
	// Two colours each filling whole blocks are both flat; the edge between them is not a block.
	const halves = picture(64, 32, (x) => (x < 32 ? 0xff0000ff : 0xffff0000));
	assert.deepEqual(flatBlocks(halves, 64, 32), {flat: 8, total: 8});
	// Pixels past the last whole block are not counted, and a picture under a block has none.
	assert.deepEqual(flatBlocks(picture(40, 20, () => 1), 40, 20), {flat: 2, total: 2});
	assert.deepEqual(flatBlocks(picture(10, 10, () => 1), 10, 10), {flat: 0, total: 0});
});

test('the first look decides at once', () => {
	const desk = new ContentSense();
	assert.equal(desk.screen, false);
	assert.equal(desk.hint(), 'motion');
	assert.equal(desk.look(SCREEN_SHARE, 0), true);
	assert.equal(desk.screen, true);
	assert.equal(desk.hint(), 'text');
	// A first look at video changes nothing, so it says so.
	const film = new ContentSense();
	assert.equal(film.look(0.45, 0), false);
	assert.equal(film.screen, false);
	assert.equal(film.hint(), 'motion');
});

test('it changes after AGREE_LOOKS looks in a row against it, never within HOLD_MS', () => {
	const sense = new ContentSense();
	sense.look(0.6, 0);
	let now = HOLD_MS;
	const look = (share) => sense.look(share, now += 1000);
	for (let at = 1; at < AGREE_LOOKS; at++) assert.equal(look(MOTION_SHARE), false);
	assert.equal(look(0.1), true);
	assert.equal(sense.hint(), 'motion');
	// Back toward screen at once is held off until HOLD_MS after the change, however many agree.
	const changed = now;
	while (now + 1000 - changed < HOLD_MS) assert.equal(look(0.7), false, `${now - changed} ms`);
	assert.equal(look(0.7), true);
	assert.equal(sense.screen, true);
});

test('a look between the marks, or one that agrees, breaks the run', () => {
	const sense = new ContentSense();
	sense.look(0.6, 0);
	let now = HOLD_MS;
	const look = (share) => sense.look(share, now += 1000);
	for (const share of [0.1, 0.1, 0.4, 0.1, 0.1, 0.55, 0.2, 0.2]) {
		assert.equal(look(share), false, String(share));
	}
	assert.equal(sense.screen, true);
	assert.equal(look(0.2), true);
	assert.equal(sense.screen, false);
});
