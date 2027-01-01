// Where a sharer's page sends a viewer that asks (joins.js), one rule at a time: which forwarder is
// named first and which never, what is worth a moment's wait, and when it is the sharer's own seat
// or the relay. The rooms are written down as planned.mjs says; the viewer that asks is N where the
// reports still have it, else a stranger to them.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {GPU, GPU_SIZES, sim} from './room-sim.mjs';
import {MBIT, mirrored, planned} from './planned.mjs';

const direct = await import('../../../web/js/engine/direct.js');
const capacity = await import('../../../web/js/engine/capacity.js');
const screens = await import('../../../web/js/engine/screens.js');
const {forwarders, joinTakes, route, soon} = await import('../../../web/js/engine/joins.js');
const {AV1, HEVC} = await import('../../../web/js/engine/codecs.js');
const {links} = await import('../../../web/js/engine/state.js');

const {
	CONNECT_MS, GUESS, MAX_VIA, PENDING_MS, REJOIN_MS, SIGNALS, SLOW_MS, STAY_MS, TAKES, WAIT_MS,
} = direct;

afterEach(() => {
	links.clear();
	capacity.forget();
});

const STRANGER = 999;
const watches = {takes: false};
const small = {full: false};
const nameOf = (room, id) => Object.keys(room.ids).find((name) => room.ids[name] === id) ?? id;
// Another screen in the room, whose sharer says what it has each person send, in Mbit/s.
const beside = (room, loads) => {
	screens.meet(room.link, 500, {send() {}, close() {}});
	assert.ok(screens.hear(room.link, 500, screens.encode(new Map(Object.entries(loads)
		.map(([name, bits]) => [room.ids[name], bits * MBIT])), null)));
};
// Whom the sharer names for N, or a stranger, by name. `other`, what else is shared; `asks`, the
// strong codecs a stranger's browser does not play.
const names = (tree, {spare = false, last = false, other = null, cannot = 0, ...options} = {}) => {
	const room = planned(tree, options), id = room.ids.N || STRANGER;
	if (other) beside(room, other);
	if (cannot) room.link.cannot.set(id, cannot);
	const via = forwarders(room.link, id, spare, last).map((one) => nameOf(room, one));
	links.clear();
	return via;
};
// Both ways round, so a ranking that keeps whichever comes first is no ranking.
const ranks = (tree, expected, options, why) => {
	assert.deepEqual(names(tree, options), expected, why);
	assert.deepEqual(names(mirrored(tree), options), expected, `${why} (the other way round)`);
};

test('forwarders are named best first, by each rule in its turn', () => {
	const rows = [
		['one with room before a full one, however deep',
			{A: {...small, takes: true, under: {X: {...small, ...watches}, Y: {...small, ...watches}}},
				B: {...small, ...watches, under: {C: {...small, ...watches, under: {D: small}}}}}, ['D', 'A']],
		['one that knows it has room before one that guesses, however deep',
			{A: {...small, more: GUESS}, B: {...small, ...watches, under: {C: {...small, ...watches,
				under: {D: small}}}}}, ['D', 'A']],
		['one with an upload to spare over all screens, though it makes the tree deeper',
			{A: small, B: {...small, ...watches, under: {C: small}}}, ['C', 'A'], {other: {A: 9}}],
		['but not where that takes the tree to its last level',
			{A: small, B: {...small, ...watches, under: {C: {...small, ...watches, under: {
				D: {...small, ...watches, under: {E: small}}}}}}}, ['A', 'E'], {other: {A: 9}}],
		['counted at the picture its branch carries, for a viewer that wants the small one',
			{A: {}, B: {...small, ...watches, under: {C: small}}}, ['C', 'A'], {other: {A: 4}}],
		['of two past one upload, the one less far past it',
			{A: small, B: small}, ['B', 'A'], {other: {A: 19, B: 9}}],
		['fewer levels before a branch of its own layer',
			{A: {}, B: {...small, ...watches, under: {C: {...small, ...watches, under: {D: small}}}}},
			['A', 'D']],
		['a branch of its own layer before a shallower place',
			{A: {}, B: {...small, ...watches, under: {C: small}}, D: {...watches, under: {E: watches}}},
			['A', 'C']],
		['the shallowest', {A: {...small, under: {B: small}}}, ['A', 'B']],
		['the least loaded for what it measured',
			{A: {...small, upload: 9 * MBIT}, B: {...small, upload: 30 * MBIT}}, ['B', 'A']],
		['one viewer on 5 Mbit/s is less than two on 9.5',
			{A: {...small, upload: 5 * MBIT}, B: {...small, upload: 9.5 * MBIT,
				under: {X: {...small, ...watches}}}}, ['A', 'B']],
		['a viewer more counts against a place', {A: {...small, under: {X: {...small, ...watches}}},
			B: {...small, under: {Y: {...small, ...watches}}}, C: small}, null],
		['the longest since it was named', {A: {...small, turn: 1}, B: {...small, turn: 2}, C: small},
			['C', 'B', 'A']],
	];
	for (const [why, tree, expected, options] of rows) {
		if (expected) ranks(tree, expected, options, why);
		else assert.equal(names(tree, options)[0], 'C', why);
	}
});

test('a viewer that brings its own is placed by how deep they then are', () => {
	// N brings X and Y, two levels under it: at D's second level they end on the fourth, one more
	// than the tree has without them, so the sharer's own direct viewers come first.
	const brings = {N: {...small, under: {X: {...small, under: {Y: small}}}},
		A: {...small, ...watches, under: {C: small}}, B: small};
	ranks(brings, ['B', 'C'], {}, 'as deep as they make it');
	// On the third they would be on the sixth, past the last: strictly no place.
	const deep = {N: {...small, under: {X: {...small, under: {Y: small}}}},
		A: {...small, ...watches, under: {C: {...small, ...watches, under: {D: small}}}}};
	ranks(deep, [], {spare: true}, 'too deep for them');
	ranks({...deep, N: {...small, under: {X: small}}}, ['D'], {spare: true}, 'just deep enough');
	// Nobody it brings is named to it, nor itself.
	assert.deepEqual(names({N: {...small, under: {X: small}}}), []);
	// The levels are counted from where it is now, wherever that is.
	ranks({A: {...small, ...watches, under: {C: {...small, ...watches, under: {N: {...small,
		under: {X: small}}, D: small}}}}}, ['D'], {spare: true}, 'under the third level');
});

test('the layer a viewer is placed for is the largest anyone it brings watches', () => {
	const rooms = (N) => ({N, A: small, B: {}});
	ranks(rooms(small), ['A', 'B'], {}, 'small');
	ranks(rooms({}), ['B', 'A'], {}, 'full screen');
	ranks(rooms({...small, under: {X: {}}}), ['B', 'A'], {}, 'someone under it full screen');
	// That is what its new source has to send, too: 4.12 Mbit/s for two small, 12.32 for two large.
	const A = {...small, upload: 5.2 * MBIT, under: {X: {...small, ...watches}}};
	ranks({N: small, A}, ['A'], {spare: true}, 'two small ones fit');
	ranks({N: {}, A}, [], {spare: true}, 'a large one does not');
	// In a branch that carries the large layer, a viewer is sent that whatever it watches.
	const B = {upload: 8 * MBIT, under: {X: watches}};
	ranks({N: small, B}, [], {spare: true}, 'nor two in a branch with the large one');
	ranks({N: small, B: {...B, upload: 16 * MBIT}}, ['B'], {spare: true}, 'where they would');
});

test('whom the sharer never names', () => {
	const rows = [
		['one that offers no place', {A: watches, B: {}}, ['B']],
		['a weak one, or whoever watches through it',
			{A: {weak: true, under: {C: {under: {D: {}}}}}, B: {}}, ['B']],
		['one the sharer sees fall behind, or whoever watches through it',
			{A: {slow: true, under: {C: {}}}, B: {}}, ['B']],
		['one on the last level', {A: {...watches, under: {B: {...watches, under: {C: {...watches,
			under: {D: {under: {E: {}}}}}}}}}}, ['D']],
	];
	for (const [why, tree, expected] of rows) ranks(tree, expected, {}, why);
	// Strictly, only one that has reported, has room and an upload that holds one more.
	const strict = {A: {reports: false}, B: {upload: 7.6 * MBIT}, C: {upload: 8 * MBIT},
		D: {takes: true, under: {X: watches, Y: watches}}, N: {}};
	ranks(strict, ['C'], {spare: true}, 'strictly');
	assert.deepEqual(names(strict).sort(), ['A', 'B', 'C', 'D'], 'else any of them, at worst');
	// One two reports list is where the first has it, and one whose source is in none is nowhere.
	const twice = planned({A: {...watches, under: {C: {}}}, B: watches}), {link, ids} = twice;
	const reports = link.peers.get(ids.B).tree, [, entry] = link.peers.get(ids.A).tree;
	reports.push([entry[0], ids.B, ...entry.slice(2)], [70, 71, ...entry.slice(2)]);
	assert.deepEqual(forwarders(link, STRANGER, false).map((one) => nameOf(twice, one)), ['C']);
	// Never more than MAX_VIA.
	const many = Object.fromEntries([...'ABCDEF'].map((name) => [name, small]));
	assert.equal(names(many).length, MAX_VIA);
});

test('naming a forwarder keeps a place there, once an ask', () => {
	const room = planned({A: small, B: small}), {link, ids} = room;
	const ask = (id) => forwarders(link, id, true).map((one) => nameOf(room, one));
	assert.deepEqual(ask(901), ['A', 'B']);
	assert.deepEqual(ask(902), ['B', 'A'], 'round they go');
	assert.deepEqual(ask(903), ['A', 'B']);
	assert.deepEqual(ask(904), ['B'], 'A has two on their way');
	assert.deepEqual(ask(905), [], 'and so has B');
	sim.clock += PENDING_MS;
	assert.deepEqual(ask(905), ['A', 'B'], 'who never came');
	// A forwarder that left is forgotten.
	link.peers.delete(ids.A);
	assert.deepEqual(ask(906), ['B']);
	assert.deepEqual([...link.named.keys()], [ids.B]);
	// A page that has named nobody yet starts the count itself.
	const fresh = planned({A: small, B: small});
	delete fresh.link.named;
	delete fresh.link.namings;
	forwarders(fresh.link, STRANGER, true);
	assert.equal(fresh.link.namings, 1);
	assert.equal(fresh.link.named.get(fresh.ids.A).order, 1);
});

test('with a strong codec, a viewer that takes it is kept off the converted streams', () => {
	const strong = {strong: true};
	// G converts for P, who does not play AV1.
	const G = {gpu: GPU, under: {P: {plays: 0, under: {Z: {...watches, plays: 0}}}}};
	ranks({G, A: {under: {C: {}}}}, ['A', 'C', 'G', 'P'], strong,
		'as sent first, a converter\'s place after those, a converted stream last');
	// One the sharer turns away from the layer as sent, and whoever watches through it.
	ranks({P: {plays: 0, asks: 2, under: {C: {}}}, A: {...watches, under: {D: {...watches,
		under: {E: {}}}}}}, ['E', 'P', 'C'], strong, 'nor a turned one');
	// A stranger whose browser plays no AV1 goes where it is covered first.
	ranks({G: {gpu: GPU}, A: {}}, ['G', 'A'], {...strong, cannot: AV1}, 'covered');
	ranks({G: {gpu: GPU}, A: {}}, ['A', 'G'], strong, 'one that plays it');
	// The share's codec counts whether it is sent now or held off by someone's request.
	ranks({G: {gpu: GPU}, A: {}}, ['A', 'G'],
		{...strong, plan: {strong: false, plain: true, instead: 'av01', codec: 'avc1'}}, 'held off');
});

test('what a viewer that asks takes is what its last report said, else what the room knows', () => {
	const {link} = planned({A: {}});
	assert.equal(joinTakes(link, 7), AV1 | HEVC);
	link.cannot.set(7, HEVC);
	assert.equal(joinTakes(link, 7), AV1);
	link.tookSeen = new Map([[7, {takes: HEVC, at: sim.clock}]]);
	assert.equal(joinTakes(link, 7), HEVC);
	link.cannot = undefined;
	assert.equal(joinTakes(link, 8), AV1 | HEVC);
});

test('the costly places are only ever the last resort', () => {
	const room = planned({A: {...watches, under: {C: watches}}, B: {...watches, more: GUESS}, D: {}});
	const {link, ids} = room;
	const last = (kind) => forwarders(link, STRANGER, true, kind).map((id) => nameOf(room, id));
	assert.deepEqual(last(true), []);
	link.peers.get(ids.A).costly = new Set([ids.C]);
	assert.deepEqual(last(true), ['C'], 'only those reached through the TURN server');
	assert.deepEqual(last(GUESS), [], 'one that guesses must offer');
	link.peers.get(ids.B).tree[0][3] |= TAKES;
	assert.deepEqual(last(GUESS), ['B']);
	link.peers.get(ids.B).tree[0][9] = capacity.fine(7 * MBIT);
	assert.deepEqual(last(GUESS), [], 'and have an upload that holds one more');
});

test('what is worth waiting a moment for', () => {
	const none = {...watches, takes: false};
	const waits = (tree, change = () => {}, from = STRANGER) => {
		const room = planned(tree);
		change(room);
		const got = soon(room.link, room.ids[from] || from);
		links.clear();
		return got;
	};
	assert.equal(waits({A: none}), false);
	// A direct viewer still connecting, or that has not reported yet.
	const coming = {...none, open: false, joined: CONNECT_MS - 1};
	assert.equal(waits({A: none, B: coming}), true);
	assert.equal(waits({A: none, B: {...coming, joined: CONNECT_MS}}), false, 'too long at it');
	assert.equal(waits({A: none, B: coming}, () => {}, 'B'), false, 'itself');
	assert.equal(waits({A: none, B: coming}, ({link, ids}) => {
		link.peers.get(ids.B).demoted = true;
	}), false, 'one on its way to the relay');
	const mute = {...none, reports: false, joined: 5};
	assert.equal(waits({A: none, B: mute}), true);
	assert.equal(waits({A: none, B: mute}, ({link}) => { link.tree = false; }), false,
		'in a room without reports nobody will');
	// One that took a viewer moments ago and is briefly behind.
	const took = (name, ago) => ({link, ids}) => {
		link.took = new Map([[ids[name], sim.clock - ago]]);
	};
	assert.equal(waits({A: none}, took('A', SLOW_MS - 1)), true);
	assert.equal(waits({A: none}, took('A', SLOW_MS)), false);
	assert.equal(waits({A: none}, took('A', 0), 'A'), false, 'itself');
	assert.equal(waits({A: {...none, weak: true}}, took('A', 0)), false, 'a weak one');
	assert.equal(waits({A: {...none, slow: true}}, took('A', 0)), false, 'a slow one');
	assert.equal(waits({A: {}}, took('A', 0)), false, 'one that takes viewers is asked, not awaited');
	assert.equal(waits({A: {...none, under: {X: none, Y: none}}}, took('A', 0)), false, 'a full one');
	assert.equal(waits({A: {...none, under: {X: none}}}, took('A', 0)), true);
	assert.equal(waits({A: {...none, upload: 8 * MBIT}}, took('A', 0)), true);
	assert.equal(waits({A: {...none, upload: 7.6 * MBIT}}, took('A', 0)), false, 'it cannot hold it');
	assert.equal(waits({A: {...none, ...small, upload: 2.8 * MBIT}}, took('A', 0)), true);
	assert.equal(waits({A: {...none, upload: 15 * MBIT, under: {X: none}}}, took('A', 0)), false);
	const five = (E) => ({A: {...none, under: {B: {...none, under: {C: {...none,
		under: {D: {...none, under: {E}}}}}}}}});
	assert.equal(waits(five(none), took('E', 0)), false, 'one on the last level');
	assert.equal(waits(five(none), took('D', 0)), true);
	// Under the viewer that asks, or a weak one, there is nothing to wait for.
	assert.equal(waits({A: {...none, under: {B: none}}}, took('B', 0), 'A'), false);
	assert.equal(waits({A: {...none, weak: true, under: {B: none}}}, took('B', 0)), false);
});

test('a viewer on its way to a forwarder is worth a wait while it may still take one', () => {
	const none = {takes: false};
	const line = (last) => ({A: {...none, under: {B: {...none, under: {C: {...none,
		under: {D: {...none, ...last}}}}}}}});
	const waits = (tree, from = STRANGER, ms = 0) => {
		const room = planned(tree);
		sim.clock += ms;
		const got = soon(room.link, from);
		links.clear();
		return got;
	};
	assert.equal(waits({A: {...none, named: [901]}}), true);
	assert.equal(waits({A: {...none, named: [901]}}, 901), false, 'itself');
	assert.equal(waits({A: {...none, named: [901]}}, STRANGER, PENDING_MS - 1), true);
	assert.equal(waits({A: {...none, named: [901]}}, STRANGER, PENDING_MS), false, 'it never came');
	assert.equal(waits({A: {...none, named: ['B']}, B: none}), false, 'its report says what it takes');
	assert.equal(waits(line({named: [901]})), false, 'on the last level it takes nobody');
	assert.equal(waits({A: {...none, under: {B: {...none, under: {C: {...none, named: [901]}}}}}}), true);
	// One whose source is in no report has no level, so none to spare.
	const lost = planned({A: none});
	lost.link.peers.get(lost.ids.A).tree.push([70, 71, 0, 0, 0, 0, 0, 0, 0, 0]);
	lost.link.took = new Map([[70, sim.clock]]);
	assert.equal(soon(lost.link, STRANGER), false);
	// Named to someone who is gone.
	const room = planned({A: none});
	room.link.named.set(77, {order: 1, viewers: new Map([[901, sim.clock + 100]])});
	assert.equal(soon(room.link, STRANGER), false);
});

// Where the sharer sends `from`: 'direct', 'wait', 'relay', or the names of the forwarders.
const routed = (tree, {from = STRANGER, waited = 0, back = false, blind = false, change = null,
	...options} = {}) => {
	const room = planned(tree, options);
	if (change) change(room);
	const got = route(room.link, room.ids[from] || from, waited, back, blind);
	links.clear();
	capacity.forget();
	return Array.isArray(got) ? got.map((id) => nameOf(room, id)) : got;
};

test('a free seat goes to whoever asks, while the upload holds what everyone will ask for', () => {
	const none = {takes: false};
	const two = {A: none, B: none}, three = {...two, C: none};
	assert.equal(routed({}), 'direct');
	assert.equal(routed(two), 'direct');
	assert.equal(routed(three), 'direct', 'the spare one, when nobody takes a viewer');
	assert.deepEqual(routed({...two, C: {}}), ['C'], 'not before a forwarder');
	assert.equal(routed({...two, C: {takes: true, under: {X: none, Y: none}}}), 'direct',
		'but before one that is full');
	assert.equal(routed({...three, D: none}), 'relay');
	assert.equal(routed({}, {upload: MBIT}), 'direct', 'the first on any upload');
	// Two who watch full screen and one more who will: 18.48 Mbit/s. With the small picture at first
	// it would be 14.38, which the check of a spare seat takes.
	const held = (bits, tree, extra = {}) =>
		routed(tree, {upload: bits * MBIT / 0.8 + 10, change: ({link}) => { link.viewers = 2; }, ...extra});
	assert.equal(held(18.48, {A: {}, B: none}), 'direct');
	assert.deepEqual(held(18.47, {A: {}, B: none}), ['A']);
	// With most of them on the small picture, it is taken to want that.
	const quiet = {A: {...small}, B: {...small, ...none}};
	assert.equal(held(3 * 2.06, quiet), 'direct');
	assert.deepEqual(held(3 * 2.06 - 0.01, quiet), ['A']);
	assert.equal(held(2.06 + 2 * 6.16, {A: {}, B: {...small, ...none}}), 'direct', 'half, and it is the large');
	assert.deepEqual(held(2.06 + 2 * 6.16 - 0.01, {A: {}, B: {...small, ...none}}), ['A']);
	// One in three: most want the small one.
	const third = {A: {}, B: {...small, ...none}, C: {...small, ...none}};
	const sparing = ({link, ids}) => Object.assign(link, {viewers: 2, sparing: new Set([ids.C])});
	assert.equal(held(6.16 + 3 * 2.06, third, {change: sparing}), 'direct');
	assert.deepEqual(held(6.16 + 3 * 2.06 - 0.01, third, {change: sparing}), ['A']);
	// One that has just come has said nothing yet, and is taken to want what the others do.
	const late = {...small, ...none, joined: WAIT_MS - 1};
	assert.equal(held(3 * 6.16, {A: {}, B: late}), 'direct');
	assert.deepEqual(held(3 * 6.16 - 0.01, {A: {}, B: late}), ['A']);
	assert.equal(held(2.06 + 2 * 6.16, {A: {}, B: {...late, joined: WAIT_MS}}), 'direct');
});

test('a wait ends in time, whatever it is for', () => {
	const none = {takes: false};
	const four = {A: none, B: none, C: none, D: {...none, open: false, joined: 5}};
	assert.equal(routed(four), 'wait');
	assert.equal(routed(four, {waited: WAIT_MS - 1}), 'wait');
	assert.equal(routed(four, {waited: WAIT_MS}), 'relay');
	// One known to the reports lately is re-attaching, with no picture meanwhile.
	const known = (ago) => ({link}) => { link.known = new Map([[STRANGER, sim.clock - ago]]); };
	assert.equal(routed(four, {waited: REJOIN_MS - 1, change: known(STAY_MS - 1)}), 'wait');
	assert.equal(routed(four, {waited: REJOIN_MS, change: known(STAY_MS - 1)}), 'relay');
	assert.equal(routed(four, {waited: REJOIN_MS, change: known(STAY_MS)}), 'wait');
	// Only so many wait.
	const waiting = (many) => ({link}) => {
		link.waiting = new Map(Array.from({length: many}, (_, at) => [2000 + at, {}]));
	};
	assert.equal(routed(four, {change: waiting(SIGNALS - 1)}), 'wait');
	assert.equal(routed(four, {change: waiting(SIGNALS)}), 'relay');
	// One coming back waits as long as it takes, but for that.
	const full = {A: none, B: none, C: none, D: none};
	assert.equal(routed(full, {back: true, waited: 1e6}), 'wait');
	for (const extra of [{back: true}, {back: true, blind: true}, {back: true, waited: 1e6}]) {
		assert.equal(routed(full, {...extra, change: waiting(SIGNALS - 1)}), 'wait');
		assert.equal(routed(full, {...extra, change: waiting(SIGNALS)}), 'relay');
	}
	assert.equal(routed(full, {blind: true}), 'relay', 'a blind one that is not coming back');
	assert.equal(routed({A: none}, {blind: true}), 'relay', 'however many seats are free');
	assert.deepEqual(routed({A: {}}, {blind: true}), ['A']);
	assert.deepEqual(routed({A: {takes: true, under: {X: none, Y: none}}}, {blind: true}), ['A'],
		'even a full one may have room by then');
	assert.equal(routed({A: {takes: true, under: {X: none, Y: none}}}, {blind: true, back: true}), 'wait');
});

test('while a place may come free, only a forwarder known to have room is asked', () => {
	const none = {takes: false};
	const full = {takes: true, under: {X: none, Y: none}};
	const four = {A: full, B: none, C: none, D: none};
	assert.deepEqual(routed(four), ['A']);
	const coming = {...four, D: {...none, reports: false, joined: 5}};
	assert.equal(routed(coming), 'wait');
	assert.deepEqual(routed(coming, {waited: WAIT_MS}).slice(0, 1), ['D']);
	assert.deepEqual(routed({...coming, B: {}}), ['B']);
});

test('one coming back leaves room for the sharer\'s surplus, for ten seconds', () => {
	const none = {takes: false};
	const four = {A: {}, B: none, C: none, D: none};
	assert.equal(routed(four, {back: true, waited: 9999}), 'wait');
	assert.deepEqual(routed(four, {back: true, waited: 10000}), ['A']);
	const three = {A: {}, B: none, C: none};
	assert.deepEqual(routed(three, {back: true}), ['A'], 'three are no surplus');
	// Those that wait for a converter are none either, while they are here.
	const sparing = (id) => ({link, ids}) => { link.sparing = new Set([ids[id] || id]); };
	assert.deepEqual(routed(four, {back: true, change: sparing('D')}), ['A']);
	assert.equal(routed(four, {back: true, change: sparing(77)}), 'wait');
	// No surplus move takes a guessed place, so the one coming back tries it: but not a full one,
	// nor where its upload would not hold it.
	const guess = {more: GUESS};
	assert.deepEqual(routed({...four, A: guess}, {back: true}), ['A']);
	assert.equal(routed({...four, A: {...guess, takes: true, under: {X: none, Y: none}}},
		{back: true}), 'wait');
	assert.equal(routed({...four, A: {...guess, upload: 7 * MBIT}}, {back: true}), 'wait');
	// Then a costly one.
	const costly = ({link, ids}) => { link.peers.get(ids.B).costly = new Set([ids.B]); };
	assert.deepEqual(routed(four, {back: true, change: costly}), ['B']);
	assert.deepEqual(routed({...four, A: none}, {back: true, waited: 10000, change: costly}), ['B']);
	assert.deepEqual(routed({...four, A: none}, {change: costly}), ['B']);
	assert.deepEqual(routed({A: none, B: none}, {blind: true, change: costly}), ['B']);
	assert.equal(routed({A: none, B: {...none, under: {X: none, Y: none}}}, {blind: true, change: costly}),
		'relay', 'with room');
	assert.equal(routed({A: none, B: {...none, upload: 7 * MBIT}}, {blind: true, change: costly}),
		'relay', 'and an upload that holds one more');
});

test('a free seat the upload does not hold comes before the relay for one viewer alone', () => {
	const none = {takes: false};
	const two = {A: none, B: none};
	const on = (viewers, extra = {}) => routed(two, {upload: 12 * MBIT,
		change: ({link}) => { link.viewers = viewers; }, ...extra});
	assert.equal(on(0), 'direct');
	assert.equal(on(1), 'relay', 'another is on the relay already');
	assert.equal(on(undefined), 'direct');
	assert.equal(on(1, {back: true}), 'direct', 'the one there is itself');
	assert.equal(on(2, {back: true}), 'wait');
	// Only for a seat of the three.
	assert.equal(routed({...two, C: none}, {upload: 12 * MBIT}), 'relay');
});

test('a share that has not said what it makes keeps a second viewer waiting', () => {
	const none = {takes: false};
	const early = (tree, extra = {}) => routed(tree, {upload: 50 * MBIT, ...extra,
		change: (room) => { room.link.plan = null; if (extra.change) extra.change(room); }});
	assert.equal(early({}), 'direct');
	assert.equal(early({A: none}), 'wait');
	assert.equal(early({A: none}, {waited: WAIT_MS}), 'direct');
	assert.equal(early({A: none}, {upload: 0}), 'direct', 'with no upload measured it needs no plan');
	const waiting = ({link}) => {
		link.waiting = new Map(Array.from({length: SIGNALS}, (_, at) => [2000 + at, {}]));
	};
	assert.equal(early({A: none}, {change: waiting}), 'direct');
	// Nor can it tell whether one whose browser lacks a strong codec needs a converter.
	const lacks = ({link}) => link.cannot.set(STRANGER, AV1);
	assert.equal(early({}, {strong: true, change: lacks}), 'wait');
	assert.equal(early({}, {change: lacks}), 'direct', 'a share with none');
	assert.equal(early({}, {strong: true}), 'direct', 'a browser that has them');
	assert.equal(early({}, {strong: true, change: ({link}) => { link.cannot = undefined; }}), 'direct');
});

test('a viewer that needs another codec waits for a converter where it can be waited for', () => {
	const strong = {strong: true}, none = {takes: false};
	const lacks = ({link}) => link.cannot.set(STRANGER, AV1);
	const at = (tree, extra = {}) => routed(tree, {...strong, ...extra,
		change: (room) => { lacks(room); if (extra.change) extra.change(room); }});
	// A converter with room comes before a free seat.
	assert.deepEqual(at({G: {gpu: GPU}}), ['G']);
	assert.equal(routed({G: {gpu: GPU}}, strong), 'direct', 'one that plays it takes the seat');
	// Someone who has not reported may yet turn out to be one.
	const unsaid = {A: {...none, reports: false}};
	assert.equal(at(unsaid), 'wait');
	assert.equal(at(unsaid, {waited: WAIT_MS}), 'direct');
	assert.equal(at(unsaid, {back: true}), 'direct', 'one coming back is not kept');
	const queue = (many) => ({link}) => {
		link.waiting = new Map(Array.from({length: many}, (_, id) => [2000 + id, {}]));
	};
	assert.equal(at(unsaid, {change: queue(SIGNALS - 1)}), 'wait');
	assert.equal(at(unsaid, {change: queue(SIGNALS)}), 'direct', 'nor one more than may wait');
	// One that had a converter's stream moments ago waits on the small picture in any seat that
	// holds one more of those, and is never put where it could play nothing.
	const had = (room) => {
		Object.assign(room.link, {coverSeen: new Map([[STRANGER, sim.clock]]),
			ableSeen: new Map([[88, sim.clock]]), here: new Set([88])});
	};
	const three = {A: {}, B: none, C: none};
	assert.equal(at(three, {change: had}), 'direct', 'the spare seat');
	assert.deepEqual(at(three), ['A'], 'one that never had one goes to a forwarder');
	const four = {...three, D: none};
	assert.equal(at(four, {change: had}), 'relay');
	assert.equal(at(four, {change: had, back: true, waited: 10000}), 'wait');
	const soonFree = {...three, D: {...none, open: false, joined: 5}};
	assert.equal(at(soonFree, {change: had}), 'wait');
	assert.equal(at(soonFree, {change: had, waited: WAIT_MS}), 'relay');
	const waiting = (many) => (room) => {
		had(room);
		room.link.waiting = new Map(Array.from({length: many}, (_, id) => [2000 + id, {}]));
	};
	assert.equal(at(soonFree, {change: waiting(SIGNALS - 1)}), 'wait');
	assert.equal(at(soonFree, {change: waiting(SIGNALS)}), 'relay');
	for (const [many, expected] of [[SIGNALS - 1, 'wait'], [SIGNALS, 'relay']]) {
		assert.equal(at(four, {change: waiting(many), back: true, waited: 10000}), expected);
	}
	// 3 x 3.16 are sent, and the small picture is 2.06 more.
	const over = {A: none, B: none, C: none};
	assert.equal(at(over, {change: had, upload: (3 * 3.16 + 2.06) * MBIT / 0.8 + 10}), 'direct');
	assert.equal(at(over, {change: had, upload: (3 * 3.16 + 2.06) * MBIT / 0.8 - 10}), 'relay');
});

test('a stick goes where the large picture is made smaller, and waits to hear how large it is', () => {
	const big = {width: 2560, height: 1440, rung: 0}, none = {takes: false};
	const stick = ({link}) => {
		link.no1440.add(STRANGER);
		link.wish = 0;
	};
	const at = (tree, extra = {}) => routed(tree, {...big, ...extra,
		change: (room) => { stick(room); if (extra.change) extra.change(room); }});
	for (const strong of [true, false]) {
		assert.deepEqual(at({G: {gpu: GPU_SIZES}}, {strong}), ['G']);
		assert.equal(routed({G: {gpu: GPU_SIZES}}, {...big, strong}), 'direct', 'anyone else: a seat');
		assert.equal(at({G: {gpu: {...GPU_SIZES, shrinks: false}}}, {strong}), 'direct');
		assert.equal(at({G: {gpu: GPU_SIZES}}, {strong, width: 1920, height: 1080, rung: 2}),
			'direct', 'a share of 1080p');
		assert.equal(at({A: {...none, reports: false}}, {strong}), 'wait', 'one that may convert');
	}
	// Until the share has said what it makes: by the quality its person picked.
	const early = (wish, extra = {}) => at({}, {upload: 50 * MBIT, ...extra, change: ({link}) => {
		link.plan = null;
		link.wish = wish;
	}});
	assert.deepEqual([early(0), early(1), early(2), early(undefined)],
		['wait', 'wait', 'direct', 'direct']);
	assert.equal(early(0, {waited: WAIT_MS}), 'direct');
});

test('of those that lose a converter together, one takes a seat and the next goes under it before the last one', () => {
	const none = {takes: false}, coming = {...none, reports: false, plays: 0, asks: 2,
		joined: 5};
	const at = (T, {lost = ['T'], seats = {A: none, B: none}, change = () => {}, ...extra} = {}) =>
		routed({...seats, T}, {strong: true, ...extra, change: (room) => {
			const {link, ids} = room, now = sim.clock;
			link.cannot.set(STRANGER, AV1).set(ids.T, AV1);
			Object.assign(link, {ableSeen: new Map([[88, now]]), here: new Set([88]),
				coverSeen: new Map([STRANGER, ...lost.map((name) => ids[name])].map((id) => [id, now]))});
			change(room);
		}});
	assert.equal(at(coming), 'wait');
	assert.equal(at(coming, {seats: {A: none}}), 'direct', 'while more than one is free it takes one');
	assert.equal(at(coming, {seats: {A: none}, upload: 8 * MBIT}), 'wait', 'if the upload holds it');
	assert.equal(at(coming, {seats: {A: none, B: none, C: none}}), 'wait', 'nor is there one here');
	assert.deepEqual(at({...coming, takes: true, reports: true}), ['T'], 'once it has reported');
	assert.equal(at({...coming, reports: true}), 'direct', 'or a seat, where it takes nobody');
	assert.equal(at(coming, {lost: []}), 'direct', 'not for one that had no converter');
	assert.equal(at({...coming, joined: CONNECT_MS - 1}), 'wait');
	assert.equal(at({...coming, joined: CONNECT_MS}), 'direct', 'nor for one too long at it');
	assert.equal(at(coming, {change: ({link, ids}) => { link.peers.get(ids.T).demoted = true; }}), 'direct');
	assert.equal(at(coming, {waited: WAIT_MS - 1}), 'wait');
	assert.equal(at(coming, {waited: WAIT_MS}), 'direct');
	const queue = (many) => ({link}) => {
		link.waiting = new Map(Array.from({length: many}, (_, id) => [2000 + id, {}]));
	};
	assert.equal(at(coming, {change: queue(SIGNALS - 1)}), 'wait');
	assert.equal(at(coming, {change: queue(SIGNALS)}), 'direct');
});
