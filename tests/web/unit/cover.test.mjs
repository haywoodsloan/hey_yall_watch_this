// Rooms whose viewers do not all take the share's codec (cover.js, with direct.js's `balance`
// and joins.js's `route`): the share stays in its strong codec while converters cover those
// that need another, viewers are placed and moved so that they do, and the whole room in H.264
// is the fallback whenever they cannot. Each test is a room of room-sim.mjs, second by second.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {
	AV1, GPU, GPU_ALL, GPU_HEVC, H264, HEVC, codecOf, converted, drops, gets, join, makeRoom, part,
	layout, picture, run, saver, second, sim, trouble,
} from './room-sim.mjs';

const {KEEP_MS, strongOf} = await import('../../../web/js/engine/cover.js');
const {LATE_MS} = await import('../../../web/js/engine/seats.js');
const {forget} = await import('../../../web/js/engine/capacity.js');
const {links} = await import('../../../web/js/engine/state.js');

afterEach(() => {
	links.clear();
	forget();
});

// Viewers join `gap` seconds apart: [name, options] each. Returns them by name.
const fill = (room, list, gap = 2) => {
	const made = {};
	for (const [name, options] of list) {
		made[name] = join(room, name, options);
		run(room, gap);
	}
	return made;
};
const plain = {plain: true};
// What everyone gets: {name: codec}, a converter's stream marked with a star.
const served = (room) => Object.fromEntries([...room.viewers.values()].map((viewer) =>
	[viewer.name, codecOf(room, viewer) + (gets(room, viewer).layer === 'conv' ? '*' : '')]));
const count = (room, word) => Object.values(served(room)).filter((got) => got === word).length;
// Nobody is badly served, the share is in its strong codec, and it left it `flips` times.
const settled = (room, flips = 0) => {
	assert.deepEqual(trouble(room), [], picture(room));
	assert.equal(room.share.plan.strong, true, 'the share is in its strong codec');
	assert.equal(room.share.absorb, true);
	assert.equal(room.flips, flips, 'times the share changed codec');
};
// Seconds until `test(room)` holds, at most `most`.
const until = (room, most, test) => {
	for (let at = 0; at < most; at++) {
		if (test(room)) return at;
		second(room);
	}
	return test(room) ? most : Infinity;
};

test('half a room cannot play AV1: the share stays AV1 and converters serve the rest', () => {
	// Sloan's example (2026-12-17): ten viewers, half of them with H.264 only.
	const room = makeRoom();
	fill(room, [['A1', {caps: GPU}], ['P1', plain], ['A2', {caps: GPU}], ['P2', plain], ['A3', {}],
		['P3', plain], ['A4', {}], ['P4', plain], ['A5', {}], ['P5', plain]], 3);
	settled(room);
	assert.deepEqual(room.moves, [], 'everyone was placed well as they joined');
	assert.equal(count(room, 'av1'), 5);
	assert.equal(count(room, 'h264*'), 5);
	assert.deepEqual(converted(room), {h264: 5});
	assert.deepEqual(room.share.covered.length, 5);
	// One conversion serves all five: a place where one already runs comes before a converter
	// that would have to start one, so the second GPU stays idle.
	const converting = () => [...room.viewers.values()].filter((viewer) => viewer.makes)
		.map((viewer) => viewer.name);
	assert.deepEqual(converting(), ['A1']);
	run(room, 40);
	settled(room);
	assert.deepEqual(room.moves, [], 'and nothing moves once the room is covered');
	assert.deepEqual(converting(), ['A1']);
});

test('viewers that need H.264 came first: the room returns to AV1 once converters cover them', () => {
	const room = makeRoom();
	fill(room, [['P1', plain], ['P2', plain], ['P3', plain]]);
	assert.equal(room.share.plan.strong, false);
	assert.equal(room.share.plan.plain, true, 'H.264 for the whole room, as before converters');
	assert.equal(count(room, 'h264'), 3);
	fill(room, [['A1', {caps: GPU}], ['A2', {caps: GPU}]]);
	run(room, 40);
	settled(room, 2);
	assert.equal(count(room, 'av1'), 2);
	assert.equal(count(room, 'h264*'), 3);
});

test('a converter that turns its bandwidth saver on hands its viewers to another', () => {
	const room = makeRoom();
	const {A1} = fill(room, [['A1', {caps: GPU}], ['A2', {caps: GPU}], ['P1', plain], ['P2', plain]]);
	settled(room);
	saver(room, A1);
	run(room, 12);
	settled(room);
	assert.deepEqual(served(room), {A1: 'av1', A2: 'av1', P1: 'h264*', P2: 'h264*'});
	for (const name of ['P1', 'P2']) {
		const viewer = [...room.viewers.values()].find((one) => one.name === name);
		assert.equal(gets(room, viewer).by, [...room.viewers.values()]
			.find((one) => one.name === 'A2').id);
	}
});

test('a viewer that left its converter is not sent back to it on reports a second old', () => {
	const room = makeRoom();
	const {A1, P1} = fill(room, [['A1', {caps: GPU}], ['P1', plain]]);
	settled(room);
	assert.equal(P1.parent, A1.id);
	// A1's bandwidth saver goes on, and P1 asks the sharer before A1's next report says so: the
	// sharer still reads A1 as the place that covers P1.
	A1.leaf = true;
	drops(room, P1);
	assert.ok(!room.relayed.has(P1.id), 'not the relay while the sharer has a slot');
	assert.equal(P1.parent, 0, 'the sharer takes it itself');
	run(room, 3);
	assert.equal(room.share.plan.plain, true, 'and with no converter the room is in H.264');
	assert.deepEqual(served(room), {A1: 'h264', P1: 'h264'});
});

test('without a converter the whole room drops to H.264 at once', () => {
	// Sloan, 2026-12-17: "it should still be possible for the whole room to drop down to H.264
	// if there isn't a good or efficient AV1/H.264 transcode setup available."
	const room = makeRoom();
	fill(room, [['A1', {}]]);
	join(room, 'P1', plain);
	const took = until(room, 6, (now) => now.share.plan.plain);
	assert.ok(took <= 1, `fell back after ${took} s`);
	assert.ok(!room.share.absorb);
	assert.deepEqual(served(room), {A1: 'h264', P1: 'h264'});
	run(room, 30);
	assert.equal(room.share.plan.plain, true);
	assert.deepEqual(room.moves, []);
});

test('with stronger compression off nothing is covered, moved, or absorbed', () => {
	const room = makeRoom({strong: false});
	fill(room, [['A1', {caps: GPU}], ['P1', plain], ['A2', {}], ['P2', plain], ['A3', {}]]);
	run(room, 30);
	assert.deepEqual(room.moves, []);
	assert.equal(room.flips, 0);
	assert.ok(!room.share.absorb);
	assert.deepEqual(room.share.covered, []);
	assert.deepEqual(trouble(room, false), []);
	assert.equal(count(room, 'h264'), 5);
	assert.equal(room.share.told[2], 2, 'the worker hears of both plain requests, as ever');
});

test('a full room of AV1 viewers makes a place under its converter for one that needs H.264', () => {
	const room = makeRoom();
	fill(room, [['A1', {caps: GPU}], ...[2, 3, 4, 5, 6, 7, 8, 9].map((at) => [`A${at}`, {}])]);
	settled(room);
	const P1 = join(room, 'P1', plain);
	const took = until(room, 20, (now) => gets(now, P1).layer === 'conv');
	assert.ok(took <= 10, `covered after ${took} s`);
	run(room, 10);
	settled(room);
	assert.equal(served(room).P1, 'h264*');
	assert.equal(count(room, 'av1'), 9);
	assert.ok(room.moves.length <= 2, JSON.stringify(room.moves));
});

test('a viewer that falls behind on AV1 is moved under a converter, not the room to H.264', () => {
	const room = makeRoom();
	const {A1, A5} = fill(room, [['A1', {}], ['A2', {caps: GPU}], ['A3', {}], ['A4', {}], ['A5', {}]]);
	settled(room);
	A5.takes = 0;
	run(room, 12);
	assert.deepEqual(trouble(room), [], picture(room));
	assert.equal(room.flips, 0);
	assert.equal(served(room).A5, 'h264*');
	// A direct viewer of the sharer's too: it goes under the converter with nobody harmed.
	A1.takes = 0;
	run(room, 12);
	assert.deepEqual(trouble(room), [], picture(room));
	assert.equal(room.flips, 0);
	assert.equal(served(room).A1, 'h264*');
	assert.equal(count(room, 'av1'), 3);
});

test('a converter leaves: another covers its viewers without a fallback', () => {
	const room = makeRoom();
	const {A1} = fill(room, [['A1', {caps: GPU}], ['P1', plain], ['A2', {caps: GPU}], ['P2', plain],
		['A3', {}], ['P3', plain]]);
	settled(room);
	part(room, A1);
	run(room, 14);
	settled(room);
	assert.equal(count(room, 'h264*'), 3);
	assert.equal(count(room, 'av1'), 2);
});

test('the only converter leaves: H.264 for everyone until another joins', () => {
	const room = makeRoom();
	const {A1} = fill(room, [['A1', {caps: GPU}], ['P1', plain], ['A2', {}], ['P2', plain]]);
	settled(room);
	part(room, A1);
	const took = until(room, 8, (now) => now.share.plan.plain);
	assert.ok(took <= 3, `fell back after ${took} s`);
	run(room, 8);
	assert.deepEqual(trouble(room, false), [], picture(room));
	assert.equal(count(room, 'h264'), 3);
	join(room, 'A9', {caps: GPU});
	const back = until(room, 30, (now) => now.share.plan.strong);
	assert.ok(back <= 15, `AV1 again after ${back} s`);
	run(room, 15);
	settled(room, 2);
	assert.equal(count(room, 'h264*'), 2);
});

test('pages from before converters are covered by what their sources say of them', () => {
	const room = makeRoom();
	fill(room, [['A1', {caps: GPU}], ['O1', {plain: true, old: true}], ['A2', {}],
		['O2', {plain: true, old: true}]]);
	run(room, 10);
	settled(room);
	assert.deepEqual(served(room), {A1: 'av1', O1: 'h264*', A2: 'av1', O2: 'h264*'});
});

test('a share the world layer already carries is never converted', () => {
	const room = makeRoom({width: 1280, height: 720, rung: 5});
	fill(room, [['A1', {caps: GPU}], ['P1', plain], ['A2', {}]]);
	run(room, 10);
	assert.equal(room.share.plan.plain, true);
	assert.deepEqual(converted(room), {});
	assert.deepEqual(trouble(room, false), []);
});

test('a GPU that does not encode the share\'s rung converts to the next one down', () => {
	const room = makeRoom({width: 2560, height: 1440, rung: 0});
	const {A1} = fill(room, [['A1', {caps: {dec: AV1, enc: {[H264]: 0xfe}}}], ['P1', plain],
		['A2', {}]]);
	run(room, 10);
	settled(room);
	assert.equal(served(room).P1, 'h264*');
	assert.deepEqual(A1.makes, {codec: H264, rung: 1});
});

test('one converter serves eight viewers that need H.264 through each other', () => {
	const room = makeRoom();
	fill(room, [['A1', {caps: GPU}], ...[1, 2, 3, 4, 5, 6, 7, 8].map((at) => [`P${at}`, plain])]);
	run(room, 20);
	settled(room);
	assert.equal(count(room, 'h264*'), 8);
	assert.deepEqual(room.moves, []);
});

test('an AV1 share reaches HEVC-only viewers in HEVC and an H.264-only viewer in H.264', () => {
	// S: plays HEVC but not AV1 (most Safari). F: neither.
	const room = makeRoom();
	fill(room, [['A1', {caps: GPU_HEVC}], ['S1', {takes: HEVC}], ['A2', {caps: GPU_HEVC}],
		['S2', {takes: HEVC}], ['A3', {}], ['F1', plain], ['S3', {takes: HEVC}]], 3);
	run(room, 60);
	settled(room);
	assert.deepEqual(converted(room), {hevc: 3, h264: 1});
	const got = served(room);
	for (const name of ['S1', 'S2', 'S3']) assert.equal(got[name], 'hevc*');
	assert.equal(got.F1, 'h264*');
	assert.equal(count(room, 'av1'), 3);
	assert.ok(room.moves.length <= 2, JSON.stringify(room.moves));
});

test('one converter makes one stream: HEVC until a viewer under it needs H.264', () => {
	const room = makeRoom();
	fill(room, [['A1', {caps: GPU_HEVC}], ['S1', {takes: HEVC}], ['S2', {takes: HEVC}]], 3);
	settled(room);
	assert.deepEqual(converted(room), {hevc: 2});
	fill(room, [['F1', plain]], 3);
	run(room, 40);
	settled(room);
	assert.deepEqual(converted(room), {h264: 3});
});

test('an HEVC share is converted to H.264, or to AV1 where the converter\'s GPU encodes it', () => {
	// F: plays AV1 but not HEVC (Firefox). X: neither.
	const room = makeRoom({codec: 'hvc1'});
	fill(room, [['C1', {caps: GPU}], ['F1', {takes: AV1}], ['C2', {}], ['F2', {takes: AV1}],
		['X1', plain]], 3);
	settled(room);
	assert.deepEqual(converted(room), {h264: 3});
	assert.equal(count(room, 'hevc'), 2);
	const newer = makeRoom({codec: 'hvc1'});
	fill(newer, [['C1', {caps: GPU_ALL}], ['F1', {takes: AV1}], ['C2', {}], ['F2', {takes: AV1}]], 3);
	settled(newer);
	assert.deepEqual(converted(newer), {av1: 2});
});

test('an HEVC share that turns to H.264 for text keeps its room covered for the way back', () => {
	const room = makeRoom({codec: 'hvc1'});
	fill(room, [['C1', {caps: GPU}], ['F1', {takes: AV1}], ['C2', {}]], 3);
	settled(room);
	// The picture turns to text: the sharer's own plan is H.264 for everyone, and no viewer's
	// request for a plain codec is passed to the worker, which would hold the room there.
	room.text = true;
	for (let at = 0; at < 15; at++) {
		second(room);
		assert.equal(room.share.plan.strong, false);
		assert.equal(room.share.plan.plain, false);
		assert.equal(room.share.absorb, true, `absorbed ${at} s into the text`);
		assert.deepEqual(trouble(room, false), []);
	}
	assert.equal(count(room, 'h264'), 3);
	// Moving pictures again: HEVC at once, and its converter with it.
	room.text = false;
	second(room);
	settled(room, 2);
	assert.deepEqual(served(room), {C1: 'hevc', F1: 'h264*', C2: 'hevc'});
	assert.deepEqual(room.moves, []);
});

test('an AV1 share of text is never converted to HEVC', () => {
	const room = makeRoom();
	room.text = true;
	fill(room, [['A1', {caps: GPU_HEVC}], ['S1', {takes: HEVC}], ['A2', {}]], 3);
	settled(room);
	assert.deepEqual(converted(room), {h264: 1});
	room.text = false;
	run(room, 30);
	settled(room);
	assert.deepEqual(converted(room), {hevc: 1});
});

test('a share is read as strong while its plan is, is held from it, or was within KEEP_MS', () => {
	const plan = (more) => ({link: {plan: {alias: false, strong: false, plain: false, ...more}}});
	const now = sim.clock;
	assert.equal(strongOf(plan({strong: true, codec: 'av01'}).link, now), AV1);
	assert.equal(strongOf(plan({strong: true, codec: 'hvc1'}).link, now), HEVC);
	assert.equal(strongOf(plan({plain: true, instead: 'hvc1'}).link, now), HEVC);
	assert.equal(strongOf(plan({plain: true}).link, now), AV1, 'a plan that names none held AV1');
	assert.equal(strongOf(plan({}).link, now), 0);
	assert.equal(strongOf({plan: null}, now), 0);
	assert.equal(strongOf(plan({strong: true, codec: 'av01', alias: true}).link, now), 0);
	const was = plan({}).link;
	was.strongWas = {codec: HEVC, at: now - KEEP_MS + 1};
	assert.equal(strongOf(was, now), HEVC);
	was.strongWas.at = now - KEEP_MS;
	assert.equal(strongOf(was, now), 0);
});

test('a viewer covered through one that takes AV1 is never moved to a place still under it', () => {
	// X takes AV1 and gets the conversion for P and Q under it. The converter G is full, so the
	// only other place that covers P is Q, under that same X: no better for X. Instead a place is
	// made under G (Y, which takes AV1, makes way), P goes there, and then Q under P.
	const room = makeRoom();
	layout(room, [['G', {caps: GPU}], ['B', {}], ['C', {}], ['X', {}], ['Y', {}], ['P', plain],
		['Q', plain]], {X: 'G', Y: 'G', P: 'X', Q: 'X'});
	run(room, 40);
	const shown = `${picture(room)}\n${JSON.stringify(room.moves)}`;
	assert.deepEqual(room.moves, [['Y', 'B'], ['P', 'G'], ['Q', 'P']], shown);
	assert.equal(served(room).X, 'av1', shown);
	assert.deepEqual(trouble(room), [], shown);
	assert.equal(room.flips, 0, shown);
});

test('a converter that stumbles keeps its viewers; one weak for LATE_MS loses them', () => {
	// P needs H.264 and only the converter G covers it: B and C would leave it without a codec.
	const build = () => {
		const room = makeRoom();
		return {room, ...layout(room, [['G', {caps: GPU}], ['B', {}], ['C', {}], ['P', plain]],
			{P: 'G'})};
	};
	const short = build();
	run(short.room, 10);
	settled(short.room);
	short.G.weakUntil = sim.clock + LATE_MS - 4000;
	run(short.room, 30);
	assert.equal(short.P.parent, short.G.id, picture(short.room));
	assert.deepEqual(short.room.moves, []);
	settled(short.room);
	// Weak for longer, P is rescued to a place without its codec all the same: being live comes
	// first, and the whole room in H.264 is the fallback.
	const long = build();
	run(long.room, 10);
	long.G.weakUntil = Infinity;
	const took = until(long.room, 30, () => long.P.parent !== long.G.id);
	assert.ok(took * 1000 >= LATE_MS && took < 20, `rescued after ${took} s`);
	assert.deepEqual(long.room.moves.map(([name]) => name), ['P']);
	run(long.room, 5);
	assert.deepEqual(trouble(long.room, false), [], picture(long.room));
	assert.equal(long.room.share.plan.strong, false, 'H.264 for the whole room');
});

test('in a room already in H.264 a stumbling converter loses its viewers at once', () => {
	// Z needs H.264 and nothing covers it (the converter G is full of P and Q, which need it
	// too and pass the stream to nobody), so the whole room is in H.264. A stumble at G then
	// costs nobody a codec, and its viewers leave it without waiting LATE_MS.
	const room = makeRoom();
	const alone = {plain: true, leaf: true};
	const {G, P, Q} = layout(room, [['G', {caps: GPU}], ['B', {}], ['C', {}], ['P', alone],
		['Q', alone], ['Z', plain]], {P: 'G', Q: 'G', Z: 'B'});
	run(room, 15);
	assert.equal(room.share.plan.strong, false, picture(room));
	G.weakUntil = sim.clock + 8000;
	const took = until(room, 8, () => P.parent !== G.id || Q.parent !== G.id);
	assert.ok(took * 1000 < LATE_MS, `rescued after ${took} s\n${picture(room)}`);
});

test('a viewer that needs H.264 goes to an idle GPU before one busy with another screen', () => {
	// E's page already converts another sharer's screen (its report says ELSE); G's converts
	// nothing. Whichever joined first, P starts its conversion on G.
	for (const order of [['E', 'G'], ['G', 'E']]) {
		const room = makeRoom();
		const options = {E: {caps: GPU, elsewhere: true}, G: {caps: GPU}};
		const made = fill(room, [...order.map((name) => [name, options[name]]), ['B', {}]]);
		const P = join(room, 'P', plain);
		run(room, 10);
		settled(room);
		assert.equal(P.parent, made.G.id, `${order}\n${picture(room)}`);
		assert.deepEqual(room.moves, []);
	}
	// With only E in the room, it converts both screens.
	const room = makeRoom();
	const {E} = fill(room, [['E', {caps: GPU, elsewhere: true}], ['B', {}]]);
	const P = join(room, 'P', plain);
	run(room, 10);
	settled(room);
	assert.equal(P.parent, E.id, picture(room));
	assert.equal(served(room).P, 'h264*');
});

// E converts for P and Q and is `elsewhere` (or not); B and C take AV1; then G, a GPU that
// converts nothing, joins. `crowded`: G's upload (about 10 Mbit/s) holds one conversion of
// 6.16 but not two, so it has room for only one of them.
const busyRoom = ({elsewhere = true, crowded = false} = {}) => {
	const room = makeRoom();
	const list = [['E', {caps: GPU, elsewhere}], ['B', {}], ['C', {}], ['P', plain], ['Q', plain]];
	const made = layout(room, list, {P: 'E', Q: 'E'});
	run(room, 10);
	settled(room);
	assert.deepEqual(room.moves, [], picture(room));
	made.G = join(room, 'G', {caps: GPU});
	if (crowded) made.G.fineUp = 135;
	return {room, ...made};
};

test('a converter busy with another screen hands its viewers to an idle one, all of them', () => {
	const {room, E, G, P, Q} = busyRoom();
	const moved = [];
	for (let at = 0; at < 40; at++) {
		second(room);
		assert.deepEqual(trouble(room), [], `${at} s\n${picture(room)}`);
		moved.push(room.moves.length);
	}
	const shown = `${picture(room)}\n${JSON.stringify(room.moves)}`;
	assert.equal(P.parent, G.id, shown);
	assert.equal(Q.parent, G.id, shown);
	assert.equal(E.makes, null, 'E converts nothing for this screen any more');
	assert.deepEqual(room.moves.filter(([name]) => name === 'P' || name === 'Q').sort(),
		[['P', 'G'], ['Q', 'G']], shown);
	assert.ok(moved.every((count, at) => !at || count - moved[at - 1] <= 1), 'one move a turn');
	assert.equal(room.flips, 0);
	settled(room);
});

test('a busy converter keeps its viewers where the idle one has room for only one of them', () => {
	const {room, E, P, Q} = busyRoom({crowded: true});
	run(room, 40);
	const shown = `${picture(room)}\n${JSON.stringify(room.moves)}`;
	assert.equal(P.parent, E.id, shown);
	assert.equal(Q.parent, E.id, shown);
	assert.deepEqual(room.moves.filter(([name]) => name === 'P' || name === 'Q'), [], shown);
	settled(room);
});

test('a converter that is not busy elsewhere never gives its viewers away so', () => {
	const {room, E, P, Q} = busyRoom({elsewhere: false});
	run(room, 40);
	const shown = `${picture(room)}\n${JSON.stringify(room.moves)}`;
	assert.equal(P.parent, E.id, shown);
	assert.equal(Q.parent, E.id, shown);
	settled(room);
});
