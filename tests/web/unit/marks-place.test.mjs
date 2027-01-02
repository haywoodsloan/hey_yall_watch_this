// Places on a tile: shares of the picture to pixels and back, the crosshair, and the labels.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {UNIT} from '../../../web/js/marks.js';
import {
	labelPlace, middle, shownMarks, stepCross, toFrame, toShare,
} from '../../../web/js/ui/marks-place.js';

const frame = {width: 400, height: 300};
// A picture letterboxed in the frame: black above and below.
const box = {left: 0, top: 37.5, width: 400, height: 225};
const near = (a, b) => assert.ok(Math.abs(a - b) < .5, `${a} and ${b}`);

test('a place is the same picture point at any size, and holds to the picture\'s edges', () => {
	const at = toShare(100, 150, box);
	assert.equal(at.inside, true);
	const back = toFrame(at.u, at.v, box);
	near(back.x, 100);
	near(back.y, 150);
	const zoomed = toFrame(at.u, at.v, {left: -800, top: -450, width: 1600, height: 900});
	near(zoomed.x, -400);
	near(zoomed.y, 0);
	assert.deepEqual(toShare(-50, 10, box), {u: 0, v: 0, inside: false});
	assert.deepEqual(toShare(500, 500, box), {u: UNIT, v: UNIT, inside: false});
});

test('Focus hides other people\'s points or lines, and never this person\'s own', () => {
	const marks = {points: [{from: 1}, {from: 2}], lines: [{from: 1}, {from: 2}], other: 7};
	const shown = (ripples, drawings) => shownMarks(marks, 1, {ripples, drawings});
	assert.deepEqual(shown(false, false), marks);
	assert.deepEqual(shown(true, false),
		{points: [{from: 1}], lines: [{from: 1}, {from: 2}], other: 7});
	assert.deepEqual(shown(false, true),
		{points: [{from: 1}, {from: 2}], lines: [{from: 1}], other: 7});
	assert.deepEqual(shown(true, true), {points: [{from: 1}], lines: [{from: 1}], other: 7});
	assert.equal(marks.points.length, 2, 'what is held is not touched');
	assert.equal(shownMarks(null, 1, {ripples: true}), null);
});

test('the crosshair starts mid-view and steps by parts of what is in view', () => {
	const zoomed = {left: -400, top: -225, width: 1200, height: 675};
	const at = middle(zoomed, frame);
	const spot = toFrame(at.u, at.v, zoomed);
	near(spot.x, 200);
	near(spot.y, 150);
	const small = stepCross(at, 1, 0, false, zoomed, frame);
	near(toFrame(small.u, small.v, zoomed).x, 208);
	assert.deepEqual(small.move, {x: 0, y: 0});
	const big = stepCross(at, 0, 1, true, zoomed, frame);
	near(toFrame(big.u, big.v, zoomed).y, 180);
});

test('a crosshair that steps past the view moves the picture with it', () => {
	const zoomed = {left: -400, top: -225, width: 1200, height: 675};
	const edge = toShare(398, 150, zoomed);
	const next = stepCross(edge, 1, 0, false, zoomed, frame);
	near(next.move.x, -6);
	const fitted = stepCross(toShare(398, 150, box), 1, 0, false, box, frame);
	assert.deepEqual(fitted.move, {x: 0, y: 0}, 'the picture\'s own edge stops it');
});

test('a label sits beside its mark, inside the view, and moves down rather than cover one', () => {
	const view = {left: 0, top: 0, width: 400, height: 300}, size = {width: 60, height: 20};
	assert.deepEqual(labelPlace({x: 100, y: 100}, size, view, []), {x: 108, y: 90});
	assert.deepEqual(labelPlace({x: 390, y: 100}, size, view, []), {x: 322, y: 90});
	assert.deepEqual(labelPlace({x: 100, y: 2}, size, view, []), {x: 108, y: 0});
	assert.equal(labelPlace({x: 401, y: 100}, size, view, []), null);
	const first = {x: 108, y: 90, ...size};
	assert.deepEqual(labelPlace({x: 100, y: 100}, size, view, [first]), {x: 108, y: 111});
});
