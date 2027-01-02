// Direct first (engine/friend.js) over many random rooms of screens-sim.mjs, each played twice:
// as it is, and with every sharer's page from before tries (`__hywtMediaNoFriend`). A room is
// drawn from its number, so a failure plays again.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {GPU, crossing, gets, kids, level, sim} from './room-sim.mjs';
import {cost, joins, leaves, second, share, world} from './screens-sim.mjs';

const {links} = await import('../../../web/js/engine/state.js');
const {SAFE, forget} = await import('../../../web/js/engine/capacity.js');
const peers = await import('../../../web/js/engine/peers.js');

afterEach(() => {
	links.clear();
	forget();
	peers.reset();
	delete globalThis.__hywtMediaNoFriend;
});

const draw = (seed) => {
	let state = seed;
	const next = () => {
		state = state + 0x6d2b79f5 | 0;
		let mixed = Math.imul(state ^ state >>> 15, 1 | state);
		mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
		return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
	};
	return {next, pick: (list) => list[Math.floor(next() * list.length)]};
};
// What a viewer gets: its layer (the small picture or not) and whether in a strong codec.
const quality = (room, viewer) => {
	const got = gets(room, viewer);
	return {small: got.layer === 'world' || got.layer === 'relay',
		strong: !!got.codec && got.codec === room.codec};
};
// Room `seed` with `count` screens. With `turn`, some reach the sharer only through TURN, a few
// reach nobody else directly, and some pairs of friends cannot reach each other.
const random = (seed, count, turn) => {
	const {next, pick} = draw(seed);
	sim.clock = 100000;
	links.clear();
	forget();
	peers.reset();
	const size = 5 + Math.floor(next() * 6);
	const names = Array.from({length: size}, (_, at) => `P${at}`);
	const network = (at) => {
		// Drawn whether or not the room has TURN, so both kinds of room hold the same people.
		const far = next(), lone = next();
		const apart = names.filter((name, other) => other > at && next() < 0.2);
		if (!turn || at < count) return {};
		return {turn: lone < 0.08, apart: [...(far < 0.35 ? ['sharer'] : []), ...apart]};
	};
	const list = names.map((name, at) => ({name,
		up: pick(at < count ? [20, 25, 30, 50] : [3, 5, 8, 10, 12, 15, 20, 20, 30, 50]), big: true,
		plain: next() < 0.06, gpu: next() < 0.4 ? GPU : null, ...network(at)}));
	// As real pages do, each finds out what its upload carries before it passes anything on
	// (upload-check.js): a friend nothing is known of would be put to whatever comes.
	const w = world(list, {checks: true});
	const sum = {moves: 0, late: 0, turn: 0, relay: 0, seconds: 0, depth: 0, watched: 0, hops: 0,
		friendMoves: 0, worse: 0, over: 0, full: 0, most: []};
	const play = (seconds) => {
		for (let at = 0; at < seconds; at++) {
			const before = new Map(w.shares.map((room) => [room, new Map([...room.viewers.values()]
				.map((viewer) => [viewer.id, quality(room, viewer)]))]));
			second(w);
			for (const room of w.shares) {
				const viewers = [...room.viewers.values()], {turn: through, relay} = crossing(room);
				sum.turn += through;
				sum.relay += relay;
				sum.seconds++;
				sum.depth += Math.max(0, ...viewers.map((viewer) => level(room, viewer)));
				for (const viewer of viewers) {
					sum.watched++;
					sum.hops += level(room, viewer);
					const put = room.share.friends && room.share.friends.under.get(viewer.id);
					if (!put || !put.tried || put.at !== sim.clock) continue;
					// A move a try ended in: nobody it takes gets a smaller picture or a lesser codec.
					sum.friendMoves++;
					const moved = [viewer];
					for (const one of moved) moved.push(...kids(room, one.id));
					for (const one of moved) {
						const was = before.get(room).get(one.id), now = quality(room, one);
						if (was && ((now.small && !was.small) || (was.strong && !now.strong))) sum.worse++;
					}
					// And the friend is left under 80% of its measured upload.
					const helper = room.who.get(put.friend), upload = helper && helper.page.measure.upload;
					if (upload && helper.wanted > SAFE * upload) sum.full++;
				}
			}
			for (const person of w.people.values()) {
				const {upload} = person.page.measure;
				const owns = w.shares.some((room) => room.owner === person);
				if (!owns && upload && person.wanted > SAFE * upload) sum.over++;
			}
		}
	};
	for (let at = 0; at < count; at++) {
		share(w, `P${at}`, [...w.people.keys()].map((name) => [next(), name])
			.sort(([one], [other]) => one - other).map(([, name]) => name));
		play(pick([0, 0, 5, 30]));
	}
	play(60);
	joins(w, {name: 'J', up: pick([5, 10, 20, 50]), big: true,
		...(turn ? {apart: ['sharer']} : {})});
	play(60);
	leaves(w, `P${size - 1}`);
	play(60);
	sum.most = w.shares.map((room) => room.most);
	const {moves, late} = cost(w);
	Object.assign(sum, {moves, late});
	return {sum, moved: w.moved.map(({at, by, who, to}) => `${at} ${by}: ${who} to ${to}`)};
};
const both = (seed, count, turn) => {
	delete globalThis.__hywtMediaNoFriend;
	const now = random(seed, count, turn);
	globalThis.__hywtMediaNoFriend = true;
	const old = random(seed, count, turn);
	delete globalThis.__hywtMediaNoFriend;
	return {now, old};
};

test('with nobody on TURN every move is as before, with one screen and with several', () => {
	for (const [count, rooms] of [[1, 100], [2, 40], [3, 20]]) {
		for (let seed = 1; seed <= rooms; seed++) {
			const {now, old} = both(seed, count, false);
			assert.deepEqual(now.moved, old.moved, `${count} screens, seed ${seed}`);
			assert.deepEqual(now.sum, old.sum, `${count} screens, seed ${seed}`);
		}
	}
});

// AC 10, with the upload check working (`checks` above). Without it the time behind grows by
// 8.8%, past the 2% bar, and the forwarder and sharer bars fail too.
test('with some on TURN, fewer streams cross the server and nobody pays for it', (t) => {
	const ROOMS = 200;
	const add = () => ({moves: 0, late: 0, turn: 0, relay: 0, seconds: 0, depth: 0, watched: 0,
		hops: 0, friendMoves: 0, worse: 0, over: 0, full: 0, most: 0});
	const now = add(), old = add(), more = [];
	for (let seed = 1; seed <= ROOMS; seed++) {
		const played = both(seed, 1, true);
		for (const [total, {sum}] of [[now, played.now], [old, played.old]]) {
			for (const [name, value] of Object.entries(sum)) {
				total[name] += name === 'most' ? Math.max(...value) : value;
			}
		}
		if (Math.max(...played.now.sum.most) > Math.max(...played.old.sum.most)) more.push(seed);
	}
	const words = (sum) => `crossing ${sum.turn + sum.relay} stream-seconds (TURN ${sum.turn}, `
		+ `relay ${sum.relay}), ${sum.moves} moves (${sum.friendMoves} to friends), deepest level `
		+ `${(sum.depth / sum.seconds).toFixed(2)} on average, ${(sum.hops / sum.watched).toFixed(2)} `
		+ `hops a viewer (the room's delay follows these), ${sum.late} viewer-seconds behind, `
		+ `${sum.over} forwarder-seconds past 80%`;
	t.diagnostic(`old: ${words(old)}`);
	t.diagnostic(`new: ${words(now)}`);
	const said = `old: ${words(old)}\nnew: ${words(now)}`;
	assert.ok(now.friendMoves > ROOMS / 4, said);
	assert.ok(now.turn + now.relay < old.turn + old.relay, said);
	assert.equal(now.worse, 0, said);
	assert.deepEqual(more, [], `${said}\nseeds where the sharer served more`);
	// No try's move fills the friend past 80%.
	assert.equal(now.full, 0, said);
	assert.ok(now.over <= old.over, said);
	assert.ok(now.late <= old.late * 1.02, said);
});
