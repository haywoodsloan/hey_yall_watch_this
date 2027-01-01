// The marks each screen holds: clears, limits, expiry, authorship, and colors.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {COLORS, MarksBoard} from '../../../web/js/marks-board.js';

const point = (m, more = {}) => ({c: 0, m, clears: 0, u: 100, v: 200, ...more});
const line = (m, more = {}) => ({c: 0, m, clears: 0, keep: false, at: 0, p: [[0, 0], [1, 1]],
	end: 'done', ...more});
// A board on which member 1 has said marks are on for its screen.
const board = () => {
	const made = new MarksBoard();
	made.word(1, true, 0);
	return made;
};
const shown = (marks, now = 0, sharer = 1) => {
	const view = marks.view(sharer, now);
	return view && {points: view.points.map((each) => `${each.from}:${each.m}`),
		lines: view.lines.map((each) => `${each.from}:${each.m}`)};
};

test('nothing draws until the sharer says marks are on', () => {
	const marks = new MarksBoard();
	marks.point(1, 2, point(1), 0);
	marks.line(1, 2, line(2), 0);
	assert.equal(shown(marks), null);
	marks.word(1, true, 0);
	assert.deepEqual(shown(marks), {points: ['2:1'], lines: ['2:2']});
});

test('a point stays 3 s, and each person has one', () => {
	const marks = board();
	marks.point(1, 2, point(1), 0);
	marks.point(1, 2, point(2), 1000);
	assert.deepEqual(shown(marks, 1000).points, ['2:2']);
	assert.deepEqual(shown(marks, 3999).points, ['2:2']);
	assert.deepEqual(shown(marks, 4000).points, []);
	// Sent again, it does not come back.
	marks.point(1, 2, point(2), 4100);
	assert.deepEqual(shown(marks, 4100).points, []);
});

test('a line stays 5 s after it ends, fades, and never comes back', () => {
	const marks = board();
	marks.line(1, 2, line(1), 0);
	assert.equal(marks.view(1, 4999).lines[0].left, 1);
	assert.equal(marks.view(1, 5250).lines[0].left, .5);
	assert.deepEqual(shown(marks, 5500).lines, []);
	marks.line(1, 2, line(1), 5600);
	assert.deepEqual(shown(marks, 5600).lines, []);
});

test('a kept line stays, and an unfinished one until 30 s without a point', () => {
	const marks = board();
	marks.line(1, 2, line(1, {keep: true}), 0);
	marks.line(1, 2, line(2, {end: 'open'}), 0);
	assert.deepEqual(shown(marks, 29000).lines, ['2:1', '2:2']);
	assert.deepEqual(shown(marks, 36000).lines, ['2:1']);
});

test('points already held are skipped, and points that leave a gap ignored', () => {
	const marks = board();
	const at = (first, p, end = 'open') => line(1, {at: first, p, end});
	marks.line(1, 2, at(0, [[1, 1], [2, 2]]), 0);
	marks.line(1, 2, at(3, [[9, 9]]), 0);
	marks.line(1, 2, at(1, [[2, 2], [3, 3]]), 0);
	assert.deepEqual(marks.view(1, 0).lines[0].points, [[1, 1], [2, 2], [3, 3]]);
	// Sent whole again, nothing changes; and a line that did not start here is not begun.
	assert.equal(marks.line(1, 2, at(0, [[1, 1], [2, 2], [3, 3]]), 0), false);
	assert.equal(marks.line(1, 3, line(5, {at: 2}), 0), false);
});

test('a long drag in pieces ends and fades as one', () => {
	const marks = board();
	marks.line(1, 2, line(1, {end: 'more'}), 0);
	marks.line(1, 2, line(2, {end: 'more'}), 20000);
	marks.line(1, 2, line(3, {end: 'open'}), 25000);
	assert.equal(shown(marks, 34000).lines.length, 3);
	marks.line(1, 2, line(3, {end: 'done'}), 36000);
	assert.equal(shown(marks, 40999).lines.length, 3);
	assert.equal(shown(marks, 41500).lines.length, 0);
});

test('clearing takes only that person\'s marks on that screen, up to the number', () => {
	const marks = board();
	marks.word(2, true, 0);
	for (const [sharer, from] of [[1, 2], [1, 3], [2, 2]]) {
		marks.line(sharer, from, line(1, {keep: true}), 0);
	}
	marks.line(1, 2, line(2, {keep: true}), 0);
	marks.clear(1, 2, 1);
	assert.deepEqual(shown(marks).lines, ['2:2', '3:1']);
	assert.deepEqual(shown(marks, 0, 2).lines, ['2:1']);
	marks.line(1, 2, line(1, {keep: true}), 0);
	assert.deepEqual(shown(marks).lines, ['2:2', '3:1'], 'a resend brings nothing back');
});

test('the sharer\'s count of clears drops older marks and holds newer ones back', () => {
	const marks = board();
	marks.line(1, 2, line(1, {keep: true}), 0);
	marks.line(1, 2, line(2, {clears: 1, keep: true}), 0);
	assert.deepEqual(shown(marks).lines, ['2:1']);
	marks.word(1, true, 1);
	assert.deepEqual(shown(marks).lines, ['2:2']);
	// One that crossed with the clear is on no page afterward.
	marks.line(1, 2, line(3, {keep: true}), 0);
	assert.deepEqual(shown(marks).lines, ['2:2']);
	marks.word(1, false, 2);
	assert.equal(shown(marks), null);
	marks.word(1, true, 2);
	assert.deepEqual(shown(marks).lines, []);
});

test('a stopped screen and a member who left keep nothing', () => {
	const marks = board();
	marks.word(2, true, 0);
	marks.line(1, 2, line(1), 0);
	marks.line(2, 1, line(1), 0);
	marks.line(1, 3, line(1), 0);
	marks.off(2);
	assert.equal(shown(marks, 0, 2), null);
	marks.left(2);
	assert.deepEqual(shown(marks).lines, ['3:1']);
	marks.off(1);
	marks.word(1, true, 1);
	assert.deepEqual(shown(marks).lines, []);
});

test('a person keeps 100 lines and 2,000 points on a screen, the oldest going first', () => {
	const marks = board();
	for (let m = 1; m <= 101; m++) marks.line(1, 2, line(m, {keep: true}), 0);
	const lines = shown(marks).lines;
	assert.equal(lines.length, 100);
	assert.equal(lines[0], '2:2');
	const many = Array.from({length: 200}, (_, i) => [i, i]);
	for (let m = 1; m <= 11; m++) marks.line(1, 3, line(m, {keep: true, p: many}), 0);
	assert.equal(shown(marks).lines.filter((each) => each.startsWith('3:')).length, 10);
	marks.line(1, 4, line(1, {p: [...many, [1, 1]]}), 0);
	assert.equal(marks.view(1, 0).lines.find((each) => each.from === 4).points.length, 200);
});

test('what someone has ends the unfinished lines it no longer draws', () => {
	const marks = board();
	marks.line(1, 2, line(1, {end: 'open', keep: true}), 0);
	marks.line(1, 2, line(2, {end: 'more'}), 0);
	marks.line(1, 2, line(3, {end: 'open'}), 0);
	marks.line(1, 2, line(4, {keep: true}), 0);
	marks.point(1, 2, point(5), 0);
	marks.state(2, 4, [[1, 0, 3]], 1000);
	// The line drawn now and its earlier piece stay open; line 1 has ended.
	assert.equal(marks.lasting(1, 2).some((each) => each.m === 1 && each.end !== 'done'), false);
	assert.deepEqual(marks.lasting(1, 2).map((each) => each.m), [1, 2, 3, 4]);
	assert.deepEqual(shown(marks, 1000).points, ['2:5'], 'a point keeps its time');
	marks.state(2, 4, [[1, 1, 0]], 2000);
	assert.deepEqual(shown(marks, 7600).lines, ['2:4'], 'line 1 cleared, the drag ended');
});

test('a person\'s color is their id\'s, the next free one, and theirs until they leave', () => {
	const marks = board();
	assert.equal(marks.pick(2), 2);
	marks.line(1, 3, line(1, {c: 4}), 0);
	assert.equal(marks.pick(4), 5);
	assert.equal(marks.pick(4), 5);
	// Member 2 turns out to hold the same: the higher id moves on.
	marks.line(1, 3, line(2, {c: 5}), 0);
	assert.notEqual(marks.pick(4), 5);
	assert.equal(marks.pick(2), 2);
	// More people than colors reuse them.
	const full = new MarksBoard();
	for (let id = 0; id < 16; id++) full.point(1, 100 + id, point(1, {c: id}), 0);
	assert.ok(full.pick(200) >= 0 && full.pick(200) < 16);
});

test('the note counts those whose last mark is recent, and whether any drew', () => {
	const marks = board();
	marks.point(1, 2, point(1), 0);
	marks.line(1, 3, line(1, {keep: true}), 1000);
	assert.deepEqual(marks.writers(1, 5000, 10000),
		[{id: 2, line: false, point: true}, {id: 3, line: true, point: false}]);
	assert.deepEqual(marks.writers(1, 10500, 10000), [{id: 3, line: true, point: false}]);
	assert.deepEqual(marks.writers(1, 11000, 10000), []);
	// Each kind counts by itself: a line long ago is not said to be drawn for a point now.
	marks.point(1, 3, point(2), 12000);
	assert.deepEqual(marks.writers(1, 12000, 10000), [{id: 3, line: false, point: true}]);
});

test('each of the 16 colors is distinct and has a contrast of at least 8:1 with the edge', () => {
	const channel = (hex, at) => {
		const c = parseInt(hex.slice(at, at + 2), 16) / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	const light = (hex) => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3)
		+ 0.0722 * channel(hex, 5);
	assert.equal(new Set(COLORS).size, 16);
	for (const color of COLORS) {
		const ratio = (light(color) + .05) / (light('#0e1014') + .05);
		assert.ok(ratio >= 8, `${color}: ${ratio}`);
	}
});

test('a line that comes late, behind a clear or a newer one, changes nothing already said', () => {
	const marks = board();
	marks.line(1, 2, line(2, {c: 3, keep: true}), 0);
	marks.line(1, 2, line(1, {c: 5, keep: true}), 0);
	assert.equal(marks.colors.get(2), 3, 'the newer line\'s color');
	marks.clear(1, 2, 4);
	assert.equal(marks.line(1, 2, line(3, {keep: true}), 0), false);
	assert.deepEqual(shown(marks).lines, []);
});
