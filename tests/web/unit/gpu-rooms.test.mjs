// Rooms of several shared screens whose converters (cover.js) are picked by what every GPU has to
// do over all of them (gpu.js): each sharer's page plans its own tree, from what the reports and
// the other sharers' pages say (screens-sim.mjs). First rooms with names, then random ones, drawn
// from their number so that a failure plays again.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {GPU, gets} from './room-sim.mjs';
import {cost, joins, picture, run, share, stop, viewerOf, world} from './screens-sim.mjs';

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
// How many streams `name`'s GPU encodes: their own screen, and what they convert.
const jobs = (w, name) => converting(w).filter(([who]) => who === name).length
	+ (w.shares.some(({owner}) => owner.name === name) ? 1 : 0);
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

test('one idle GPU takes both screens\' conversions before the sharers do', () => {
	// Two 1080p60 conversions come to less for Ann than one beside a screen of one's own.
	const w = room({Sam: gpu, Tess: gpu, Ann: gpu, Pat: plain, Ben: {}});
	share(w, 'Sam');
	run(w, 5);
	share(w, 'Tess');
	run(w, 40);
	served(w);
	assert.deepEqual(converting(w), [['Ann', 'Sam'], ['Ann', 'Tess']], told(w));
});

test('a GPU that joins takes one conversion off a sharer, not both', () => {
	const w = room({Sam: gpu, Tess: gpu, Pat: plain, Ben: {}, Cy: {}});
	share(w, 'Sam');
	share(w, 'Tess');
	run(w, 40);
	assert.deepEqual(converting(w), [['Sam', 'Tess'], ['Tess', 'Sam']], 'nobody else can');
	const before = cost(w).moves;
	joins(w, {name: 'Hal', up: 30, big: true, ...gpu});
	run(w, 60);
	served(w);
	const pairs = converting(w);
	assert.equal(pairs.filter(([who]) => who === 'Hal').length, 1, told(w));
	assert.equal(pairs.length, 2, told(w));
	assert.equal(cost(w).moves - before, 1, `one move, and nothing more\n${told(w)}`);
	// Nor does it go on once the room is as even as it gets.
	const still = w.moved.length;
	run(w, 120);
	assert.equal(w.moved.length, still, told(w));
});

test('someone who converts and starts to share hands the conversion on', () => {
	const w = room({Sam: {}, Ann: gpu, Pat: plain, Ben: {}});
	share(w, 'Sam');
	run(w, 20);
	for (const name of ['Hal', 'Ivy']) joins(w, {name, up: 30, big: true, ...gpu});
	run(w, 30);
	assert.deepEqual(converting(w), [['Ann', 'Sam']], `one conversion on one GPU\n${told(w)}`);
	share(w, 'Ann');
	run(w, 40);
	served(w);
	assert.equal(converting(w).length, 2, told(w));
	for (const name of ['Ann', 'Hal', 'Ivy']) assert.equal(jobs(w, name), 1, `${name}\n${told(w)}`);
	stop(w, 'Ann');
	run(w, 40);
	assert.equal(viewerOf(w, 'Sam', 'Ann').makes, null, `it is not sent back\n${told(w)}`);
});

// Before the GPUs were counted (Dec 23) the same rooms had 66 to 79 seconds each in which a GPU
// encoded two streams, one a conversion, while another had none to encode.
test('over many rooms, no GPU has two streams to encode for long while another has none', () => {
	const ROOMS = 40;
	for (const [screens, most] of [[2, 20], [3, 30]]) {
		for (const apart of [false, true]) {
			let waste = 0, converted = 0;
			for (let seed = 1; seed <= ROOMS; seed++) {
				const w = random(seed, screens, {apart});
				waste += w.waste;
				converted += w.converted;
			}
			const words = `${screens} screens${apart ? ' apart' : ''}: ${waste / ROOMS} s a room`;
			assert.ok(converted > 100 * ROOMS, words);
			assert.ok(waste <= most * ROOMS, words);
		}
	}
});
// A room of `count` screens drawn from `seed`, played for some three minutes: how many seconds a
// GPU had two streams with another idle beside it (`waste`), and how many conversions ran.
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
			const has = [...w.people.values()].map((one) => ({able: !!one.gpu, count: jobs(w, one.name)}));
			const pairs = converting(w), busy = new Set(pairs.map(([who]) => who));
			w.converted += pairs.length;
			w.waste += Math.min(has.filter((one) => one.able && !one.count).length,
				[...busy].filter((who) => jobs(w, who) > 1).length);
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
