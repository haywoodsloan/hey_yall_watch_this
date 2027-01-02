// Which viewer the sharer's page asks to try which friend (engine/friend.js): one rule a test,
// each with a room where that rule alone stands in the way.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {MBIT, mirrored, planned, tick} from './planned.mjs';
import {GPU, sim} from './room-sim.mjs';

const direct = await import('../../../web/js/engine/direct.js');
const friend = await import('../../../web/js/engine/friend.js');
const peers = await import('../../../web/js/engine/peers.js');
const screens = await import('../../../web/js/engine/screens.js');
const {DIRECT_MOVE, GUESS, TURNED} = direct;

// The room of `tree`, with the sharer's own look at each connection: through TURN for those of
// `turn`, direct for the rest.
const look = (tree, turn = ['You'], options = {}) => {
	const room = planned(tree, options);
	for (const [name, id] of Object.entries(room.ids)) peers.sawRoute(id, turn.includes(name));
	return room;
};
const tries = (room) => {
	const names = new Map(Object.entries(room.ids).map(([name, id]) => [id, name]));
	return room.link.outbox.filter(({signal}) => signal === 'try')
		.map(({to, payload}) => [names.get(to), names.get(payload.friend)]);
};
// What the planner has asked to try once the viewers on TURN have been there `ms`, and everyone
// else was looked at.
const after = (room, ms = friend.TURN_MS) => {
	tick(room);
	assert.deepEqual(tries(room), [], 'nobody is tried the moment a route is seen on TURN');
	tick(room, ms);
	return tries(room);
};
const room = (jordan = {}, you = {}, turn, options) =>
	look({You: you, Jordan: jordan}, turn, options);

test('a viewer on TURN for 15 seconds is asked to try a friend, which holds no place', () => {
	const made = room();
	assert.deepEqual(after(made), [['You', 'Jordan']]);
	assert.equal(made.link.outbox.length, 1);
	assert.equal(made.link.movedAt, undefined, 'a try is no move');
	assert.ok(!made.link.named.size && !made.link.moved.size);
	// One a second short of it is not, and nor is anyone who is not on TURN.
	assert.deepEqual(after(room(), friend.TURN_MS - 1000), []);
	assert.deepEqual(after(room({}, {}, [])), []);
	// A route that was direct in between starts the wait again.
	const back = room();
	tick(back);
	peers.sawRoute(back.ids.You, false);
	tick(back, 5000);
	peers.sawRoute(back.ids.You, true);
	tick(back, friend.TURN_MS - 5000);
	assert.deepEqual(tries(back), []);
});

test('a viewer further down is on TURN by its own word', () => {
	const under = {Kim: {under: {You: {more: TURNED, takes: false}}}, Jordan: {}};
	assert.deepEqual(after(look(under, [])), [['You', 'Jordan']]);
	assert.deepEqual(after(look({Kim: {under: {You: {takes: false}}}, Jordan: {}}, [])), []);
});

test('the viewer must follow planned moves, be reported a while, and not have just moved', () => {
	assert.deepEqual(after(room({}, {without: DIRECT_MOVE})), []);
	// (`since` and `moved` are ago at the first tick, 15 seconds before the one that counts.)
	assert.deepEqual(after(room({}, {since: 2000 - friend.TURN_MS})), []);
	assert.deepEqual(after(room({}, {moved: 5000 - friend.TURN_MS})), []);
});

test('the friend must offer to take a viewer, and not on a guess', () => {
	assert.deepEqual(after(room({takes: false})), []);
	assert.deepEqual(after(room({more: GUESS})), []);
});

test('the friend\'s upload must hold one more copy', () => {
	assert.deepEqual(after(room({upload: 4 * MBIT})), []);
	assert.deepEqual(after(room({upload: 40 * MBIT})), [['You', 'Jordan']]);
});

test('the sharer\'s upload must hold a branch that starts to carry the full layer', () => {
	// Jordan's small tile takes the world layer; one more in that branch makes it the full one.
	const small = (upload) => room({full: false}, {}, ['You'], {upload});
	const made = small(0), {bits, sharer} = made;
	assert.ok(bits[1] > bits[0]);
	const short = (sharer + bits[1] - bits[0]) / 0.8 - 100000;
	assert.deepEqual(after(small(short)), []);
	assert.deepEqual(after(small(short + 200000)), [['You', 'Jordan']]);
});

test('the friend must not be taken past one upload over every screen', () => {
	const with_ = (load) => {
		const made = room({upload: 14 * MBIT});
		screens.meet(made.link, 50, {send() {}, close() {}});
		screens.hear(made.link, 50, screens.encode(new Map([[made.ids.Jordan, load]]), null));
		const other = () => {
			const heard = made.link.screens.get(50);
			heard.at = sim.clock;
		};
		tick(made);
		sim.clock += friend.TURN_MS;
		for (let at = 0; at < 2; at++) {
			other();
			tick(made, 1000);
			if (tries(made).length) break;
		}
		return tries(made);
	};
	assert.deepEqual(with_(1 * MBIT), [['You', 'Jordan']]);
	assert.deepEqual(with_(9 * MBIT), []);
});

test('a weak friend, or one watching through a weak one, is not tried', () => {
	assert.deepEqual(after(room({weak: true})), []);
	const under = {You: {}, Kim: {weak: true, takes: false, under: {Jordan: {}}}};
	assert.deepEqual(after(look(under)), []);
});

test('a friend with no room is not tried', () => {
	const full = {You: {}, Jordan: {takes: true, under: {Kim: {takes: false}, Lee: {takes: false}}}};
	assert.deepEqual(after(look(full)), []);
	// Nor is one that someone is on the way to, with room for that one alone.
	const named = {You: {}, Jordan: {named: ['Lee'], under: {Kim: {takes: false}}}};
	const made = look(named);
	tick(made);
	made.link.named.get(made.ids.Jordan).viewers.set(99, sim.clock + 60000);
	tick(made, friend.TURN_MS);
	assert.deepEqual(tries(made), []);
});

test('a friend on TURN is not tried, unless the sharer reaches everyone that way', () => {
	const tree = {You: {}, Jordan: {}, Priya: {takes: false}};
	assert.deepEqual(after(look(tree, ['You', 'Jordan'])), []);
	const all = after(look(tree, ['You', 'Jordan', 'Priya']));
	assert.deepEqual(all, [['You', 'Jordan']]);
	// Further down, by its own word.
	const deep = {You: {}, Kim: {takes: false, under: {Jordan: {more: TURNED}}}};
	assert.deepEqual(after(look(deep)), []);
});

test('the viewer\'s source, and those under it, are no friends to try', () => {
	assert.deepEqual(after(look({Jordan: {under: {You: {more: TURNED, takes: false}}}}, [])), []);
	assert.deepEqual(after(look({You: {under: {Jordan: {}}}})), []);
});

test('the tree stays within five levels', () => {
	const chain = (bottom) => ({You: {under: {Kim: {takes: false}}},
		A: {takes: false, under: {B: {takes: false, under: {C: {takes: false, under: bottom}}}}}});
	// Jordan at level 4 takes You and Kim, who would be at levels 5 and 6.
	assert.deepEqual(after(look(chain({Jordan: {}}))), []);
	const shallow = {You: {under: {Kim: {takes: false}}},
		A: {takes: false, under: {B: {takes: false, under: {Jordan: {}}}}}};
	assert.deepEqual(after(look(shallow)), [['You', 'Jordan']]);
});

test('a member no longer in the room is not tried', () => {
	const made = room();
	made.link.here = new Set([made.ids.You]);
	assert.deepEqual(after(made), []);
	made.link.here.add(made.ids.Jordan);
	tick(made, 1000);
	assert.deepEqual(tries(made), [['You', 'Jordan']]);
});

test('nobody loses a codec they can play, and a conversion must have them', () => {
	// You takes H.264 alone, and has it from Kim's converter.
	const tree = (gpu) => ({Kim: {gpu: GPU, busy: true, takes: false,
		under: {You: {plays: 0, more: TURNED, takes: false}}}, Jordan: {gpu, busy: !!gpu}});
	assert.deepEqual(after(look(tree(null), [], {strong: true})), []);
	assert.deepEqual(after(look(tree(GPU), [], {strong: true})), [['You', 'Jordan']]);
});

test('of two friends, the shallower tree comes first, then the less loaded', () => {
	// Under Jordan the tree is two levels deep, under Priya three.
	const deeper = {You: {}, Jordan: {}, Kim: {takes: false, under: {Priya: {}}}};
	for (const tree of [deeper, mirrored(deeper)]) {
		assert.deepEqual(after(look(tree)), [['You', 'Jordan']]);
	}
	const loaded = {You: {}, Jordan: {under: {Kim: {takes: false}}}, Priya: {}};
	for (const tree of [loaded, mirrored(loaded)]) {
		assert.deepEqual(after(look(tree)), [['You', 'Priya']]);
	}
});
