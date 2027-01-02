// A screen's zoom (ui/zoom.js): the point under the pointer stays put, the level keeps to 100%
// to 800%, no empty edge is dragged into view, and the point kept means the same in a fitted
// frame and a letterboxed one.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	MAX_LEVEL, fresh, pan, placed, wheelFactor, zoomBy,
} from '../../../web/js/ui/zoom.js';

const FRAME = {width: 800, height: 450}, ASPECT = 16 / 9;
// The picture point, as a share of the picture, drawn at `at` in the frame.
const under = (state, frame, at, aspect = ASPECT) => {
	const box = placed(state, frame, aspect);
	return {x: (at.x - box.left) / box.width, y: (at.y - box.top) / box.height};
};
const near = (a, b, by, words) => assert.ok(Math.abs(a - b) <= by, `${words}: ${a} and ${b}`);

test('at 100% the whole picture is fitted and centered', () => {
	assert.deepEqual(fresh(), {level: 1, u: .5, v: .5});
	const box = placed(fresh(), {width: 800, height: 800}, ASPECT);
	assert.deepEqual([box.left, box.top, box.width, box.height], [0, 175, 800, 450]);
});

test('the picture point under the pointer stays there', () => {
	let state = fresh();
	const at = {x: 600, y: 120};
	const before = under(state, FRAME, at);
	for (let notch = 0; notch < 6; notch++) state = zoomBy(state, 1.2, at, FRAME, ASPECT);
	const after = under(state, FRAME, at);
	near(before.x * 800 * state.level, after.x * 800 * state.level, 2, 'across');
	near(before.y * 450 * state.level, after.y * 450 * state.level, 2, 'down');
});

test('the level keeps to 100% to 800%, and no empty edge shows', () => {
	let state = zoomBy(fresh(), 100, {x: 0, y: 0}, FRAME, ASPECT);
	assert.equal(state.level, MAX_LEVEL);
	assert.equal(MAX_LEVEL, 8);
	for (const [dx, dy] of [[1e6, 1e6], [-1e6, -1e6]]) {
		const box = placed(pan(state, dx, dy, FRAME, ASPECT), FRAME, ASPECT);
		assert.ok(box.left <= 0 && box.left + box.width >= FRAME.width, 'covers across');
		assert.ok(box.top <= 0 && box.top + box.height >= FRAME.height, 'covers down');
	}
	state = zoomBy(state, .001, null, FRAME, ASPECT);
	assert.deepEqual(state, fresh());
});

test('a side smaller than its frame stays centered', () => {
	const frame = {width: 800, height: 800};
	const state = pan(zoomBy(fresh(), 1.5, null, frame, ASPECT), 500, 500, frame, ASPECT);
	const box = placed(state, frame, ASPECT);
	near(box.top + box.height / 2, 400, .001, 'centered down');
	assert.equal(box.left, 0, 'dragged to its edge across');
});

test('sixty steps of 1% end near 180%, never snapping back', () => {
	let state = fresh();
	for (let step = 0; step < 60; step++) state = zoomBy(state, 1.01, null, FRAME, ASPECT);
	near(state.level, 1.01 ** 60, 1e-9, 'level');
});

test('zooming out to within 3% of 100% lands on 100%', () => {
	const state = zoomBy(fresh(), 2, {x: 10, y: 10}, FRAME, ASPECT);
	assert.equal(zoomBy(state, 1.04 / 2, null, FRAME, ASPECT).level, 1.04);
	assert.deepEqual(zoomBy(state, 1.029 / 2, null, FRAME, ASPECT), fresh());
});

test('the point kept survives a letterboxed frame and a shape change', () => {
	const state = pan(zoomBy(fresh(), 4, null, FRAME, ASPECT), -300, -150, FRAME, ASPECT);
	const first = placed(state, FRAME, ASPECT);
	// Drawing in other frames changes nothing kept.
	placed(state, {width: 2000, height: 500}, ASPECT);
	placed(state, {width: 100, height: 900}, 1);
	assert.deepEqual(placed(state, FRAME, ASPECT), first);
	// A narrower picture keeps the level, and stays in bounds.
	const box = placed(state, FRAME, 1);
	assert.equal(box.width, 450 * 4);
	assert.ok(box.left <= 0 && box.left + box.width >= FRAME.width);
	// Panning a side that is centered leaves its point as it was.
	const wide = {width: 4000, height: 450};
	assert.equal(pan(state, 50, 50, wide, ASPECT).u, state.u);
});

test('a wheel notch is 1.2 times, lines count 33 pixels, and a pinch is smooth', () => {
	near(wheelFactor({deltaY: -100, deltaMode: 0, ctrlKey: false}), 1.2, 1e-9, 'a notch');
	near(wheelFactor({deltaY: 100, deltaMode: 0, ctrlKey: false}), 1 / 1.2, 1e-9, 'out');
	near(wheelFactor({deltaY: -3, deltaMode: 1, ctrlKey: false}), 1.2 ** .99, 1e-9, 'lines');
	near(wheelFactor({deltaY: -5, deltaMode: 0, ctrlKey: true}), Math.exp(.05), 1e-9, 'a pinch');
	near(wheelFactor({deltaY: -100, deltaMode: 0, ctrlKey: true}), 1.2, 1e-9, 'Ctrl and a wheel');
});
