// Rooms whose viewers do not all take the share's codec (cover.js, with direct.js's `balance`
// and joins.js's `route`): the share stays in its strong codec while converters cover those
// that need another, viewers are placed and moved so that they do, and the whole room in H.264
// is the fallback whenever they cannot. Each test is a room of room-sim.mjs, second by second.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {
	AV1, GPU, GPU_ALL, GPU_HEVC, H264, HEVC, codecOf, converted, drops, gets, join, makeRoom, part,
	layout, picture, returns, run, saver, second, sim, toRelay, trouble,
} from './room-sim.mjs';

const {KEEP_MS, SPARE_MS, strongOf} = await import('../../../web/js/engine/cover.js');
const {SHARER_FAN_OUT, WAIT_MS, maxDirect} = await import('../../../web/js/engine/direct.js');
const {route} = await import('../../../web/js/engine/joins.js');
const {rungWork} = await import('../../../web/js/engine/gpu.js');
const {DEFAULT} = await import('../../../web/js/engine/ladder.js');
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
// What converting the rooms' 1080p60 share takes of a GPU.
const HD60 = rungWork(DEFAULT);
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

test('a viewer that needs H.264 as a share starts waits for a converter, and is placed once', () => {
	// Everyone asks in the first second or two, before anybody's report says who converts. Placed
	// at once, such a viewer took a seat, turned the room to H.264 for seconds, was moved under the
	// converter, and left the seat to someone else's move.
	for (const order of [['A1', 'P1', 'A2', 'A3', 'A4'], ['P1', 'A2', 'A1', 'A3', 'A4']]) {
		const room = makeRoom(), made = {};
		room.share.here = new Set();
		const options = {A1: {caps: GPU}, P1: plain};
		const ids = Object.fromEntries(order.map((name, at) => [name, 900 + at]));
		for (const id of Object.values(ids)) room.share.here.add(id);
		room.share.cannot.set(ids.P1, AV1 | HEVC);
		for (const name of order) made[name] = join(room, name, {id: ids[name], ...options[name]});
		const seen = new Set();
		const took = until(room, 10, () => {
			seen.add(made.P1.parent);
			return gets(room, made.P1).layer === 'conv';
		});
		assert.ok(took <= 3, `${order}: covered after ${took} s\n${picture(room)}`);
		assert.deepEqual([...seen], [-1, made.A1.id], 'nowhere else before that');
		run(room, 60);
		settled(room);
		assert.deepEqual(room.moves, [], picture(room));
	}
});

test('a viewer that needs H.264 waits only while someone may yet turn out to convert', () => {
	const seat = (room, viewer) => until(room, 10, () => viewer.parent === 0);
	// Nobody can play the share's codec: there is nobody to wait for.
	const none = makeRoom();
	none.share.here = new Set([901, 902]);
	for (const id of none.share.here) none.share.cannot.set(id, AV1 | HEVC);
	const first = join(none, 'P1', {...plain, id: 901});
	assert.equal(first.parent, 0);
	join(none, 'P2', {...plain, id: 902});
	run(none, 5);
	assert.deepEqual(served(none), {P1: 'h264', P2: 'h264'});
	// Everyone has reported and nobody converts: no wait either.
	const said = makeRoom();
	fill(said, [['A1', {}], ['A2', {}]]);
	assert.equal(join(said, 'P1', plain).parent, 0);
	run(said, 5);
	assert.deepEqual(served(said), {A1: 'h264', A2: 'h264', P1: 'h264'});
	// One that joins with them learns it from their first reports.
	const fresh = makeRoom();
	join(fresh, 'A1');
	const late = join(fresh, 'P1', plain);
	assert.equal(late.parent, -1, 'A1 may convert');
	const took = seat(fresh, late);
	assert.ok(took >= 1 && took <= 2, `seated after ${took} s`);
	// One that never reports holds it up for WAIT_MS at most.
	const mute = makeRoom();
	join(mute, 'A1');
	const waits = join(mute, 'P1', plain);
	const {tree} = [...mute.share.peers.values()][0];
	assert.equal(tree, null);
	assert.equal(route(mute.share, waits.id, 0, false, false), 'wait');
	assert.equal(route(mute.share, waits.id, WAIT_MS - 1, false, false), 'wait');
	assert.equal(route(mute.share, waits.id, WAIT_MS, false, false), 'direct');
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
	// Weak for longer, P is rescued once G has been weak for LATE_MS. This half changed with
	// SPARE_MS (2026-12-20): P used to land where it had no codec it takes and the whole room went
	// to H.264 at once. Now it waits on the world layer as the sharer's own direct viewer (a seat
	// past the fan-out), the room keeps its codec while G may still recover, and only once
	// SPARE_MS have passed since P last had the conversion does the fallback come, as before.
	const long = build();
	run(long.room, 10);
	long.G.weakUntil = Infinity;
	const took = until(long.room, 30, () => long.P.parent !== long.G.id);
	assert.ok(took * 1000 >= LATE_MS && took < 20, `rescued after ${took} s`);
	assert.deepEqual(long.room.moves.map(([name]) => name), ['P']);
	assert.equal(long.P.parent, 0, `to the sharer's own seat\n${picture(long.room)}`);
	assert.equal(gets(long.room, long.P).layer, 'world');
	run(long.room, 5);
	assert.equal(long.room.share.plan.strong, true, 'the room keeps its codec while P waits');
	const held = took + 5 + until(long.room, 30, () => long.room.share.plan.plain);
	assert.ok(held * 1000 <= LATE_MS + SPARE_MS + 5000, `H.264 ${held} s after G turned weak`);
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

test('a conversion starts on the GPU with the least to do besides', () => {
	// D shares a 1080p60 screen of its own, E converts a 1080p60 one, and G one of half that.
	const work = {D: 1.25 * HD60, E: HD60, G: HD60 / 2};
	for (const order of [['D', 'E', 'G'], ['G', 'E', 'D'], ['E', 'G', 'D']]) {
		const room = makeRoom();
		const made = fill(room, order.map((name) => [name, {caps: GPU, elsewhere: work[name]}]));
		const P = join(room, 'P', plain);
		run(room, 10);
		settled(room);
		assert.equal(P.parent, made.G.id, `${order}\n${picture(room)}`);
		// The next one joins the conversion there is, rather than starting one on a second GPU.
		const Q = join(room, 'Q', plain);
		run(room, 30);
		assert.equal(Q.parent, made.G.id, `${order}\n${picture(room)}`);
		assert.deepEqual(room.moves, []);
	}
});

// E converts for P and Q and is `elsewhere` (or not); B and C take AV1; then G, a GPU that
// converts nothing (or does `other` besides), joins. `crowded`: G's upload (about 10 Mbit/s)
// holds one conversion of 6.16 but not two, so it has room for only one of them.
const busyRoom = ({elsewhere = true, crowded = false, other = 0} = {}) => {
	const room = makeRoom();
	const list = [['E', {caps: GPU, elsewhere}], ['B', {}], ['C', {}], ['P', plain], ['Q', plain]];
	const made = layout(room, list, {P: 'E', Q: 'E'});
	run(room, 10);
	settled(room);
	assert.deepEqual(room.moves, [], picture(room));
	made.G = join(room, 'G', {caps: GPU, elsewhere: other});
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

test('a sharer that converts another\'s screen hands it to a GPU with less to do, if it is worth it', () => {
	// The busier of the two GPUs ends up at least a quarter less loaded, or nobody is moved.
	for (const [elsewhere, other, moves] of [[1.25 * HD60, 0, true], [1.25 * HD60, HD60 / 2, true],
		[1.25 * HD60, HD60, false], [HD60, HD60, false], [HD60 / 4, 0, false]]) {
		const {room, E, G, P, Q} = busyRoom({elsewhere, other});
		run(room, 40);
		const shown = `${elsewhere / HD60} ${other / HD60}\n${picture(room)}\n${JSON.stringify(room.moves)}`;
		for (const viewer of [P, Q]) assert.equal(viewer.parent, moves ? G.id : E.id, shown);
		assert.equal(room.moves.filter(([name]) => name === 'P' || name === 'Q').length,
			moves ? 2 : 0, shown);
		settled(room);
	}
});

test('a converter that is not busy elsewhere never gives its viewers away so', () => {
	const {room, E, P, Q} = busyRoom({elsewhere: false});
	run(room, 40);
	const shown = `${picture(room)}\n${JSON.stringify(room.moves)}`;
	assert.equal(P.parent, E.id, shown);
	assert.equal(Q.parent, E.id, shown);
	settled(room);
});

// A viewer that loses its converter for a moment waits on the world layer (SPARE_MS). Each room:
// a 1080p60 share in AV1, the GPU G converting for P, whose browser has no AV1, and A and B (and
// `seats` more) taking AV1, run until settled. `extra` is laid out with them ([name, options]
// each, `under` saying who watches through whom).
const lost = ({seats = [], extra = [], under = {P: 'G'}} = {}) => {
	const room = makeRoom();
	const made = layout(room, [['G', {caps: GPU}], ['A', {}], ['B', {}],
		...seats.map((name) => [name, {}]), ['P', plain], ...extra], under);
	run(room, 20);
	assert.deepEqual(trouble(room), [], picture(room));
	assert.equal(room.share.plan.strong, true, picture(room));
	room.flips = 0;
	room.moves.length = 0;
	return {room, ...made};
};
// Plays `seconds` of `room`, `events[at]` before second `at` (counted from 1), and returns what
// each second ended with: whether the share was in its strong codec, how many the sharer
// served, and since when it has served past MAX_DIRECT (seats.js's `overAt`, 0 while it does
// not).
const spell = (room, seconds, events = {}) => {
	const log = [];
	for (let at = 1; at <= seconds; at++) {
		if (events[at]) events[at]();
		second(room);
		log.push({at, strong: room.share.plan.strong, serves: room.share.peers.size,
			over: room.share.seats ? room.share.seats.overAt : 0});
	}
	return log;
};
const firstPlain = (log) => (log.find((entry) => !entry.strong) || {at: Infinity}).at;
// The rooms of the tests below, each {room, log, who}: `who` the viewers by name.
const SPARE_SCENES = {
	// G drops to the relay for 11 s, one seat free (A) or none (B).
	A: () => {
		const made = lost();
		return {...made, log: spell(made.room, 45, {1: () => toRelay(made.room, made.G),
			12: () => returns(made.room, made.G)})};
	},
	B: () => {
		const made = lost({seats: ['C']});
		return {...made, log: spell(made.room, 45, {1: () => toRelay(made.room, made.G),
			12: () => returns(made.room, made.G)})};
	},
	// P itself is on the relay for 11 s (C), or 40 s (K).
	C: () => {
		const made = lost();
		return {...made, log: spell(made.room, 45, {1: () => toRelay(made.room, made.P),
			12: () => returns(made.room, made.P)})};
	},
	K: () => {
		const made = lost();
		return {...made, log: spell(made.room, 60, {1: () => toRelay(made.room, made.P),
			41: () => returns(made.room, made.P)})};
	},
	// The stream reaches G late by its own measure for 6 s (D) and 25 s (E), or G's source says
	// it is weak for 25 s (F) and for good (I).
	D: () => {
		const made = lost();
		return {...made, log: spell(made.room, 40, {1: () => Object.assign(made.G,
			{lateOwn: true, weakUntil: sim.clock + 6500})})};
	},
	E: () => {
		const made = lost();
		return {...made, log: spell(made.room, 60, {1: () => Object.assign(made.G,
			{lateOwn: true, weakUntil: sim.clock + 25500})})};
	},
	F: () => {
		const made = lost();
		return {...made, log: spell(made.room, 60, {1: () => { made.G.weakUntil = sim.clock + 25500; }})};
	},
	I: () => {
		const made = lost();
		return {...made, log: spell(made.room, 45, {1: () => { made.G.weakUntil = Infinity; }})};
	},
	// G leaves the room (G), or its GPU gives up for a minute (H).
	G: () => {
		const made = lost();
		return {...made, log: spell(made.room, 40, {1: () => part(made.room, made.G)})};
	},
	H: () => {
		const made = lost(), {caps} = made.G;
		return {...made, log: spell(made.room, 90, {1: () => { made.G.caps = null; },
			61: () => { made.G.caps = caps; }})};
	},
	// G watches through A while A, B, and C hold the seats, and drops to the relay for 11 s (J);
	// G on a seat drops so while P passes the stream to W, who has no AV1 either (L).
	J: () => {
		const made = lost({seats: ['C'], under: {G: 'A', P: 'G'}});
		return {...made, log: spell(made.room, 40, {1: () => toRelay(made.room, made.G),
			12: () => returns(made.room, made.G)})};
	},
	L: () => {
		const made = lost({extra: [['W', plain]], under: {P: 'G', W: 'P'}});
		return {...made, log: spell(made.room, 40, {1: () => toRelay(made.room, made.G),
			12: () => returns(made.room, made.G)})};
	},
	// N, with no AV1, joins while the room's only converter is on the relay: it never had one.
	N: () => {
		const room = makeRoom();
		const made = layout(room, [['G', {caps: GPU}], ['A', {}], ['B', {}]], {});
		run(room, 20);
		room.flips = 0;
		const log = spell(room, 30, {1: () => toRelay(room, made.G),
			3: () => { made.N = join(room, 'N', plain); }, 12: () => returns(room, made.G)});
		return {room, ...made, log};
	},
};
const shown = ({room}) => `${picture(room)}\n${JSON.stringify(room.moves)}`;

test('a converter back from the relay within SPARE_MS costs the room no codec change', () => {
	for (const name of ['A', 'B']) {
		const scene = SPARE_SCENES[name](), {room, G, P, log} = scene;
		assert.equal(room.flips, 0, `${name}\n${shown(scene)}`);
		assert.ok(log.every((entry) => entry.strong), name);
		assert.equal(gets(room, G).layer === 'relay', false, name);
		assert.equal(gets(room, P).by, G.id, `${name}: converted for again\n${shown(scene)}`);
		assert.deepEqual(trouble(room), [], `${name}\n${shown(scene)}`);
	}
	// Meanwhile P waits as the sharer's own direct viewer, on the world layer.
	const {room, G, P} = lost();
	toRelay(room, G);
	run(room, 3);
	assert.equal(P.parent, 0, picture(room));
	assert.equal(gets(room, P).layer, 'world');
	assert.equal(room.share.plan.strong, true);
	assert.ok(room.share.absorb);
});

test('a covered viewer on the relay holds its request for SPARE_MS', () => {
	const short = SPARE_SCENES.C();
	assert.equal(short.room.flips, 0, shown(short));
	assert.ok(short.log.every((entry) => entry.strong));
	assert.equal(gets(short.room, short.P).by, short.G.id, shown(short));
	// On the relay for 40 s: the plan turns plain once SPARE_MS have passed since P last had the
	// conversion, not before.
	const {log} = SPARE_SCENES.K(), at = firstPlain(log);
	assert.ok(at >= SPARE_MS / 1000 - 1 && at <= SPARE_MS / 1000 + 1, `H.264 at ${at} s`);
});

test('a converter that is converting carries on through a late spell', () => {
	const scene = SPARE_SCENES.D(), {room, G, P, log} = scene;
	assert.equal(room.flips, 0, shown(scene));
	assert.ok(log.every((entry) => entry.strong));
	assert.deepEqual(room.moves, [], shown(scene));
	assert.equal(gets(room, P).by, G.id);
});

test('a viewer rescued off a weak converter waits at the sharer and goes back', () => {
	for (const name of ['E', 'F']) {
		const scene = SPARE_SCENES[name](), {room, G, P, log} = scene;
		assert.equal(room.flips, 0, `${name}\n${shown(scene)}`);
		assert.ok(log.every((entry) => entry.strong), name);
		assert.deepEqual(room.moves, [['P', 'sharer'], ['P', 'G']], `${name}\n${shown(scene)}`);
		// Rescued at LATE_MS, to the sharer's own seat, past its fan-out.
		const at = log.findIndex((entry) => entry.serves > SHARER_FAN_OUT) + 1;
		assert.ok(at * 1000 >= LATE_MS && at * 1000 <= LATE_MS + 2000, `${name}: at ${at} s`);
		assert.equal(gets(room, P).by, G.id, `${name}\n${shown(scene)}`);
		assert.deepEqual(trouble(room), [], `${name}\n${shown(scene)}`);
	}
});

test('a converter that left the room is not waited for', () => {
	const {log} = SPARE_SCENES.G();
	assert.ok(firstPlain(log) <= 3, `H.264 at ${firstPlain(log)} s`);
});

test('one whose GPU gave up is not waited for', () => {
	const scene = SPARE_SCENES.H(), {log} = scene;
	assert.ok(firstPlain(log) <= 3, `H.264 at ${firstPlain(log)} s`);
	assert.deepEqual(trouble(scene.room), [], shown(scene));
});

test('the wait ends after SPARE_MS', () => {
	// G weak for good: P is rescued at LATE_MS and waits SPARE_MS from its last conversion.
	const scene = SPARE_SCENES.I(), {room, log} = scene, at = firstPlain(log);
	assert.ok(at * 1000 > SPARE_MS && at * 1000 <= LATE_MS + SPARE_MS + 1000, `H.264 at ${at} s`);
	assert.ok(log.slice(at - 1).every((entry) => !entry.strong), 'and it stays so');
	assert.equal(room.flips, 1);
	assert.deepEqual(trouble(room, false), [], shown(scene));
});

test('a returning converter is not kept waiting by the viewers that wait for it', () => {
	for (const name of ['J', 'L']) {
		const scene = SPARE_SCENES[name](), {room, G, P, log} = scene;
		assert.ok(log.some((entry) => entry.serves > SHARER_FAN_OUT), `${name}: P waits on a seat`);
		assert.equal(room.flips, 0, `${name}\n${shown(scene)}`);
		assert.ok(G.parent >= 0, `${name}: G is taken back\n${shown(scene)}`);
		assert.equal(gets(room, P).by, G.id, `${name}\n${shown(scene)}`);
		if (scene.W) assert.equal(gets(room, scene.W).by, G.id, `${name}\n${shown(scene)}`);
		assert.deepEqual(trouble(room), [], `${name}\n${shown(scene)}`);
	}
});

test('a waiting viewer never takes the sharer past MAX_DIRECT, and is no fourth seat for long', () => {
	for (const [name, play] of Object.entries(SPARE_SCENES)) {
		const scene = play(), {room, log} = scene;
		for (const entry of log) {
			assert.ok(entry.serves <= maxDirect(room.share), `${name} at ${entry.at} s`);
			assert.equal(entry.over, 0, `${name} at ${entry.at} s`);
		}
		const from = log.findIndex((entry) => entry.serves > SHARER_FAN_OUT);
		if (from < 0) continue;
		const back = log.findIndex((entry, at) => at > from && entry.serves <= SHARER_FAN_OUT);
		assert.ok(back > from && (back - from) * 1000 <= SPARE_MS + 10000,
			`${name}: past the fan-out from ${from + 1} s to ${back + 1} s\n${shown(scene)}`);
	}
});

test('a viewer that never had a converter turns the room at once', () => {
	// As before SPARE_MS: N has no conversion to wait for, so it is no reason to hold the codec.
	const scene = SPARE_SCENES.N(), {log} = scene, at = firstPlain(log);
	assert.ok(at >= 3 && at <= 3 + 3, `H.264 at ${at} s, N joined at 3 s`);
	assert.ok(log.slice(at - 1, 11).every((entry) => !entry.strong), shown(scene));
});

// A room whose page `name` hides for good at second 1 and is away from second 11 (AWAY_MS),
// laid out from `list` and `under`, after 30 s to settle.
const settledRoom = (list, under = {}) => {
	const room = makeRoom();
	const made = layout(room, list, under);
	run(room, 30);
	room.flips = 0;
	room.moves.length = 0;
	return {room, ...made};
};
const firstStrong = (log) => (log.find((entry) => entry.strong) || {at: Infinity}).at;

test('a hidden viewer without AV1 gives the room its codec back, and takes H.264 again when it shows', () => {
	const scenes = {
		seat: () => {
			// Vi waits for Ann and Bo to say whether they convert, then takes the third seat.
			const made = settledRoom([['Ann', {}], ['Bo', {}], ['Vi', plain]]);
			join(made.room, 'Cy');
			run(made.room, 5);
			return made;
		},
		under: () => settledRoom([['Ann', {}], ['Bo', {}], ['Cy', {}], ['Vi', plain]], {Vi: 'Ann'}),
		relay: () => {
			const made = settledRoom([['Ann', {}], ['Bo', {}], ['Cy', {}], ['Vi', plain]]);
			toRelay(made.room, made.Vi);
			run(made.room, 15);
			made.room.flips = 0;
			return made;
		},
	};
	for (const [name, make] of Object.entries(scenes)) {
		const {room, Vi} = make();
		const where = {seat: 0, under: room.viewers.get(Vi.parent)?.id, relay: -1}[name];
		assert.equal(Vi.parent, where, `${name}\n${picture(room)}`);
		assert.equal(room.share.plan.strong, false, `${name}: the room is in H.264 for Vi`);
		// Vi has been hidden for AWAY_MS: within the worker's hold on the last request, the room
		// is in AV1 again, and stays so for as long as Vi is away.
		Vi.away = true;
		const log = spell(room, 40), at = firstStrong(log);
		assert.ok(at <= 12, `${name}: AV1 at ${at} s\n${picture(room)}`);
		assert.ok(log.slice(at - 1).every((entry) => entry.strong), name);
		assert.equal(Vi.parent, where, `${name}: Vi stays where it is\n${picture(room)}`);
		// Shown again, it asks as before.
		Vi.away = false;
		const back = spell(room, 5);
		assert.ok(firstPlain(back) <= 2, `${name}: H.264 at ${firstPlain(back)} s`);
		// The relay is no trouble here: it is where this scene keeps Vi.
		assert.deepEqual(trouble(room, false), name === 'relay' ? ['Vi'] : [],
			`${name}\n${picture(room)}`);
	}
});

test('a hidden viewer that a converter covers costs the converter nothing', () => {
	const {room, Gus, Vi} = settledRoom([['Gus', {caps: GPU}], ['Ann', {}], ['Bo', {}],
		['Vi', plain]], {Vi: 'Gus'});
	assert.deepEqual(converted(room), {h264: 1}, picture(room));
	Vi.away = true;
	const log = spell(room, 30);
	assert.deepEqual(converted(room), {}, picture(room));
	assert.equal(Gus.makes, null, 'Gus converts nothing');
	Vi.away = false;
	const back = spell(room, 2);
	assert.equal(gets(room, Vi).by, Gus.id, picture(room));
	assert.deepEqual(converted(room), {h264: 1});
	assert.ok([...log, ...back].every((entry) => entry.strong), 'the share never left AV1');
	assert.equal(room.flips, 0);
	assert.deepEqual(room.moves, []);
});

test('a hidden forwarder and a hidden converter go on serving', () => {
	// Ann passes the stream on to Di and Ed, who watch; Ann's page is hidden.
	const forwarder = settledRoom([['Ann', {}], ['Bo', {}], ['Cy', {}], ['Di', {}], ['Ed', {}]],
		{Di: 'Ann', Ed: 'Ann'});
	forwarder.Ann.away = true;
	run(forwarder.room, 30);
	for (const viewer of [forwarder.Di, forwarder.Ed]) {
		assert.equal(viewer.parent, forwarder.Ann.id, picture(forwarder.room));
		assert.equal(codecOf(forwarder.room, viewer), 'av1', picture(forwarder.room));
	}
	assert.deepEqual(trouble(forwarder.room), [], picture(forwarder.room));
	assert.deepEqual(forwarder.room.moves, []);
	// Gus converts for Vi, who watches; Gus's page is hidden.
	const converter = settledRoom([['Gus', {caps: GPU}], ['Ann', {}], ['Bo', {}], ['Vi', plain]],
		{Vi: 'Gus'});
	converter.Gus.away = true;
	run(converter.room, 30);
	assert.equal(gets(converter.room, converter.Vi).by, converter.Gus.id, picture(converter.room));
	assert.deepEqual(trouble(converter.room), [], picture(converter.room));
	assert.deepEqual(converter.room.moves, []);
	assert.equal(converter.room.flips, 0);
});
