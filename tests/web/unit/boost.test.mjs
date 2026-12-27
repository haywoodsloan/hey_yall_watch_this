// What a share's full layer is given past the bits it is planned at (boost.js): up a step at a time
// while everyone's upload carries it, back at the first sign that one does not, and never while
// the stream crosses the room's server.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {MBIT, planned} from './planned.mjs';
import {channel, direct, sim, simulated} from './room-sim.mjs';

const {
	CALM_MS, CLEAN_MS, LOST, MOST, MOVES, STEP, STEP_MS, USED, WAIT_MS, WAIT_TIMES, boost, boostOf,
	copiesOf, most, unboost,
} = await import('../../../web/js/engine/boost.js');
const capacity = await import('../../../web/js/engine/capacity.js');
const peers = await import('../../../web/js/engine/peers.js');
const {links} = await import('../../../web/js/engine/state.js');

afterEach(() => {
	links.clear();
	peers.reset();
	capacity.forget();
});

// A share watched by `tree`, its encoder using `uses` of the bits it is given.
const shared = (tree = {ann: {}}, options = {}) => {
	const room = planned(tree, options), {link} = room, told = [];
	link.worker = {postMessage: (message) => { if (message.type === 'boost') told.push(message.times); }};
	for (const peer of link.peers.values()) peer.layer = peer.want ? 1 : 0;
	Object.assign(link, {quality: 2, choice: 2, viewers: 0, fullBytes: 0, fullFrames: 0,
		fullLost: 0});
	return {room, link, told, uses: 1, rate: 60};
};
// `ms` go by, a second at a time, with each second's reports read as `balance` reads them.
const plays = (one, ms, each = () => {}) => {
	const {link} = one;
	for (let at = 0; at < ms; at += 1000) {
		sim.clock += 1000;
		link.fullFrames += one.rate;
		link.fullBytes += link.plan.bitrate * boostOf(link) * one.uses * one.rate / 60 / 8;
		for (const peer of link.peers.values()) if (peer.tree) peer.treeAt = sim.clock;
		each();
		simulated(() => boost(link, direct.survey(link, sim.clock).nodes, sim.clock));
	}
	return boostOf(link);
};
const LONG = 60000;
const near = (value, wanted) => assert.ok(Math.abs(value - wanted) < 1e-9, `${value} for ${wanted}`);

test('a share climbs to MOST a step at a time while everyone keeps up', () => {
	const one = shared();
	assert.equal(plays(one, CALM_MS - 1000), 1, 'the first seconds are the plan\'s');
	near(plays(one, 2000), STEP);
	near(plays(one, STEP_MS - 1000), STEP);
	near(plays(one, 1000), STEP * STEP);
	assert.equal(plays(one, LONG), MOST);
	assert.equal(one.told.length, Math.ceil(Math.log(MOST) / Math.log(STEP)), 'told once a step');
	assert.equal(one.told.at(-1), MOST);
	assert.equal(plays(one, LONG), MOST, 'and stays');
});

test('a picture that does not use what it has is given no more', () => {
	const one = shared();
	one.uses = USED - 0.05;
	assert.equal(plays(one, LONG), 1);
	one.uses = USED + 0.05;
	assert.equal(plays(one, LONG), MOST);
	one.uses = 0.1;
	assert.equal(plays(one, LONG), MOST, 'a quiet minute takes nothing back');
});

test('a picture is weighed by what each of its frames uses', () => {
	const one = shared();
	one.rate = 35;
	assert.equal(plays(one, LONG), MOST, 'a game drawn at 35 a second is as short of bits as at 60');
	const still = shared();
	still.rate = MOVES - 1;
	assert.equal(plays(still, LONG), 1, 'a picture that hardly moves says nothing');
});

test('the first sign of a queue takes all of it back, and the step below it is then the most', () => {
	const signs = {
		'its channel fell behind': (peer) => { peer.behindAt = sim.clock; },
		'the stream comes later than usual': (peer) => { peer.tree[0][4] |= direct.QUEUED; },
		'it says it is late': (peer) => { peer.tree[0][3] |= direct.WEAK; },
		'one under it says so': (peer) => { peer.tree[1][4] |= direct.QUEUED; },
		'its computer asks for H.264': (peer) => { peer.want = 2; },
	};
	for (const [why, sign] of Object.entries(signs)) {
		const one = shared({ann: {under: {ben: {}}}}), [peer] = one.link.peers.values();
		assert.equal(plays(one, LONG), MOST);
		sign(peer);
		assert.equal(plays(one, 1000), 1, why);
		Object.assign(peer, {behindAt: -Infinity, want: 1});
		for (const entry of peer.tree) {
			entry[3] &= ~direct.WEAK;
			entry[4] &= ~direct.QUEUED;
		}
		near(plays(one, WAIT_MS - 1000), Math.min(MOST / STEP, STEP ** 5));
		assert.equal(plays(one, LONG), MOST, 'then it tries again');
	}
});

test('each try that fails waits longer, until a while has gone well', () => {
	const one = shared(), [peer] = one.link.peers.values();
	// An upload that carries the plan and half as much again.
	const queues = () => {
		if (boostOf(one.link) > 1.5) peer.tree[0][4] |= direct.QUEUED;
		else peer.tree[0][4] &= ~direct.QUEUED;
	};
	const tries = [];
	let was = 1;
	plays(one, 30 * 60000, () => {
		queues();
		const now = boostOf(one.link);
		if (now > 1.5 && was <= 1.5) tries.push(sim.clock);
		was = now;
	});
	const gaps = tries.slice(1).map((at, i) => at - tries[i]);
	assert.ok(tries.length <= 5, `${tries.length} tries in half an hour`);
	for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i] > gaps[i - 1] * (WAIT_TIMES - 1.5));
	assert.ok(one.link.boost.at > 1.3, 'in between it has what does fit');
	// Left alone for long enough, a sign starts over with the shortest wait.
	peer.tree[0][4] &= ~direct.QUEUED;
	plays(one, one.link.boost.wait + CLEAN_MS + LONG);
	assert.equal(boostOf(one.link), MOST);
	peer.tree[0][4] |= direct.QUEUED;
	plays(one, 1000);
	assert.equal(one.link.boost.wait, WAIT_MS);
});

test('pictures the encoder has no room for take it back; one or two do not', () => {
	const one = shared();
	plays(one, LONG);
	one.link.fullLost += LOST - 1;
	assert.equal(plays(one, 1000), MOST);
	one.link.fullLost += LOST;
	assert.equal(plays(one, 1000), 1);
});

test('one copy more goes out at the plan\'s bits first', () => {
	const one = shared({ann: {}}), {link} = one, [ann] = link.peers.values();
	plays(one, LONG);
	link.peers.set(9, {...ann, id: 9, open: false, dc: channel(), tree: null});
	assert.equal(plays(one, 1000), 1, 'from when the sharer takes it, before its channel opens');
	near(plays(one, CALM_MS), STEP);
	plays(one, LONG);
	// One further down, who says so in a report.
	ann.tree[0][2]++;
	ann.tree.push([10, ann.id, 0, direct.OWN_FULL, direct.SAID, 3, 0, 0, 0, 0]);
	assert.equal(plays(one, 1000), 1);
	plays(one, LONG);
	assert.equal(link.boost.cap, MOST, 'none of it was trouble');
	// One that leaves costs nobody anything.
	link.peers.delete(9);
	assert.equal(plays(one, 1000), MOST);
	// A viewer of the small picture is no copy of the large one.
	link.peers.set(11, {...ann, id: 11, layer: 0, want: 0, tree: null});
	assert.equal(plays(one, 1000), MOST);
});

test('nothing past the plan while the stream crosses the room\'s server', () => {
	const relayed = shared();
	plays(relayed, LONG);
	relayed.link.viewers = 1;
	assert.equal(plays(relayed, 1000), 1, 'someone on the relay');
	assert.equal(plays(relayed, LONG), 1);
	relayed.link.viewers = 0;
	assert.equal(plays(relayed, LONG), MOST);
	const turned = shared({ann: {}, ben: {}});
	plays(turned, LONG);
	peers.sawRoute(turned.room.ids.ben, true);
	assert.equal(plays(turned, LONG), 1, 'a direct viewer reached through TURN');
	links.clear();
	const below = shared({ann: {under: {ben: {more: direct.TURNED}}}});
	assert.equal(plays(below, LONG), 1, 'one further down who is');
});

test('nothing past the plan while the picture is stepped down or repeats the small one', () => {
	const one = shared(), {link} = one;
	plays(one, LONG);
	link.quality = 3;
	assert.equal(plays(one, LONG), 1);
	link.quality = 2;
	plays(one, LONG);
	link.plan = {...link.plan, alias: true};
	assert.equal(plays(one, 1000), 1);
	link.plan = {...link.plan, alias: false};
	plays(one, LONG);
	link.plan = {...link.plan, codec: 'av01', bitrate: 3000000};
	assert.equal(plays(one, 1000), 1, 'another codec starts at its own plan');
	assert.equal(plays(one, LONG), MOST);
});

test('a measured upload is given what it carries', () => {
	// 1080p60 in H.264, 6 Mbit/s and the sound, to one viewer over 12 Mbit/s: 9.6 of them.
	const one = shared({ann: {}}, {upload: 12 * MBIT}), {link} = one;
	Object.assign(link.boost || {}, {});
	near(plays(one, LONG), (0.8 * 12 - 0.16) / 6);
	// The page also sends something else.
	links.set(77, {id: 77, role: 'watch', peers: new Map(), outBits: 1.5 * MBIT});
	near(plays(one, 1000), (0.8 * 12 - 1.5 - 0.16) / 6);
	links.delete(77);
	Object.assign(capacity.page, {upload: 6 * MBIT});
	assert.equal(plays(one, 1000), 1, 'never less than the plan');
});

test('a forwarder keeps room for one viewer more', () => {
	const {room, link} = shared({ann: {upload: 20 * MBIT, under: {ben: {}}}, cy: {upload: 4 * MBIT}});
	const copies = copiesOf(link, room.nodes);
	assert.deepEqual([...copies], [[0, 2], [room.ids.ann, 1]]);
	near(most(link, room.nodes, copies), (0.8 * 20 / 2 - 0.16) / 6);
	// With as many as it takes, it is weighed for those.
	copies.set(room.ids.ann, direct.FAN_OUT);
	near(most(link, room.nodes, copies), (0.8 * 20 / 2 - 0.16) / 6);
	assert.equal(most(link, room.nodes, new Map([[0, 2]])), Infinity, 'nobody measured');
});

test('a room is planned as if a share had only its plan\'s bits', () => {
	const {link} = shared();
	const [, planned] = direct.layerBits(link);
	link.boost = {at: MOST};
	assert.equal(direct.layerBits(link)[1], planned);
	assert.equal(direct.pastPlan(link), MOST);
	// A forwarder's word on what it can take is weighed so too.
	const pass = {id: 5, role: 'watch', peers: new Map(), inBits: 12.3 * MBIT, planIn: 6 * MBIT,
		lookAt: -Infinity};
	near(direct.sendsEach(pass), (6 * MBIT + direct.SOUND_BITS) * direct.PAST_PLAN);
	near(direct.pastPlan(pass), 12.3 / (6.16 * direct.PAST_PLAN));
	assert.equal(direct.sendsEach({...pass, inBits: 6.5 * MBIT}), 6.5 * MBIT, 'an encoder a bit over');
	assert.equal(direct.sendsEach({...pass, planIn: 0}), 12.3 * MBIT, 'a source that does not say');
});

test('a viewer that asks takes the share back to its plan at once, not at the next look', () => {
	const one = shared();
	assert.equal(plays(one, LONG), MOST);
	const told = one.told.length;
	simulated(() => unboost(one.link));
	assert.equal(boostOf(one.link), 1);
	assert.deepEqual(one.told.slice(told), [1]);
	assert.equal(plays(one, CALM_MS - 1000), 1, 'and it stays there while that viewer settles in');
	simulated(() => unboost(one.link));
	assert.equal(one.told.length, told + 1, 'nothing is said where nothing changes');
	assert.equal(plays(one, LONG), MOST);
});

test('a viewer named a forwarder to go under is one that asks', () => {
	const one = shared();
	assert.equal(plays(one, LONG), MOST);
	simulated(() => direct.claim(one.link, 1, 99, sim.clock));
	assert.equal(boostOf(one.link), 1);
});
