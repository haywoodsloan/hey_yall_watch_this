// What a sharer's page does each second around the moves themselves (direct.js's `balance` and
// `survey`, seats.js's `track`): how it reads the reports, which of two moves that are both due
// it makes, what it remembers of whom and for how long, and what it tells the viewer it moves.
// Each room is one tick of planned.mjs (move-rules.test.mjs has the moves one by one).

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {GPU, sim, simulated} from './room-sim.mjs';
import {MBIT, planned, tick} from './planned.mjs';

const direct = await import('../../../web/js/engine/direct.js');
const capacity = await import('../../../web/js/engine/capacity.js');
const seats = await import('../../../web/js/engine/seats.js');
const uploads = await import('../../../web/js/engine/upload-check.js');
const screens = await import('../../../web/js/engine/screens.js');
const {links} = await import('../../../web/js/engine/state.js');

const {
	BACK_MS, DIRECT_MOVE, GUESS, MOVABLE, MOVE_GAP_MS, PENDING_MS, SAID, SETTLE_MS, STAY_MS, STEPPED,
	TAKES, TOLD, TREE_MS, WEAK, expected, pendingAt, survey,
} = direct;
const {DULL_MS, LATE_MS, LATE_REST_MS, SEAT_MS, SEAT_REST_MS, SWAP_MS, SWAP_REST_MS, UNDO_UNTIL_MS} = seats;

afterEach(() => {
	links.clear();
	capacity.forget();
	uploads.resetChecks();
});

// As in move-rules.test.mjs: 2.06 and 6.16 Mbit/s a copy, and the least upload that holds one of 6.16.
const ONE = 7700000;
const watches = {takes: false};
const stays = {without: DIRECT_MOVE | MOVABLE};
const small = {full: false};
const still = {...watches, ...stays};
const weak = {weak: true};
// What the sharer's page has seen by the tick: who has been idle in a seat, and who late, for how
// many ms.
const known = (room, {idle = {}, late = {}} = {}) => {
	const kept = seats.seatsOf(room.link);
	for (const [name, ms] of Object.entries(idle)) kept.idleSince.set(room.ids[name], room.now - ms);
	for (const [name, ms] of Object.entries(late)) kept.lateSince.set(room.ids[name], room.now - ms);
	return room;
};

test('the moves come in the order the room needs them', () => {
	const idle = {S: SEAT_MS}, late = {L: LATE_MS};
	const over = {upload: 2 * MBIT};
	const rows = [
		// [what is made first, and before what, the tree, what is told, options, what was seen].
		['an overload move, before a rescue',
			{M: watches, A: {...still, ...weak, under: {F: watches}}, B: stays}, [['M', ['B']]], over],
		['a rescue, before an idle viewer leaves a fourth seat',
			{S: watches, A: {...still, ...weak, under: {F: watches}}, B: stays, C: still},
			[['F', ['B', 'A']]], {}, {idle}],
		['an idle viewer off a fourth seat, before another direct one',
			{M: watches, S: watches, B: stays, C: still}, [['S', ['B']]], {}, {idle}],
		['a fourth direct viewer, before a late one',
			{M: watches, A: {...still, under: {L: {...watches, ...weak}}}, B: stays, C: still},
			[['M', ['B']]], {}, {late}],
		['a late viewer, before a full-screen choice in the wrong branch',
			{A: {...still, under: {L: {...watches, ...weak}}}, B: stays,
				C: {...still, ...small, under: {F: watches}}}, [['L', ['B', 'A']]], {}, {late}],
		['a layer move, before a free seat is filled',
			{B: {...stays, under: {P: {}}}, C: {...still, ...small, under: {F: watches}}},
			[['F', ['B', 'C']]]],
		['a free seat, before the peak and a lift',
			{A: {...still, upload: 8 * MBIT, under: {P: {under: {X: still, Y: still}}, Q: watches}}, B: stays},
			[['P', ['A']]]],
		['an idle viewer making way, before the peak',
			{S: watches, A: {...still, upload: 8 * MBIT, under: {P: {under: {X: still, Y: still}}, Q: still}},
				B: stays}, [['S', ['B']]], {}, {idle}],
		['the peak, before a lift',
			{A: {...still, upload: 8 * MBIT, under: {K: {...still, under: {L: watches}}, E: watches}},
				B: stays, C: still}, [['E', ['B', 'A']]]],
		['a lift', {A: {...still, under: {K: {...still, under: {L: watches}}}}, B: stays, C: still},
			[['L', ['B', 'K']]]],
	];
	for (const [why, tree, told, options = {}, seen = {}] of rows) {
		const room = known(planned(tree, options), seen);
		if (options === over) room.link.overSince = room.now - capacity.OVER_MS;
		assert.deepEqual(tick(room), told, why);
		links.clear();
		capacity.forget();
	}
	// A cover move first of all (strong codec): P plays no AV1, and G converts for it.
	const room = planned({M: watches, A: {...still, ...weak, under: {F: watches}},
		G: {...stays, gpu: GPU}, P: {...watches, plays: 0, asks: 2}}, {strong: true});
	assert.deepEqual(tick(room), [['P', ['G']]]);
});

test('a relieved viewer\'s way back comes after another\'s relief', () => {
	const tree = {A: stays, B: {...still, under: {P: {...still, under: {L: {...watches, ...weak}}},
		N: {...watches, ...weak}}}, C: still};
	const room = known(planned(tree), {late: {L: LATE_MS, N: LATE_MS}});
	const kept = seats.seatsOf(room.link), {ids, now} = room;
	const lowered = {from: ids.A, at: now - seats.UNDO_AFTER_MS, better: now - LATE_MS, need: null};
	kept.relieved.set(ids.L, now - seats.UNDO_AFTER_MS);
	kept.lowered.set(ids.L, {...lowered});
	assert.deepEqual(tick(room), [['N', ['A', 'B']]]);
	// With N relieved too, L goes back.
	const next = known(planned(tree), {late: {L: LATE_MS, N: LATE_MS}});
	const then = seats.seatsOf(next.link);
	for (const name of ['L', 'N']) then.relieved.set(next.ids[name], next.now - seats.UNDO_AFTER_MS);
	then.lowered.set(next.ids.L, {...lowered, at: next.now - seats.UNDO_AFTER_MS,
		better: next.now - LATE_MS});
	assert.deepEqual(tick(next), [['L', ['A', 'P']]]);
});

test('one move every five seconds, but a surplus goes at once', () => {
	const lift = {A: {...still, under: {K: {...still, under: {L: watches}}}}, B: stays, C: still};
	for (const [ago, told] of [[MOVE_GAP_MS - 1, []], [MOVE_GAP_MS, [['L', ['B', 'K']]]]]) {
		const room = planned(lift);
		room.link.movedAt = room.now - ago;
		assert.deepEqual(tick(room), told, `${ago} ms after another`);
	}
	const four = {M: watches, B: stays, C: still, D: still};
	const room = planned(four);
	room.link.movedAt = room.now;
	assert.deepEqual(tick(room), [['M', ['B']]], 'the surplus');
	// But only the surplus: not one whose source is weak, nor an idle one with a place elsewhere.
	const other = planned({...four, M: still, A: {...still, ...weak, under: {F: watches}}});
	other.link.peers.delete(other.ids.C);
	other.link.movedAt = other.now;
	assert.deepEqual(tick(other), []);
	// Nor, with a fourth that has to stay, any move that can wait.
	const calm = planned({...lift, D: still});
	calm.link.movedAt = calm.now - MOVE_GAP_MS + TREE_MS;
	assert.deepEqual(tick(calm), []);
	assert.deepEqual(tick(calm, TREE_MS), [['L', ['B', 'K']]]);
	// The plan is made once a second, and never for a voice.
	const twice = planned(lift);
	assert.equal(tick(twice).length, 1);
	twice.link.movedAt = -Infinity;
	twice.moved.clear();
	assert.deepEqual(tick(twice, TREE_MS - 1), []);
	assert.equal(tick(twice, 1).length, 1);
	const voice = planned(lift);
	voice.link.voice = true;
	assert.deepEqual(tick(voice), []);
});

test('no calm move while anyone\'s full-screen choice settles', () => {
	const rooms = {
		calm: {A: {...still, under: {K: {...still, under: {L: watches}}}}, B: stays},
		late: {A: {...still, under: {L: {...watches, ...weak}}}, B: stays},
	};
	const at = (tree, chose, options = {}) => tick(known(planned({...tree, C: {...still, chose}}, options),
		{late: tree === rooms.late ? {L: LATE_MS} : {}}));
	assert.deepEqual(at(rooms.calm, SETTLE_MS - 1), []);
	assert.deepEqual(at(rooms.calm, SETTLE_MS), [['L', ['B', 'K']]]);
	assert.deepEqual(at(rooms.late, SETTLE_MS - 1), [['L', ['B', 'A']]], 'a late viewer is not kept waiting');
	// A change the reports only show now is one too.
	const room = planned({...rooms.calm, C: still});
	room.seen.get(room.ids.C).own = 0;
	assert.deepEqual(tick(room), []);
	assert.equal(room.seen.get(room.ids.C).at, sim.clock);
	assert.deepEqual(tick(room, SETTLE_MS), [['L', ['B', 'K']]]);
	// Where both layers are the same pictures, a choice changes nothing.
	assert.deepEqual(at(rooms.calm, 0, {plan: {alias: true}}), [['L', ['B', 'K']]]);
	// Nor is a layer move worth anything then.
	const wrong = {B: stays, A: {...still, under: {X: still}}, C: {...still, ...small, under: {F: watches}}};
	assert.deepEqual(tick(planned(wrong)), [['F', ['B', 'C']]]);
	assert.deepEqual(tick(planned(wrong, {plan: {alias: true}})), []);
});

test('a viewer it moves is told where to go, and the page keeps where it came from', () => {
	const room = planned({A: {...still, under: {K: {...still, under: {L: watches}}}}, B: stays, C: still});
	const {link, ids} = room, earlier = {from: 7, above: 0, at: sim.clock};
	link.cameFrom = new Map([[ids.C, earlier]]);
	assert.deepEqual(tick(room), [['L', ['B', 'K']]], 'its new source, then the one it has');
	assert.equal(link.cameFrom.get(ids.C), earlier, 'and what it kept of others stays');
	assert.deepEqual(link.cameFrom.get(ids.L), {from: ids.K, above: ids.A, at: sim.clock});
	assert.equal(link.movedAt, sim.clock);
	assert.equal(link.moved.get(ids.L), sim.clock);
	assert.equal(pendingAt(link, ids.B, sim.clock, room.parents), 1, 'a place is kept for it');
	const first = planned({A: {...still, under: {K: {...still, under: {L: watches}}}}, B: stays, C: still});
	delete first.link.named;
	delete first.link.namings;
	tick(first);
	assert.equal(first.link.named.get(first.ids.B).order, 1, 'on a page that has named nobody yet');
	assert.equal(link.invited, undefined);
	// To the sharer itself: only its source, as the sharer has no name there.
	const up = planned({A: {...still, under: {P: {under: {X: still}}}}, B: still});
	assert.deepEqual(tick(up), [['P', ['A']]]);
	assert.equal(up.link.invited.get(up.ids.P), sim.clock + PENDING_MS);
	assert.deepEqual(up.link.cameFrom.get(up.ids.P), {from: up.ids.A, above: 0, at: sim.clock});
	assert.equal(up.link.named.size, 0);
	// Off the sharer: only its new source.
	const down = planned({M: watches, B: stays, C: still, D: still});
	assert.deepEqual(tick(down), [['M', ['B']]]);
	assert.deepEqual(down.link.cameFrom.get(down.ids.M), {from: 0, above: 0, at: sim.clock});
	// An idle one is not taken straight back, and a relieved one not relieved again.
	const swap = known(planned({S: watches, B: stays, C: still, D: still}), {idle: {S: SEAT_MS}});
	assert.deepEqual(tick(swap), [['S', ['B']]]);
	assert.equal(swap.link.seats.unseated.get(swap.ids.S), sim.clock);
	const relief = known(planned({A: {...still, under: {L: {...watches, ...weak}}}, B: stays, C: still}),
		{late: {L: LATE_MS}});
	assert.deepEqual(tick(relief), [['L', ['B', 'A']]]);
	assert.equal(relief.link.seats.relieved.get(relief.ids.L), sim.clock);
	assert.equal(relief.link.seats.lowered.size, 0, 'it went no further down');
});

test('what the page remembers of a viewer ends in time', () => {
	const room = planned({A: {...still, under: {L: still}}, B: still});
	const {link, ids} = room;
	const gone = 77;
	tick(room);
	const ends = (map, value, ms, why) => {
		map.set(gone, value);
		assert.ok(map.has(gone) && (tick(room, ms - 1), map.has(gone)), `${why}: not yet`);
		// `balance` plans once a second: the next look is a tick later.
		link.balancedAt = -Infinity;
		tick(room, 1);
		assert.ok(!map.has(gone), `${why}: over`);
	};
	ends(link.moved, sim.clock, STAY_MS, 'moved lately');
	ends(link.cameFrom, {from: ids.A, above: 0, at: sim.clock}, BACK_MS, 'where a move took it from');
	ends(link.known, sim.clock, STAY_MS, 'known to the reports');
	ends(link.tookSeen, {takes: 1, at: sim.clock}, STAY_MS, 'what it takes');
	link.invited = new Map();
	ends(link.invited, sim.clock + PENDING_MS, PENDING_MS, 'expected at the sharer');
	// What is only about who is in the reports goes with them.
	link.makes = new Map();
	ends(link.makes, {work: 1, bits: 1, until: sim.clock + 5000}, 5000, 'what a GPU was just given');
	link.took = new Map([[gone, sim.clock], [ids.B, sim.clock]]);
	room.seen.set(gone, {own: 1, at: 0, since: 0});
	tick(room, TREE_MS);
	assert.deepEqual([...link.took.keys()], [ids.B]);
	assert.deepEqual([...room.seen.keys()].sort(), Object.values(ids).sort());
	assert.equal(link.known.get(ids.L), sim.clock);
	// One that comes into the reports is new to them, and has made no choice yet.
	room.seen.delete(ids.L);
	tick(room, TREE_MS);
	assert.deepEqual(room.seen.get(ids.L), {own: 1, at: -Infinity, since: sim.clock});
});

test('a viewer is kept from where it came from only by the calm moves', () => {
	// L is on its own on the last level, and B has the only place for it.
	const lift = {A: {...still, under: {K: {...still, under: {L: watches}}}}, B: stays, C: still};
	const from = (above, source = 'B') => {
		const room = planned(lift);
		room.link.cameFrom = new Map([[room.ids.L, {from: source ? room.ids[source] : 0,
			above: above ? room.ids[above] : 0, at: room.now}]]);
		return tick(room);
	};
	assert.deepEqual(from(''), []);
	assert.deepEqual(from('C'), [['L', ['B', 'K']]], 'B was under C then');
	assert.deepEqual(from('', 'C'), [['L', ['B', 'K']]], 'from someone else');
	assert.deepEqual(from('', ''), [['L', ['B', 'K']]], 'from the sharer');
	// A source further down counts as the same place while it is under the same one.
	const deep = (above) => {
		const room = planned({A: {...still, under: {K: {...still, under: {J: {...still,
			under: {L: watches}}}}}}, C: {...still, under: {B: stays}}});
		room.link.cameFrom = new Map([[room.ids.L, {from: room.ids.B, above: room.ids[above],
			at: room.now}]]);
		return tick(room);
	};
	assert.deepEqual(deep('C'), []);
	assert.deepEqual(deep('A'), [['L', ['B', 'J']]], 'B was under A then');
	// The way back to the sharer's own seat too, for a peak move.
	const seat = (came) => {
		const room = planned({A: {...still, upload: 8 * MBIT, under: {D: still, E: watches}}, B: still});
		if (came) room.link.cameFrom = new Map([[room.ids.E, {from: 0, above: 0, at: room.now}]]);
		return tick(room);
	};
	assert.deepEqual(seat(false), [['E', ['A']]]);
	assert.deepEqual(seat(true), []);
	// A rescue takes any place there is.
	const rescue = planned({A: {...still, ...weak, under: {L: watches}}, B: stays, C: still});
	rescue.link.cameFrom = new Map([[rescue.ids.L, {from: rescue.ids.B, above: 0, at: rescue.now}]]);
	assert.deepEqual(tick(rescue), [['L', ['B', 'A']]]);
});

test('only a viewer whose picture is bad where it is goes to one that guesses it has room', () => {
	const guess = {more: GUESS};
	const told = (tree, seen, options, before) => {
		const room = known(planned(tree, options), seen);
		if (before) before(room);
		return tick(room);
	};
	const B = {...stays, ...guess};
	assert.deepEqual(told({A: {...still, ...weak, under: {F: watches}}, B, C: still}),
		[['F', ['B', 'A']]], 'a rescue');
	assert.deepEqual(told({M: watches, B, C: still}, {}, {upload: 2 * MBIT},
		(room) => { room.link.overSince = room.now - capacity.OVER_MS; }), [['M', ['B']]], 'an overload move');
	assert.deepEqual(told({M: watches, B, C: still, D: still}), [], 'not a surplus');
	assert.deepEqual(told({M: watches, B, C: still, D: still, E: still}), [['M', ['B']]],
		'but for one past the last seat');
	assert.deepEqual(told({S: watches, B, C: still, D: still}, {idle: {S: SEAT_MS}}), [],
		'nor an idle one');
	assert.deepEqual(told({A: {...still, under: {L: {...watches, ...weak}}}, B, C: still},
		{late: {L: LATE_MS}}), [], 'nor a late one');
	assert.deepEqual(told({A: {...still, under: {K: {...still, under: {L: watches}}}}, B, C: still}), [],
		'nor a lift');
	// Someone who passes the stream on proves its upload, whatever it says of one more; who only
	// offers to on a guess gets no seat for it.
	assert.deepEqual(told({A: {...still, under: {P: guess}}, B: still}), []);
	assert.deepEqual(told({A: {...still, under: {P: {...guess, under: {X: still}}}}, B: still}),
		[['P', ['A']]]);
});

test('no move but a rescue takes a viewer from the codec it plays', () => {
	// P plays no AV1 and has the stream from G's GPU, late; B passes on the stream as sent.
	const late = (options, H = {}) => tick(known(planned({G: {...still, gpu: GPU, busy: true,
		under: {P: {...watches, ...weak, plays: 0}}}, B: {...stays, ...H}, C: still}, options),
	{late: {P: LATE_MS}}));
	assert.deepEqual(late({strong: true}), []);
	assert.deepEqual(late({strong: true}, {gpu: GPU, busy: true}), [['P', ['B', 'G']]],
		'to another that converts');
	assert.deepEqual(late({}), [['P', ['B', 'G']]], 'in H.264 anyone will do');
});

test('a viewer that waits in a seat for a converter is no surplus', () => {
	const four = (had) => {
		const room = planned({P: {...still, plays: 0, asks: 2}, M: watches, B: stays, C: still},
			{strong: true});
		if (had) {
			Object.assign(room.link, {coverSeen: new Map([[room.ids.P, room.now]]),
				ableSeen: new Map([[77, room.now]]), here: new Set([77])});
		}
		return room;
	};
	const room = four(true);
	assert.deepEqual(tick(room), []);
	assert.deepEqual([...room.link.sparing], [room.ids.P], 'as a viewer that asks hears too');
	assert.deepEqual(tick(four(false)), [['M', ['B']]], 'one that never had a converter is');
});

test('a move this page said it would make is dropped once something else is done', () => {
	const said = {node: 1, from: 2, to: 3, at: 0};
	const after = (tree, options, change = () => {}) => {
		const room = planned(tree, options);
		room.link.next = said;
		change(room);
		tick(room);
		return room.link.next;
	};
	const P = {...watches, plays: 0, asks: 2};
	assert.equal(after({P, G: {...stays, gpu: GPU}}, {strong: true}), null, 'a cover move');
	assert.equal(after({A: still, B: still, C: still, D: still, E: still}, {}, (room) => {
		seats.seatsOf(room.link).overAt = room.now - SWAP_MS;
	}), null, 'a viewer sent to the relay');
	assert.equal(after({A: still}), null, 'nothing to do any more');
});

test('time over the upload adds up from spell to spell only while one screen is shared', () => {
	const kept = (other) => {
		const room = planned({M: watches, B: still}, {upload: 40 * MBIT});
		Object.assign(room.link, {overFor: capacity.OVER_MS - 1000, overAt: room.now});
		if (other) {
			screens.meet(room.link, 500, {send() {}, close() {}});
			assert.ok(screens.hear(room.link, 500, screens.encode(new Map(), null)));
		}
		tick(room);
		return room.link.overFor;
	};
	assert.equal(kept(false), capacity.OVER_MS - 1000);
	assert.equal(kept(true), 0);
});

test('the sharer weighs what it sends to those still connecting', () => {
	// Two copies on an upload that holds two; the third viewer's is on its way.
	const over = (open, asks) => {
		const room = planned({M: watches, B: stays, C: {...still, open, asks}}, {upload: 2 * ONE + 10});
		tick(room);
		return !!room.link.overSince;
	};
	assert.equal(over(false, 1), true);
	const large = planned({M: watches, C: {...still, open: false, asks: 1}}, {upload: 2 * 6.16 * MBIT / 0.8 + 10});
	tick(large);
	assert.ok(!large.link.overSince, 'a large one');
	capacity.forget();
	const small = {M: watches, C: {...still, open: false, asks: 0}};
	const room = planned(small, {upload: 8.22 * MBIT / 0.8 + 10});
	tick(room);
	assert.ok(!room.link.overSince, 'a small copy to come');
	capacity.forget();
	const less = planned(small, {upload: 8.22 * MBIT / 0.8 - 10});
	tick(less);
	assert.ok(less.link.overSince);
});

test('the share\'s worker hears of viewers that need pictures they may skip', () => {
	const room = planned({A: {...still, more: STEPPED}, B: {...still, ...small, more: STEPPED}});
	const told = [];
	room.link.worker = {postMessage: (message) => told.push(message.stepped)};
	tick(room);
	assert.deepEqual(told, [1], 'one in a branch with the full layer');
	assert.equal(room.link.stepping, 1);
	tick(room, TREE_MS);
	assert.deepEqual(told, [1], 'once');
	for (const peer of room.link.peers.values()) peer.tree[0][4] = SAID;
	tick(room, TREE_MS);
	assert.deepEqual(told, [1, 0]);
});

test('the reports are read as one tree, whatever they say', () => {
	const room = planned({A: {}, B: {}, C: {}});
	const {link, now} = room, [a, b, c] = [1, 2, 3].map((id) => link.peers.get(id));
	const entry = (id, parent, flags = TAKES, more = SAID, codecs = 3) =>
		[id, parent, 0, flags, more, codecs, 0, 0, 0, 0];
	const read = () => survey(link, now);
	// Someone two reports list is where the first has them, and one whose source is in another
	// branch, or in no report, is not there.
	a.tree = [entry(1, 0), entry(4, 1), entry(5, 4)];
	b.tree = [entry(2, 0), entry(4, 2), entry(6, 1), entry(7, 99), entry(8, 7)];
	c.tree = null;
	const {nodes, branches, deepest} = read();
	assert.deepEqual([...nodes.values()].map(({id, parent, level}) => [id, parent, level]),
		[[1, 0, 1], [4, 1, 2], [5, 4, 3], [2, 0, 1], [3, 0, 1]]);
	assert.equal(deepest, 3);
	assert.deepEqual(branches.map(({size}) => size), [3, 1, 1]);
	assert.equal(nodes.get(3).flags, 0, 'one that has not reported offers nothing');
	assert.deepEqual(nodes.get(1).kids.map(({id}) => id), [4]);
	// Weak by its own word, or the sharer's; shaky, whoever watches through it.
	a.tree = [entry(1, 0), entry(4, 1, TAKES | WEAK), entry(5, 4)];
	b.behindAt = now;
	const shown = () => [...read().nodes.values()].map(({id, weak: own, shaky}) => [id, own, shaky]);
	b.tree = [entry(2, 0), entry(6, 2)];
	assert.deepEqual(shown(), [[1, false, false], [4, true, true], [5, false, true],
		[2, true, true], [6, false, true], [3, false, false]]);
	// Everyone behind at once is the sharer's own upload, and says nothing of any of them.
	for (const peer of [a, c]) peer.behindAt = now;
	assert.deepEqual(shown().filter(([, own]) => own), [[4, true, true]]);
	// One viewer alone is no everyone.
	link.peers.delete(1);
	link.peers.delete(3);
	assert.deepEqual(shown(), [[2, true, true], [6, false, true]]);
});

test('what codecs a viewer takes is its own word, else its source\'s, else what its browser may', () => {
	const room = planned({A: {}, B: {}});
	const {link, now} = room, a = link.peers.get(1);
	const takes = (id, more, codecs, asks = 1) => {
		a.want = asks;
		a.tree = [[1, 0, 1, TAKES, id === 1 ? more : SAID, id === 1 ? codecs : 3, 0, 0, 0, 0],
			[4, 1, 0, TAKES, id === 4 ? more : SAID, id === 4 ? codecs : 3, 0, 0, 0, 0]];
		return survey(link, now).nodes.get(id).takes;
	};
	a.takes = 2;
	for (const id of [1, 4]) {
		assert.equal(takes(id, SAID, 1), 1);
		assert.equal(takes(id, TOLD, 2), 2);
		assert.equal(takes(id, SAID, 0, 2), 0, 'its word of none is its word');
		link.cannot = new Map([[id, 1]]);
		assert.equal(takes(id, 0, 0), 2, 'its browser cannot play AV1');
		link.cannot = new Map();
		assert.equal(takes(id, 0, 0), 3, 'nothing is known against either');
	}
	assert.equal(takes(1, 0, 0, 2), 2, 'it asks the sharer for H.264, and says what else it takes');
	assert.equal(takes(4, 0, 0, 2), 3, 'which says nothing of who is under it');
	a.takes = 0;
	assert.equal(takes(1, 0, 0, 2), 0);
	link.cannot = undefined;
	assert.equal(takes(4, 0, 0), 3);
});

test('the seats\' bookkeeping starts, counts and ends as it says', () => {
	const room = planned({S: watches, B: {...stays, under: {L: {...watches, ...weak}}}, C: {...still, ...weak},
		D: {...still, reports: false}});
	const {ids, link} = room, kept = seats.seatsOf(link), start = room.now;
	const at = (ms) => {
		seats.track({...room, now: start + ms});
		return kept;
	};
	at(0);
	assert.deepEqual([...kept.idleSince.keys()], [ids.S, ids.C], 'nobody who offers, serves or is silent');
	assert.deepEqual([...kept.lateSince.keys()].sort(), [ids.L, ids.C].sort());
	assert.equal(at(SEAT_MS - 1).idle.size, 0);
	assert.equal(kept.dull.size, 0);
	at(SEAT_MS);
	assert.deepEqual([...kept.idle], [ids.S], 'one from before planned moves off a seat keeps it');
	assert.equal(kept.idleSince.get(ids.S), start, 'since the first second');
	assert.equal(kept.dull.get(ids.S), start + SEAT_MS + DULL_MS);
	// No longer idle, no longer late.
	const {nodes} = room;
	nodes.get(ids.S).flags |= TAKES;
	nodes.get(ids.L).weak = false;
	at(SEAT_MS + 1);
	assert.deepEqual([kept.idle.size, kept.idleSince.has(ids.S), kept.lateSince.has(ids.L)],
		[0, false, false]);
	// Out of the reports.
	nodes.delete(ids.C);
	at(SEAT_MS + 2);
	assert.deepEqual([kept.idleSince.size, kept.lateSince.size], [0, 0]);
	// What only time ends.
	for (const [map, ms] of [[kept.unseated, SEAT_REST_MS], [kept.relieved, LATE_REST_MS]]) {
		map.set(ids.S, start);
		assert.ok((at(ms - 1), map.has(ids.S)));
		assert.ok((at(ms), !map.has(ids.S)));
	}
	kept.dull.set(ids.S, start + 5);
	assert.ok((at(4), kept.dull.has(ids.S)));
	assert.ok((at(5), !kept.dull.has(ids.S)));
	kept.lowered.set(ids.S, {from: ids.B, at: start, better: 0, need: null});
	assert.ok((at(UNDO_UNTIL_MS - 1), kept.lowered.has(ids.S)));
	assert.ok((at(UNDO_UNTIL_MS), !kept.lowered.has(ids.S)));
});

test('a relief keeps what delay the room needed in the ten seconds before it', () => {
	const room = planned({A: stays});
	const {link, ids} = room, kept = seats.seatsOf(link), node = room.nodes.get(ids.A);
	const relieve = (now) => {
		seats.noted({link, now}, {kind: 'relief', deeper: 1, node});
		return kept.lowered.get(node.id);
	};
	assert.deepEqual(relieve(room.now), {from: 0, at: room.now, better: 0, need: null}, 'nobody said');
	kept.needs = [{at: room.now, need: 400}, {at: room.now + 1000, need: 200}];
	seats.track({...room, now: room.now + LATE_MS - 1});
	assert.equal(relieve(room.now + LATE_MS - 1).need, 400);
	seats.track({...room, now: room.now + LATE_MS});
	assert.equal(relieve(room.now + LATE_MS).need, 200);
	seats.noted({link, now: room.now}, {kind: 'undo', node});
	assert.equal(kept.lowered.size, 0);
	seats.noted({link, now: room.now}, {kind: 'relief', deeper: 0, node});
	assert.equal(kept.lowered.size, 0, 'one no further down is not sent back');
	seats.noted({link, now: room.now}, {node});
	assert.equal(kept.unseated.size, 0, 'a move of no kind is not kept');
});

test('a fifth viewer has fifteen seconds, then the newest goes to the relay and rests', () => {
	const five = {A: {...still, joined: 90000}, B: {...still, joined: 40000}, C: {...still, joined: 60000},
		D: {...still, joined: 80000}, E: {...still, joined: 70000}};
	const room = planned(five), {link, ids} = room, start = room.now;
	assert.deepEqual(tick(room), []);
	assert.equal(link.seats.overAt, start);
	assert.deepEqual(tick(room, SWAP_MS - 1), []);
	link.balancedAt = -Infinity;
	assert.deepEqual(tick(room, 1), [['B', 'relay']], 'the newest, wherever the reports list it');
	assert.equal(link.seats.overAt, 0);
	assert.equal(link.seats.dull.get(ids.B), sim.clock + DULL_MS);
	assert.equal(link.seats.restUntil, sim.clock + SWAP_REST_MS);
	// One on its way out counts no more, nor is it sent twice.
	assert.deepEqual(tick(room, TREE_MS), []);
	assert.equal(link.seats.overAt, 0);
	assert.deepEqual(tick(room, SWAP_MS), []);
	// Four are no more than there are seats for.
	const four = planned({A: still, B: still, C: still, D: still});
	tick(four);
	assert.equal(four.link.seats.overAt, 0);
});

test('one is sent to the relay before any move, and nobody is moved on reports that still show it', () => {
	const room = planned({M: {joined: 1}, B: stays, C: still, D: still, E: still});
	seats.seatsOf(room.link).overAt = room.now - SWAP_MS;
	assert.deepEqual(tick(room), [['M', 'relay']]);
	assert.equal(room.link.seats.dull.get(room.ids.M), sim.clock + DULL_MS,
		'and gets no swap seat for a while, though it takes viewers');
});

test('the swap seat is weighed at the smallest picture an idle viewer gets', () => {
	const four = {S: {...watches, ...small}, T: watches, B: still, C: still};
	const offered = (options, uplink) => {
		const room = planned(four, options);
		for (const name of ['S', 'T']) seats.seatsOf(room.link).idle.add(room.ids[name]);
		if (uplink) {
			const channel = {};
			uploads.answer(channel, 9);
			channel.onmessage({data: new Uint8Array([2, uploads.CHECK, uploads.TELL,
				capacity.fine(uplink)]).buffer});
		}
		return seats.swaps(room.link, 9, room.now);
	};
	assert.equal(offered({}, 4 * MBIT), true, 'it could pass on the small one');
	assert.equal(offered({}, 2 * MBIT), false);
	uploads.resetChecks();
	// The sharer sends 20.54, and the newcomer the small picture first: 2.06 more.
	assert.equal(offered({upload: 22.6 * MBIT / 0.8 + 10}), true);
	assert.equal(offered({upload: 22.6 * MBIT / 0.8 - 10}), false);
});

test('a viewer a move sent away is taken straight back, for as long as the move is new', () => {
	const back = (change = {}, viewers = {A: still, B: still}) => {
		const room = planned(viewers);
		room.link.cameFrom = new Map([[9, {from: 0, above: 0, at: room.now - 1000, ...change}]]);
		return expected(room.link, 9);
	};
	assert.equal(back(), true);
	assert.equal(back({at: sim.clock - MOVE_GAP_MS + 1}), true);
	assert.equal(back({at: sim.clock - MOVE_GAP_MS}), false, 'too long ago');
	assert.equal(back({from: 1}), false, 'it was someone else\'s');
	assert.equal(back({}, {A: still, B: still, C: still, D: still}), false, 'no seat');
	const room = planned({A: still});
	assert.equal(expected(room.link, 9), false);
	room.link.invited = new Map([[9, room.now + 1]]);
	assert.equal(expected(room.link, 9), true, 'one the sharer sent for');
	assert.equal(expected(room.link, 9), false, 'once');
});

test('those on their way to someone count there until they are, or the time is up', () => {
	const room = planned({A: {under: {X: still}}, B: {}});
	const {link, ids, now, parents} = room;
	const count = (at = now) => pendingAt(link, ids.A, at, parents);
	assert.equal(count(), 0);
	direct.claim(link, ids.A, 50, now);
	assert.equal(count(), 1);
	assert.equal(count(now + PENDING_MS - 1), 1);
	assert.equal(count(now + PENDING_MS), 0);
	direct.claim(link, ids.A, ids.X, now);
	assert.equal(count(), 1, 'one who is there already counts in its report');
	direct.claim(link, ids.A, ids.B, now);
	assert.equal(count(), 2, 'one who is still elsewhere does not');
	assert.equal(pendingAt(link, ids.B, now, parents), 0);
	// Namings go round: the one named last has the highest order, and old names are dropped.
	assert.equal(link.named.get(ids.A).order, link.namings);
	direct.claim(link, ids.B, 51, now);
	assert.ok(link.named.get(ids.B).order > link.named.get(ids.A).order);
	direct.claim(link, ids.A, 52, now + PENDING_MS);
	assert.deepEqual([...link.named.get(ids.A).viewers.keys()], [52]);
});

test('a cover move counts as its GPU\'s work from the moment it is told', () => {
	const {link, ids} = planned({P: {...watches, plays: 0, asks: 2}, G: {gpu: GPU}}, {strong: true});
	simulated(() => direct.balance(link));
	assert.deepEqual(link.outbox.map(({to, payload}) => [to, payload.via]), [[ids.P, [ids.G]]]);
	assert.ok(link.makes.get(ids.G).work > 0);
});

test('the times and limits are the ones the documents give', async () => {
	// docs/balancing.md, docs/codecs.md, and "How stream balancing works" say what each is for: a number
	// changed here is changed there too, and some are Sloan's own (SPARE_MS, MAX_DIRECT and what decides
	// them).
	const from = async (name) => import(`../../../web/js/engine/${name}.js`);
	const rows = {
		direct: {FAN_OUT: 2, SHARER_FAN_OUT: 3, MAX_DIRECT: 4, MAX_DEPTH: 5, MAX_VIA: 4, TREE_MS: 1000,
			SETTLE_MS: 3000, MOVE_GAP_MS: 5000, STAY_MS: 30000, BACK_MS: 300000, PENDING_MS: 3000,
			WAIT_MS: 3000, REJOIN_MS: 1000, CONNECT_MS: 10000, SLOW_MS: 4000, SIGNALS: 64,
			// What each bit and size in a report means, to older pages in the same room as well.
			TREE: 6, TREE_ENTRY: 10, TREE_MAX: 32, TREE_WIDE: 14, WIDE_ENTRY: 16, BALANCE: 4, MOVES: 8,
			TAKES: 1, OWN_FULL: 2, MOVABLE: 4, DIRECT_MOVE: 64, WEAK: 128, TOLD: 1, BUSY: 2, STEPPED: 4,
			SAID: 8, ELSE: 16, TURNED: 32, QUEUED: 64, GUESS: 128},
		seats: {SEAT_MS: 10000, SEAT_REST_MS: 300000, DULL_MS: 300000, SWAP_MS: 15000, SWAP_REST_MS: 60000,
			LATE_MS: 10000, LATE_REST_MS: 300000, UNDO_AFTER_MS: 30000, UNDO_UNTIL_MS: 90000,
			UNDO_GAIN_MS: 50},
		capacity: {SAFE: 0.8, NOMINAL: 10000000, FADE: 0.9, OUT_FADE: 0.9, LIFT: 0.03, TOP: 64000000,
			CALM_MS: 30000, CALM_TIMES: 4, MAX_CALM_MS: 480000, CONFIRM_MS: 10000, APART_MS: 15000,
			NEW_MS: 5000, QUICK_MS: 3000, BREAK_MS: 2500, STEADY: 0.25, AGAIN: 1.15, OVER_MS: 5000,
			TOTAL_STEP: 1000000, TOTAL_SHARE: 0.1, SHARE_STEP: 0.1, TRIAL_MS: 15000, OVER_KEEP_MS: 180000},
		cover: {COVER_MS: 4000, COVER_RETRY_MS: 5000, COVER_GAP_MS: 1000, GRACE_MS: 1500, KEEP_MS: 60000,
			SPARE_MS: 20000},
		screens: {SCREENS: 19, WORKS: 20, HEAD: 12, ENTRY: 8, MOST: 64, RATE: 40, SILENT_MS: 5000,
			GAP_MS: 100, FLUX_MS: 4000, NOTICE_MS: 500, MARK_MS: 3000, RETRY_MS: 2000, RETRY_MOST_MS: 60000},
		gpu: {WORN_MS: 480000, RELIEF: 0.25},
		'upload-check': {START: 2000000, TOP: 22000000, FAST: 16000000, DOUBLE_MS: 60, HIGH_MS: 60,
			OVER: 1.15, SPAN_MS: 80, SPAN_MOST_MS: 300, SAME: 1.25, MOST_MS: 1200, MOST_BYTES: 700000,
			WAIT_MS: 3000, TURN_MS: 2500, BESIDE_MS: 500, ROOM_MS: 80, HELLO_MS: 200, UPLINK_MS: 600000,
			CHECK: 20, HELLO: 0, GO: 1, DATA: 2, ACK: 3, TELL: 4, SIZE: 1100, WIRE_SIZE: 1180, ACK_BYTES: 24,
			ACK_GAP_MS: 5,
			TRIES: 2, ALL_TRIES: 6, RUN_MS: 8000, FRESH_MS: 60000},
	};
	for (const [name, numbers] of Object.entries(rows)) {
		const module = await from(name);
		assert.deepEqual(Object.fromEntries(Object.keys(numbers).map((key) => [key, module[key]])), numbers,
			name);
	}
});
