// Rooms of several shared screens whose converters (cover.js) are picked by what every GPU
// converts over all of them (gpu.js): each sharer's page plans its own tree, from what the reports and
// the other sharers' pages say (screens-sim.mjs). First rooms with names, then random ones, drawn
// from their number so that a failure plays again.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {GPU, gets} from './room-sim.mjs';
import {cost, joins, picture, run, share, viewerOf, world} from './screens-sim.mjs';

const {links} = await import('../../../web/js/engine/state.js');
const {forget} = await import('../../../web/js/engine/capacity.js');

afterEach(() => {
	links.clear();
	forget();
});

const gpu = {gpu: GPU}, plain = {plain: true};
const room = (people, options) => world(Object.entries(people).map(([name, one]) =>
	({name, up: 30, big: true, ...one})), options);
const told = (w) => `${w.log.join('\n')}\n${picture(w)}`;
// Whose GPU converts whose screen: [[converter, sharer], ...] by name.
const converting = (w) => w.shares.flatMap(({owner, viewers}) => [...viewers.values()]
	.filter((one) => one.makes).map((one) => [one.name, owner.name])).sort();
// How many screens `name`'s GPU converts.
const jobs = (w, name) => converting(w).filter(([who]) => who === name).length;
// Everyone sees every screen large, in a codec they take, and every share is in its strong one.
const served = (w) => {
	for (const one of w.shares) {
		assert.equal(one.share.plan.strong, true, told(w));
		for (const viewer of one.viewers.values()) {
			const {layer} = gets(one, viewer);
			assert.ok(layer === 'conv' || (layer === 'sent' && !viewer.plain),
				`${viewer.name} gets ${one.owner.name}'s ${layer}\n${told(w)}`);
		}
	}
};

test('an idle GPU converts before one that shares a screen of its own', () => {
	for (const apart of [false, true]) {
		const w = room({Sam: gpu, Tess: gpu, Ann: gpu, Hal: gpu, Pat: plain, Ben: {}}, {apart});
		share(w, 'Sam');
		share(w, 'Tess');
		run(w, 40);
		served(w);
		const pairs = converting(w);
		assert.equal(pairs.length, 2, told(w));
		assert.deepEqual(pairs.map(([who]) => who), ['Ann', 'Hal'], `one each\n${told(w)}`);
	}
});

test('every GPU converts one screen before any converts two, a sharer\'s among them', () => {
	const w = room({Sam: gpu, Tess: gpu, Ann: gpu, Pat: plain, Ben: {}});
	share(w, 'Sam');
	run(w, 5);
	share(w, 'Tess');
	run(w, 40);
	served(w);
	assert.deepEqual(converting(w), [['Ann', 'Sam'], ['Sam', 'Tess']], told(w));
});

test('a GPU that joins takes one of two conversions off another, in one move', () => {
	const w = room({Sam: {}, Tess: {}, Ann: gpu, Pat: plain, Ben: {}});
	share(w, 'Sam');
	share(w, 'Tess');
	run(w, 40);
	assert.deepEqual(converting(w), [['Ann', 'Sam'], ['Ann', 'Tess']], 'nobody else can');
	const before = cost(w).moves;
	joins(w, {name: 'Hal', up: 30, big: true, ...gpu});
	run(w, 60);
	served(w);
	assert.deepEqual(converting(w).map(([who]) => who), ['Ann', 'Hal'], told(w));
	assert.equal(cost(w).moves - before, 1, `one move, and nothing more\n${told(w)}`);
	// Nor does it go on once the room is as even as it gets.
	const still = w.moved.length;
	run(w, 120);
	assert.equal(w.moved.length, still, told(w));
});

// Sloan (2026-12-23): the balancing was mostly meant for converting. Moving viewers off a GPU because its
// person shares a screen too made one move in nine.
test('nobody is moved off a GPU for the screen its own person shares', () => {
	const both = room({Sam: gpu, Tess: gpu, Pat: plain, Ben: {}, Cy: {}});
	share(both, 'Sam');
	share(both, 'Tess');
	run(both, 40);
	assert.deepEqual(converting(both), [['Sam', 'Tess'], ['Tess', 'Sam']], 'nobody else can');
	const before = both.moved.length;
	joins(both, {name: 'Hal', up: 30, big: true, ...gpu});
	run(both, 60);
	served(both);
	assert.deepEqual(converting(both), [['Sam', 'Tess'], ['Tess', 'Sam']], told(both));
	assert.equal(both.moved.length, before, told(both));

	const later = room({Sam: {}, Ann: gpu, Pat: plain, Ben: {}});
	share(later, 'Sam');
	run(later, 20);
	for (const name of ['Hal', 'Ivy']) joins(later, {name, up: 30, big: true, ...gpu});
	run(later, 30);
	assert.deepEqual(converting(later), [['Ann', 'Sam']], `one conversion on one GPU\n${told(later)}`);
	share(later, 'Ann');
	run(later, 40);
	served(later);
	assert.equal(viewerOf(later, 'Sam', 'Ann').makes !== null, true, told(later));
	assert.equal(jobs(later, 'Ann'), 1, told(later));
	assert.equal(converting(later).length, 2, told(later));
});

// With no move off a GPU that converts two screens the same rooms have 10 to 37 seconds each in which
// one does while another has nothing to do; with it, under 6.
test('over many rooms, no GPU converts two screens for long while another has nothing to do', () => {
	const ROOMS = 40;
	for (const screens of [2, 3]) {
		for (const apart of [false, true]) {
			let waste = 0, converted = 0;
			for (let seed = 1; seed <= ROOMS; seed++) {
				const w = random(seed, screens, {apart});
				waste += w.waste;
				converted += w.converted;
			}
			const words = `${screens} screens${apart ? ' apart' : ''}: ${waste / ROOMS} s a room`;
			assert.ok(converted > 100 * ROOMS, words);
			assert.ok(waste <= 8 * ROOMS, words);
		}
	}
});
// A room of `count` screens drawn from `seed`, played for some three minutes: how many seconds a
// GPU converted two screens with another beside it that neither converted nor was a sharer's
// (`waste`), and how many conversions ran.
const random = (seed, count, options) => {
	let state = seed;
	const next = () => {
		state = state + 0x6d2b79f5 | 0;
		let mixed = Math.imul(state ^ state >>> 15, 1 | state);
		mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
		return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
	};
	const pick = (list) => list[Math.floor(next() * list.length)];
	const people = {};
	for (let at = 0, size = Math.max(count + 2, 4 + Math.floor(next() * 7)); at < size; at++) {
		const sharer = at < count, weak = !sharer && next() < 0.25;
		people[`P${at}`] = {plain: weak,
			up: pick(sharer ? [25, 30, 50] : [10, 12, 15, 20, 20, 30, 50]),
			gpu: !weak && next() < (sharer ? 0.8 : 0.45) ? GPU : null};
	}
	const w = room(people, options);
	Object.assign(w, {waste: 0, converted: 0});
	const play = (secs) => {
		for (let at = 0; at < secs; at++) {
			run(w, 1);
			const all = [...w.people.values()], sharers = new Set(w.shares.map(({owner}) => owner));
			w.converted += converting(w).length;
			w.waste += Math.min(all.filter((one) => one.gpu && !sharers.has(one) && !jobs(w, one.name))
				.length, all.filter((one) => jobs(w, one.name) > 1).length);
		}
	};
	for (let at = 0; at < count; at++) {
		share(w, `P${at}`, [...w.people.keys()].map((name) => [next(), name])
			.sort(([one], [other]) => one - other).map(([, name]) => name));
		play(pick([0, 0, 5, 30]));
	}
	play(60);
	joins(w, {name: 'J', up: 20, big: true, ...plain});
	play(30);
	joins(w, {name: 'K', up: 30, big: true, ...gpu});
	play(40);
	return w;
};
