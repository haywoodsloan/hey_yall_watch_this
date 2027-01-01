// Rooms with a streaming stick, which plays nothing over 1080p, beside a screen shared at 1440p
// (size.js, with cover.js): a viewer whose GPU converts makes the picture smaller for the stick
// alone, and the whole room's shrinks only where nobody does. Rooms second by second
// (room-sim.mjs), then the single decisions of `planSize`, one tick at a time (planned.mjs).

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {
	AV1, GPU_SIZES, H264, HEVC, direct, gets, join, makeRoom, part, picture, run, second, shrunk, sim,
	toRelay, trouble,
} from './room-sim.mjs';
import {planned} from './planned.mjs';

const {COVER_MS, GRACE_MS, SPARE_MS, planCover} = await import('../../../web/js/engine/cover.js');
const {BROKEN_MS} = await import('../../../web/js/engine/convert.js');
const {planSize} = await import('../../../web/js/engine/size.js');
const {RUNGS, fullHd} = await import('../../../web/js/engine/ladder.js');
const {forget} = await import('../../../web/js/engine/capacity.js');
const {links} = await import('../../../web/js/engine/state.js');

afterEach(() => {
	links.clear();
	forget();
});

const at = (id) => RUNGS.findIndex((rung) => rung.id === id);
const BIG = {width: 2560, height: 1440, rung: at('1440p60')};
const stick = {stick: true}, gpu = {caps: GPU_SIZES};
// What a viewer gets: its codec's bit and its rung's name, with a star where it is converted.
const got = (room, viewer) => {
	const {layer, codec, rung} = gets(room, viewer);
	return rung === undefined ? layer : `${{[AV1]: 'av1', [HEVC]: 'hevc', [H264]: 'h264'}[codec]} ${
		RUNGS[rung].id}${layer === 'conv' ? '*' : ''}`;
};
const good = (room, sizes) => {
	assert.deepEqual(trouble(room, false), [], picture(room));
	assert.deepEqual(shrunk(room), [], picture(room));
	assert.equal(room.sizes, sizes, 'times the whole room\'s picture changed size');
};

test('a stick gets 1080p from a converter, and everyone else keeps 1440p', () => {
	for (const strong of [true, false]) {
		const room = makeRoom({...BIG, strong}), sent = strong ? 'av1 1440p60' : 'h264 1440p60';
		const G = join(room, 'G', gpu), F = join(room, 'F');
		run(room, 5);
		const T = join(room, 'T', stick);
		second(room);
		assert.equal(got(room, T), 'av1 1080p60*', 'at once, in the best codec it takes');
		run(room, 60);
		good(room, 0);
		assert.deepEqual([G, F].map((viewer) => got(room, viewer)), [sent, sent]);
		assert.deepEqual(room.moves, []);
	}
});

test('sticks that play less are served as well, each in what it takes', () => {
	const room = makeRoom(BIG);
	join(room, 'G', gpu);
	join(room, 'H', gpu);
	run(room, 5);
	const S = join(room, 'S', {...stick, takes: HEVC}), T = join(room, 'T', {...stick, takes: 0});
	run(room, 30);
	good(room, 0);
	assert.ok(['hevc 1080p60*', 'h264 1080p60*'].includes(got(room, S)), got(room, S));
	assert.equal(got(room, T), 'h264 1080p60*');
});

test('a viewer that needs H.264 keeps its 1440p where another converter takes the stick', () => {
	const room = makeRoom(BIG);
	join(room, 'G', gpu);
	join(room, 'H', gpu);
	run(room, 5);
	const P = join(room, 'P', {plain: true});
	run(room, 5);
	const T = join(room, 'T', stick);
	run(room, 60);
	good(room, 0);
	assert.equal(got(room, P), 'h264 1440p60*');
	assert.equal(got(room, T), 'av1 1080p60*');
	assert.notEqual(P.parent, T.parent);
});

test('with nobody to convert, the whole room is at 1080p while the stick is there', () => {
	const room = makeRoom(BIG), F = join(room, 'F');
	run(room, 5);
	assert.equal(got(room, F), 'av1 1440p60');
	const T = join(room, 'T', stick);
	run(room, 8);
	assert.deepEqual([F, T].map((viewer) => got(room, viewer)), ['av1 1080p60', 'av1 1080p60']);
	assert.equal(room.sizes, 1);
	run(room, 120);
	assert.equal(room.sizes, 1, 'and it is not tried again and again');
	part(room, T);
	run(room, 2);
	assert.equal(got(room, F), 'av1 1440p60');
});

test('a converter that comes later takes the stick first, and then the picture grows', () => {
	const room = makeRoom(BIG), F = join(room, 'F'), T = join(room, 'T', stick);
	run(room, 20);
	assert.equal(got(room, F), 'av1 1080p60');
	const G = join(room, 'G', gpu);
	let world = 0;
	for (let t = 0; t < 30; t++) {
		second(room);
		if (gets(room, T).layer === 'world') world++;
	}
	good(room, 2);
	assert.equal(T.parent, G.id);
	assert.equal(got(room, T), 'av1 1080p60*');
	assert.ok(world <= 1, `the stick was on the small picture for ${world} s`);
});

test('a converter that leaves takes the picture down for everyone, at the latest after its time '
	+ 'to come back', () => {
	const room = makeRoom(BIG), G = join(room, 'G', gpu), F = join(room, 'F');
	run(room, 5);
	const T = join(room, 'T', stick);
	run(room, 10);
	part(room, G);
	run(room, 4);
	assert.deepEqual([F, T].map((viewer) => got(room, viewer)), ['av1 1080p60', 'av1 1080p60'],
		'it left the room, so nobody waits');
	// One that only fell to the relay for a moment is waited for.
	const other = makeRoom(BIG), H = join(other, 'H', gpu);
	join(other, 'E');
	run(other, 5);
	const S = join(other, 'S', stick);
	run(other, 10);
	toRelay(other, H);
	run(other, SPARE_MS / 1000 - 4);
	assert.equal(other.sizes, 0);
	assert.equal(got(other, S), 'world');
	run(other, 10);
	assert.equal(other.sizes, 1);
	assert.equal(got(other, S), 'av1 1080p60');
});

test('a stick beside a share of 1080p, or none beside a larger one, changes nothing', () => {
	const room = makeRoom();
	join(room, 'G', gpu);
	const T = join(room, 'T', stick);
	run(room, 20);
	assert.equal(got(room, T), 'av1 1080p60');
	assert.equal(room.share.tight, null);
	const big = makeRoom(BIG);
	join(big, 'G', gpu);
	run(big, 20);
	assert.equal(big.share.tight, null);
});

// One tick: the room of `tree` with a 1440p share, and what `planSize` makes of it.
const SIZED = {...BIG, strong: true};
const sized = (tree, {change = () => {}, ...options} = {}) => {
	const room = planned(tree, {...SIZED, ...options});
	room.link.here = new Set(Object.values(room.ids));
	change(room);
	return decide(room);
};
const decide = (room, ms = 0) => {
	sim.clock += ms;
	room.now = sim.clock;
	room.cover = planCover(room);
	room.late = planSize(room, room.cover);
	return room;
};
const T = {takes: false, stick: true}, watches = {takes: false};
const G = {gpu: GPU_SIZES};
// The share as it goes out at 1080p, held there.
const held = (more = {}) => ({rung: BIG.rung, plan: {rung: at('1080p60'), width: 1920, height: 1080},
	change: ({link}) => Object.assign(link, {tight: true, ...more})});

test('what settles whether a large picture stays', () => {
	assert.equal(sized({G: {...G, under: {T}}}).link.tight, false, 'it is made smaller for the stick');
	assert.equal(sized({A: watches}).link.tight, null, 'no stick');
	assert.equal(sized({}, {change: ({link}) => link.no1440.add(77)}).link.tight, null,
		'nobody watches yet');
	// Somebody in the room who does not watch yet may convert: a moment's wait.
	const alone = sized({T}, {change: ({link}) => { link.here.add(99); }});
	alone.link.here.add(99);
	assert.equal(alone.link.tight, null);
	assert.equal(decide(alone, COVER_MS).link.tight, true);
	const none = sized({T, A: watches});
	assert.equal(none.link.tight, true, 'nobody there converts');
	const page = {...GPU_SIZES, shrinks: false};
	const older = sized({G: {gpu: page, under: {T}}});
	decide(older, GRACE_MS - 1);
	assert.notEqual(older.link.tight, true);
	assert.equal(decide(older, 1).link.tight, true, 'a page from before sizes makes none smaller');
});

test('a stick the reports do not list, with somebody on the relay, is taken to be there', () => {
	const room = sized({G: {...G, under: {T}}}, {change: ({link}) => {
		link.no1440.add(77);
		link.viewers = 1;
	}});
	room.link.here.add(77);
	decide(room, 0);
	decide(room, SPARE_MS - 1);
	assert.equal(room.link.tight, false);
	assert.equal(decide(room, 1).link.tight, true);
	room.link.viewers = 0;
	const fine = sized({G: {...G, under: {T}}}, {change: ({link}) => { link.viewers = 1; }});
	assert.equal(decide(fine, SPARE_MS).link.tight, false, 'someone else is on it');
});

test('a picture held to 1080p grows once every stick has been under a converter for a while', () => {
	const room = sized({G: {...G, under: {T}}, A: watches}, held());
	assert.equal(room.late, null);
	assert.equal(decide(room, direct.SETTLE_MS - 1).link.tight, true);
	assert.equal(decide(room, 1).link.tight, false);
	// One elsewhere is moved there first.
	const moves = (tree, bars = () => false) => {
		const made = sized(tree, held());
		assert.equal(made.link.tight, true);
		return made.late ? made.said(made.late(bars)) : null;
	};
	assert.deepEqual(moves({T, G}), ['T', 'G']);
	assert.deepEqual(moves({A: {under: {T}}, G}), ['T', 'G']);
	assert.equal(moves({T, G}, () => true), null, 'something is against that place');
	assert.equal(moves({T: {...T, since: direct.SETTLE_MS - 1}, G}), null, 'it has just come');
	assert.equal(moves({T: {...T, moved: 1}, G}), null, 'it was moved lately');
	assert.deepEqual(moves({T, G: {...G, under: {X: watches, Y: watches}}, B: {}}), ['X', 'B'],
		'a full converter lets one go that gets the stream as sent elsewhere');
	assert.equal(moves({T, A: watches}), null, 'nobody converts');
	assert.equal(moves({T: {...T, full: false}, G}), null, 'it wants the small picture now');
});

test('what keeps a picture at 1080p', () => {
	const grows = (tree, more, change = () => {}) => {
		const room = sized(tree, held(more));
		change(room);
		decide(room);
		return !decide(room, direct.SETTLE_MS).link.tight;
	};
	const tree = {G: {...G, under: {T}}};
	assert.equal(grows(tree), true);
	assert.equal(grows(tree, {tightRest: {until: sim.clock + 60000, wait: 60000}}), false);
	assert.equal(grows({G: {...G, weak: true, under: {T}}}), false, 'a weak converter');
	assert.equal(grows(tree, {}, ({link}) => {
		link.no1440.add(77);
		link.here.add(77);
		link.viewers = 1;
	}), false, 'a stick on the relay');
	assert.equal(grows(tree, {}, ({link}) => {
		Object.assign(link.plan, {strong: false, plain: true, instead: 'av01', codec: 'avc1.64002a'});
	}), false, 'H.264 for a viewer that asked: that ends first');
	assert.equal(grows(tree, {}, ({link}) => {
		Object.assign(link.plan, {strong: false, codec: 'vp8'});
		link.strongWas = null;
	}), false, 'a codec nobody converts');
});

test('a picture that had to shrink again soon after it grew waits longer each time', () => {
	const room = sized({G: {...G, under: {T}}}, held()), {link} = room;
	const grow = () => {
		link.plan = {...link.plan, rung: at('1080p60'), width: 1920, height: 1080};
		decide(room);
		decide(room, direct.SETTLE_MS);
		assert.equal(link.tight, false);
		link.plan = {...link.plan, rung: BIG.rung, width: 2560, height: 1440};
	};
	// The converter stops offering: everyone is at 1080p at once.
	const shrink = () => {
		const caps = room.nodes.get(room.ids.G).caps;
		room.nodes.get(room.ids.G).caps = null;
		link.ableSeen = null;
		link.coverSeen = null;
		decide(room, 1000);
		room.nodes.get(room.ids.G).caps = caps;
		assert.equal(link.tight, true);
	};
	grow();
	shrink();
	assert.deepEqual(link.tightRest, {until: sim.clock + BROKEN_MS, wait: BROKEN_MS});
	sim.clock += BROKEN_MS;
	grow();
	shrink();
	assert.equal(link.tightRest.wait, 2 * BROKEN_MS);
	sim.clock += 2 * BROKEN_MS;
	grow();
	sim.clock += BROKEN_MS;
	shrink();
	assert.equal(link.tightRest, null, 'one that held for a minute is no such try');
	assert.equal(fullHd(BIG.rung), at('1080p60'));
});
