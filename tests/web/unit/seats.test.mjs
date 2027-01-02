// The sharer's seats (seats.js, with direct.js's `balance` and joins.js's `route`): seats go to
// viewers that pass the stream on rather than to whoever asked first, a freed seat is filled from
// below, and a viewer the stream reaches late gets one move. Each test is a room of room-sim.mjs,
// second by second, and asserts where everyone ends up.

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {afterEach, test} from 'node:test';

import {
	GPU, crossing, gets, join, kids, layout, level, makeRoom, part, picture, returns, run, second,
	sim, trouble,
} from './room-sim.mjs';

const direct = await import('../../../web/js/engine/direct.js');
const seats = await import('../../../web/js/engine/seats.js');
const {route} = await import('../../../web/js/engine/joins.js');
const capacity = await import('../../../web/js/engine/capacity.js');
const {links} = await import('../../../web/js/engine/state.js');
const {delayNeed} = await import('../../../web/js/engine/sync.js');
const {timing, wallNow} = await import('../../../web/js/engine/timing.js');

const uploads = await import('../../../web/js/engine/upload-check.js');

const {MAX_DIRECT, SHARER_FAN_OUT, TAKES} = direct;
const {
	DULL_MS, LATE_MS, LATE_REST_MS, SEAT_MS, SEAT_REST_MS, SWAP_MS, SWAP_REST_MS, UNDO_AFTER_MS,
	UNDO_GAIN_MS, UNDO_UNTIL_MS, swaps,
} = seats;

afterEach(() => {
	links.clear();
	capacity.forget();
});

const saver = {leaf: true};
const deepest = (room) => Math.max(...[...room.viewers.values()].map((viewer) => level(room, viewer)));
// Viewers join one after another, `gap` seconds apart.
const fill = (room, names, options = {}, gap = 1) => names.map((name) => {
	const viewer = join(room, name, options);
	run(room, gap);
	return viewer;
});
// Every seat holds a viewer with viewers of its own, no saver serves anyone, and nobody is on
// the relay or waiting.
const dealt = (room) => {
	const shown = `${picture(room)}\n${JSON.stringify(room.moves)}`;
	assert.deepEqual(trouble(room), [], shown);
	assert.equal(room.share.peers.size, SHARER_FAN_OUT, shown);
	for (const viewer of room.viewers.values()) {
		if (viewer.parent === 0) assert.ok(kids(room, viewer.id).length > 0, `${viewer.name}\n${shown}`);
		if (viewer.leaf) assert.equal(kids(room, viewer.id).length, 0, `${viewer.name}\n${shown}`);
	}
};
// The sharer never served more than MAX_DIRECT + 1, nor more than MAX_DIRECT for longer than
// SWAP_MS (`over` counts the seconds it was seen so, the first included).
const bounded = (room) => {
	assert.ok(room.most <= MAX_DIRECT + 1, `served ${room.most}`);
	assert.ok((room.overMost - 1) * 1000 <= SWAP_MS, `past MAX_DIRECT ${room.overMost} s`);
};
// Eight ordinary viewers join a second or two apart.
const eight = (room) => ['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7', 'N8'].map((name, at) => {
	const viewer = join(room, name);
	run(room, 1 + (at % 2));
	return viewer;
});

test('four savers first: the seats go to viewers that pass the stream on', () => {
	const room = makeRoom();
	fill(room, ['S1', 'S2', 'S3', 'S4'], saver);
	run(room, 15);
	eight(room);
	run(room, 120);
	dealt(room);
	assert.ok(deepest(room) <= 3, picture(room));
	bounded(room);
});

test('three savers first, then eight: three levels at most', () => {
	const room = makeRoom();
	fill(room, ['S1', 'S2', 'S3'], saver);
	run(room, 15);
	eight(room);
	run(room, 120);
	dealt(room);
	assert.ok(deepest(room) <= 3, picture(room));
	bounded(room);
});

test('only savers: the fifth gets the swap seat, is sent to the relay, and is not taken again', () => {
	const room = makeRoom();
	const first = fill(room, ['S1', 'S2', 'S3', 'S4'], saver);
	run(room, 15);
	const S5 = join(room, 'S5', saver);
	second(room);
	assert.equal(S5.parent, 0, 'the swap seat');
	assert.equal(room.share.peers.size, MAX_DIRECT + 1);
	run(room, SWAP_MS / 1000 + 2);
	assert.ok(room.relayed.has(S5.id), picture(room));
	assert.deepEqual(room.moves, [['S5', 'relay']]);
	for (const viewer of first) assert.equal(viewer.parent, 0, viewer.name);
	bounded(room);
	// Back after the sharer's own refusal (REFUSE_MS) and within DULL_MS: it waits, and the
	// sharer stays within MAX_DIRECT.
	run(room, direct.REFUSE_MS / 1000);
	assert.ok(sim.clock - room.share.seats.dull.get(S5.id) < 0, 'still dull');
	room.most = 0;
	returns(room, S5);
	run(room, 60);
	assert.ok(room.most <= MAX_DIRECT, `served ${room.most}`);
	assert.notEqual(S5.parent, 0);
	assert.deepEqual(room.moves, [['S5', 'relay']]);
	for (const viewer of first) assert.equal(viewer.parent, 0, viewer.name);
});

test('after a swap that came to nothing, nobody is taken past MAX_DIRECT for a while', () => {
	const room = makeRoom();
	fill(room, ['S1', 'S2', 'S3', 'S4'], saver);
	run(room, 15);
	join(room, 'S5', saver);
	run(room, SWAP_MS / 1000 + 2);
	assert.deepEqual(room.moves, [['S5', 'relay']]);
	const bouncedAt = sim.clock;
	// Another saver, never seen before, asks straight after: it goes to the relay as it would
	// without the swap seat, and the sharer sends no fifth copy.
	room.most = 0;
	const S6 = join(room, 'S6', saver);
	run(room, 5);
	assert.ok(room.relayed.has(S6.id), picture(room));
	assert.ok(room.most <= MAX_DIRECT, `served ${room.most}`);
	// Once the rest is over, one coming back is tried: it might have been a viewer that passes
	// the stream on.
	run(room, (bouncedAt + SWAP_REST_MS - sim.clock) / 1000 + 1);
	returns(room, S6);
	second(room);
	assert.equal(S6.parent, 0, picture(room));
	assert.equal(room.share.peers.size, MAX_DIRECT + 1);
	bounded(room);
});

test('a viewer that offered nothing only as it joined is not dull', () => {
	const room = makeRoom();
	const [A] = fill(room, ['A']);
	// Its first reports offer nothing (a page is not live yet), then it takes viewers.
	A.noRoom = true;
	run(room, SEAT_MS / 1000 - 3);
	A.noRoom = false;
	run(room, 3);
	assert.equal(room.share.seats.dull.has(A.id), false);
	// One that went a whole SEAT_MS offering nothing is.
	const [B] = fill(room, ['B'], saver);
	run(room, SEAT_MS / 1000 + 2);
	assert.ok(room.share.seats.dull.get(B.id) > sim.clock);
});

test('a viewer coming back from the relay gets the swap seat, and keeps a seat', () => {
	const room = makeRoom();
	fill(room, ['S1', 'S2', 'S3', 'S4'], saver);
	// It asks before the savers have sat idle for SEAT_MS: no swap seat yet, so the relay.
	const O = join(room, 'O');
	run(room, 5);
	assert.ok(room.relayed.has(O.id), picture(room));
	run(room, 15);
	returns(room, O);
	assert.equal(O.parent, 0, 'the swap seat');
	run(room, 60);
	const shown = `${picture(room)}\n${JSON.stringify(room.moves)}`;
	assert.deepEqual(trouble(room), [], shown);
	assert.equal(room.share.peers.size, SHARER_FAN_OUT, shown);
	assert.equal(O.parent, 0, shown);
	assert.equal(kids(room, O.id).length, 2, shown);
	bounded(room);
});

test('a freed seat is filled from below where that shortens the tree, never on a crept measure', () => {
	// Three in the seats, and `below` under A.
	const build = (below = ['D']) => {
		const room = makeRoom();
		const [A, B, C] = fill(room, ['A', 'B', 'C']);
		B.noRoom = C.noRoom = true;
		for (const viewer of fill(room, below)) assert.equal(viewer.parent, A.id, picture(room));
		run(room, 10);
		return {room, A, B, C};
	};
	const {room, C} = build();
	part(room, C);
	run(room, 10);
	assert.deepEqual(room.moves, [['D', 'sharer']], picture(room));
	assert.equal(deepest(room), 1, picture(room));
	// With two there, the other would stay on the second level: the room plays as late as
	// before, and the move would buy nothing.
	const two = build(['D', 'E']);
	part(two.room, two.C);
	run(two.room, 60);
	assert.deepEqual(two.room.moves, [], picture(two.room));
	assert.equal(two.room.share.peers.size, 2);
	// The seat is there for the next to join.
	const N = join(two.room, 'N');
	run(two.room, 5);
	assert.equal(N.parent, 0, picture(two.room));
	// D rises where it leaves one viewer on the deepest level, with a place for it two levels up,
	// which a lift then gives it: three levels become two. Where two would be left there whoever
	// rose, nobody does.
	for (const free of [true, false]) {
		const lift = makeRoom();
		const made = layout(lift, [['A', {}], ['B', {}], ['C', {}], ['D', {}], ['E', {}], ['F', {}],
			['G', {}], ...(free ? [] : [['H', {}], ['I', {}]])],
		{D: 'A', E: 'A', F: 'D', G: 'E', ...(free ? {} : {H: 'D', I: 'E'})});
		made.B.noRoom = made.C.noRoom = true;
		part(lift, made.C);
		run(lift, 60);
		const shown = `${picture(lift)}\n${JSON.stringify(lift.moves)}`;
		assert.equal(deepest(lift), free ? 2 : 3, shown);
		assert.deepEqual(lift.moves, free ? [['D', 'sharer'], ['G', 'A']] : [], shown);
	}
	// The sharer's measure has crept past what it was seen to send: only that crept part would
	// hold one more full-layer copy, so nobody is promoted.
	const crept = build();
	const bits = direct.layerBits(crept.room.share)[1];
	Object.assign(capacity.page, {upload: 4 * bits / capacity.SAFE, held: 2.5 * bits / capacity.SAFE,
		limitedAt: sim.clock});
	part(crept.room, crept.C);
	run(crept.room, 20);
	assert.deepEqual(crept.room.moves, [], picture(crept.room));
	assert.equal(crept.room.share.peers.size, 2);
});

test('a weak direct viewer gives up its seat only when someone can use it', () => {
	const room = makeRoom();
	const [A, B, W] = fill(room, ['A', 'B', 'W']);
	W.weakUntil = Infinity;
	// Two below the sharer that offer to take a viewer, and serve none.
	fill(room, ['X', 'D']);
	run(room, 30);
	assert.equal(W.parent, 0, 'nobody forwards below: it stays');
	assert.deepEqual(room.moves, []);
	// One of them comes to serve a viewer.
	A.noRoom = B.noRoom = true;
	const [F] = fill(room, ['F']);
	const forwarder = room.viewers.get(F.parent);
	assert.equal(level(room, forwarder), 2, picture(room));
	run(room, 30);
	let shown = `${picture(room)}\n${JSON.stringify(room.moves)}`;
	assert.equal(room.moves[0][0], 'W', shown);
	assert.ok(W.parent > 0, shown);
	assert.equal(kids(room, W.id).length, 0, shown);
	assert.equal(forwarder.parent, 0, shown);
	assert.equal(room.share.peers.size, SHARER_FAN_OUT, shown);
	// It recovers, and a seat comes free with nobody else below to fill it: it is not promoted
	// back within SEAT_REST_MS.
	W.weakUntil = 0;
	for (const viewer of [...room.viewers.values()]) {
		if (viewer.parent > 0 && viewer !== W) part(room, viewer);
	}
	const free = [...room.viewers.values()].find((viewer) => viewer.parent === 0
		&& viewer.id !== W.parent);
	part(room, free);
	run(room, 60);
	shown = `${picture(room)}\n${JSON.stringify(room.moves)}`;
	assert.ok(W.parent > 0, shown);
	assert.equal(room.share.peers.size, SHARER_FAN_OUT - 1, shown);
	// Once that time is over it is.
	run(room, SEAT_REST_MS / 1000);
	assert.equal(W.parent, 0, picture(room));
});

test('a late viewer moves once, to another forwarder, and never to the sharer', () => {
	const room = makeRoom();
	const [A, B, C] = fill(room, ['A', 'B', 'C']);
	B.noRoom = C.noRoom = true;
	const [L] = fill(room, ['L']);
	assert.equal(L.parent, A.id, picture(room));
	run(room, 10);
	B.noRoom = false;
	L.weakUntil = Infinity;
	run(room, LATE_MS / 1000 + 6);
	assert.equal(L.parent, B.id, picture(room));
	assert.deepEqual(room.moves, [['L', 'B']]);
	run(room, LATE_REST_MS / 1000 - 30);
	assert.deepEqual(room.moves, [['L', 'B']], 'once, while it stays late');
	// With no other place it stays: a place at its own level would make the tree deeper.
	const alone = makeRoom();
	const [A2, B2, C2] = fill(alone, ['A', 'B', 'C']);
	B2.noRoom = C2.noRoom = true;
	const [L2, M2] = fill(alone, ['L', 'M']);
	assert.equal(L2.parent, A2.id);
	assert.equal(M2.parent, A2.id);
	L2.weakUntil = Infinity;
	run(alone, 40);
	assert.deepEqual(alone.moves, [], picture(alone));
	// In a full tree no place above it has room: it takes one a level further, under another
	// source, and the tree is no deeper for it.
	const full = makeRoom();
	const all = fill(full, Array.from({length: 15}, (unused, at) => `V${at + 1}`));
	run(full, 10);
	assert.equal(deepest(full), 3, picture(full));
	// The one viewer watching through it leaves it first (a rescue), so it serves nobody.
	const late = all.find((viewer) => level(full, viewer) === 2);
	const was = late.parent;
	late.weakUntil = Infinity;
	run(full, LATE_MS / 1000 + 12);
	const shown = `${picture(full)}\n${JSON.stringify(full.moves)}`;
	assert.equal(kids(full, late.id).length, 0, shown);
	assert.equal(full.moves.filter(([name]) => name === late.name).length, 1, shown);
	assert.notEqual(late.parent, was, shown);
	assert.equal(level(full, late), 3, shown);
	assert.equal(deepest(full), 3, shown);
	assert.deepEqual(trouble(full), [], shown);
	// Still late long after that relief one level down, it stays where the relief took it: its
	// old place is free, but going back would be a second change of source that makes nothing in
	// the room better (`undoMove`). It is relieved no more.
	run(full, 120);
	const own = full.moves.filter(([name]) => name === late.name);
	assert.equal(own.length, 1, `${picture(full)}\n${JSON.stringify(full.moves)}`);
	assert.notEqual(late.parent, was, picture(full));
	assert.equal(level(full, late), 3, picture(full));
	// A late direct viewer is not relieved.
	const seat = makeRoom();
	const [X] = fill(seat, ['X', 'Y']);
	X.weakUntil = Infinity;
	run(seat, 40);
	assert.deepEqual(seat.moves, [], picture(seat));
});

// The slowest viewer in the room says it needs `need` ms of delay, as a NEED reaching the sharer
// does (timing.js), and a second goes by; for `seconds` seconds. A need counts for five.
const needing = (room, seconds, need) => {
	for (let at = 0; at < seconds; at++) {
		delayNeed(timing(room.share).delays, 7, need, wallNow());
		second(room);
	}
};
// A full tree three levels deep: A serves the late viewer L and M, B and C two each, and O1 one.
// Late for LATE_MS, L is relieved one level down, to a level-two viewer with room. With `need`,
// the room's slowest viewer needed that much delay (ms) all the while before the relief.
const lowered = (need) => {
	const room = makeRoom();
	const made = layout(room, [['A', {}], ['B', {}], ['C', {}], ['L', {}], ['M', {}], ['N1', {}],
		['N2', {}], ['O1', {}], ['O2', {}], ['Z', {}]],
	{L: 'A', M: 'A', N1: 'B', N2: 'B', O1: 'C', O2: 'C', Z: 'O1'});
	const pass = () => (need === undefined ? second(room) : needing(room, 1, need));
	for (let at = 0; at < 5; at++) pass();
	made.L.weakUntil = Infinity;
	for (let at = 0; at < 30 && made.L.parent === made.A.id; at++) pass();
	const shown = `${picture(room)}\n${JSON.stringify(room.moves)}`;
	assert.deepEqual(room.moves.map(([name]) => name), ['L'], shown);
	assert.equal(level(room, made.L), 3, shown);
	return {room, relievedAt: sim.clock, ...made};
};
const movesOf = (room, name) => room.moves.filter(([who]) => who === name).map(([, to]) => to);
const told = (room) => `${picture(room)}\n${JSON.stringify(room.moves)}`;

test('a late viewer relieved one level down that stays late stays where the relief took it', () => {
	// Nobody says what delay it needs: nothing shows the room would be better for a way back.
	const quiet = lowered();
	run(quiet.room, UNDO_UNTIL_MS / 1000 + 30);
	assert.equal(movesOf(quiet.room, 'L').length, 1, told(quiet.room));
	assert.notEqual(quiet.L.parent, quiet.A.id);
	assert.equal(quiet.room.share.seats.lowered.size, 0, 'forgotten after UNDO_UNTIL_MS');
	// The room's slowest viewer needs what it needed before the relief, or a little more: the
	// same, so L is spared a second change of source.
	for (const more of [0, -40, UNDO_GAIN_MS - 1]) {
		const same = lowered(320);
		needing(same.room, UNDO_UNTIL_MS / 1000 + 30, 320 + more);
		assert.equal(movesOf(same.room, 'L').length, 1, `${more}\n${told(same.room)}`);
		links.clear();
		capacity.forget();
	}
});

test('a relieved viewer goes back once the room has needed more delay since for LATE_MS', () => {
	const {room, relievedAt, A, L} = lowered(320);
	needing(room, UNDO_AFTER_MS / 1000 - 2, 320 + UNDO_GAIN_MS);
	assert.equal(movesOf(room, 'L').length, 1, 'not before UNDO_AFTER_MS');
	needing(room, 4, 320 + UNDO_GAIN_MS);
	assert.equal(L.parent, A.id, told(room));
	assert.ok(sim.clock - relievedAt >= UNDO_AFTER_MS, told(room));
	assert.equal(room.share.seats.lowered.has(L.id), false);
	// Still late, it is not relieved again within LATE_REST_MS, nor sent back again.
	needing(room, 120, 320 + UNDO_GAIN_MS);
	assert.equal(movesOf(room, 'L').length, 2, told(room));
});

test('more delay needed for less than LATE_MS in a row sends nobody back', () => {
	const {room} = lowered(320);
	// Nine seconds of it, a second without, again and again until the relief is forgotten.
	for (let at = 0; at < (UNDO_UNTIL_MS / 1000 + 30) / 10; at++) {
		needing(room, LATE_MS / 1000 - 1, 320 + 2 * UNDO_GAIN_MS);
		needing(room, 6, 320);
	}
	assert.equal(movesOf(room, 'L').length, 1, told(room));
});

test('the delay needed before a relief is the most of its last LATE_MS', () => {
	const room = makeRoom();
	const made = layout(room, [['A', {}], ['B', {}], ['C', {}], ['L', {}], ['M', {}], ['N1', {}],
		['N2', {}], ['O1', {}], ['O2', {}], ['Z', {}]],
	{L: 'A', M: 'A', N1: 'B', N2: 'B', O1: 'C', O2: 'C', Z: 'O1'});
	needing(room, 5, 300);
	made.L.weakUntil = Infinity;
	// It needed up to 400 ms in the seconds before the relief, and 320 when the relief came.
	for (let at = 0; at < 30 && made.L.parent === made.A.id; at++) {
		needing(room, 1, at === LATE_MS / 1000 - 3 ? 400 : 320);
	}
	assert.equal(level(room, made.L), 3, told(room));
	// 400 afterwards is no more than before, though it is 80 more than at the relief itself.
	needing(room, UNDO_UNTIL_MS / 1000 + 30, 400);
	assert.equal(movesOf(room, 'L').length, 1, told(room));
});

test('a relieved viewer left alone on the deepest level goes back, and the tree is shallower', () => {
	const {room, relievedAt, A, L, Z} = lowered();
	// Z, the only other viewer three levels down, leaves the room.
	run(room, 5);
	part(room, Z);
	run(room, LATE_MS / 1000 - 2);
	assert.equal(movesOf(room, 'L').length, 1, 'not before UNDO_AFTER_MS');
	run(room, (relievedAt + UNDO_AFTER_MS - sim.clock) / 1000 + 3);
	assert.equal(L.parent, A.id, told(room));
	assert.equal(deepest(room), 2, told(room));
	assert.deepEqual(trouble(room), [], told(room));
});

test('a relieved viewer that stops being late stays where the relief took it', () => {
	const {room, L} = lowered(320);
	L.weakUntil = sim.clock + 5000;
	// Even with the room needing more delay than before: the move cured what it was for.
	needing(room, UNDO_UNTIL_MS / 1000 + 10, 320 + 2 * UNDO_GAIN_MS);
	assert.equal(movesOf(room, 'L').length, 1, told(room));
});

test('a relieved viewer whose old place was taken stays, and after UNDO_UNTIL_MS for good', () => {
	const {room, relievedAt, A, L} = lowered(320);
	const worse = 320 + 2 * UNDO_GAIN_MS;
	// T takes the place L left under A.
	const T = join(room, 'T');
	if (T.parent === 0) direct.dropPeer(room.share, T.id);
	T.parent = A.id;
	needing(room, UNDO_AFTER_MS / 1000 + 10, worse);
	assert.equal(movesOf(room, 'L').length, 1, told(room));
	// The place comes free only once UNDO_UNTIL_MS have gone by: L stays.
	needing(room, (relievedAt + UNDO_UNTIL_MS - sim.clock) / 1000, worse);
	part(room, T);
	needing(room, 60, worse);
	assert.equal(movesOf(room, 'L').length, 1, told(room));
	assert.notEqual(L.parent, A.id);
});

test('a relief that took a viewer no further from the sharer is never undone', () => {
	const room = makeRoom();
	const {B, L} = layout(room, [['A', {}], ['B', {}], ['C', {}], ['L', {}], ['M', {}], ['N', {}]],
		{L: 'A', M: 'A', N: 'C'});
	needing(room, 5, 320);
	L.weakUntil = Infinity;
	needing(room, LATE_MS / 1000 + 6, 320);
	needing(room, UNDO_UNTIL_MS / 1000 + 30, 320 + 2 * UNDO_GAIN_MS);
	assert.deepEqual(movesOf(room, 'L'), ['B'], told(room));
	assert.equal(L.parent, B.id, told(room));
	assert.equal(room.share.seats.lowered.size, 0);
});

test('an idle saver on the small picture keeps out of a full-layer branch unless past MAX_DIRECT', () => {
	const small = {leaf: true, wants: false};
	// An ordinary surplus: the sharer serves MAX_DIRECT, the 4th a forwarder on the full layer.
	const room = makeRoom();
	const [S, A, B] = fill(room, ['S', 'A', 'B'], {});
	S.leaf = true;
	S.wants = false;
	A.noRoom = B.noRoom = true;
	run(room, 15);
	const [C] = fill(room, ['C']);
	run(room, 30);
	assert.equal(C.parent, 0, picture(room));
	assert.equal(S.parent, 0, `${picture(room)}\n${JSON.stringify(room.moves)}`);
	assert.ok(!room.moves.some(([name]) => name === 'S'));
	// A swap: a forwarder below the sharer, a saver on the small picture in a seat.
	const swap = makeRoom();
	const [T, P, Q] = fill(swap, ['T', 'P', 'Q'], {});
	T.leaf = true;
	T.wants = false;
	run(swap, 15);
	fill(swap, ['R', 'U']);
	P.noRoom = Q.noRoom = true;
	const [V] = fill(swap, ['V']);
	run(swap, 30);
	assert.equal(level(swap, V), 3, picture(swap));
	assert.equal(T.parent, 0, `${picture(swap)}\n${JSON.stringify(swap.moves)}`);
	assert.deepEqual(swap.moves, []);
	// Past MAX_DIRECT, a swap seat to resolve: it goes where there is room.
	const over = makeRoom();
	const four = fill(over, ['S1', 'S2', 'S3', 'S4'], small);
	run(over, 15);
	const [N] = fill(over, ['N']);
	run(over, 20);
	const shown = `${picture(over)}\n${JSON.stringify(over.moves)}`;
	assert.ok(four.some((viewer) => viewer.parent === N.id), shown);
	assert.ok(over.share.peers.size <= MAX_DIRECT, shown);
	bounded(over);
});

test('a promotion or a seat move never leaves a viewer without its codec, nor flips the room', () => {
	const plain = {plain: true};
	const watched = (room, seconds) => {
		for (let at = 0; at < seconds; at++) {
			second(room);
			assert.deepEqual(trouble(room), [], `${picture(room)}\n${JSON.stringify(room.moves)}`);
		}
		assert.equal(room.flips, 0, 'times the share changed codec');
		assert.equal(room.share.plan.strong, true);
	};
	// A seat comes free, and only a viewer with one of its own under it can make the tree
	// shallower by taking it. One that takes the share's codec does (`kind` {}); one that
	// watches through a converter, whom the sharer would send AV1, stays where it is.
	const freed = (kind) => {
		const room = makeRoom();
		const made = layout(room, [['A1', {caps: GPU}], ['A2', {}], ['A3', {}], ['X', kind],
			['Y', kind]], {X: 'A1', Y: 'X'});
		for (const one of [made.A1, made.A2, made.A3]) one.noRoom = true;
		part(room, made.A3);
		run(room, 3);
		room.flips = 0;
		watched(room, 60);
		return {room, ...made};
	};
	const strong = freed({});
	assert.deepEqual(strong.room.moves, [['X', 'sharer']], picture(strong.room));
	assert.equal(level(strong.room, strong.Y), 2);
	const covered = freed(plain);
	assert.deepEqual(covered.room.moves, [], picture(covered.room));
	for (const one of [covered.X, covered.Y]) {
		assert.equal(gets(covered.room, one).layer, 'conv', picture(covered.room));
	}
	// A saver holds a seat and a viewer below forwards: the saver makes way.
	const swap = makeRoom();
	const S = join(swap, 'S', saver);
	run(swap, 3);
	join(swap, 'A1', {caps: GPU});
	run(swap, 3);
	fill(swap, ['A2'], {}, 3);
	fill(swap, ['P1', 'P2'], plain, 3);
	fill(swap, ['A3', 'A4', 'A5', 'A6'], {}, 3);
	watched(swap, 60);
	assert.ok(S.parent > 0, picture(swap));
	assert.ok(swap.moves.some(([name]) => name === 'S'), JSON.stringify(swap.moves));
});

// A share link as the sharer's page holds it, serving `peers` ({id, flags} each: a reported
// direct viewer with nobody under it), with `idle` idle for a seat and `dull` lately idle.
const handBuilt = (peers, {idle = [], dull = []} = {}) => {
	const link = {id: 7001, role: 'share', state: 'live', peers: new Map(), refused: new Map(),
		plan: null, tree: true, named: new Map(), namings: 0, voice: false};
	for (const {id, flags = 0, open = true} of peers) {
		link.peers.set(id, {id, open, demoted: false, want: 0, since: sim.clock, asked: 0, named: 0,
			tree: [[id, 0, 0, flags]]});
	}
	const held = seats.seatsOf(link);
	held.idle = new Set(idle);
	for (const id of dull) held.dull.set(id, sim.clock + DULL_MS);
	links.set(link.id, link);
	return link;
};
const four = [{id: 1}, {id: 2}, {id: 3}, {id: 4}];

test('the swap seat is offered only while every seat is idle-held and nobody takes a viewer', () => {
	const now = sim.clock;
	assert.equal(swaps(handBuilt(four, {idle: [1]}), 9, now), true);
	assert.equal(swaps(handBuilt(four, {idle: []}), 9, now), false, 'nobody idle');
	assert.equal(swaps(handBuilt(four, {idle: [1], dull: [9]}), 9, now), false, 'a dull viewer');
	assert.equal(swaps(handBuilt(four.slice(1), {idle: [2]}), 9, now), true, 'SHARER_FAN_OUT');
	assert.equal(swaps(handBuilt(four.slice(2), {idle: [3]}), 9, now), false, 'a seat is free');
	const five = handBuilt([...four, {id: 5}], {idle: [1]});
	assert.equal(swaps(five, 9, now), false, 'past MAX_DIRECT already');
	const resting = handBuilt(four, {idle: [1]});
	resting.seats.restUntil = now + 1;
	assert.equal(swaps(resting, 9, now), false, 'a swap came to nothing lately');
	assert.equal(swaps(resting, 9, now + 1), true);
	const within = handBuilt(four.slice(1), {idle: [2]});
	within.seats.restUntil = now + 1;
	assert.equal(swaps(within, 9, now), true, 'the fourth seat is no swap past MAX_DIRECT');
	assert.equal(swaps(handBuilt([...four.slice(1), {id: 1, flags: TAKES}], {idle: [2]}), 9, now),
		false, 'a seat-holder takes viewers');
	assert.equal(swaps(handBuilt([...four.slice(1), {id: 1, open: false}], {idle: [2]}), 9, now),
		false, 'a seat-holder is still connecting');
	const deeper = handBuilt(four, {idle: [1]});
	deeper.peers.get(1).tree.push([5, 1, 0, TAKES]);
	assert.equal(swaps(deeper, 9, now), false, 'a viewer below takes viewers');
	const voice = handBuilt(four, {idle: [1]});
	voice.voice = true;
	assert.equal(swaps(voice, 9, now), false, 'a voice link');
	assert.equal(swaps({peers: new Map()}, 9, now), false, 'a link with no seats kept');
	// The viewer's own check found that it could not pass on even the small picture an idle one
	// gets: it would only sit in the seat.
	const channel = {}, says = (bits) => {
		uploads.answer(channel, 9);
		channel.onmessage({data: new Uint8Array([2, uploads.CHECK, uploads.TELL,
			capacity.fine(bits)]).buffer});
	};
	says(1000000);
	assert.equal(swaps(handBuilt(four, {idle: [1]}), 9, now), false, 'an uplink too small');
	assert.equal(swaps(handBuilt(four, {idle: [1]}), 10, now), true, 'nothing known of this one');
	says(9000000);
	assert.equal(swaps(handBuilt(four, {idle: [1]}), 9, now), true);
	uploads.resetChecks();
});

test('route gives the swap seat where it would wait or relay for want of a seat', () => {
	// A joiner that has waited its WAIT_MS, and one coming back from the relay past
	// SHARER_FAN_OUT.
	assert.equal(route(handBuilt(four, {idle: [1]}), 9, direct.WAIT_MS, false, false), 'direct');
	assert.equal(route(handBuilt(four, {idle: [1], dull: [9]}), 9, direct.WAIT_MS, false, false),
		'relay');
	assert.equal(route(handBuilt(four, {idle: [1]}), 9, 0, true, false), 'direct');
	assert.equal(route(handBuilt(four, {idle: [1], dull: [9]}), 9, 0, true, false), 'wait');
	assert.equal(route(handBuilt(four, {idle: []}), 9, 0, true, false), 'wait');
	// One coming back while the sharer serves SHARER_FAN_OUT, every seat idle-held: the slot it
	// would otherwise never take (after the forwarders, of which there are none).
	assert.equal(route(handBuilt(four.slice(1), {idle: [2]}), 9, 0, true, false), 'direct');
	assert.equal(route(handBuilt(four.slice(1), {idle: [2], dull: [9]}), 9, 0, true, false),
		'wait');
	// A blind viewer cannot reach the sharer: never the swap seat.
	assert.equal(route(handBuilt(four, {idle: [1]}), 9, direct.WAIT_MS, false, true), 'relay');
	assert.equal(route(handBuilt(four, {idle: [1]}), 9, 0, true, true), 'wait');
	// With MAX_DIRECT equal to SHARER_FAN_OUT (a test's lowered limits) a viewer coming back
	// reaches the swap seat after the forwarders: its own process, where those limits are set
	// before the engine loads.
	const script = `globalThis.__hywtMediaDirectLimit = 3;
		const {MAX_DIRECT, SHARER_FAN_OUT} = await import(${JSON.stringify(
		new URL('../../../web/js/engine/direct.js', import.meta.url).href)});
		const {route} = await import(${JSON.stringify(
		new URL('../../../web/js/engine/joins.js', import.meta.url).href)});
		const {seatsOf} = await import(${JSON.stringify(
		new URL('../../../web/js/engine/seats.js', import.meta.url).href)});
		const link = {id: 1, role: 'share', state: 'live', peers: new Map(), plan: null, tree: true,
			named: new Map(), namings: 0};
		for (const id of [1, 2, 3]) link.peers.set(id, {id, open: true, want: 0, since: 0,
			tree: [[id, 0, 0, 0]]});
		seatsOf(link).idle = new Set([1]);
		const dull = {...link, seats: {...link.seats, dull: new Map([[9, Infinity]])}};
		console.log(JSON.stringify([MAX_DIRECT, SHARER_FAN_OUT, route(link, 9, 0, true, false),
			route(dull, 9, 0, true, false)]));`;
	const out = execFileSync(process.execPath, ['--input-type=module', '-e', script],
		{encoding: 'utf8', timeout: 10000});
	assert.deepEqual(JSON.parse(out), [3, 3, 'direct', 'wait']);
});

// Viewers the room reaches only through its TURN server (direct.js's `heard`, joins.js's last
// resort). A room of an H.264 share whose viewers of `list` ([name, options] each) join three
// seconds apart (after `before(room)`), then `seconds` more in which the viewers on the relay
// try the direct route again every minute.
const T = {turn: true};
const turnRoom = (list, {seconds = 180, before = () => {}} = {}) => {
	links.clear();
	capacity.forget();
	const room = makeRoom({strong: false});
	before(room);
	const made = {};
	for (const [name, options] of list) {
		made[name] = join(room, name, options);
		run(room, 3);
	}
	for (let at = 0; at < seconds; at++) {
		second(room);
		if (at % 60 !== 59) continue;
		for (const viewer of room.viewers.values()) if (room.relayed.has(viewer.id)) returns(room, viewer);
	}
	return {room, ...made};
};
const named = (prefix, count, options = {}) =>
	Array.from({length: count}, (unused, at) => [`${prefix}${at + 1}`, options]);
// Everyone is in the tree: nobody on the relay or waiting.
const placed = (room) => {
	const shown = told(room);
	assert.deepEqual([...room.viewers.values()].filter((viewer) => viewer.parent < 0)
		.map((viewer) => viewer.name), [], shown);
	assert.equal(room.relayed.size, 0, shown);
	assert.equal(room.waiting.size, 0, shown);
};

test('a TURN-only viewer who joined first gives up its seat and passes the stream to nobody', () => {
	const {room, Tia} = turnRoom([['Tia', T], ...['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Flo', 'Gil']
		.map((name) => [name, {}])]);
	assert.deepEqual(crossing(room), {turn: 1, relay: 0, extra: 0}, told(room));
	assert.deepEqual(kids(room, Tia.id), [], told(room));
	placed(room);
	bounded(room);
});

test('newcomers go under viewers that cost nothing, deeper if they must', () => {
	// Twenty viewers, every fourth TURN-only: each crosses the server for its own stream alone.
	const {room} = turnRoom(Array.from({length: 20}, (unused, at) =>
		(at % 4 === 0 ? [`T${at + 1}`, T] : [`V${at + 1}`, {}])));
	assert.deepEqual(crossing(room), {turn: 5, relay: 0, extra: 0}, told(room));
	placed(room);
	bounded(room);
});

test('a room of TURN-only viewers is placed as it always was', () => {
	// The sharer reaches nobody directly, so it cannot tell who is behind the strict network.
	for (const count of [5, 20]) {
		const {room} = turnRoom(named('T', count, T));
		placed(room);
		assert.equal(room.flips, 0);
		assert.ok([...room.share.peers.values()].every((peer) => !peer.costly), told(room));
		bounded(room);
	}
});

test('a sharer behind the strict network changes nothing', (t) => {
	// Friends who reach each other then gather under one of them (friend.test.mjs), which is not
	// what this is about: no friend is tried here.
	globalThis.__hywtMediaNoFriend = true;
	t.after(() => delete globalThis.__hywtMediaNoFriend);
	for (const count of [8, 20]) {
		const list = named('V', count);
		const turned = turnRoom(list, {before: (room) => { room.sharerTurn = true; }});
		assert.ok([...turned.room.share.peers.values()].every((peer) => !peer.costly));
		// The same room with no TURN anywhere: nothing is costly there either.
		const plain = turnRoom(list);
		assert.equal(picture(turned.room), picture(plain.room));
		assert.deepEqual(turned.room.moves, plain.room.moves);
		assert.deepEqual(crossing(turned.room), {turn: 3, relay: 0, extra: 0}, told(turned.room));
	}
});

test('nobody is left on the relay while a costly forwarder has room', () => {
	// Three TURN-only seat-holders joined first, then ten viewers of which five are TURN-only.
	const {room} = turnRoom([...named('T', 3, T), ...Array.from({length: 10}, (unused, at) =>
		(at % 2 ? [`V${at + 1}`, {}] : [`U${at + 1}`, T]))], {seconds: 240});
	placed(room);
	bounded(room);
	// There the viewers that cost nothing always have room. Here the one the sharer reaches
	// directly has its saver on, so only costly forwarders are left: without the last resort
	// five of these six stayed on the relay for the whole four minutes.
	const strict = turnRoom([...named('T', 3, T), ['Vi', saver], ...named('U', 6, T)],
		{seconds: 240});
	placed(strict.room);
	bounded(strict.room);
	assert.deepEqual(kids(strict.room, strict.Vi.id), []);
});

test('viewers already under a TURN-only forwarder stay', () => {
	links.clear();
	capacity.forget();
	const room = makeRoom({strong: false});
	// Cy and Di, on TURN under Tia, reach no friend directly: else they would move to one
	// (friend.test.mjs).
	const {Tia, Cy, Di} = layout(room, [['Tia', T], ['Ann', {}], ['Bo', {}],
		['Cy', {apart: ['Ann', 'Bo', 'Di']}], ['Di', {apart: ['Ann', 'Bo']}]], {Cy: 'Tia', Di: 'Tia'});
	run(room, 120);
	assert.equal(Cy.parent, Tia.id, told(room));
	assert.equal(Di.parent, Tia.id, told(room));
	assert.deepEqual(room.moves.filter(([who]) => who === 'Cy' || who === 'Di'), [], told(room));
});
