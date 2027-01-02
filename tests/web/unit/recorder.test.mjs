// What the browser tests' recorder (tests/web/e2e/recorder.cjs) counts against a page, and what
// it excuses while a change is on (`changing`).

import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {test} from 'node:test';

const {lookOn} = createRequire(import.meta.url)('../e2e/recorder.cjs');

// One watch on one page: `look(state)` moves the clock on a quarter second and looks.
const page = (t) => {
	const journal = {firstLive: 0, shownAt: 0, longest: 0, routes: new Map()};
	const stats = {frames: 0, audio: 0, unopened: 0};
	const watcher = {journal, stats, link: 1};
	const room = {me: 1, members: new Map([[1, {name: 'Ben'}]]),
		streams: {watchers: new Map([['2:screen', watcher]])}};
	let now = 0, tick, last;
	globalThis.window = {__hywtTest: {room: () => room}, __hywtSeen: (load, name, seen) => {
		[last] = seen;
	}};
	t.mock.method(globalThis, 'setInterval', (run) => { tick = run; });
	t.mock.method(performance, 'now', () => now);
	lookOn();
	return {journal, stats, look(rules = []) {
		now += 250;
		globalThis.window.__hywtChanging = rules;
		tick();
		return {still: last.still, unopened: last.unopened[1]};
	}};
};

test('only the rules a change names are excused', (t) => {
	const watch = page(t);
	watch.stats.frames = 1;
	watch.look();
	watch.stats.unopened = 5;
	watch.journal.longest = 4000;
	// The quarter second before counts still, and nothing since.
	assert.deepEqual(watch.look(['freeze']), {still: 250, unopened: 5});
	watch.stats.unopened = 7;
	assert.equal(watch.look(['freeze', 'unopened']).unopened, 5);
	assert.deepEqual(watch.look(), {still: 250, unopened: 5});
});

test('what does not open on a link that never showed a picture is not excused later', (t) => {
	const watch = page(t);
	watch.look();
	// Its first pictures ever, and what came before them, all during a change.
	watch.stats.unopened = 3;
	watch.stats.frames = 1;
	watch.journal.shownAt = 500;
	assert.equal(watch.look(['unopened']).unopened, 3 - 3);
	watch.stats.unopened = 5;
	watch.journal.shownAt = 750;
	assert.equal(watch.look().unopened, 2);
});
