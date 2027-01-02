// The words of the stage while it shows no screen (ui/stage-empty.js), for each reason it shows
// none.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {stageEmpty} from '../../../web/js/ui/stage-empty.js';

test('with nobody sharing, the stage asks for a share or an invite', () => {
	assert.deepEqual(stageEmpty(false, 0), {title: 'Nobody is sharing a screen yet',
		hint: 'Share yours, or invite people with the link above.'});
	assert.deepEqual(stageEmpty(), stageEmpty(false, 0));
});

test('a sharer who does not see their own screen is not asked to share', () => {
	assert.deepEqual(stageEmpty(true, 0), {title: 'Nobody else is sharing a screen yet',
		hint: 'Yours is shared but not shown here. Turn on See my screen to see it, or invite '
			+ 'people with the link above.'});
});

test('screens hidden here are counted, and the chip that shows them again is named', () => {
	assert.deepEqual(stageEmpty(false, 1), {title: 'You\'ve hidden the only screen being shared',
		hint: 'Click Show at the top right to see it again.'});
	assert.deepEqual(stageEmpty(false, 3), {title: 'You\'ve hidden all 3 screens being shared',
		hint: 'Click Show all at the top right to see them again.'});
});

test('a sharer who hid every screen, their own too, is told how to bring back each', () => {
	assert.deepEqual(stageEmpty(true, 1), {title: 'You\'ve hidden every screen, including yours',
		hint: 'Click Show at the top right to see the other one again, and turn on See my screen '
			+ 'to see yours.'});
	assert.deepEqual(stageEmpty(true, 2), {title: 'You\'ve hidden every screen, including yours',
		hint: 'Click Show all at the top right to see the others again, and turn on See my '
			+ 'screen to see yours.'});
});

test('a TV that leaves every shared screen out says so, and how to show one again', () => {
	assert.deepEqual(stageEmpty(false, 0, 0, true, 1),
		{title: 'The only screen being shared is hidden on this TV',
			hint: 'Press OK, then People, to show one again.'});
	assert.equal(stageEmpty(false, 0, 0, true, 3).title,
		'All 3 screens being shared are hidden on this TV');
	// With none left out, a TV waits as before.
	assert.deepEqual(stageEmpty(false, 0, 0, true, 0), stageEmpty(false, 0, 0, true));
});

test('no words invite a share the person is already making', () => {
	for (const hidden of [0, 1, 2]) assert.doesNotMatch(stageEmpty(true, hidden).hint, /Share yours/);
});

test('with a screen in a window of its own, the stage says nothing', () => {
	for (const [sharing, hidden] of [[false, 0], [true, 0], [false, 1], [true, 2]]) {
		assert.deepEqual(stageEmpty(sharing, hidden, 1), {title: '', hint: ''});
	}
});
