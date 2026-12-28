// The picture a share holds for a screen where nothing moves (web/js/engine/last-picture.js): a
// copy, so it never keeps one of the two captured pictures Chromium lets a page have open.

import assert from 'node:assert/strict';
import {afterEach, beforeEach, test} from 'node:test';
import {LastPicture} from '../../../web/js/engine/last-picture.js';

const was = globalThis.VideoFrame;
// The captured frames not closed yet, by name.
let open;

// A captured frame `name` of `size` bytes, each of them `value`. `ready` ends its copy.
const captured = (name, {value = 1, size = 6, refuses = false} = {}) => {
	open.add(name);
	const frame = {
		format: 'I420', displayWidth: 4, displayHeight: 2, colorSpace: {matrix: 'bt709'},
		visibleRect: {width: 2, height: 2}, asked: null,
		allocationSize: () => size,
		copyTo(data) {
			if (refuses) return Promise.reject(new Error('NotSupportedError'));
			frame.asked = data;
			return new Promise((resolve) => {
				frame.ready = () => {
					new Uint8Array(data).fill(value);
					resolve([{offset: 0, stride: 2}]);
				};
			});
		},
		clone: () => captured(`${name} again`, {value, size}),
		close: () => open.delete(name),
	};
	return frame;
};
// Keeps a frame as the share's worker does: closed once the copy is made.
const keep = (last, frame) => last.keep(frame).then(() => frame.close());

beforeEach(() => {
	open = new Set();
	globalThis.VideoFrame = class {
		constructor(data, init) {
			Object.assign(this, init, {first: new Uint8Array(data)[0]});
		}

		close() {}
	};
});
afterEach(() => { globalThis.VideoFrame = was; });

test('the last picture is a copy, and no captured one stays open for it', async () => {
	const last = new LastPicture();
	assert.equal(last.any, false);
	assert.equal(last.open(), null);
	const frame = captured('one', {value: 7});
	const kept = keep(last, frame);
	assert.deepEqual([...open], ['one'], 'open while it is copied');
	frame.ready();
	await kept;
	assert.deepEqual([...open], []);
	const again = last.open();
	assert.equal(again.first, 7);
	assert.deepEqual([again.codedWidth, again.codedHeight, again.displayWidth, again.displayHeight],
		[2, 2, 4, 2]);
	assert.deepEqual(again.layout, [{offset: 0, stride: 2}]);
	assert.deepEqual(again.colorSpace, {matrix: 'bt709'});
});

test('the newest picture stays when copies finish out of order', async () => {
	const last = new LastPicture();
	const older = captured('older', {value: 1}), newer = captured('newer', {value: 2});
	const both = [keep(last, older), keep(last, newer)];
	assert.notEqual(older.asked, newer.asked, 'each copy has a buffer of its own');
	newer.ready();
	await both[1];
	assert.equal(last.open().first, 2);
	older.ready();
	await both[0];
	assert.equal(last.open().first, 2);
	assert.deepEqual([...open], []);
});

test('a buffer is used again, but never the one that holds the picture', async () => {
	const last = new LastPicture(), used = new Set();
	let holds = null;
	for (let n = 1; n <= 20; n++) {
		const frame = captured(`${n}`, {value: n});
		const kept = keep(last, frame);
		assert.notEqual(frame.asked, holds);
		frame.ready();
		await kept;
		holds = frame.asked;
		used.add(holds);
		assert.equal(last.open().first, n);
	}
	assert.equal(used.size, 2);
	// A new quality's pictures take another size.
	const larger = captured('larger', {value: 30, size: 24});
	const kept = keep(last, larger);
	assert.equal(larger.asked.byteLength, 24);
	larger.ready();
	await kept;
	assert.equal(last.open().first, 30);
});

test('a picture the browser gives no pixels of is kept itself, until the next or the end', async () => {
	const last = new LastPicture();
	await keep(last, captured('one', {refuses: true}));
	assert.deepEqual([...open], ['one again']);
	await keep(last, captured('two', {refuses: true}));
	assert.deepEqual([...open], ['two again']);
	last.close();
	assert.deepEqual([...open], []);
	assert.equal(last.open(), null);
});

test('a copy that ends after the share did is let go', async () => {
	const last = new LastPicture(), frame = captured('late');
	const kept = keep(last, frame);
	last.close();
	frame.ready();
	await kept;
	assert.equal(last.any, false);
	assert.deepEqual([...open], []);
});
