// Away, judged, and attended for each window that shows a screen (engine/watch.js's views):
// the page is one, and each pop-out another. Focus is one for all of them.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {links} from '../../../web/js/engine/state.js';
import {
	AWAY_MS, FOCUS_SETTLE_MS, WATCHED_GRACE_MS, attended, away, dropView, freshLadder, holdFocus,
	judged, moveView, newView, pageFocused, pageWatched, releaseFocus, resetForms, settleFocus,
	viewWatched, watchedFor,
} from '../../../web/js/engine/watch.js';

let ids = 700;
// A watch in the engine's table that fell behind while nobody was at it: form 0, to go back to 1.
const watch = (view = null) => {
	const link = {id: ids++, role: 'watch', form: 0, ...freshLadder(), returnForm: 1, slowAt: [1],
		behind: [], view, fullRefused: false, strongNo: false};
	links.set(link.id, link);
	return link;
};
afterEach(() => {
	resetForms();
	links.clear();
});

test('each window is away, judged, and clocked by its own visibility', () => {
	const view = newView(true, 0);
	pageWatched(false, 1000);
	assert.equal(away(1000 + AWAY_MS), true);
	assert.equal(away(1000 + AWAY_MS, view), false);
	assert.equal(judged(1000 + AWAY_MS), false);
	assert.equal(judged(1000 + AWAY_MS, view), true);
	viewWatched(view, false, 20000);
	assert.equal(away(20000 + AWAY_MS - 1, view), false);
	assert.equal(away(20000 + AWAY_MS, view), true);
	assert.equal(watchedFor(50000, view), 20000);
	assert.equal(watchedFor(50000), 1000);
	viewWatched(view, true, 60000);
	assert.equal(away(60000, view), false);
	assert.equal(judged(60000 + WATCHED_GRACE_MS - 1, view), false);
});

test('a window shown again is a return for its own screens only', () => {
	const view = newView(true, 0);
	pageWatched(false, 1000);
	viewWatched(view, false, 1000);
	const mine = watch(view), theirs = watch();
	viewWatched(view, true, 30000);
	assert.equal(mine.form, 1);
	assert.deepEqual(mine.slowAt, []);
	assert.equal(theirs.form, 0, 'the page is still hidden');
	pageWatched(true, 40000);
	assert.equal(theirs.form, 1);
});

test('focus moving between the windows is no return', () => {
	let has = true;
	newView(true, 0, () => has);
	const link = watch();
	pageFocused(false, 1000);
	assert.equal(attended(), true, 'held until a tick settles it');
	pageFocused(true, 1001);
	settleFocus(1000 + FOCUS_SETTLE_MS * 2);
	assert.equal(attended(), true);
	assert.equal(link.form, 0, 'no climb');
	assert.deepEqual(link.slowAt, [1], 'no reset of the slow counts');
	// The other window's focus event may not have come yet: its document says it has focus.
	pageFocused(false, 5000);
	settleFocus(5000 + FOCUS_SETTLE_MS);
	assert.equal(attended(), true);
	// No window of the page has it: the blur counts, and coming back is a return.
	has = false;
	pageFocused(false, 9000);
	settleFocus(9000 + FOCUS_SETTLE_MS - 1);
	assert.equal(attended(), true);
	settleFocus(9000 + FOCUS_SETTLE_MS);
	assert.equal(attended(), false);
	pageFocused(true, 12000);
	assert.equal(link.form, 1);
});

test('a blur is held while a window opens or closes, and counts at once with no pop-out', () => {
	holdFocus();
	pageFocused(false, 1000);
	settleFocus(60000);
	assert.equal(attended(), true);
	releaseFocus();
	settleFocus(60000);
	assert.equal(attended(), false);
	pageFocused(true, 61000);
	pageFocused(false, 62000);
	assert.equal(attended(), false);
});

test('a hidden pop-out is not attended, and one dropped takes no more part', () => {
	const view = newView(true, 0, () => true);
	viewWatched(view, false, 1000);
	assert.equal(attended(view), false);
	assert.equal(attended(), true);
	dropView(view);
	pageFocused(false, 2000);
	assert.equal(attended(), false, 'with none open it counts at once');
});

test('popping out or back carries the time a climb has held, and is no return', () => {
	pageWatched(false, 0);
	pageWatched(true, 1000);
	const view = newView(true, 50000);
	const link = watch();
	link.climbedAt = watchedFor(41000);
	moveView(link, view, 51000);
	assert.equal(watchedFor(51000, view) - link.climbedAt, 10000);
	assert.equal(link.view, view);
	assert.equal(link.form, 0);
	moveView(link, null, 52000);
	assert.equal(watchedFor(52000) - link.climbedAt, 11000, 'and the second since');
});
