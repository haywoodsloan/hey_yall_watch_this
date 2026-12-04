import assert from 'node:assert/strict';
import {test} from 'node:test';

import {bestGrid, contain} from '../../../web/js/ui/grid.js';

const WIDE = 16 / 9;

test('one screen takes the whole stage', () => {
	const grid = bestGrid([WIDE], 1600, 900, 8);
	assert.deepEqual([grid.columns, grid.rows], [1, 1]);
	assert.deepEqual([grid.width, grid.height], [1600, 900]);
});

test('two wide screens sit side by side on a wide stage and stack on a tall one', () => {
	assert.equal(bestGrid([WIDE, WIDE], 2400, 700, 8).columns, 2);
	assert.equal(bestGrid([WIDE, WIDE], 800, 1200, 8).columns, 1);
});

test('three and four screens on a usual window make two columns', () => {
	assert.deepEqual(bestGrid([WIDE, WIDE, WIDE], 1280, 720, 8).columns, 2);
	const grid = bestGrid([WIDE, WIDE, WIDE, WIDE], 1280, 720, 8);
	assert.deepEqual([grid.columns, grid.rows], [2, 2]);
	// Cells leave room for the gaps between them.
	assert.equal(grid.width, (1280 - 8) / 2);
	assert.equal(grid.height, (720 - 8) / 2);
});

test('the grid chosen draws the screens at least as large as any other', () => {
	for (const count of [1, 2, 3, 5, 6, 7, 9, 12]) {
		for (const [width, height] of [[1920, 1000], [1000, 1400], [3000, 600], [640, 480]]) {
			const aspects = Array(count).fill(WIDE);
			const best = bestGrid(aspects, width, height, 8);
			const area = (columns) => {
				const rows = Math.ceil(count / columns);
				const drawn = contain(WIDE, (width - 8 * (columns - 1)) / columns,
					(height - 8 * (rows - 1)) / rows);
				return drawn.width * drawn.height;
			};
			for (let columns = 1; columns <= count; columns++) {
				assert.ok(area(best.columns) >= area(columns) - 1e-6,
					`${count} screens in ${width}x${height}: ${best.columns} beats ${columns}`);
			}
			assert.ok(best.columns * best.rows >= count);
		}
	}
});

test('a tall window share is weighed with the wide ones', () => {
	// Two phone-shaped shares fit best side by side even on a squarish stage.
	assert.equal(bestGrid([9 / 16, 9 / 16], 1000, 900, 8).columns, 2);
	const drawn = contain(9 / 16, 400, 400);
	assert.deepEqual([drawn.width, drawn.height], [225, 400]);
});

test('nothing to show, or no room to show it, gives an empty grid', () => {
	assert.equal(bestGrid([], 800, 600).width, 0);
	assert.equal(bestGrid([WIDE], 0, 0).width, 0);
	assert.equal(contain(0, 160, 90).width, 160);
});
