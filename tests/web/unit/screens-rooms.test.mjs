// One plan for every screen the room shares (screens.js) over many random rooms of
// screens-sim.mjs, each played twice: with the sharers' pages telling each other their plans, and
// with every page from before that (`old`), each planning its own screen alone. A room is drawn
// from its number, so a failure plays again.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {GPU} from './room-sim.mjs';
import {clashes, cost, joins, leaves, run, share, world} from './screens-sim.mjs';

const {links} = await import('../../../web/js/engine/state.js');
const {forget} = await import('../../../web/js/engine/capacity.js');

afterEach(() => {
	links.clear();
	forget();
});

// A room drawn from `seed`: who is in it, their uploads (Mbit/s), when each of its `count` screens
// starts, and who comes and goes. `more` is said of everyone, and `one` of the first sharer.
const draw = (seed) => {
	let state = seed;
	const next = () => {
		state = state + 0x6d2b79f5 | 0;
		let mixed = Math.imul(state ^ state >>> 15, 1 | state);
		mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
		return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
	};
	return {next, pick: (list) => list[Math.floor(next() * list.length)]};
};
const random = (seed, count, more = {}, options = {}, one = {}) => {
	const {next, pick} = draw(seed);
	const list = Array.from({length: 5 + Math.floor(next() * 6)}, (_, at) => ({name: `P${at}`,
		up: pick(at < count ? [20, 25, 30, 50] : [3, 5, 8, 10, 12, 15, 20, 20, 30, 50]), big: true,
		plain: next() < 0.06, gpu: next() < 0.4 ? GPU : null, ...more, ...(at ? {} : one)}));
	const w = world(list, options);
	for (let at = 0; at < count; at++) {
		share(w, `P${at}`, [...w.people.keys()].map((name) => [next(), name])
			.sort(([one], [other]) => one - other).map(([, name]) => name));
		run(w, pick([0, 0, 5, 30]));
	}
	run(w, 50);
	joins(w, {name: 'J', up: pick([5, 10, 20, 50]), big: true});
	run(w, 40);
	const before = cost(w);
	leaves(w, `P${list.length - 1}`);
	const left = cost(w);
	run(w, 30);
	const after = cost(w);
	return {moves: after.moves + before.moves - left.moves, late: after.late + before.late - left.late,
		clashes: clashes(w)};
};
const ROOMS = 100;
const total = (...args) => {
	const sum = {moves: 0, late: 0, clashes: 0};
	for (let seed = 1; seed <= ROOMS; seed++) {
		for (const [name, value] of Object.entries(random(seed, ...args))) sum[name] += value;
	}
	return sum;
};
// The rooms of `count` screens planned each alone, played once for every test that compares.
const played = new Map();
const apart = (count) => {
	if (!played.has(count)) played.set(count, total(count, {old: true}));
	return played.get(count);
};

test('over many rooms, one plan switches people less and is late no more', () => {
	for (const [count, fewer] of [[2, 0.95], [3, 0.9]]) {
		const alone = apart(count), together = total(count);
		const words = `${count} screens: ${JSON.stringify({alone, together})}`;
		assert.ok(together.moves <= alone.moves * fewer, words);
		assert.ok(together.late <= alone.late * 1.05, words);
		assert.ok(together.clashes <= alone.clashes * 0.35, words);
	}
});

test('it holds where each page hears the others only after it has planned', () => {
	const alone = apart(3), together = total(3, {}, {apart: true});
	const words = JSON.stringify({alone, together});
	assert.ok(together.moves <= alone.moves * 0.95, words);
	assert.ok(together.clashes <= alone.clashes * 0.5, words);
});

test('one screen is planned exactly as by a page from before this', () => {
	for (let seed = 1; seed <= 40; seed++) {
		assert.deepEqual(random(seed, 1), random(seed, 1, {old: true}), `seed ${seed}`);
	}
});

test('two screens, one of them from a page from before this, are planned as they were', () => {
	for (let seed = 1; seed <= 20; seed++) {
		assert.deepEqual(random(seed, 2, {}, {}, {old: true}), random(seed, 2, {old: true}),
			`seed ${seed}`);
	}
});
