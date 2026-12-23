// The calm planned moves (direct.js's `balance`): a lift is made only where the deepest level
// can empty, and a viewer a planned move took from a source is not put back under it by a peak
// move, a lift, or a late cover move within BACK_MS. Each test is a room of room-sim.mjs, its
// tree laid out by hand, second by second.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {GPU, ask, converted, kids, layout, makeRoom, picture, run, sim, trouble} from './room-sim.mjs';

const direct = await import('../../../web/js/engine/direct.js');
const capacity = await import('../../../web/js/engine/capacity.js');
const {links} = await import('../../../web/js/engine/state.js');

const {BACK_MS} = direct;

afterEach(() => {
	links.clear();
	capacity.forget();
});

const plain = {plain: true};
const shown = (room) => `${picture(room)}\n${JSON.stringify(room.moves)}`;

// Two viewers that need H.264 at the deepest level, under one fed a conversion: the only place
// two levels up that covers either is under the converter C, with room for one.
const deepPair = (bConverts) => {
	const room = makeRoom();
	const made = layout(room, [['A', {caps: GPU}], ['B', bConverts ? {caps: GPU} : {}],
		['C', {caps: GPU}], ['Q', plain], ['X', {}], ['P1', plain], ['P2', plain], ['R', plain],
		...(bConverts ? [['S', plain]] : [])],
	{Q: 'A', X: 'A', P1: 'Q', P2: 'Q', R: 'C', ...(bConverts ? {S: 'B'} : {})});
	return {room, ...made};
};

test('a lift is made only where every viewer at the deepest level has a place of its own', () => {
	// One place for two: lifting one would leave the level as deep as it was.
	const one = deepPair(false);
	run(one.room, 30);
	assert.deepEqual(one.room.moves, [], shown(one.room));
	// A place for each: the first goes, and then the second.
	const two = deepPair(true);
	run(two.room, 30);
	const lifted = two.room.moves.filter(([name]) => name === 'P1' || name === 'P2');
	assert.equal(lifted.length, 2, shown(two.room));
	assert.deepEqual(lifted.map(([, to]) => to).sort(), ['B', 'C'], shown(two.room));
});

test('the places of a lift are dealt so that every deepest viewer gets one', () => {
	// The deepest viewers L1 and L2, B and C with room for one each: L1 may take either, L2 only
	// B, which ranks first. Dealt one by one, L1 would take B and leave L2 nothing.
	const room = makeRoom();
	const made = layout(room, [['A', {}], ['B', {}], ['C', {}], ['D', {}], ['E', {}],
		['L1', {}], ['L2', {}], ['F', {}], ['G', {}]],
	{D: 'A', E: 'A', L1: 'D', L2: 'D', F: 'B', G: 'C'});
	// Read as `balance` would, before it has had the time to lift anyone itself.
	run(room, 2);
	assert.deepEqual(room.moves, [], shown(room));
	const now = sim.clock, link = room.share;
	const {nodes, branches, deepest} = direct.survey(link, now);
	const bits = direct.layerBits(link);
	const parents = new Map([...nodes.values()].map((node) => [node.id, node.parent]));
	let sharer = 0;
	for (const branch of branches) sharer += bits[direct.branchNeeds(branch)];
	const seen = new Map([...nodes.keys()].map((id) => [id, {since: -Infinity}]));
	const given = {link, nodes, deepest, bits, sharer, seen, moved: new Map(), now, parents};
	Object.assign(given, capacity.loads(given));
	const {C, L1, L2} = made;
	given.veto = (node, target) => node.id === L2.id && target.id === C.id;
	const move = capacity.liftMove(given);
	assert.ok(move, 'a lift');
	assert.equal(move.node.id, L1.id);
	assert.equal(move.target.id, C.id, 'L1 is dealt C, so that L2 keeps B');
	// Neither may take C: one place for two, no lift.
	given.veto = (node, target) => target.id === C.id;
	assert.equal(capacity.liftMove(given), null);
});

// A room where a lift takes L from under D: the sharer's A serves D and E, D serves L, and B
// has room two levels up; so does C, serving one viewer, while `cFree`, and else it serves two.
const liftRoom = (cFree) => {
	const room = makeRoom();
	const made = layout(room, [['A', {}], ['B', {}], ['C', {}], ['D', {}], ['E', {}], ['L', {}],
		['Y1', {}], ...(cFree ? [] : [['Y2', {}]])],
	{D: 'A', E: 'A', L: 'D', Y1: 'C', ...(cFree ? {} : {Y2: 'C'})});
	return {room, ...made};
};

test('a lift never puts a viewer back under the source a planned move took it from lately', () => {
	const {room, B, D, L} = liftRoom(false);
	run(room, 1);
	room.share.cameFrom.set(L.id, {from: B.id, above: 0, at: sim.clock});
	run(room, 30);
	assert.deepEqual(room.moves, [], shown(room));
	// Once BACK_MS have gone by it may.
	run(room, BACK_MS / 1000);
	assert.deepEqual(room.moves, [['L', 'B']], shown(room));
	// The move itself is kept: L came from D.
	assert.equal(room.share.cameFrom.get(L.id).from, D.id);
	// With another place it takes that one, its second choice.
	const other = liftRoom(true);
	run(other.room, 1);
	other.room.share.cameFrom.set(other.L.id, {from: other.B.id, above: 0, at: sim.clock});
	run(other.room, 30);
	assert.deepEqual(other.room.moves, [['L', 'C']], shown(other.room));
});

test('the guard ends once the source the viewer was taken from has itself moved', () => {
	// B was under C when L was taken from it, and is the sharer's own viewer now: putting L under
	// it is no way back to where things were.
	const {room, B, C, L} = liftRoom(false);
	run(room, 1);
	room.share.cameFrom.set(L.id, {from: B.id, above: C.id, at: sim.clock});
	run(room, 30);
	assert.deepEqual(room.moves, [['L', 'B']], shown(room));
});

test('a lift never puts a viewer that needs H.264 under one kept in a conversion for it', () => {
	// X takes AV1 and gets the converter G's H.264 on P's account; L, under P, is the deepest.
	// The only room two levels up is under X, where L would be one more viewer keeping X from
	// AV1, and the late cover move would only take it out again. So no lift there: a place is
	// made under G instead (Y makes way), L and P end up under it, and X has AV1.
	const room = makeRoom();
	layout(room, [['G', {caps: GPU}], ['B', {}], ['C', {}], ['X', {}], ['Y', {}], ['P', plain],
		['L', plain]], {X: 'G', Y: 'G', P: 'X', L: 'P'});
	run(room, 60);
	assert.ok(!room.moves.some(([name, to]) => name === 'L' && to === 'X'), shown(room));
	assert.deepEqual(room.moves[0], ['Y', 'B'], shown(room));
	assert.equal(room.moves.length, 3, shown(room));
	assert.deepEqual(converted(room), {h264: 2}, shown(room));
	assert.deepEqual(trouble(room), [], shown(room));
});

// A room where a peak move takes a viewer from A: A's measured upload is small, so its two
// viewers weigh most, and B has room; so does C, serving one viewer, while `cFree`, and else it
// serves two.
const peakRoom = (cFree) => {
	const room = makeRoom();
	const made = layout(room, [['A', {}], ['B', {}], ['C', {}], ['D', {}], ['E', {}], ['Y1', {}],
		...(cFree ? [] : [['Y2', {}]])],
	{D: 'A', E: 'A', Y1: 'C', ...(cFree ? {} : {Y2: 'C'})});
	made.A.fineUp = capacity.fine(4000000);
	return {room, ...made};
};

test('a peak move never puts a viewer back under the source a planned move took it from lately', () => {
	const free = peakRoom(false);
	run(free.room, 30);
	assert.ok(free.room.moves.length, shown(free.room));
	assert.equal(free.room.moves[0][1], 'B', 'without a guard it goes to B');
	const {room, B, D, E} = peakRoom(false);
	run(room, 1);
	for (const viewer of [D, E]) room.share.cameFrom.set(viewer.id, {from: B.id, above: 0, at: sim.clock});
	run(room, 30);
	assert.deepEqual(room.moves, [], shown(room));
	run(room, BACK_MS / 1000);
	assert.ok(room.moves.length, shown(room));
	assert.equal(room.moves[0][1], 'B', shown(room));
	const other = peakRoom(true);
	run(other.room, 1);
	for (const viewer of [other.D, other.E]) {
		other.room.share.cameFrom.set(viewer.id, {from: other.B.id, above: 0, at: sim.clock});
	}
	run(other.room, 30);
	assert.ok(other.room.moves.length, shown(other.room));
	assert.equal(other.room.moves[0][1], 'C', shown(other.room));
});

test('a peak move is made only where someone is past what their upload is taken to carry', () => {
	// A serves two and B nobody: evener with one each, but at 8 Mbit/s A carries both well.
	const two = (upload) => {
		const room = makeRoom();
		const made = layout(room, [['A', {}], ['B', {}], ['D', {}], ['E', {}]], {D: 'A', E: 'A'});
		made.A.fineUp = capacity.fine(upload);
		run(room, 60);
		return {room, ...made};
	};
	const light = two(8000000);
	assert.deepEqual(light.room.moves, [], shown(light.room));
	// At 5 it does not.
	const heavy = two(5000000);
	assert.deepEqual(heavy.room.moves.map(([, to]) => to), ['B'], shown(heavy.room));
	assert.deepEqual([heavy.A, heavy.B].map((one) => kids(heavy.room, one.id).length), [1, 1]);
});

test('a late cover move never puts a viewer back under the source a planned move took it from lately', () => {
	// P needs H.264 and is covered only through X, which takes AV1 and gets the conversion on its
	// account; the converter G has room for P itself.
	const build = () => {
		const room = makeRoom();
		const made = layout(room, [['G', {caps: GPU}], ['B', {}], ['C', {}], ['X', {}], ['P', plain]],
			{X: 'G', P: 'X'});
		return {room, ...made};
	};
	const free = build();
	run(free.room, 30);
	assert.deepEqual(free.room.moves, [['P', 'G']], 'without a guard it goes to G');
	const {room, G, P} = build();
	run(room, 1);
	room.share.cameFrom.set(P.id, {from: G.id, above: 0, at: sim.clock});
	run(room, 30);
	assert.deepEqual(room.moves, [], shown(room));
	run(room, BACK_MS / 1000);
	assert.deepEqual(room.moves, [['P', 'G']], shown(room));
});

test('a layer move is not held back by where a viewer came from', () => {
	// D watches small through A, whose branch carries the full layer; B's carries only the world
	// layer, and has room.
	const room = makeRoom();
	const {B, D} = layout(room, [['A', {}], ['B', {wants: false}], ['C', {}], ['D', {wants: false}],
		['E', {}]], {D: 'A', E: 'A'});
	run(room, 1);
	room.share.cameFrom.set(D.id, {from: B.id, above: 0, at: sim.clock});
	run(room, 30);
	assert.deepEqual(room.moves, [['D', 'B']], shown(room));
});

test('rescueMove offers the sharer\'s seat past the fan-out to a covered viewer, with invite', async () => {
	const {rescueMove} = await import('../../../web/js/engine/rescue.js');
	const {planCover} = await import('../../../web/js/engine/cover.js');
	// G converts for P (no AV1) or passes the stream to X (AV1); A and B hold the other seats,
	// with room. Read as `balance` would, with G weak long enough to be left (`sent` false: no
	// LATE_MS to wait for).
	const read = (name, options) => {
		const room = makeRoom();
		const made = layout(room, [['G', {caps: GPU}], ['A', {}], ['B', {}], [name, options]],
			{[name]: 'G'});
		run(room, 5);
		const now = sim.clock, link = room.share;
		const {nodes, branches, deepest} = direct.survey(link, now);
		const bits = direct.layerBits(link);
		const parents = new Map([...nodes.values()].map((node) => [node.id, node.parent]));
		let sharer = 0;
		for (const branch of branches) sharer += bits[direct.branchNeeds(branch)];
		const seen = new Map([...nodes.keys()].map((id) => [id, {since: -Infinity}]));
		const given = {link, nodes, branches, deepest, bits, sharer, seen, moved: new Map(), now,
			parents};
		given.veto = planCover(given).veto;
		for (const node of nodes.values()) {
			if (node.id === made.G.id || node.parent === made.G.id) node.shaky = true;
		}
		nodes.get(made.G.id).weak = true;
		return {room, given, ...made, move: rescueMove({...given, sent: false})};
	};
	const covered = read('P', plain);
	assert.equal(covered.room.share.peers.size, direct.SHARER_FAN_OUT, shown(covered.room));
	assert.equal(covered.move.node.id, covered.P.id);
	assert.equal(covered.move.target, null, 'the sharer\'s own seat, ahead of A and B');
	assert.equal(covered.move.invite, true, 'taken when it asks, past the fan-out');
	// A viewer that takes the codec is not given that seat: it goes under A or B.
	const fits = read('X', {});
	assert.equal(fits.move.node.id, fits.X.id);
	assert.ok([fits.A.id, fits.B.id].includes(fits.move.target && fits.move.target.id),
		shown(fits.room));
	assert.ok(!fits.move.invite);
	// With every seat up to MAX_DIRECT held, the covered viewer has no such seat.
	const full = read('P', plain);
	full.room.share.peers.set(-1, {id: -1, open: true});
	const none = rescueMove({...full.given, sent: false});
	assert.ok(!none || none.target, 'no seat past MAX_DIRECT');
});

test('a viewer in a good place is never moved under a forwarder that only guesses it has room', () => {
	// The sharer serves four, one more than SHARER_FAN_OUT, and only A offers to take a viewer.
	const crowd = (guess) => {
		const room = makeRoom();
		const {A, B, C, D} = layout(room, [['A', {}], ['B', {}], ['C', {}], ['D', {}]], {});
		for (const viewer of [B, C, D]) viewer.noRoom = true;
		room.share.invited = new Map([[D.id, sim.clock + 1000]]);
		ask(room, D);
		assert.equal(room.share.peers.size, 4);
		A.guess = guess;
		run(room, 20);
		return room;
	};
	assert.ok(crowd(false).moves.length > 0, 'the surplus goes where there is room');
	const guessed = crowd(true);
	assert.deepEqual(guessed.moves, [], shown(guessed));
	assert.equal(guessed.share.peers.size, 4);
});

test('a sharer past its upload moves a viewer even to a forwarder that guesses', () => {
	const room = makeRoom({strong: false});
	const {A} = layout(room, [['A', {}], ['B', {}]], {});
	A.guess = true;
	room.viewers.get(A.id).fineUp = capacity.fine(20000000);
	for (const viewer of room.viewers.values()) if (viewer !== A) viewer.noRoom = true;
	run(room, 5);
	assert.deepEqual(room.moves, [], shown(room));
	Object.assign(capacity.page, {upload: 8000000, held: 8000000, limitedAt: sim.clock});
	run(room, 10);
	assert.equal(room.moves.length, 1, shown(room));
	assert.deepEqual(room.moves[0].slice(0, 2), ['B', 'A'], shown(room));
});
