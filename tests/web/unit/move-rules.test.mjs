// The planned moves one rule at a time (capacity.js, direct.js, rescue.js, seats.js): which of two
// places a move takes, by each thing that tells them apart, and everything that keeps a viewer
// from being moved or a place from being used. The rooms of room-sim.mjs play the common ones
// second by second (seats.test.mjs, moves.test.mjs, scenarios.test.mjs), and hardly ever come to
// two places alike but for one thing, which is all a tie-break is about: 22 of 45 small breaks of
// this code went unnoticed there (Dec 24). Each room here is one tick of planned.mjs.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {MBIT, mirrored, planned} from './planned.mjs';

const direct = await import('../../../web/js/engine/direct.js');
const capacity = await import('../../../web/js/engine/capacity.js');
const {rescueMove} = await import('../../../web/js/engine/rescue.js');
const seats = await import('../../../web/js/engine/seats.js');
const {links} = await import('../../../web/js/engine/state.js');

const {
	DIRECT_MOVE, MOVABLE, MOVE_GAP_MS, SETTLE_MS, layerMove, peakMove,
} = direct;
const {leaving, liftMove, overloadMove, surplusMove} = capacity;

afterEach(() => {
	links.clear();
	capacity.forget();
});

// A 1080p60 screen in H.264: a copy of the world layer is 2.06 Mbit/s with its sound, one of the
// full layer 6.16. An upload holds what is within 0.8 of it, so 7.7 is just enough for one.
const ONE = 7700000;
// Viewers who only watch, those who stay where they are, and those on the small picture.
const watches = {takes: false};
const stays = {without: DIRECT_MOVE | MOVABLE};
const small = {full: false};
const still = {...watches, ...stays};
const under = (name, spec = {}) => ({...watches, ...stays, under: {[name]: spec}});

// What `move` moves in the room of `tree`, listed either way round.
const moves = (move, tree, options, expected, why) => {
	for (const [way, one] of [['as listed', tree], ['the other way round', mirrored(tree)]]) {
		const room = planned(one, options);
		assert.deepEqual(room.said(move(room)), expected, `${why} (${way})`);
		links.clear();
	}
};
// The same rooms one after another: [why, tree, expected, options].
const each = (move, rooms) => {
	for (const [why, tree, expected, options = {}] of rooms) moves(move, tree, options, expected, why);
};

test('an overload move goes where the sharer and the tree are best off, then round-robin', () => {
	each(overloadMove, [
		// To P the sharer sends 8.22 of the 9.6 it may, to C, whose branch would start to carry
		// the full layer, 12.32.
		['the sharer back within its upload, though a level deeper',
			{M: {}, B: under('P'), C: {...stays, ...small}}, ['M', 'P'], {upload: 12 * MBIT}],
		['the fewest levels, though it serves someone already',
			{M: {}, B: {...stays, under: {X: watches}}, C: under('P')}, ['M', 'B']],
		['the fewest levels, though the sharer sends more for it',
			{M: {}, B: {...stays, ...small}, C: under('P')}, ['M', 'B']],
		['the sharer\'s lowest upload, though it serves someone already',
			{M: {}, B: {...stays, under: {X: watches}}, C: {...stays, ...small}}, ['M', 'B']],
		// M asks for the full layer and nobody there watches full screen.
		['a branch with the layer the viewer has',
			{M: {...small, asks: 1}, B: {...stays, under: {X: watches}}, C: {...stays, ...small}},
			['M', 'B']],
		['the fewest viewers moved',
			{M: {under: {X: watches}}, N: {...watches}, B: {...stays},
				C: under('Y', under('Z', watches))}, ['N', 'B']],
		['the shallowest place, though it serves someone already',
			{M: {}, B: {...stays, under: {X: watches}},
				C: {...watches, ...stays, under: {P: {}, Y: under('Z', watches)}}}, ['M', 'B']],
		['the least of what an upload carries, though it serves someone already',
			{M: small, B: {...stays, ...small, upload: 10 * MBIT, under: {X: {...watches, ...small}}},
				C: {...stays, ...small, upload: 4 * MBIT}}, ['M', 'B']],
		['one viewer on 5 Mbit/s before two on 9.5',
			{M: small, B: {...stays, ...small, upload: 9.5 * MBIT, under: {X: {...watches, ...small}}},
				C: {...stays, ...small, upload: 5 * MBIT}}, ['M', 'C']],
		['the one named longest ago',
			{M: {}, B: {...stays, turn: 5}, C: {...stays, turn: 9}}, ['M', 'C']],
		['one never named, before the first that was', {M: {}, B: {...stays, turn: 99}, C: stays},
			['M', 'C']],
	]);
});

test('an overload move takes only a viewer that may go, to a place that holds it', () => {
	const pair = (M, B, options) => [{M, B: {...stays, ...B}}, options];
	for (const [why, [tree, options], expected] of [
		['one free place', pair({}, {}), ['M', 'B']],
		['a viewer from before planned moves', pair({without: DIRECT_MOVE}, {}), null],
		['one moved lately', pair({moved: 1000}, {}), null],
		['one in the reports just now', pair({since: SETTLE_MS - 1}, {}), null],
		['one in the reports long enough', pair({since: SETTLE_MS}, {}), ['M', 'B']],
		['nobody under a viewer of its own', pair({...watches, under: {K: {}}}, watches), null],
		['a place that takes nobody', pair({}, watches), null],
		['a weak place', pair({}, {weak: true}), null],
		['a place that watches through a weak one', pair({}, {weak: true, under: {P: {}}}), null],
		['a place with one viewer on its way', pair({}, {named: [90]}), ['M', 'B']],
		['a place with two', pair({}, {named: [90, 91]}), null],
		['a place with one viewer and one on its way',
			pair({}, {takes: true, named: [90], under: {X: watches}}), null],
		['an upload that just holds it', pair({}, {upload: ONE}), ['M', 'B']],
		['an upload that just does not', pair({}, {upload: ONE - 10}), null],
		['an upload that holds one and has one on its way', pair({}, {upload: ONE, named: [90]}), null],
		['an upload that holds a small copy only', pair({}, {...small, upload: 4 * MBIT}), null],
		['for a viewer on the small picture', pair(small, {...small, upload: 4 * MBIT}), ['M', 'B']],
		['a place ruled out', pair({}, {}, {barred: ['B']}), null],
	]) moves(overloadMove, tree, options, expected, why);
	// Four levels down there is room for one more, not for one that brings a viewer.
	moves(overloadMove, {M: watches, A: under('B', under('C', under('D', {})))}, {}, ['M', 'D'],
		'to the fifth level');
	moves(overloadMove, {M: {...watches, under: {K: watches}}, A: under('B', under('C', under('D', {})))},
		{}, null, 'no sixth level');
	moves(overloadMove, {M: watches, A: under('B', under('C', under('D', under('E', {}))))}, {}, null,
		'nobody under the fifth level');
});

test('a surplus move waits for those on their way, and keeps to a branch with the viewer\'s layer', () => {
	const four = (more, B = {}) => ({M: {}, B: {...stays, ...B}, C: {...watches, ...stays},
		D: {...watches, ...stays, ...more}});
	each(surplusMove, [
		['a fourth viewer', four({}), ['M', 'B']],
		['one of the four on its way off', four({moved: MOVE_GAP_MS - 1}), null],
		['one that should have gone by now', four({moved: MOVE_GAP_MS}), ['M', 'B']],
		['a branch that carries only the small picture', four({}, small), null],
		['three viewers', {M: {}, B: stays, C: stays}, null],
	]);
	const room = planned(four({}));
	room.waiting = new Set([room.ids.C]);
	assert.equal(leaving(room), 1);
	assert.equal(surplusMove(room), null, 'one of the four waits for a converter');
	// One that is both counts once.
	room.moved.set(room.ids.C, room.now);
	assert.equal(leaving(room), 1);
	// A viewer on the small picture has no place in a branch with the full layer either.
	assert.equal(surplusMove(planned({M: small, B: stays, C: stays, D: stays})), null);
});

// The viewers of `since` (name: for how many ms) hold a seat of the sharer's idle, or, `late`, the
// stream reaches them late.
const idling = (since, fit = true) => (room) => {
	const kept = seats.seatsOf(room.link);
	for (const [name, ms] of Object.entries(since)) {
		kept.idle.add(room.ids[name]);
		kept.idleSince.set(room.ids[name], room.now - ms);
	}
	return seats.seatMove(room, fit);
};

test('an idle viewer leaves its seat for the bottom of the tree', () => {
	const S = watches, move = idling({S: 20000}), any = idling({S: 20000}, false);
	each(move, [
		['the fewest levels, though it serves someone already',
			{S, B: {under: {X: watches}}, C: under('P')}, ['S', 'B']],
		['the deepest place that adds no level, though it serves someone already',
			{S, B: {}, C: {...watches, under: {P: {under: {X: watches}}}}}, ['S', 'P']],
		['the least loaded, though it was named last',
			{S, B: {under: {X: watches}, turn: 9}, C: {turn: 5}}, ['S', 'C']],
		['one with a viewer on its way is no emptier than one that serves one',
			{S, B: {under: {X: watches}, turn: 9}, C: {named: [90], turn: 5}}, ['S', 'B']],
		['the one named longest ago', {S, B: {turn: 5}, C: {turn: 9}}, ['S', 'C']],
		['a branch with the small picture is no place for one on the full layer',
			{S, B: small}, null],
	]);
	each(any, [
		['unless any will do', {S, B: small}, ['S', 'B']],
		['and then a branch with its layer first, though it serves someone already',
			{S, B: small, C: {under: {X: watches}}}, ['S', 'C']],
		['an upload that holds a small copy, but not the full one it would start to carry',
			{S, B: {...small, upload: 4 * MBIT}}, null],
	]);
	moves(idling({S: 20000, T: 30000}), {S, T: watches, B: {}}, {}, ['T', 'B'],
		'the one idle longest');
});

test('an idle viewer moves only once settled, to a place that holds it', () => {
	const move = idling({S: 20000});
	each(move, [
		['one free place', {S: watches, B: {}}, ['S', 'B']],
		['a viewer moved lately', {S: {...watches, moved: 1000}, B: {}}, null],
		['one in the reports just now', {S: {...watches, since: SETTLE_MS - 1}, B: {}}, null],
		['one in the reports long enough', {S: {...watches, since: SETTLE_MS}, B: {}}, ['S', 'B']],
		['one that has left its seat since', {B: {under: {S: watches}}, C: {}}, null],
		['a place that takes nobody', {S: watches, B: watches}, null],
		['a place that watches through a weak one',
			{S: watches, B: {...watches, weak: true, under: {P: {}}}}, null],
		['a full place', {S: watches, B: {named: [90, 91]}}, null],
		['an upload that just holds it', {S: watches, B: {upload: ONE}}, ['S', 'B']],
		['an upload that just does not', {S: watches, B: {upload: ONE - 10}}, null],
		['an upload with one on its way', {S: watches, B: {upload: ONE, named: [90]}}, null],
		['a place ruled out', {S: watches, B: {}}, null, {barred: ['B']}],
		['the fifth level', {S: watches, A: under('B', under('C', under('D')))}, ['S', 'D']],
		['no sixth level', {S: watches, A: under('B', under('C', under('D', under('E'))))}, null],
	]);
	// Idle still on the books, but gone from the reports.
	const room = planned({B: {}});
	seats.seatsOf(room.link).idle.add(77);
	assert.equal(seats.seatMove(room, true), null);
});

test('a surplus takes an idle viewer off its seat, into any branch only past the last seat', () => {
	const surplus = (room) => {
		idling({S: 20000})(room);
		return seats.seatSurplus(room);
	};
	const S = {...watches}, other = {...watches, ...small};
	each(surplus, [
		['three seats taken', {S, B: {}, C: watches}, null],
		['a fourth', {S, B: {}, C: watches, D: watches}, ['S', 'B']],
		['a fourth, with one on its way off', {S, B: {}, C: watches, D: {...watches, moved: 1000}}, null],
		['a fourth, with only the small picture to go to', {S, B: small, C: other, D: other}, null],
		['a fifth', {S, B: small, C: other, D: other, E: other}, ['S', 'B']],
		['a fifth, with one on its way off',
			{S, B: small, C: other, D: other, E: {...other, moved: 1000}}, null],
	]);
});

test('a free seat goes to whoever saves the most levels', () => {
	const {promoteMove} = seats;
	each(promoteMove, [
		// L alone is on the last level. Q brings as many levels closer (three viewers, one each),
		// but the tree is no shallower until L is lifted too.
		['one that makes the tree shallower at once, before one that needs a lift after it',
			{A: under('P', under('O', {...stays, under: {L: {}}})),
				B: {...watches, under: {Q: {...watches, under: {X: watches, Y: watches}}}}},
			['L', 'sharer']],
		// O with two viewers saves three levels, P with one saves four, L alone three.
		['the most levels saved, each viewer it brings counted',
			{A: {under: {O: {under: {P: {under: {L: {}}}}}}}, B: watches}, ['P', 'sharer']],
		// P with one viewer saves two levels, and L alone two.
		['the shallowest', {A: {under: {P: {under: {L: {}}}}}, B: watches}, ['P', 'sharer']],
	]);
	// Alike in all: the lower id, wherever the reports list it.
	const twin = (P, Q) => ({A: {...watches, under: {P: {id: P, under: {X: watches}}}},
		B: {...watches, under: {Q: {id: Q, under: {Y: watches}}}}});
	moves(promoteMove, twin(50, 60), {}, ['P', 'sharer'], 'the lower id');
	moves(promoteMove, twin(60, 50), {}, ['Q', 'sharer'], 'the lower id, listed last');
	const move = promoteMove(planned(twin(50, 60)));
	assert.equal(move.invite, true, 'the sharer takes it when it asks');
	assert.equal(move.kind, 'promote');
});

test('a viewer rises only while it may, and the sharer\'s sure upload holds it', () => {
	const {promoteMove} = seats;
	const room = (P, more = {}) => ({A: {...watches, under: {P: {under: {X: watches}, ...P}}}, ...more});
	each(promoteMove, [
		['two seats free', room({}), ['P', 'sharer']],
		['one seat free', room({}, {B: watches}), ['P', 'sharer']],
		['none free', room({}, {B: watches, C: watches}), null],
		['one that only offers to pass the stream on', {A: {...watches, under: {P: {}}}},
			['P', 'sharer']],
		['one that does not', {A: {...watches, under: {P: watches}}}, null],
		['the sharer\'s own viewers are there already', {A: {}}, null],
		['a weak one', room({weak: true}), null],
		['one from before planned moves', room({without: MOVABLE}), null],
		['one moved lately', room({moved: 1000}), null],
		['one in the reports just now', room({since: SETTLE_MS - 1}), null],
		['one in the reports long enough', room({since: SETTLE_MS}), ['P', 'sharer']],
		['one the sharer may not take', room({}), null, {barred: ['sharer']}],
		['an upload that just holds two copies', room({}), ['P', 'sharer'], {upload: 2 * ONE}],
		['an upload that just does not', room({}), null, {upload: 2 * ONE - 10}],
	]);
	// On the small picture a copy more is a small one.
	const tiny = {A: {...watches, under: {P: small}}};
	tiny.A.full = false;
	moves(promoteMove, tiny, {upload: 5.2 * MBIT}, ['P', 'sharer'], 'a small copy more');
	// What a lift added to the measure is a guess, and pulls nobody onto the sharer.
	const crept = planned(room({}), {upload: 2 * ONE});
	capacity.page.held = ONE;
	assert.equal(promoteMove(crept), null, 'a measure that crept up');
	// One moved off a seat lately is not taken straight back.
	const back = planned(room({}));
	seats.seatsOf(back.link).unseated.set(back.ids.P, back.now);
	assert.equal(promoteMove(back), null, 'one moved off a seat');
});

test('a promotion that leaves one viewer on the last level needs a place for it two levels up', () => {
	const {promoteMove} = seats;
	// P would rise, and Y be left alone on the third level. `A` and `B` say what else they are.
	const room = (A, B = watches, Y = {}) => ({A: {...watches, under: {P: {...watches, under: {X: watches}},
		K: watches}, ...A}, B: {...watches, ...B, under: {Q: {...watches, ...stays, under: {Y: {...watches,
		...stays, ...Y}}}}}});
	each(promoteMove, [
		// A serves two and offers nothing, but P's place there comes free.
		['the place it leaves', room({}), ['P', 'sharer']],
		['whose upload just holds two copies', room({upload: 2 * ONE}), ['P', 'sharer']],
		['whose upload just does not', room({upload: 2 * ONE - 10}), null],
		['with someone on their way to it already', room({named: [90]}), null],
		['ruled out', room({}), null, {barred: ['A']}],
		['another\'s', room({}, {takes: true}), ['P', 'sharer'], {barred: ['A']}],
		['another\'s that takes nobody', room({}), null, {barred: ['A']}],
		['another\'s that is weak', room({}, {takes: true, weak: true}), null, {barred: ['A']}],
		['another\'s that is full', room({}, {takes: true, named: [90]}), null, {barred: ['A']}],
		['another\'s that holds one copy', room({}, {takes: true, upload: ONE}), null, {barred: ['A']}],
	]);
	// Its place has to be in a branch with the layer Y has.
	const other = room({});
	Object.assign(other.B, small);
	Object.assign(other.B.under.Q, small);
	Object.assign(other.B.under.Q.under.Y, small);
	moves(promoteMove, other, {}, null, 'a branch with another layer');
	// Two left there: a lift takes one, and the tree is as deep as it was.
	const two = room({}, {takes: true});
	two.B.under.Q.under.Z = {...watches, ...stays};
	moves(promoteMove, two, {}, null, 'two left on the last level');
	// Nobody is on their way two levels up from the second: Y would still be there.
	moves(promoteMove, {A: {...watches, under: {P: {}, K: watches}}, B: watches}, {}, null,
		'a tree of two levels stays so');
});

test('an idle viewer makes way for a forwarder that can use its seat', () => {
	const {swapMove} = seats;
	const swap = (room) => {
		idling({S: 20000})(room);
		return swapMove(room);
	};
	// P passes the stream on from the second level, and T has room for S beside it.
	const room = (P = {}, T = {}, S = {}) => ({S: {...watches, ...S},
		A: {...watches, under: {P: {under: {X: watches, Y: watches}, ...P}}}, T: {...stays, ...T}});
	each(swap, [
		['every seat taken', room(), ['S', 'T']],
		['one free: the forwarder takes that', {S: watches, A: room().A}, null],
		['a fourth: the surplus goes first', {...room(), D: watches}, null],
		['one that only offers to pass the stream on', room({under: {}}), null],
		['a weak forwarder', room({weak: true}), null],
		['one moved lately', room({moved: 1000}), null],
		['an upload that holds three copies: S\'s is off before P\'s goes out', room(), ['S', 'T'],
			{upload: 3 * ONE}],
		['an upload that does not', room(), null, {upload: 3 * ONE - 10}],
		['the forwarder may not rise', room(), null, {barred: ['sharer']}],
		['the idle one has nowhere to go', room({}, watches), null],
		['the idle one may not go there', room(), null, {barred: ['T']}],
	]);
	// T1 is the deeper place, but there S would be on the last level itself.
	moves(swap, room({}, {under: {T1: stays}}), {}, ['S', 'T'], 'a place that needs no lift after it');
	// P's viewers come a level up with it, and Z then goes beside S under T, two levels up: the place
	// P leaves is no use, as A's upload holds only the copy it has to go on sending.
	const poor = {upload: MBIT};
	const later = (T) => ({S: watches, A: {...watches, ...poor, under: {T: {...stays, ...T},
		P: {...watches, ...poor, under: {X: {...watches, under: {W: watches}}}}}},
	C: {...still, under: {Y: {...still, ...poor, under: {V: {...watches, under: {Z: watches}}}}}}});
	moves(swap, later({}), {}, ['S', 'T'], 'a place for both that are left at the bottom');
	moves(swap, later({named: [90]}), {}, null, 'a place for one of them');
	// S on the small picture frees a small copy, and P needs a large one: 14.38 Mbit/s in all.
	const light = room({}, small, small);
	moves(swap, light, {upload: 17.9 * MBIT}, null, 'a small copy off, a large one on');
	moves(swap, light, {upload: 18 * MBIT}, ['S', 'T'], 'with room for the difference');
});

// `L` has been late for so long (name: ms), and `reliefMove` picks.
const lateFor = (since) => (room) => {
	const kept = seats.seatsOf(room.link);
	for (const [name, ms] of Object.entries(since)) kept.lateSince.set(room.ids[name], room.now - ms);
	return seats.reliefMove(room);
};

test('a late viewer goes to the nearest place, and the one late longest goes first', () => {
	const {LATE_MS} = seats;
	const L = {...watches, weak: true}, move = lateFor({L: LATE_MS});
	each(move, [
		['above it, though that place serves someone already',
			{A: {...watches, under: {L}}, B: {under: {X: watches}}, C: under('P')}, ['L', 'B']],
		['above it before beside it, though the tree is as deep either way',
			{A: {...watches, under: {L}}, B: {...watches, under: {P: {}, Q: {...watches,
				under: {Y: watches}}}}, C: {under: {X: watches}}}, ['L', 'C']],
		['the shallowest place',
			{A: under('K', {...watches, under: {L}}), B: {under: {X: watches}}, C: under('P')}, ['L', 'B']],
		['the least loaded, though it was named last',
			{A: {...watches, under: {L}}, B: {under: {X: watches}, turn: 9}, C: {turn: 5}}, ['L', 'C']],
		['one with a viewer on its way is no emptier than one that serves one',
			{A: {...watches, under: {L}}, B: {under: {X: watches}, turn: 9}, C: {named: [90], turn: 5}},
			['L', 'B']],
		['the one named longest ago',
			{A: {...watches, under: {L}}, B: {turn: 5}, C: {turn: 9}}, ['L', 'C']],
		['one never named, before the first that was',
			{A: {...watches, under: {L}}, B: {turn: 99}, C: {}}, ['L', 'C']],
	]);
	const two = {A: {...watches, under: {L, N: L}}, B: {}};
	moves(lateFor({L: LATE_MS, N: LATE_MS + 1}), two, {}, ['N', 'B'], 'the one late longest');
	// Where it goes a level further from the sharer, that is said, for an undo.
	const further = move(planned({A: {...watches, under: {L}}, B: under('P', {under: {X: watches}})}));
	assert.equal(further.target.level, 2);
	assert.equal(further.deeper, 1);
	assert.equal(move(planned(two)).deeper, 0);
});

test('a late viewer is moved only for itself, once, to a place that holds it', () => {
	const {LATE_MS} = seats, move = lateFor({L: LATE_MS});
	const pair = (L = {}, B = {}, A = {}) => ({A: {...watches, ...A,
		under: {L: {...watches, weak: true, ...L}}}, B});
	each(move, [
		['late long enough', pair(), ['L', 'B']],
		['one that serves someone', pair({under: {X: watches}}), null],
		['one with a weak source, which a rescue moves', pair({}, {}, {weak: true}), null],
		['one whose source watches through a weak one',
			{C: {...watches, weak: true, under: {A: pair().A}}, B: {}}, null],
		['one from before planned moves', pair({without: MOVABLE}), null],
		['one moved lately', pair({moved: 1000}), null],
		['one in the reports just now', pair({since: SETTLE_MS - 1}), null],
		['one in the reports long enough', pair({since: SETTLE_MS}), ['L', 'B']],
		['the source it has', {A: {under: {L: {...watches, weak: true}}}, B: watches}, null],
		['a place that takes nobody', pair({}, watches), null],
		['a weak place', pair({}, {weak: true}), null],
		['a full place', pair({}, {named: [90, 91]}), null],
		['an upload that just holds it', pair({}, {upload: ONE}), ['L', 'B']],
		['an upload that just does not', pair({}, {upload: ONE - 10}), null],
		['an upload with one on its way', pair({}, {upload: ONE, named: [90]}), null],
		['a place ruled out', pair(), null, {barred: ['B']}],
		['a place that would add a level', {A: pair().A, B: under('P')}, null],
		['a place further down than it is', {A: pair().A, B: under('P', under('Q'))}, null],
		// B's branch would start to carry the full layer for L: 4.1 Mbit/s more than the 8.22 sent.
		['a sharer that holds the larger layer too', pair({}, small), ['L', 'B'],
			{upload: 12.32 * MBIT / 0.8 + 10}],
		['a sharer that does not', pair({}, small), null, {upload: 12.32 * MBIT / 0.8 - 10}],
		['a sharer whose copies stay as they are, however little it has', pair(), ['L', 'B'],
			{upload: MBIT}],
		['an upload that holds the small picture, for a viewer on that',
			pair(small, {...small, upload: 4 * MBIT}), ['L', 'B']],
	]);
	const silent = planned(pair());
	silent.nodes.get(silent.ids.L).children = 1;
	assert.equal(move(silent), null, 'one that serves someone the reports do not have yet');
	moves(lateFor({L: LATE_MS - 1}), pair(), {}, null, 'late not long enough');
	moves(lateFor({}), pair(), {}, null, 'late just now');
	// The sharer's own are not relieved, however late.
	moves(move, {L: {...watches, weak: true}, B: {}}, {}, null, 'the sharer\'s own');
	// Nor is anyone twice in a while.
	const again = planned(pair());
	seats.seatsOf(again.link).relieved.set(again.ids.L, again.now);
	assert.equal(move(again), null, 'relieved lately');
});

test('a relieved viewer goes back only while its old place is a better one for it', () => {
	const {LATE_MS, UNDO_AFTER_MS} = seats;
	// L was moved from A to P, a level further down, and the way back looks better for the room.
	const back = (kept = {}, late = LATE_MS) => (room) => {
		const all = seats.seatsOf(room.link), {ids, now} = room;
		if (late) all.lateSince.set(ids.L, now - late);
		all.lowered.set(ids.L, {from: ids.A, at: now - UNDO_AFTER_MS, need: null,
			better: now - LATE_MS, ...(kept.at && {at: now - kept.at}),
			...(kept.better !== undefined && {better: kept.better && now - kept.better}),
			...(kept.from && {from: ids[kept.from]})});
		return seats.undoMove(room);
	};
	const room = (L = {}, A = {}) => ({A, B: {...watches,
		under: {P: {...watches, under: {L: {...watches, weak: true, ...L}}}}}});
	each(back(), [
		['its old place, free', room(), ['L', 'A']],
		['one that serves someone now', room({under: {X: watches}}), null],
		['one from before planned moves', room({without: MOVABLE}), null],
		['one moved lately', room({moved: 1000}), null],
		['one in the reports just now', room({since: SETTLE_MS - 1}), null],
		['one in the reports long enough', room({since: SETTLE_MS}), ['L', 'A']],
		['a source that is weak now', room({}, {weak: true}), null],
		['a source that takes nobody now', room({}, watches), null],
		['a source with one viewer', room({}, {under: {X: watches}}), ['L', 'A']],
		['a source with one, and one on its way',
			room({}, {takes: true, under: {X: watches}, named: [90]}), null],
		['an upload that just holds it', room({}, {upload: ONE}), ['L', 'A']],
		['an upload that just does not', room({}, {upload: ONE - 10}), null],
		['an upload with one on its way', room({}, {upload: ONE, named: [90]}), null],
		['a source ruled out', room(), null, {barred: ['A']}],
		['a source that moved down itself', {C: {...watches, under: {A: {}}}, B: room().B}, null],
		['a sharer that holds the larger layer too', room({}, small), ['L', 'A'],
			{upload: 12.32 * MBIT / 0.8 + 10}],
		['a sharer that does not', room({}, small), null, {upload: 12.32 * MBIT / 0.8 - 10}],
		['a sharer whose copies stay as they are, however little it has', room(), ['L', 'A'], {upload: MBIT}],
		['an upload that holds the small picture, for a viewer on that',
			room(small, {...small, upload: 4 * MBIT}), ['L', 'A']],
	]);
	each(back({}, LATE_MS - 1), [['not late for long', room(), null]]);
	each(back({}, 0), [['late no more', room(), null]]);
	each(back({at: UNDO_AFTER_MS - 1}), [['too soon after the relief', room(), null]]);
	each(back({better: LATE_MS - 1}), [['better for the room not for long', room(), null]]);
	each(back({better: 0}), [['no better for the room', room(), null]]);
	each(back({from: 'P'}), [['where it is already', room(), null]]);
	const gone = planned({B: {}});
	seats.seatsOf(gone.link).lowered.set(77, {from: gone.ids.B, at: 0, better: 1, need: null});
	assert.equal(seats.undoMove(gone), null, 'one no longer in the reports');
	const serving = planned(room());
	serving.nodes.get(serving.ids.L).children = 1;
	assert.equal(back()(serving), null, 'one that serves someone the reports do not have yet');
	const left = planned(room());
	back({from: 'A'})(left);
	left.nodes.delete(left.ids.A);
	assert.equal(seats.undoMove(left), null, 'whose old source is not');
	// Of two, the one relieved first.
	const two = planned({A: {}, B: {...watches, under: {P: {...watches,
		under: {L: {...watches, weak: true}, N: {...watches, weak: true}}}}}});
	const {ids, now} = two, all = seats.seatsOf(two.link);
	for (const [name, ago] of [['L', 40000], ['N', 50000]]) {
		all.lateSince.set(ids[name], now - LATE_MS);
		all.lowered.set(ids[name], {from: ids.A, at: now - ago, better: now - LATE_MS, need: null});
	}
	assert.deepEqual(two.said(seats.undoMove(two)), ['N', 'A']);
});

test('a layer move goes where the room\'s links carry the least, then where it fits best', () => {
	// F watches full screen under A, who does not: without F nobody there needs the full layer.
	const A = {...watches, ...small, under: {F: watches}};
	each(layerMove, [
		// B's branch has one viewer more that needs only the small picture.
		['the most links saved',
			{A, B: {...watches, ...small, under: {G: watches, K: {...still, ...small}}}, C: {}},
			['G', 'C']],
		// P watches full screen itself, but a level is saved under C.
		['the fewest levels, though it does not watch the layer itself',
			{A: {...watches, ...small, under: {K: {...watches, ...small, under: {F: watches}}}},
				C: {...small, under: {X: still}}, D: under('P')}, ['F', 'C']],
		['one who watches the same layer, though it was named last',
			{A, C: {...small, under: {X: still}, turn: 9}, D: {under: {Y: still}, turn: 5}},
			['F', 'D']],
		['a seat of its own before one who watches another layer',
			{A, C: {...small, under: {X: still}}}, ['F', 'sharer']],
		// The sharer would send 14.38, where C's copy more makes 12.32 of its own.
		['the lower of the two uploads after it, though a seat is nearer',
			{A, C: {under: {X: still}}}, ['F', 'C']],
		// The sharer sends 14.38 either way, so what P and C send decides.
		['the emptier of two, though it is a level down',
			{A, C: {under: {X: still}}, D: {...watches, under: {P: {},
				Y: {...still, under: {Z: still}}}}}, ['F', 'P']],
		['the shallowest, though it was named last',
			{A, C: {turn: 5}, D: {...watches, under: {P: {turn: 9},
				Y: {...still, under: {Z: still}}}}}, ['F', 'C']],
		['the one named longest ago',
			{A, C: {under: {X: still}, turn: 5}, D: {under: {Y: still}, turn: 9}}, ['F', 'D']],
		['one with a viewer on its way is no emptier than one that serves one',
			{A, C: {under: {X: still}, turn: 9}, D: {named: [90], turn: 5}}, ['F', 'C']],
		['one never named, before the first that was',
			{A, C: {under: {X: still}, turn: 99}, D: {under: {Y: still}}}, ['F', 'D']],
		// L and its viewer leave a branch with the full layer either way.
		['a seat for the small picture saves as many as a place, and a level more',
			{A: {...watches, under: {L: {...watches, ...small, under: {K: {...still, ...small}}}}},
				B: small}, ['L', 'sharer']],
	]);
});

test('a layer move takes only a viewer whose choice has settled, and saves the room a link', () => {
	const A = (F = {}) => ({...watches, ...small, under: {F: {...watches, ...F}}});
	const room = (F, C = {}) => ({A: A(F), C, D: still});
	each(layerMove, [
		['a branch with the full layer', room(), ['F', 'C']],
		['a viewer from before planned moves', room({without: MOVABLE}), null],
		['one moved lately', room({moved: 1000}), null],
		['one in the reports just now', room({since: SETTLE_MS - 1}), null],
		['one in the reports long enough', room({since: SETTLE_MS}), ['F', 'C']],
		['one that went full screen just now', room({chose: SETTLE_MS - 1}), null],
		['one that did long enough ago', room({chose: SETTLE_MS}), ['F', 'C']],
		['a place that takes nobody', room({}, watches), null],
		['a weak place', room({}, {weak: true}), null],
		['a full place', room({}, {named: [90, 91]}), null],
		['a place ruled out', room(), null, {barred: ['C']}],
		['a place that would add a level', {A: A(), D: under('P'), E: watches}, null],
		['someone else in its branch has the full layer too',
			{A: {...watches, under: {F: watches}}, C: {}, D: watches}, null],
		// F's own viewer, on the small picture, comes along, and C's branch carries the full layer.
		['nor where it brings as many as it saves',
			{A: {...watches, under: {L: {...watches, ...small, under: {K: {...still, ...small}}}}},
				C: {}, D: under('Y', under('Z', watches))}, null],
		['a small viewer leaves a branch with the full layer for one without',
			{A: {...watches, under: {L: {...watches, ...small}}}, C: small, D: watches}, ['L', 'C']],
		['but not for another with it',
			{A: {...watches, under: {L: {...watches, ...small}}}, C: {}, D: watches}, null],
		['a place in a branch that has the layer, on its own word that it has room',
			room({}, {upload: 2 * MBIT}), ['F', 'C']],
	]);
	// A seat, where the sharer's upload holds it: 6.16 and 2.06 now, 2.06 and two of 6.16 then.
	const free = {A: A(), C: {...watches}};
	moves(layerMove, free, {}, ['F', 'sharer'], 'a free seat');
	moves(layerMove, free, {upload: 14.38 * MBIT / 0.8 + 10}, ['F', 'sharer'], 'that just holds it');
	moves(layerMove, free, {upload: 14.38 * MBIT / 0.8 - 10}, null, 'that just does not');
	moves(layerMove, free, {barred: ['sharer']}, null, 'ruled out');
	// One on the small picture brings a small copy: 6.16 stay for A, and two of 2.06.
	const tiny = {A: {...watches, under: {L: {...watches, ...small}}}, B: {...watches, ...small}};
	moves(layerMove, tiny, {upload: 10.28 * MBIT / 0.8 + 10}, ['L', 'sharer'], 'that holds a small copy');
	moves(layerMove, tiny, {upload: 10.28 * MBIT / 0.8 - 10}, null, 'that does not');
	// Under someone whose branch would start to carry the full layer, that one's upload counts.
	const wide = (C) => ({A: {...watches, ...small, under: {F: watches, K: {...still, ...small,
		under: {L: {...still, ...small}}}}}, C: {...small, ...C}, D: {...watches, ...small}});
	moves(layerMove, wide({upload: ONE}), {}, ['F', 'C'], 'an upload that just holds the full layer');
	moves(layerMove, wide({upload: ONE - 10}), {}, null, 'one that just does not');
});

test('where the full layer costs little more, one link less is not worth a move', () => {
	// 1440p30 in AV1 is 2.91 Mbit/s beside the small picture's 2.06.
	const cheap = {strong: true, rung: 1};
	const room = (...more) => ({A: {...watches, ...small, under: {F: watches,
		...Object.fromEntries(more.map((name) => [name, {...still, ...small}]))}}, C: {},
	D: {...watches, under: {Y: {...still, under: {Z: still}}}}});
	moves(layerMove, room(), cheap, null, 'one link less');
	moves(layerMove, room('K'), cheap, ['F', 'C'], 'two');
	moves(layerMove, room(), {}, ['F', 'C'], 'one, in H.264 at 1080p60');
	// In a room that sends under 10 Mbit/s in all, a tenth of that is enough: here a link less is
	// 0.96, of 9.06 in all, then of 12.08.
	const near = {strong: true, plan: {bitrate: 2862000}};
	const [low, high] = direct.layerBits(planned({A: {}}, near).link);
	assert.deepEqual([low, high].map((rate) => Math.round(rate / 10000)), [206, 302]);
	const few = {A: {...watches, ...small, under: {F: watches}}, C: watches};
	moves(layerMove, few, near, ['F', 'sharer'], 'a tenth of a small room');
	moves(layerMove, {...few, C: {...watches, under: {Y: still}}}, near, null, 'less of a larger one');
	// 1080p30 in AV1 is less than the small picture, and a link less is still a link less.
	moves(layerMove, room(), {strong: true, rung: 3}, ['F', 'C'], 'one, where the large layer is less');
});

test('a peak move goes to whoever is left with the least to carry', () => {
	// A sends two copies on an upload of 8 Mbit/s: more than anyone else for what it has.
	const A = {...watches, upload: 8 * MBIT, under: {D: still, E: watches}};
	each(peakMove, [
		['the emptier, though it is a level down',
			{A, B: {under: {X: still}}, C: {...watches, under: {P: {}, Y: {...still, under: {Z: still}}}}},
			['E', 'P']],
		['the shallowest, though it was named last',
			{A, B: {turn: 5}, C: {...watches, under: {P: {turn: 9}, Y: {...still, under: {Z: still}}}}},
			['E', 'B']],
		// B's second copy is as much to it as the first is to C, on half the upload.
		['the least loaded, though it was named last',
			{A, B: {upload: 20 * MBIT, under: {X: still}, turn: 9}, C: {upload: 5 * MBIT, turn: 5}},
			['E', 'C']],
		['the one named longest ago',
			{A, B: {under: {X: still}, turn: 5}, C: {under: {Y: still}, turn: 9}}, ['E', 'C']],
		['one with a viewer on its way is no emptier than one that serves one',
			{A, B: {under: {X: still}, turn: 9}, C: {named: [90], turn: 5}}, ['E', 'B']],
		['one never named, before the first that was',
			{A, B: {under: {X: still}, turn: 99}, C: {under: {Y: still}}}, ['E', 'C']],
		['a free seat', {A, B: watches}, ['E', 'sharer']],
	]);
});

test('no place takes a third viewer, however much more it could carry than who sends two', () => {
	const A = {...watches, upload: 5 * MBIT, under: {D: still, E: watches}};
	moves(peakMove, {A, B: {takes: true, named: [90]}, C: still}, {}, ['E', 'B'], 'a second one');
	moves(peakMove, {A, B: {takes: true, named: [90, 91]}, C: still}, {}, null, 'a third');
	const {up, total, weight, ids} = planned({A, B: {named: [90]}, C: still});
	assert.deepEqual([up.get(ids.A), up.get(ids.B), up.get(ids.C), up.get(0)],
		[2 * 6.16 * MBIT, 6.16 * MBIT, 0, 3 * 6.16 * MBIT]);
	assert.equal(total, 6 * 6.16 * MBIT, 'what the whole room sends');
	assert.deepEqual([weight.get(ids.A), weight.get(ids.B), weight.get(0)], [2, 1, 2 / 3]);
});

test('a peak move is made only off the busiest, where it eases the room without a level more', () => {
	const A = (E = {}, more = {}) => ({...watches, upload: 8 * MBIT, ...more,
		under: {D: still, E: {...watches, ...E}}});
	const room = (E, B = {}) => ({A: A(E), B, C: still});
	each(peakMove, [
		['a free place', room(), ['E', 'B']],
		['a viewer from before planned moves', room({without: MOVABLE}), null],
		['one moved lately', room({moved: 1000}), null],
		['one in the reports just now', room({since: SETTLE_MS - 1}), null],
		['one in the reports long enough', room({since: SETTLE_MS}), ['E', 'B']],
		['a place that takes nobody', room({}, watches), null],
		['a weak place', room({}, {weak: true}), null],
		['a full place', room({}, {named: [90, 91]}), null],
		['a place ruled out', room(), null, {barred: ['B']}],
		['a branch with the small picture', room({}, small), null],
		['a place that would add a level', {A: A(), B: under('P'), C: watches}, null],
		['one with viewers of its own, where that adds none',
			{A: A({under: {K: watches}}), B: {}, C: watches}, ['E', 'B']],
		['nor under one of those', {A: A({takes: true, under: {K: {}}}), B: watches, C: watches}, null],
		['nor then where the tree is that deep elsewhere',
			{A: A({takes: true, under: {K: {}}}), B: watches,
				C: under('Y', under('Z', under('W', still)))}, null],
		['one on the small picture, in branches with the full layer', room(small), ['E', 'B']],
		['but not to a seat, where it would have the small one', {A: A(small), B: watches}, null],
		// 5.5 Mbit/s for a copy of 6.16 is as 11.2 on 10, and A's two are as 15.4 on 8.
		['a place that eases the room', room({}, {upload: 5.5 * MBIT}), ['E', 'B']],
		['one that does not, by a tenth of an upload', room({}, {upload: 4.2 * MBIT}), null],
		// Its own source is the only place.
		['its own source', {A: {...A(), takes: true, under: {E: watches}, named: [90]},
			B: watches, C: watches}, null],
	]);
	// The small picture for the one who leaves, when nobody else there needs the full layer: the
	// layer move's business, as A's branch would then carry less.
	const last = {A: {...A(), ...small, under: {D: {...still, ...small}, E: watches}}, B: {},
		C: watches};
	moves(peakMove, last, {}, null, 'a link that would change its layer');
	// A seat, where the sharer's upload holds a copy more.
	const free = {A: A(), B: watches};
	moves(peakMove, free, {upload: 3 * ONE}, ['E', 'sharer'], 'a seat its upload just holds');
	moves(peakMove, free, {upload: 3 * ONE - 10}, null, 'one it just does not');
	// Nobody carries more than one upload is taken to.
	moves(peakMove, {A: {...watches, under: {E: watches}}, B: {}}, {}, null, 'nobody past an upload');
});

test('the sharer\'s own viewer makes way for the peak only as a fourth, and while it may', () => {
	const four = (M) => ({M: {...watches, ...M}, A: {...still, under: {X: still}}, B: stays, C: still});
	const waiting = (...names) => (room) => {
		room.waiting = new Set(names.map((name) => room.ids[name]));
		return peakMove(room);
	};
	each(peakMove, [
		['a fourth', four({}), ['M', 'B']],
		['from before planned moves off a seat',
			four({without: DIRECT_MOVE}), null],
		['three', {M: watches, A: {...still, under: {X: still}}, B: stays}, null],
	]);
	const tree = four({});
	// One of the four waits for a converter, and is gone from its seat soon enough.
	moves(waiting('C'), tree, {}, null, 'three and one that waits');
	moves(waiting('C'), tree, {upload: 4 * ONE}, null, 'which the upload just holds');
	moves(waiting('C'), tree, {upload: 4 * ONE - 10}, ['M', 'B'], 'which it just does not');
	moves(waiting(), tree, {}, ['M', 'B'], 'nobody waits');
});

test('a lift goes to the emptiest place near the top, and takes the level away', () => {
	const A = under('K', {...watches, under: {L: watches}});
	const small4 = (tree) => Object.fromEntries(Object.entries(tree).map(([name, spec]) => [name,
		{...spec, ...small, ...(spec.under && {under: small4(spec.under)})}]));
	each(liftMove, [
		['the emptier', {A, B: {under: {X: watches}}, C: {}}, ['L', 'C']],
		['the shallowest, though it was named last',
			{A: under('K', under('J', {...watches, under: {L: watches}})), B: {turn: 5},
				C: {...watches, under: {P: {turn: 9}}}}, ['L', 'B']],
		['the emptier, though it is a level down',
			{A: under('K', under('J', {...watches, under: {L: watches}})), B: {under: {X: watches}},
				C: {...watches, under: {P: {}}}}, ['L', 'P']],
		// Two copies of the small picture on 10 Mbit/s and one on 5 are as much.
		['the least loaded, though it was named last',
			small4({A, B: {under: {X: watches}, turn: 9}, C: {upload: 5 * MBIT, turn: 5}, D: watches}),
			['L', 'C']],
		// One on 4 is more than two on 10.
		['the one with the most to spare, though it serves someone',
			small4({A, B: {under: {X: watches}}, C: {upload: 4 * MBIT}, D: watches}), ['L', 'B']],
		['the one named longest ago',
			{A, B: {under: {X: watches}, turn: 5}, C: {under: {Y: watches}, turn: 9}, D: watches},
			['L', 'C']],
		['one never named, before the first that was',
			{A, B: {under: {X: watches}, turn: 99}, C: {under: {Y: watches}}, D: watches}, ['L', 'C']],
	]);
});

test('a lift is made only where all of the last level can go, and nobody ends up busier than any', () => {
	const A = (L = {}, more = {}) => under('K', {...watches, under: {L: {...watches, ...L}, ...more}});
	const room = (L, B = {}) => ({A: A(L), B, C: watches});
	each(liftMove, [
		['a place two levels up', room(), ['L', 'B']],
		['a tree of two levels', {A: under('L', watches), B: {}}, null],
		['a place one level up', {A: A(), B: under('P'), C: watches}, null],
		['a viewer from before planned moves', room({without: MOVABLE}), null],
		['one moved lately', room({moved: 1000}), null],
		['one in the reports just now', room({since: SETTLE_MS - 1}), null],
		['one in the reports long enough', room({since: SETTLE_MS}), ['L', 'B']],
		['one of two that may not go', {A: A({}, {N: {...watches, moved: 1000}}), B: {}, C: watches}, null],
		['a place that takes nobody', room({}, watches), null],
		['a weak place', room({}, {weak: true}), null],
		['a full place', room({}, {named: [90, 91]}), null],
		['a branch with the small picture', room({}, small), null],
		['a place ruled out', room(), null, {barred: ['B']}],
		['an upload that just holds it', room({}, {upload: ONE}), ['L', 'B']],
		['an upload that just does not', room({}, {upload: ONE - 10}), null],
		// The sharer's two copies count as 8.2 Mbit/s, and B's second would make 12.32 of its own.
		['a place that would be the busiest of all', {A: A(), B: {under: {X: watches}}}, null],
		['unless someone is busier', {A: A(), B: {under: {X: watches}}, C: watches, D: watches},
			['L', 'B']],
	]);
	moves(liftMove, room({}, small), {plan: {alias: true}}, ['L', 'B'],
		'where the large layer is the small one again, any branch');
	// Two there and one place for two, or for one.
	const two = (B) => ({A: A({}, {N: watches}), B, C: watches, D: watches});
	const first = (tree, options) => {
		const move = planned(tree, options);
		return move.said(liftMove(move));
	};
	assert.deepEqual(first(two({})), ['L', 'B'], 'a place for both: the first in the reports');
	assert.deepEqual(first(mirrored(two({}))), ['N', 'B']);
	assert.equal(first(two({named: [90]})), null, 'a place for one of them');
	assert.deepEqual(first(two({upload: 2 * ONE})), ['L', 'B'], 'an upload that just holds both');
	assert.equal(first(two({upload: 2 * ONE - 10})), null, 'an upload that holds one');
	// B, the best place, holds one, and C two. Whoever has it makes way for one who fits nowhere else.
	const dealt = (names, B, C, ...only) => {
		const deep = Object.fromEntries(names.map((name) => [name, watches]));
		const [L, N, ...rest] = Object.keys(deep);
		const room = planned({A: under('K', {...still, under: {[L]: watches, [N]: watches}}), B, C,
			D: under('J', {...still, under: Object.fromEntries(rest.map((name) => [name, watches]))})});
		const at = (name) => room.ids[name];
		return room.said(liftMove({...room, veto: (node, target) => target.id === at(only[0])
			&& only.slice(1).some((name) => at(name) === node.id)}));
	};
	const one = {upload: 11 * MBIT};
	assert.deepEqual(dealt(['L', 'N', 'O'], one, {turn: 5}, 'C', 'N'), ['L', 'C'], 'N has B');
	assert.equal(dealt(['L', 'N', 'O'], one, {turn: 5}, 'C', 'N', 'O'), null, 'two for B alone');
	assert.deepEqual(dealt(['L', 'N', 'O'], {...one, turn: 5}, {}, 'B', 'N', 'O'), ['L', 'B'],
		'N and O have C');
	assert.equal(dealt(['L', 'N', 'O', 'Q'], {...one, turn: 5}, {}, 'B', 'N', 'O', 'Q'), null,
		'three for the two places under C');
});

test('a rescue takes the most viewers off a weak source, to the best place there is', () => {
	const A = {...still, weak: true, under: {F: watches}};
	each(rescueMove, [
		['the one that brings the most viewers',
			{A: {...A, under: {F: watches, G: {...watches, under: {K: still}}}}, B: {}, C: still},
			['G', 'B']],
		['a free seat first', {A, B: {}}, ['F', 'sharer']],
		['the fewest levels, though it serves someone already',
			{A, B: {under: {X: still}}, C: under('P')}, ['F', 'B']],
		['the shallowest, though it serves someone already',
			{A, B: {under: {X: still}}, C: {...still, under: {P: {}, Y: {...still, under: {Z: still}}}}},
			['F', 'B']],
		['the least loaded, though it was named last',
			{A, B: {under: {X: still}, turn: 9}, C: {turn: 5}}, ['F', 'C']],
		['one with a viewer on its way is no emptier than one that serves one',
			{A, B: {under: {X: still}, turn: 9}, C: {named: [90], turn: 5}}, ['F', 'B']],
		['the one named longest ago',
			{A, B: {under: {X: still}, turn: 5}, C: {under: {Y: still}, turn: 9}}, ['F', 'C']],
		['one never named, before the first that was', {A, B: {turn: 99}, C: {}}, ['F', 'C']],
	]);
	// The place keeps its rank among those the codec rules against too (`veto`), after every other.
	each(rescueMove, [
		['a place ruled out only where there is no other',
			{A, B: {}, C: {under: {X: still}}}, ['F', 'C'], {barred: ['B']}],
		['and of those the sharer\'s own seat', {A, B: {}}, ['F', 'sharer'], {barred: ['B', 'sharer']}],
		['then the least loaded', {A, B: {under: {X: still}}, C: {}}, ['F', 'C'], {barred: ['B', 'C']}],
	]);
	// Of the places ruled out, one that waits on the small picture for a converter has something to
	// play there, though it serves someone already.
	const waits = (room) => rescueMove({...room, waiting: new Set([room.ids.B])});
	moves(waits, {A, B: {under: {X: still}}, C: {}}, {barred: ['B', 'C']}, ['F', 'B'],
		'under one that waits for a converter');
});

test('a rescue moves only a viewer of a weak source, to a place that holds what it brings', () => {
	const room = (F = {}, B = {}, A = {}) => ({A: {...still, weak: true, ...A,
		under: {F: {...watches, ...F}}}, B, C: still});
	each(rescueMove, [
		['a weak source', room(), ['F', 'B']],
		['one that is not', room({}, {}, {weak: false}), null],
		['one whose channel to the sharer fell behind', room({}, {}, {weak: false, slow: true}),
			['F', 'B']],
		// Further down, only who watches through the weak one itself: its viewers come along.
		['one that watches through a weak one',
			{A: {...still, weak: true, under: {F: {...still, under: {G: watches}}}}, B: {}, C: still}, null],
		['a viewer from before planned moves', room({without: MOVABLE}), null],
		['one moved lately', room({moved: 1000}), null],
		['one in the reports just now', room({since: SETTLE_MS - 1}), null],
		['one in the reports long enough', room({since: SETTLE_MS}), ['F', 'B']],
		['a place that takes nobody', room({}, watches), null],
		['a weak place', room({}, {weak: true}), null],
		['a full place', room({}, {named: [90, 91]}), null],
		['a full place that says it takes one', room({}, {takes: true, under: {X: still, Y: still}}), null],
		['one of its own viewers', room({takes: false, under: {K: {}}}, watches), null],
		['an upload that just holds it', room({}, {upload: ONE}), ['F', 'B']],
		['an upload that just does not', room({}, {upload: ONE - 10}), null],
		['an upload with one on its way', room({}, {upload: ONE, named: [90]}), null],
		['an upload that holds the small picture, for a viewer on that',
			room(small, {...small, upload: 4 * MBIT}), ['F', 'B']],
		// B's branch would start to carry the full layer for F: 4.1 Mbit/s more than the 14.38 sent.
		['a sharer that holds the larger layer too', room({}, small), ['F', 'B'],
			{upload: 18.48 * MBIT / 0.8 + 10}],
		['a sharer that does not', room({}, small), null, {upload: 18.48 * MBIT / 0.8 - 10}],
		['which counts for nothing where the branch carries it already', room(), ['F', 'B'],
			{upload: 18.48 * MBIT / 0.8 - 10}],
		['the fifth level', {A: {...still, weak: true, under: {F: watches}},
			B: under('C', under('D', under('E')))}, ['F', 'E'], {barred: ['sharer']}],
		['no sixth level', {A: {...still, weak: true, under: {F: {...watches, under: {K: still}}}},
			B: under('C', under('D', under('E'))), C2: still}, null],
	]);
	// A seat, where the sharer's upload holds the viewer's layer: 12.32 now.
	const free = (F) => ({A: {...still, weak: true, under: {F: {...watches, ...F}}}, B: watches});
	moves(rescueMove, free(), {upload: 18.48 * MBIT / 0.8 + 10}, ['F', 'sharer'], 'a seat');
	moves(rescueMove, free(), {upload: 18.48 * MBIT / 0.8 - 10}, null, 'one it does not hold');
	const tiny = {A: {...still, asks: 1, weak: true, under: {F: {...watches, ...small}}}, B: watches};
	moves(rescueMove, tiny, {upload: 14.38 * MBIT / 0.8 + 10}, ['F', 'sharer'], 'a small copy');
	moves(rescueMove, tiny, {upload: 14.38 * MBIT / 0.8 - 10}, null, 'one it does not hold');
});

test('while the share goes out in its codec, only a lasting weakness is worth it to a viewer', () => {
	const {LATE_MS} = seats;
	const tree = {A: {...still, weak: true, under: {F: watches}}, B: {}, C: still};
	const weakFor = (ms, sent) => (room) => {
		if (ms !== null) seats.seatsOf(room.link).lateSince.set(room.ids.A, room.now - ms);
		return rescueMove({...room, sent});
	};
	const barred = {barred: ['B']};
	moves(weakFor(LATE_MS - 1, true), tree, barred, null, 'weak for a moment');
	moves(weakFor(null, true), tree, barred, null, 'weak just now');
	moves(weakFor(LATE_MS, true), tree, barred, ['F', 'B'], 'weak for long');
	moves(weakFor(null, false), tree, barred, ['F', 'B'], 'with no codec to lose');
	moves(weakFor(null, true), tree, {}, ['F', 'B'], 'a place that costs nobody a codec');
});

test('a viewer that lost its converter may take the sharer\'s last seat to wait in', () => {
	const {MAX_DIRECT} = direct;
	// F takes no AV1 (`fit`, cover.js's `model`), and had it converted by A.
	const lost = (fit = 4, open = false) => (room) => {
		for (const node of room.nodes.values()) Object.assign(node, {fit: 5, open: false});
		Object.assign(room.nodes.get(room.ids.F), {fit, open});
		return rescueMove({...room, share: {codec: 1}});
	};
	const tree = {A: {...still, weak: true, under: {F: watches}}, B: {}, C: still};
	moves(lost(), tree, {}, ['F', 'sharer'], 'a seat past the third');
	moves(lost(5), tree, {}, ['F', 'B'], 'one that takes the codec goes under someone');
	moves(lost(4, true), tree, {}, ['F', 'B'], 'so does one nobody converted for');
	moves(lost(), {...tree, D: still}, {}, ['F', 'B'], `no seat past ${MAX_DIRECT}`);
	const room = planned(tree);
	assert.equal(lost()(room).invite, true, 'the sharer takes it when it asks');
	assert.equal(rescueMove(planned({A: tree.A})).invite, undefined, 'a seat below the third needs none');
	// It has the small picture there: 2.06 Mbit/s more than the 18.48 sent.
	moves(lost(), tree, {upload: 20.54 * MBIT / 0.8 + 10}, ['F', 'sharer'], 'an upload that holds it');
	moves(lost(), tree, {upload: 20.54 * MBIT / 0.8 - 10}, ['F', 'B'], 'one that does not');
	// With a viewer of its own, the last level counts.
	const deep = {A: {...still, weak: true, under: {F: {...watches, under: {K: still}}}}, B: still,
		C: still};
	assert.equal(lost()(planned(deep)).levels, 2);
});
