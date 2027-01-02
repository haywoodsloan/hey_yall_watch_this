// A viewer on the TURN server moves to a friend who reaches them directly (engine/friend.js):
// the waits after a try that failed, the move after one that did not, and no calm move back onto
// TURN. The rooms play second by second (room-sim.mjs), or one tick at a time (planned.mjs).

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {MBIT, planned, tick} from './planned.mjs';
import {
	GPU, crossing, direct, join, level, makeRoom, part, picture, returns, run, saver, sim, toRelay,
} from './room-sim.mjs';

const friend = await import('../../../web/js/engine/friend.js');
const peers = await import('../../../web/js/engine/peers.js');
const capacity = await import('../../../web/js/engine/capacity.js');
const {SEAT_MS} = await import('../../../web/js/engine/seats.js');
const {links} = await import('../../../web/js/engine/state.js');
const {MOVABLE, DIRECT_MOVE, TURNED} = direct;
const {ANSWER_MS, FIRST_WAIT_MS} = friend;

afterEach(() => {
	links.clear();
	capacity.forget();
});

const MINUTE = 60;
// `You` reaches the sharer only through TURN; `apart`, who else You cannot reach directly.
const two = (apart = []) => {
	const room = makeRoom({strong: false});
	const jordan = join(room, 'Jordan');
	const you = join(room, 'You', {apart: ['sharer', ...apart]});
	return {room, jordan, you};
};
const pairs = (room) => (room.tried || []).map((one) => `${one.viewer} ${one.friend}`);
// The waits between tries of a pair, in seconds, each from when the one before it had failed.
const waited = (room) => room.tried.slice(1).map((one, at) =>
	(one.at - room.tried[at].at - ANSWER_MS) / 1000);
const near = (got, wanted) => got.length === wanted.length
	&& got.every((value, at) => value >= wanted[at] - 1 && value <= wanted[at] + 3);

test('a viewer on TURN moves to a friend it reaches, and keeps its picture from there', () => {
	const {room, jordan, you} = two();
	run(room, 25);
	assert.equal(you.parent, jordan.id, picture(room));
	assert.deepEqual(pairs(room), ['You Jordan']);
	assert.deepEqual(crossing(room), {turn: 0, relay: 0, extra: 0});
	// Taken off a seat: not promoted straight back.
	assert.ok(room.share.seats.unseated.has(you.id));
	assert.ok(!room.share.friends.trying);
});

test('a pair that cannot reach each other is tried again after 1, 2, 4, 8, and 8 minutes', () => {
	const {room, you} = two(['Jordan']);
	run(room, 40 * MINUTE);
	assert.equal(you.parent, 0);
	assert.ok(near(waited(room).slice(0, 5), [60, 120, 240, 480, 480]), `${waited(room)}`);
});

test('one try at a time for a screen', () => {
	const room = makeRoom({strong: false});
	join(room, 'Jordan');
	join(room, 'You', {apart: ['sharer', 'Jordan', 'Kim']});
	join(room, 'Kim', {apart: ['sharer', 'Jordan', 'You']});
	run(room, 5 * MINUTE);
	assert.ok(room.tried.length >= 4, `${pairs(room)}`);
	for (let at = 1; at < room.tried.length; at++) {
		assert.ok(room.tried[at].at - room.tried[at - 1].at >= ANSWER_MS, `${pairs(room)}`);
	}
});

test('someone who joins during a wait is tried without waiting for it', () => {
	const {room, you} = two(['Jordan']);
	run(room, 30);
	assert.deepEqual(pairs(room), ['You Jordan']);
	const priya = join(room, 'Priya');
	run(room, 20);
	assert.deepEqual(pairs(room), ['You Jordan', 'You Priya'], picture(room));
	assert.equal(you.parent, priya.id);
});

test('a member that resumes keeps its wait, and one that loads again has none', () => {
	const {room, jordan} = two(['Jordan']);
	run(room, 30);
	// Gone from the reports for a while, and back as the same member.
	toRelay(room, jordan);
	run(room, 3);
	returns(room, jordan);
	run(room, 25);
	assert.deepEqual(pairs(room), ['You Jordan']);
	part(room, jordan);
	join(room, 'Jordan');
	run(room, 20);
	assert.deepEqual(pairs(room), ['You Jordan', 'You Jordan']);
});

test('a departure from the friend that the sharer did not order counts as a failed try', () => {
	const {room, jordan, you} = two();
	run(room, 25);
	assert.equal(you.parent, jordan.id);
	saver(room, jordan);
	run(room, 15);
	const wait = room.share.friends.waits.get(`${you.id}:${jordan.id}`);
	assert.ok(wait && wait.step === FIRST_WAIT_MS, picture(room));
});

test('a viewer found on TURN beneath its friend counts as a failed try', () => {
	const {room, jordan, you} = two();
	run(room, 25);
	you.apart.push('Jordan');
	run(room, 12);
	const wait = room.share.friends.waits.get(`${you.id}:${jordan.id}`);
	assert.ok(wait && wait.step === FIRST_WAIT_MS, picture(room));
	assert.equal(pairs(room).length, 1);
});

test('the waits go when either person leaves', () => {
	const {room, jordan, you} = two(['Jordan']);
	run(room, 40);
	assert.equal(room.share.friends.waits.size, 1);
	part(room, jordan);
	assert.equal(room.share.friends.waits.size, 0);
	const kim = join(room, 'Kim');
	you.apart.push('Kim');
	run(room, 40);
	assert.equal(room.share.friends.waits.size, 1);
	part(room, you);
	assert.deepEqual([room.share.friends.waits.size, room.share.friends.since.size], [0, 0]);
	assert.ok(kim);
});

// One tick at a time: `You` on TURN with a try of Jordan under way.
const tried = (tree = {You: {}, Jordan: {}}, turn = ['You'], options = {}) => {
	const room = planned(tree, options);
	for (const [name, id] of Object.entries(room.ids)) peers.sawRoute(id, turn.includes(name));
	tick(room);
	assert.deepEqual(tick(room, friend.TURN_MS), [['You', 'try']]);
	return room;
};
const reaches = (room, from = 'You', named = 'Jordan') => direct.serve(room.link,
	room.ids[from], 'reached', {friend: room.ids[named]});
const waits = (room) => [...room.link.friends.waits].map(([pair, {step}]) => [pair, step]);

test('reached from the viewer, about the friend, moves the viewer', () => {
	const room = tried();
	reaches(room);
	assert.deepEqual(tick(room, 1000), [['You', ['Jordan']]]);
	assert.equal(room.link.friends.trying, null);
	assert.ok(room.link.seats.unseated.has(room.ids.You));
});

test('no reached, a late one, or one from or about someone else moves nobody', () => {
	const silent = tried();
	assert.deepEqual(tick(silent, ANSWER_MS), []);
	assert.deepEqual(waits(silent), [[`${silent.ids.You}:${silent.ids.Jordan}`, FIRST_WAIT_MS]]);
	reaches(silent);
	assert.deepEqual(tick(silent, 1000), []);
	for (const [from, named] of [['Kim', 'Jordan'], ['You', 'Kim']]) {
		const room = tried({You: {}, Jordan: {}, Kim: {takes: false}});
		reaches(room, from, named);
		assert.deepEqual(tick(room, 1000), [], `${from} ${named}`);
	}
});

test('a friend that can no longer help gets no forward, and waits', () => {
	const room = tried();
	reaches(room);
	room.link.here = new Set([room.ids.You]);
	assert.deepEqual(tick(room, 1000), []);
	assert.deepEqual(tick(room, ANSWER_MS), []);
	assert.deepEqual(waits(room), [[`${room.ids.You}:${room.ids.Jordan}`, FIRST_WAIT_MS]]);
});

test('a reached that other moves left no time for waits the shortest wait, not doubled', () => {
	const room = tried();
	const key = `${room.ids.You}:${room.ids.Jordan}`;
	room.link.friends.waits.set(key, {until: 0, step: FIRST_WAIT_MS * 4});
	reaches(room);
	// A move a moment ago holds every other one back for MOVE_GAP_MS, until the try is too old.
	for (let at = 0; at < 11; at++) {
		room.link.movedAt = sim.clock + 1000;
		assert.deepEqual(tick(room, 1000), []);
	}
	const wait = room.link.friends.waits.get(key);
	assert.equal(room.link.friends.trying, null);
	assert.equal(wait.step, FIRST_WAIT_MS * 4);
	assert.ok(wait.until - sim.clock <= FIRST_WAIT_MS);
});

test('a needed move is made at once, ends the try, and a later reached moves nobody', () => {
	const room = tried({Kim: {takes: false, under: {Lee: {takes: false}}}, You: {takes: false},
		Jordan: {under: {Ann: {takes: false}}}});
	// Kim turns weak: Lee is rescued, and the try is over.
	const kim = room.link.peers.get(room.ids.Kim);
	kim.tree[0][3] |= direct.WEAK;
	const made = tick(room, 1000);
	assert.equal(made.length, 1);
	assert.equal(made[0][0], 'Lee', `${made}`);
	assert.equal(room.link.friends.trying, null);
	const wait = room.link.friends.waits.get(`${room.ids.You}:${room.ids.Jordan}`);
	assert.deepEqual([wait.step, wait.until - sim.clock], [0, FIRST_WAIT_MS]);
	reaches(room);
	assert.deepEqual(tick(room, direct.MOVE_GAP_MS).filter(([who]) => who === 'You'), []);
});

test('a viewer must still be on TURN, under the same source, and unmoved', () => {
	const direct_ = tried();
	reaches(direct_);
	peers.sawRoute(direct_.ids.You, false);
	assert.deepEqual(tick(direct_, 1000), []);
	const moved = tried();
	reaches(moved);
	moved.link.moved.set(moved.ids.You, sim.clock);
	assert.deepEqual(tick(moved, 1000), []);
});

test('a move onto a converter counts the friend as converting', () => {
	const tree = {Kim: {gpu: GPU, busy: true, takes: false,
		under: {You: {plays: 0, more: TURNED, takes: false}}}, Jordan: {gpu: GPU, busy: true}};
	const room = tried(tree, [], {strong: true});
	room.link.makes = new Map();
	reaches(room);
	assert.deepEqual(tick(room, 1000), [['You', ['Jordan', 'Kim']]]);
	assert.ok(room.link.makes.get(room.ids.Jordan).work > 0);
});

// Every calm move, with and without the veto: `tree`'s tick moves `who` as `said`, and does not
// once that would put `who` back on TURN: on a seat the sharer's page saw through TURN, or under
// a friend the pair of which waits.
const calm = (tree, options, who, said, {ticks = 1, gap = 1000} = {}) => {
	const play = (set) => {
		links.clear();
		capacity.forget();
		const room = planned(tree, options);
		for (const id of Object.values(room.ids)) peers.sawRoute(id, false);
		set(room);
		let made = [];
		for (let at = 0; at < ticks && !made.some(([name]) => name === who); at++) {
			made = tick(room, at ? gap : 0);
		}
		return made.filter(([name]) => name === who);
	};
	assert.deepEqual(play(() => {}), [[who, said]], 'made without the veto');
	return play;
};
// (`said` is the move to the sharer: `who` may still go somewhere else.)
const seatOnTurn = (play, who, said) => assert.ok(!play((room) =>
	peers.sawRoute(room.ids[who], true)).some(([, via]) => String(via) === String(said)),
`${who} not back to ${said}`);
const waiting = (play, who, target) => {
	const held = play((room) => {
		room.link.friends = {since: new Map(), trying: null, under: new Map(),
			waits: new Map([[`${room.ids[who]}:${room.ids[target]}`,
				{until: sim.clock + 3600000, step: FIRST_WAIT_MS}]])};
	});
	assert.ok(!held.some(([, via]) => via[0] === target), 'not under one that waits');
};

const watches = {takes: false};
const stays = {without: DIRECT_MOVE | MOVABLE};
const small = {full: false};
const still = {...watches, ...stays};
const under = (name, spec = {}) => ({...still, under: {[name]: spec}});

test('a viewer on TURN may be put anywhere, and one that is not, nowhere on TURN', () => {
	const room = planned({Kim: {takes: false, under: {You: {more: TURNED}, Lee: {}}}, Jordan: {}});
	const {nodes, ids, link} = room, node = (name) => nodes.get(ids[name]);
	for (const id of Object.values(ids)) peers.sawRoute(id, true);
	link.friends = {since: new Map(), trying: null, under: new Map(),
		waits: new Map(['You', 'Lee'].map((name) => [`${ids[name]}:${ids.Jordan}`,
			{until: sim.clock + 3600000, step: FIRST_WAIT_MS}]))};
	const veto = friend.keepOff(room);
	assert.deepEqual([veto(node('You'), node('Jordan')), veto(node('You'), null)], [false, false]);
	assert.deepEqual([veto(node('Lee'), node('Jordan')), veto(node('Lee'), null)], [true, true]);
	assert.equal(veto(node('Lee'), node('Kim')), false);
});

test('a promotion brings nobody back to a seat on TURN', () => {
	const tree = {A: {under: {P: {under: {L: {}}}}}, B: watches};
	seatOnTurn(calm(tree, {}, 'P', ['A']), 'P', ['A']);
});

test('a layer move brings nobody back to TURN', () => {
	const A = {...watches, ...small, under: {F: watches}};
	seatOnTurn(calm({A, C: {...small, under: {X: still}}}, {}, 'F', ['A']), 'F', ['A']);
	const friendly = {A, B: {...watches, ...small, under: {G: watches, K: {...still, ...small}}},
		C: {}};
	waiting(calm(friendly, {}, 'G', ['C', 'B']), 'G', 'C');
});

test('a peak move brings nobody back to TURN', () => {
	const A = {...watches, upload: 8 * MBIT, under: {D: still, E: watches}};
	seatOnTurn(calm({A, B: watches}, {}, 'E', ['A']), 'E', ['A']);
	waiting(calm({A, B: {under: {X: still}, turn: 5}, C: {under: {Y: still}, turn: 9}}, {}, 'E',
		['C', 'A']), 'E', 'C');
});

test('a lift puts nobody under a friend that waits', () => {
	const A = under('K', {...watches, under: {L: watches}});
	waiting(calm({A, B: {under: {X: watches}}, C: {}}, {}, 'L', ['C', 'K']), 'L', 'C');
});

test('a swap takes nobody off a seat for a forwarder that would rise to TURN', () => {
	const tree = {S: watches, A: {...watches, under: {P: {under: {X: watches, Y: watches}}}},
		T: {...stays}};
	const play = calm(tree, {}, 'S', ['T'], {ticks: 3, gap: SEAT_MS});
	// P would rise into the seat S leaves: with P seen through TURN there, S stays.
	assert.deepEqual(play((room) => peers.sawRoute(room.ids.P, true)), []);
});

test('a late cover move puts nobody under a friend that waits', () => {
	const T = {...still, ...small, under: {P: {...watches, ...small, plays: 0}}};
	const tree = {T, G: {...still, takes: true, gpu: GPU}};
	waiting(calm(tree, {strong: true}, 'P', ['G', 'T'], {ticks: 3, gap: 4000}), 'P', 'G');
});

test('thirty minutes on, a viewer moved to a friend is still there', () => {
	const {room, jordan, you} = two();
	run(room, 30 * MINUTE);
	assert.equal(you.parent, jordan.id, picture(room));
	assert.equal(pairs(room).length, 1);
});

test('a sharer behind a strict network keeps one viewer, and friends gather under one', () => {
	const room = makeRoom({strong: false});
	room.sharerTurn = true;
	const all = ['Ann', 'Bo', 'Cy', 'Di', 'Ed'].map((name) => join(room, name));
	run(room, 20 * MINUTE);
	assert.ok(all.some((one) => one.parent === 0), picture(room));
	for (const one of all) assert.ok(level(room, one) >= 1 && level(room, one) <= 5, picture(room));
	assert.ok(crossing(room).turn >= 1);
	assert.ok(crossing(room).turn < 3, picture(room));
});

// Jordan plays only H.264. Under Ann or Bo it is fed as it should be, but a converter moved under
// it would be left with no codec it plays, and a cover move would lift it back at once.
test('no move to a friend and cover move undo each other again and again', () => {
	const room = makeRoom({strong: true});
	join(room, 'Ann');
	join(room, 'Bo');
	join(room, 'Jordan', {plain: true});
	const you = join(room, 'You', {caps: GPU, apart: ['sharer', 'Ann', 'Bo']});
	run(room, 30 * MINUTE);
	assert.ok(room.moves.length < 10, `${room.moves.length} moves\n${picture(room)}`);
	assert.equal(you.parent, 0, picture(room));
});

test('a planned move that takes a viewer off its friend makes the pair wait, doubling', () => {
	const room = tried();
	const key = `${room.ids.You}:${room.ids.Jordan}`;
	const node = {id: room.ids.You, parent: room.ids.Jordan};
	const move = {link: room.link, now: sim.clock};
	friend.issued(move, {node: {...node, parent: 0}, target: {id: room.ids.Jordan}, tried: true});
	friend.issued(move, {node, target: null});
	assert.deepEqual(room.link.friends.waits.get(key), {until: sim.clock + FIRST_WAIT_MS,
		step: FIRST_WAIT_MS});
	friend.issued(move, {node: {...node, parent: 0}, target: {id: room.ids.Jordan}, tried: true});
	friend.issued(move, {node, target: {id: 99}});
	assert.equal(room.link.friends.waits.get(key).step, 2 * FIRST_WAIT_MS);
});

test('no calm move puts a viewer under a friend it failed with, even after the wait', () => {
	const room = planned({You: {}, Jordan: {}});
	const {nodes, ids, link} = room;
	for (const id of Object.values(ids)) peers.sawRoute(id, false);
	link.friends = {since: new Map(), trying: null, under: new Map(),
		waits: new Map([[`${ids.You}:${ids.Jordan}`, {until: 0, step: FIRST_WAIT_MS}]])};
	assert.equal(friend.keepOff(room)(nodes.get(ids.You), nodes.get(ids.Jordan)), true);
});
