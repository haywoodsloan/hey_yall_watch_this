// The rooms of the document "How stream balancing works", played second by second by
// room-sim.mjs and, for several screens, screens-sim.mjs. The numbers are the document's: a
// change to the planning that fails one of these changes what the document says, so bring it in
// step. Scenarios 23 to 30 are cuts, which only real pages show (interrupts.test.cjs), 57 to 64
// are slow uploads, and 1 to 22 are for the most part cover.test.mjs's and seats.test.mjs's.
// Names: A plays everything, G also converts, P plays only H.264, S HEVC but not AV1, F AV1 but
// not HEVC, and an L has its bandwidth saver on.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {
	AV1, GPU, GPU_ALL, GPU_HEVC, HEVC, codecOf, direct, gets, join, kids, layout, level, makeRoom,
	part, picture, returns, run, saver, second, sim, toRelay, trouble,
} from './room-sim.mjs';
import * as screens from './screens-sim.mjs';

const {forget} = await import('../../../web/js/engine/capacity.js');
const {ladder} = await import('../../../web/js/engine/ladder.js');
const {links} = await import('../../../web/js/engine/state.js');

afterEach(() => {
	links.clear();
	forget();
});

const FRIENDS = ['Ann', 'Ben', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kai', 'Lu',
	'Mo', 'Ned', 'Oz'];
const KINDS = {G: {caps: GPU}, P: {plain: true}, S: {takes: HEVC}, F: {takes: AV1}, L: {leaf: true}};
// Viewers join `gap` seconds apart, each as the first letter of its name says (`plain` names: as
// any friend). Returns them by name.
const fill = (room, names, more = () => null, gap = 2) => {
	const made = {};
	for (const name of names) {
		made[name] = join(room, name, more(name) || (/\d/.test(name) && KINDS[name[0]]) || {});
		run(room, gap);
	}
	return made;
};
// `seconds` more, with the viewers on the relay trying to come back as return.js has them: after 10
// seconds, then twice as long each time, a minute at most.
const later = (room, seconds, stays = null) => {
	const tries = room.tries || (room.tries = new Map());
	for (let at = 0; at < seconds; at++) {
		for (const viewer of room.viewers.values()) {
			if (!room.relayed.has(viewer.id) || viewer === stays) {
				tries.delete(viewer.id);
				continue;
			}
			const last = tries.get(viewer.id) || {since: sim.clock, wait: 10000};
			tries.set(viewer.id, last);
			if (sim.clock - last.since < last.wait) continue;
			returns(room, viewer);
			tries.set(viewer.id, {since: sim.clock, wait: Math.min(60000, last.wait * 2)});
		}
		second(room);
	}
};
const of = (room, viewer) => codecOf(room, viewer) + (gets(room, viewer).layer === 'conv' ? '*' : '');
const deepest = (room) => Math.max(...[...room.viewers.values()].map((one) => level(room, one)));
// Everyone has what they want, no deeper than `deep`, from a sharer serving three at most, and the
// share has changed codec `flips` times.
const fine = (room, {deep = 2, flips = 0} = {}) => {
	assert.deepEqual(trouble(room), [], picture(room));
	assert.ok(deepest(room) <= deep, `no deeper than ${deep}\n${picture(room)}`);
	assert.ok(room.share.peers.size <= 3, `the sharer serves ${room.share.peers.size}`);
	assert.equal(room.flips, flips, 'times the share changed codec');
};
// The seconds of the next `seconds` in which `test` holds.
const spent = (room, seconds, holds, step = later) => {
	let count = 0;
	for (let at = 0; at < seconds; at++) {
		step(room, 1);
		if (holds()) count++;
	}
	return count;
};

test('32: a share starts with twelve people in the room', () => {
	const room = makeRoom();
	for (const name of FRIENDS.slice(0, 12)) join(room, name);
	run(room, 60);
	fine(room, {deep: 3});
	assert.deepEqual(room.moves, []);
});

test('33: someone who passes the stream on leaves, or reloads', () => {
	const room = makeRoom(), {Ben} = fill(room, FRIENDS.slice(0, 9));
	part(room, Ben);
	run(room, 60);
	fine(room);
	join(room, 'Ben');
	run(room, 60);
	fine(room);
	assert.ok(room.moves.length <= 1, `${room.moves}`);
});

test('34: someone who passes the stream on turns on the bandwidth saver', () => {
	const room = makeRoom(), {Ben} = fill(room, FRIENDS.slice(0, 9));
	saver(room, Ben);
	run(room, 60);
	fine(room);
	assert.equal(kids(room, Ben.id).length, 0);
	assert.ok(level(room, Ben) > 1, 'its seat goes to one who can use it');
	assert.equal(room.moves.length, 3, `${room.moves}`);
});

test('35: half of a full room leaves', () => {
	const room = makeRoom(), all = fill(room, FRIENDS);
	fine(room, {deep: 3});
	for (const name of ['Ann', 'Ben', 'Dee', 'Fay', 'Hal', 'Kai', 'Lu']) {
		part(room, all[name]);
		run(room, 1);
	}
	run(room, 60);
	fine(room);
});

test('36: the converter joins last', () => {
	for (const count of [3, 4]) {
		const room = makeRoom();
		fill(room, ['P1', 'P2', 'P3', 'P4'].slice(0, count));
		run(room, 5);
		assert.equal(room.share.plan.strong, false);
		const from = room.flips;
		join(room, 'G1', KINDS.G);
		run(room, 60);
		fine(room, {deep: 3, flips: from + 1});
		assert.equal(room.share.plan.strong, true);
	}
});

test('38: a stream that reaches the converter late never turns the room to H.264', () => {
	// The one converter with a seat, late for 6 seconds, then for 25.
	for (const [late, most] of [[6, 0], [25, 4]]) {
		const room = makeRoom(), {G1, P1, P2} = fill(room, ['G1', 'A2', 'A3', 'P1', 'P2']);
		run(room, 25);
		G1.weakUntil = sim.clock + late * 1000;
		G1.lateOwn = true;
		// Someone rescued off it has the small picture, never one they cannot play.
		const dark = spent(room, 90, () => [P1, P2].some((one) => of(room, one) === 'av1'));
		assert.equal(dark, 0);
		fine(room, {deep: 3});
		assert.ok(room.moves.length <= most, `${room.moves.join(' | ')}`);
		assert.deepEqual([of(room, P1), of(room, P2)], ['h264*', 'h264*']);
	}
	// With five to cover, and with the converter a level down.
	for (const names of [['G1', 'A2', 'A3', 'P1', 'P2', 'P3', 'P4', 'P5'],
		['A1', 'A2', 'A3', 'G1', 'P1', 'P2']]) {
		const room = makeRoom(), {G1} = fill(room, names);
		run(room, 20);
		G1.weakUntil = sim.clock + 25000;
		run(room, 100);
		fine(room, {deep: 4});
	}
});

test('38: a converter late for a minute costs the room H.264 only once the wait is over', () => {
	const room = makeRoom(), {G1} = fill(room, ['G1', 'A2', 'A3', 'P1', 'P2']);
	run(room, 20);
	G1.weakUntil = sim.clock + 60000;
	run(room, 25);
	assert.equal(room.flips, 0, 'the wait for it holds the room');
	run(room, 105);
	fine(room, {deep: 4, flips: 2});
	assert.equal(room.share.plan.strong, true);
});

test('39: a converter that goes to the relay comes back to the viewers it covers', () => {
	// With a seat of its own, a level down with room beside it, and with savers in the seats.
	for (const names of [['G1', 'A2', 'P1', 'P2'], ['A1', 'A2', 'A3', 'G1', 'P1', 'P2'],
		['A1', 'A2', 'A3', 'G1', 'P1', 'P2', 'P3', 'P4']]) {
		const room = makeRoom(), made = fill(room, names);
		run(room, 25);
		fine(room, {deep: 4});
		const moves = room.moves.length;
		toRelay(room, made.G1);
		later(room, 80);
		fine(room, {deep: 4});
		// The viewers it covers go back under it, and nobody else is moved.
		assert.ok(room.moves.length - moves <= 2, `${names}: ${room.moves.join(' | ')}`);
	}
	const savers = (name) => (/[AP]\d/.test(name) && !['P1', 'P2'].includes(name)
		? {...KINDS[name[0]], leaf: true} : null);
	const room = makeRoom(), {G1} = fill(room, ['A1', 'A2', 'G1', 'P1', 'P2', 'P3', 'P4'], savers);
	run(room, 40);
	toRelay(room, G1);
	later(room, 80);
	assert.deepEqual([trouble(room), room.flips, room.share.plan.strong], [[], 0, true],
		picture(room));
});

test('39: a converter that stays on the relay costs the room H.264 after the wait', () => {
	const room = makeRoom(), {G1, P1, P2} = fill(room, ['G1', 'A2', 'P1', 'P2']);
	run(room, 25);
	toRelay(room, G1);
	later(room, 15, G1);
	assert.deepEqual([of(room, P1), of(room, P2), room.flips], ['world', 'world', 0]);
	later(room, 45, G1);
	assert.deepEqual([of(room, P1), of(room, P2), room.flips], ['h264', 'h264', 1]);
});

test('40: an H.264-only viewer on the relay does not hold the room', () => {
	const room = makeRoom(), {P1} = fill(room, ['G1', 'A2', 'P1']);
	run(room, 25);
	toRelay(room, P1);
	later(room, 60);
	fine(room);
	assert.equal(of(room, P1), 'h264*');
});

test('41: an HEVC share turns to text, and back', () => {
	const room = makeRoom({codec: 'hvc1'});
	fill(room, ['C1', 'A1', 'F1', 'F2'], (name) => (name === 'C1' ? {caps: GPU_ALL} : null));
	run(room, 10);
	fine(room);
	room.text = true;
	run(room, 90);
	assert.equal(room.share.plan.strong, false);
	room.text = false;
	run(room, 30);
	fine(room, {flips: 2});
	assert.ok(room.moves.length <= 2, `${room.moves.join(' | ')}`);
});

test('42: the one who needed H.264 leaves, or a second GPU joins', () => {
	const hevc = (name) => (name[0] === 'G' ? {caps: GPU_HEVC} : null);
	const one = makeRoom(), left = fill(one, ['G1', 'S1', 'S2', 'P1'], hevc);
	run(one, 10);
	assert.equal(of(one, left.S1), 'h264*');
	part(one, left.P1);
	run(one, 20);
	assert.deepEqual([of(one, left.S1), of(one, left.S2)], ['hevc*', 'hevc*']);
	fine(one, {deep: 3});
	const two = makeRoom(), {P1, S1} = fill(two, ['G1', 'P1', 'S1'], hevc);
	run(two, 10);
	join(two, 'G2', {caps: GPU_HEVC});
	run(two, 30);
	assert.deepEqual([of(two, P1), of(two, S1)], ['h264*', 'hevc*']);
	fine(two);
});

test('43: an AV1 viewer that lands inside a conversion gets the share as sent', () => {
	const room = makeRoom();
	fill(room, ['G1', 'L1', 'L2', 'P1', 'P2']);
	run(room, 3);
	const A2 = join(room, 'A2');
	assert.equal(spent(room, 30, () => of(room, A2) !== 'av1', run) <= 4, true, picture(room));
	// It takes the sharer's last seat, and one who passes nothing on moves under it.
	fine(room);
	assert.equal(level(room, A2), 1);
	assert.equal(kids(room, A2.id).length, 1);
});

test('43: one that would hold the last seat for good stays where it is', () => {
	const room = makeRoom();
	fill(room, ['G1', 'L1', 'L2', 'P1', 'P2']);
	const L3 = join(room, 'L3', KINDS.L);
	run(room, 60);
	assert.equal(of(room, L3), 'h264*');
	assert.equal(room.share.peers.size, 3);
	assert.deepEqual([room.moves, room.flips], [[], 0]);
});

test('44: two people go full screen, one after the other', () => {
	const room = makeRoom(), {Gus, Ivy} = fill(room, FRIENDS.slice(0, 9), () => ({wants: false}));
	run(room, 5);
	for (const one of [Gus, Ivy]) {
		one.wants = true;
		run(room, 20);
		fine(room);
	}
	for (const one of [Gus, Ivy]) {
		one.wants = false;
		run(room, 20);
	}
	fine(room);
	assert.ok([...room.viewers.values()].every((one) => of(room, one) === 'world'));
	assert.ok(room.moves.length <= 4, `${room.moves.join(' | ')}`);
});

test('45: minimized pages keep their places, and an H.264-only one lets the room go', () => {
	const room = makeRoom(), {Ann, Dee, Eve, Gus} = fill(room, FRIENDS.slice(0, 7));
	for (const one of [Eve, Ann, Dee, Gus]) {
		one.away = true;
		run(room, 10);
	}
	Ann.away = false;
	run(room, 10);
	fine(room);
	assert.ok(room.moves.length <= 2, `${room.moves.join(' | ')}`);
	const plain = makeRoom(), {P1} = fill(plain, ['A1', 'A2', 'P1']);
	assert.equal(plain.share.plan.strong, false);
	P1.away = true;
	run(plain, 20);
	assert.equal(plain.share.plan.strong, true);
	P1.away = false;
	run(plain, 10);
	assert.equal(of(plain, P1), 'h264');
});

test('a viewer resting on the small picture does not hold the room to H.264', () => {
	const room = makeRoom(), {A1, A5} = fill(room, ['A1', 'A2', 'A3', 'A4', 'A5']);
	// Its computer keeps up with neither codec.
	Object.assign(A5, {takes: 0, stepped: true, wants: false});
	room.share.cannot.set(A5.id, AV1 | HEVC);
	run(room, 40);
	fine(room, {flips: 2});
	assert.deepEqual([of(room, A1), of(room, A5)], ['av1', 'world']);
});

test('46: a viewer in a seat is late for good', () => {
	const late = (count) => {
		const room = makeRoom(), {Ann} = fill(room, FRIENDS.slice(0, count));
		Ann.weakUntil = Infinity;
		run(room, 90);
		fine(room, {deep: 3});
		assert.equal(kids(room, Ann.id).length, 0);
		return {room, Ann};
	};
	// Eight fit on two levels once Ann's seat is someone's who passes the stream on.
	const eight = late(8);
	assert.ok(level(eight.room, eight.Ann) > 1, 'its seat goes to one who can use it');
	assert.equal(deepest(eight.room), 2, picture(eight.room));
	// Ten need three levels all the same: two moves would shorten nothing.
	const ten = late(10);
	assert.equal(level(ten.room, ten.Ann), 1, 'it keeps its seat');
	assert.deepEqual(ten.room.moves.filter(([name]) => name === 'Ann'), []);
});

test('47: a viewer that falls 4 seconds behind goes to the relay for a minute', () => {
	const room = makeRoom(), {Ann} = fill(room, FRIENDS.slice(0, 7));
	direct.refuse(room.share, Ann.id);
	toRelay(room, Ann);
	later(room, 90);
	fine(room);
});

test('48: a viewer behind a strict network', () => {
	const room = makeRoom(), {Ann} = fill(room, FRIENDS.slice(0, 9),
		(name) => ({turn: name === 'Ann'}));
	run(room, 30);
	fine(room, {deep: 3});
	assert.equal(kids(room, Ann.id).length, 0, 'nobody else watches through the server for it');
});

test('a converter too deep to cover anyone comes up to where it can', () => {
	const room = makeRoom();
	layout(room, [['A1', {}], ['L1', KINDS.L], ['L2', KINDS.L], ['A2', {}], ['A3', {}], ['A4', {}],
		['G1', KINDS.G]], {A2: 'A1', A3: 'A2', A4: 'A3', G1: 'A4'});
	run(room, 2);
	const P1 = join(room, 'P1', KINDS.P);
	run(room, 40);
	assert.equal(of(room, P1), 'h264*', picture(room));
	assert.deepEqual([trouble(room), room.flips], [[], 0]);
});

test('one that waits for a converter never takes a place where it could play nothing', () => {
	const room = makeRoom(), off = (name) => (/P\d/.test(name) ? {plain: true, leaf: true} : null);
	const {G1, P1, P2} = fill(room, ['A1', 'A2', 'A3', 'G1', 'A4', 'A5', 'P1', 'P2'], off);
	run(room, 20);
	fine(room, {deep: 3});
	toRelay(room, G1);
	// The sharer has one seat for the two: the other has the relay's small picture meanwhile.
	assert.equal(spent(room, 60, () => [P1, P2].some((one) => of(room, one) === 'av1')), 0);
	fine(room, {deep: 3});
});

test('with no converter in the room the sharer sheds its fourth viewer as in any other', () => {
	const room = makeRoom(), {P1} = fill(room, ['P1', 'L1', 'L2', 'L3'],
		(name) => (name === 'P1' ? {plain: true, leaf: true} : null));
	assert.equal(room.share.peers.size, 4);
	P1.leaf = false;
	run(room, 30);
	assert.equal(room.share.peers.size, 3, picture(room));
	assert.deepEqual(trouble(room, false), []);
});

test('a viewer coming back from the relay is not kept out by a surplus that cannot move', () => {
	const room = makeRoom(), {A1} = fill(room, ['L1', 'L2', 'A1', 'P1'], (name) =>
		({A1: {wants: false, leaf: true}, P1: {plain: true, wants: false}})[name]);
	assert.equal(room.share.peers.size, 4);
	const A2 = join(room, 'A2', {wants: false});
	toRelay(room, A2);
	A1.leaf = false;
	later(room, 60);
	assert.equal(A2.parent, A1.id, picture(room));
});

// Several screens: everyone has 20 Mbit/s up unless `more` says otherwise.
const world = (names, more = () => ({}), options = {}) => screens.world(names.map((name) =>
	({name, up: 20, ...more(name)})), options);
const SCREENS = ['Sam', 'Tess', 'Ann', 'Ben', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus'];
const well = (w, deep = 2) => {
	for (const room of w.shares) {
		assert.deepEqual(trouble(room), [], screens.picture(w));
		assert.ok(deepest(room) <= deep, screens.picture(w));
		assert.ok(room.share.peers.size <= 3);
	}
};

test('50: three friends, all sharing', () => {
	const w = world(['Sam', 'Tess', 'Uma']);
	for (const name of ['Sam', 'Tess', 'Uma']) {
		screens.share(w, name);
		screens.run(w, 5);
	}
	well(w, 1);
	assert.equal(screens.cost(w).moves, 0);
});

test('51: full screen with two screens up', () => {
	const w = world(SCREENS);
	for (const name of ['Sam', 'Tess']) screens.share(w, name);
	screens.run(w, 30);
	screens.viewerOf(w, 'Tess', 'Eve').wants = true;
	screens.run(w, 30);
	screens.viewerOf(w, 'Sam', 'Gus').wants = true;
	screens.run(w, 30);
	well(w);
	assert.ok(screens.cost(w).moves <= 3);
});

test('53: a sharer leaves the room', () => {
	const w = world(SCREENS);
	for (const name of ['Sam', 'Tess']) screens.share(w, name);
	screens.run(w, 30);
	screens.leaves(w, 'Tess');
	screens.run(w, 30);
	assert.equal(w.shares.length, 1);
	well(w);
});

test('54: people join while two screens are up', () => {
	const w = world(SCREENS.slice(0, 6));
	for (const name of ['Sam', 'Tess']) screens.share(w, name);
	screens.run(w, 30);
	for (const name of ['Eve', 'Fay']) {
		screens.joins(w, {name, up: 20});
		screens.run(w, 20);
	}
	well(w);
	assert.equal(screens.cost(w).moves, 0);
});

test('55: three large screens and one GPU: it converts two, and the third goes out in H.264', () => {
	const w = world(['Sam', 'Tess', 'Uma', 'Ann', 'Gus', 'Ben', 'Pat', 'Cy'], (name) => ({up: 50,
		big: true, gpu: name === 'Gus' ? GPU : null, plain: name === 'Pat'}));
	for (const name of ['Sam', 'Tess', 'Uma']) {
		screens.share(w, name);
		screens.run(w, 20);
	}
	screens.run(w, 40);
	assert.deepEqual(w.shares.map((room) => !!room.share.plan.strong), [true, true, false]);
	for (const room of w.shares.slice(0, 2)) assert.deepEqual(trouble(room), [], screens.picture(w));
});

test('56: an AV1 screen beside an HEVC one', () => {
	const w = world(['Sam', 'Tess', 'Ann', 'Gus', 'Ben', 'Pia', 'Finn'], (name) => ({up: 30, big: true,
		gpu: name === 'Gus' ? GPU_ALL : null, ...(KINDS[{Pia: 'S', Finn: 'F'}[name]] || {})}));
	screens.share(w, 'Sam');
	screens.run(w, 5);
	screens.share(w, 'Tess', undefined, {codec: 'hvc1'});
	screens.run(w, 60);
	well(w);
	const [one, two] = w.shares;
	assert.equal(of(one, screens.viewerOf(w, 'Sam', 'Pia')), 'hevc*');
	assert.equal(of(two, screens.viewerOf(w, 'Tess', 'Finn')), 'av1*');
});

// Slow uploads, each page's checked before a picture depends on it (upload-check.js). `ups` are
// the uploads of those who have not 20 Mbit/s; everyone watches a large tile unless `big` is off.
const checked = (names, ups, big = true) => world(names, (name) =>
	({big, up: ups[name] || 20}), {checks: true});
const enter = (w, names, ups = {}, gap = 3) => {
	for (const name of names) {
		screens.joins(w, {name, up: ups[name] || 20, big: true});
		screens.run(w, gap);
	}
};
const under = (w, sharer, name) => kids(w.shares.find((room) => room.owner.name === sharer),
	name ? screens.viewerOf(w, sharer, name).id : 0).map((one) => one.name).sort();
const height = (w, at = 0) => {
	const rung = ladder().rungs[w.shares[at].rung];
	return `${rung.height}p${rung.framerate}`;
};
// Nobody was moved, nobody's upload ever fell short, and nobody waited on the relay.
const calm = (w) => {
	const {moves, short, relay} = screens.cost(w);
	assert.deepEqual({moves, short, relay}, {moves: 0, short: 0, relay: 0}, w.log.join('\n'));
};

test('57: a sharer on 3 Mbit/s sends one copy, at a quality that fits from the first picture', () => {
	const w = checked(['Sam', 'Ann'], {Sam: 3});
	screens.share(w, 'Sam');
	screens.run(w, 3);
	enter(w, ['Ben', 'Cy', 'Dee']);
	screens.run(w, 60);
	assert.equal(height(w), '1080p30');
	assert.deepEqual([under(w, 'Sam'), under(w, 'Sam', 'Ann')], [['Ann'], ['Ben', 'Cy']]);
	well(w, 3);
	calm(w);
});

test('58: a sharer sends as many copies as its upload holds, however many join at once', () => {
	const five = ['Ann', 'Ben', 'Cy', 'Dee', 'Eve'];
	// One copy of the large picture takes 3.2 Mbit/s, and four fifths of an upload are used.
	for (const [up, copies] of [[4, 1], [6, 1], [7, 1], [8, 2], [10, 2], [11, 2], [12, 3]]) {
		const w = checked(['Sam', ...five], {Sam: up});
		screens.share(w, 'Sam');
		screens.run(w, 60);
		assert.equal(under(w, 'Sam').length, copies, `${up} Mbit/s\n${screens.picture(w)}`);
		assert.equal(height(w), '1080p60');
		well(w, copies === 1 ? 3 : 2);
		calm(w);
	}
});

test('59: a friend with a slow upload gets a seat, and only as many under them as it holds', () => {
	const others = ['Ben', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus'];
	for (const [up, most] of [[3, 0], [5, 1]]) {
		const w = checked(['Sam', 'Ann'], {Ann: up});
		screens.share(w, 'Sam');
		screens.run(w, 3);
		enter(w, up === 5 ? [...others, 'Hal'] : others, {}, 2);
		screens.run(w, 60);
		assert.deepEqual(under(w, 'Sam'), ['Ann', 'Ben', 'Cy']);
		assert.equal(under(w, 'Sam', 'Ann').length, most, screens.picture(w));
		well(w);
		calm(w);
	}
});

test('60: slow friends hold the seats, and a quick one is let in to carry them', () => {
	const slow = {Ann: 3, Ben: 3, Cy: 3, Dee: 3};
	const w = checked(['Sam', 'Ann'], slow);
	screens.share(w, 'Sam');
	screens.run(w, 3);
	enter(w, ['Ben', 'Cy', 'Dee'], slow);
	screens.run(w, 10);
	enter(w, ['Eve'], {}, 60);
	well(w);
	assert.equal(under(w, 'Sam', 'Eve').length, 2, screens.picture(w));
});

test('61: a sharer whose upload gets better is measured again, and the picture climbs', () => {
	const w = checked(['Sam', 'Ann', 'Ben'], {Sam: 3});
	screens.share(w, 'Sam');
	screens.run(w, 12);
	assert.equal(height(w), '1080p30');
	w.people.get('Sam').up = 6;
	screens.run(w, 40);
	assert.equal(height(w), '1080p60');
	well(w);
});

test('62: a sharer whose upload falls sends a smaller picture, then fewer copies', () => {
	const w = checked(['Sam', 'Ann', 'Ben', 'Cy', 'Dee'], {});
	screens.share(w, 'Sam');
	screens.run(w, 20);
	assert.equal(under(w, 'Sam').length, 3);
	w.people.get('Sam').up = 5;
	screens.run(w, 40);
	assert.equal(under(w, 'Sam').length, 2, screens.picture(w));
	assert.equal(screens.cost(w).relay, 0);
	// Two copies of the full picture do not fit: once a climb back to it has shown so twice, one
	// more viewer moves, and the picture stays.
	screens.run(w, 30);
	assert.equal(under(w, 'Sam').length, 1, screens.picture(w));
	for (let i = 0; i < 20; i++) {
		screens.run(w, 10);
		assert.equal(height(w), '1080p60', screens.picture(w));
		assert.equal(w.people.get('Sam').short, false);
	}
});

test('63: a friend with a slow upload watches two screens and passes on one copy at most', () => {
	const w = checked(['Sam', 'Tess', 'Ann', 'Ben', 'Cy', 'Dee', 'Eve'], {Ann: 5}, false);
	screens.share(w, 'Sam');
	screens.run(w, 5);
	screens.share(w, 'Tess');
	screens.run(w, 60);
	const passed = ['Sam', 'Tess'].flatMap((name) => under(w, name, 'Ann'));
	assert.ok(passed.length <= 1, `Ann passes on to ${passed}`);
	well(w);
	calm(w);
});

test('64: both sharers on 5 Mbit/s: one copy each, and nobody on the relay', () => {
	const w = checked(['Sam', 'Tess', 'Ann', 'Ben', 'Cy', 'Dee'], {Sam: 5, Tess: 5}, false);
	screens.share(w, 'Sam');
	screens.run(w, 5);
	screens.share(w, 'Tess');
	screens.run(w, 60);
	well(w, 3);
	assert.equal(screens.cost(w).relay, 0);
	for (const name of ['Sam', 'Tess']) assert.equal(w.people.get(name).short, false);
});
