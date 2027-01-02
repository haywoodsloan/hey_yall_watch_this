// The stage's chips beside its tiles (ui/chips.js): a tile's bar moves up clear of them and its
// name and badges move down, and where focus goes when a chip or a tile's control goes.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {CHIP_GAP, dropUnder, liftOver, pickFocus} from '../../../web/js/ui/chips.js';

const box = (left, top, width, height) =>
	({left, top, right: left + width, bottom: top + height});
const BAR = box(0, 450, 800, 50);

test('a bar no chip meets stays', () => {
	assert.equal(liftOver(BAR, []), 0);
	assert.equal(liftOver(BAR, [box(900, 460, 100, 30), box(10, 400, 100, 30)]), 0);
});

test('a bar moves above the chips it meets, and above any it then meets', () => {
	const low = box(16, 460, 100, 30);
	assert.equal(liftOver(BAR, [low]), BAR.bottom - low.top + CHIP_GAP);
	// Chips wrapped onto two rows: clearing the lower one runs into the upper.
	const high = box(16, 422, 100, 30);
	assert.equal(liftOver(BAR, [low, high]), BAR.bottom - high.top + CHIP_GAP);
});

test('the name and badges move below the chips they meet', () => {
	const name = box(8, 8, 120, 24), badges = box(700, 8, 92, 24);
	assert.equal(dropUnder([name, badges], []), 0);
	const chip = box(650, 16, 140, 30);
	assert.equal(dropUnder([name, badges], [chip]), chip.bottom - badges.top + CHIP_GAP);
	assert.equal(dropUnder([name], [chip]), 0);
	assert.equal(dropUnder([null, undefined], [chip]), 0);
});

test('focus goes to Pop out or the picture, then the next chip, then Full screen', () => {
	const all = {button: 'pop', picture: 'picture', nextChip: 'chip', full: 'full'};
	assert.equal(pickFocus(all), 'pop');
	assert.equal(pickFocus({...all, barsHidden: true}), 'picture');
	assert.equal(pickFocus({...all, button: null}), 'picture');
	assert.equal(pickFocus({...all, button: null, picture: null}), 'chip');
	assert.equal(pickFocus({full: 'full'}), 'full');
	assert.equal(pickFocus({}), null);
});
