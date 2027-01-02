// A viewer on the TURN server moves to a friend who reaches them directly. This is the try: the
// sharer names the friend (`try`), the viewer connects to them beside its stream, which goes on
// untouched, and says `reached` once the route between the two is direct. The sharer then moves
// it with an ordinary planned move.
//
// The sharer's page picks one viewer and one friend at a time (`friendTry`, from direct.js's
// `balance`), moves the viewer once it says `reached` (`friendMove`), keeps a pair that failed
// waiting, and keeps the calm moves from putting anyone back on TURN (`keepOff`).
// direct.js imports this module back, so what it exports is only ever read inside a function
// here.

import {holds, rated, uploadFor} from './capacity.js';
import {coverPlaces} from './cover.js';
import {
	DIRECT_MOVE, FAN_OUT, GUESS, MAX_DEPTH, MOVABLE, SETTLE_MS, TAKES, TURNED, branchNeeds,
	outgoing, pendingAt, subtree,
} from './direct.js';
import * as peers from './peers.js';
import {crowds} from './screens.js';
import {links} from './state.js';

// A try's channel, which nothing takes: the friend closes it at once, and making it keeps a
// connection the two already share from being closed as idle during the test.
export const TRY_LABEL = 'hywt-try';
// A route may start on TURN and turn direct, so a test runs up to TEST_MS and looks every
// LOOK_EVERY_MS.
export const TEST_MS = 8000, LOOK_EVERY_MS = 1000;

// Each tick of a direct watch: the route to the friend under test, asked of the connection as it
// is now, and never dialed again here (a friend who left stays gone).
export const testTick = (link, now, net = peers) => {
	const test = link.test;
	if (!test) return;
	if (now - test.at >= TEST_MS) {
		link.test = null;
		return;
	}
	if (now - test.asked < LOOK_EVERY_MS) return;
	test.asked = now;
	net.route(test.friend).then((relayed) => {
		if (relayed !== false || link.test !== test || links.get(link.id) !== link
			|| performance.now() - test.at >= TEST_MS) return;
		link.test = null;
		outgoing(link, test.sharer, 'reached', {friend: test.friend});
	});
};
// The sharer, member `sharer`, asks this watch to try `friend`: not one it serves, directly or
// below, which could never be its source.
export const startTest = (link, sharer, friend, now, net = peers) => {
	link.test = null;
	for (const served of link.peers.values()) {
		if (served.id === friend || (served.tree || []).some((entry) => entry[0] === friend)) return;
	}
	if (!net.open(friend, TRY_LABEL)) return;
	link.test = {friend, sharer, at: now, asked: -Infinity};
	testTick(link, now, net);
};

// A viewer is tried once it has been on TURN for TURN_MS: a page looks at a route as it connects
// and every LOOK_MS after, so a second look has said so too.
export const TURN_MS = 15000;
// A try with no `reached` in ANSWER_MS, or whose move could not be made or did not hold in that
// time, has failed.
export const ANSWER_MS = 10000;
// A viewer and friend that failed wait FIRST_WAIT_MS before they are tried again, twice that
// after each further failure, up to MOST_WAIT_MS, for as long as both are there.
export const FIRST_WAIT_MS = 60000, MOST_WAIT_MS = 480000;
// For the tests: `window.__hywtMediaNoFriend` makes a sharer's page as one from before tries.
const off = () => !!globalThis.__hywtMediaNoFriend;

// What the share link keeps for these rules: by viewer, when it was first seen on TURN and its
// source then (`since`); by `viewer:friend`, a pair's wait (`waits`: {until, step}); the one try
// under way (`trying`: {viewer, friend, parent, at, reached, held}), or null, `held` whether the
// friend could still help when last looked; and by viewer, the friend the last planned move put it
// under (`under`: {friend, at, tried}).
export const friendsOf = (link) => link.friends || (link.friends = {since: new Map(),
	waits: new Map(), trying: null, under: new Map()});
const pairOf = (viewer, friend) => `${viewer}:${friend}`;
// The pair waits: twice as long after each failure (`doubles`), else the shortest wait, which
// leaves the next failure's as it was.
const wait = ({waits}, viewer, friend, now, doubles) => {
	const pair = pairOf(viewer, friend), last = waits.get(pair), was = last ? last.step : 0;
	const step = !doubles ? was : was ? Math.min(was * 2, MOST_WAIT_MS) : FIRST_WAIT_MS;
	waits.set(pair, {until: now + (doubles ? step : FIRST_WAIT_MS), step});
};
const waits = (link, viewer, friend, now) => {
	const found = link.friends && link.friends.waits.get(pairOf(viewer, friend));
	return !!found && now < found.until;
};
// Whether a viewer's stream comes to it through the TURN server: a direct viewer's by the
// sharer's own look at their connection, a deeper one's by its report (TURNED).
export const onTurn = (node) => (node.level === 1 ? peers.relayed(node.id) === true
	: !!((node.more || 0) & TURNED));

// Whether `friend` can help `node`: {place} (for a move that goes through a conversion, cover.js's
// `coverPlaces`), or null. `sub` is what `node` brings (direct.js's `subtree`).
export const able = (room, node, friend, sub = subtree(node, room.nodes)) => {
	const {link, bits, sharer, now, parents, veto, share} = room;
	if (friend.id === node.parent || sub.inside.has(friend.id) || !(friend.flags & TAKES)
		|| friend.more & GUESS || friend.shaky || (peers.anyDirect() && onTurn(friend))
		|| (link.here && !link.here.has(friend.id))) return null;
	const load = friend.children + pendingAt(link, friend.id, now, parents);
	const needs = branchNeeds(friend.branch), carries = needs || sub.full ? 1 : 0;
	if (load >= FAN_OUT || !holds(friend.upload, (load + 1) * bits[carries])
		|| (carries > needs && !holds(uploadFor(link), sharer + bits[1] - bits[0]))
		|| friend.level + sub.height > MAX_DEPTH || (veto && veto(node, friend))
		|| crowds(room, friend)) return null;
	// A converter is never put where the friend, or anyone above it, is left without a codec it
	// plays: a cover move would lift it straight back (cover.js's `raiseMove`).
	for (let up = node.able ? friend : null; up; up = room.nodes.get(up.parent)) {
		if (up.open) return null;
	}
	// Where `node` or someone it brings does not take the share's codec and the friend is fed, or
	// would make, a conversion, it must be a place that covers them.
	if (share && share.codec && !(node.all & share.codec) && (friend.by
		|| (friend.fed === share.codec && friend.able && !(node.own & share.codec)))) {
		const place = coverPlaces(room, node, sub).find((found) => found.target === friend);
		return place ? {place} : null;
	}
	return {place: null};
};
// Whether the viewer may be moved at all, as every planned move asks.
const movable = ({seen, moved, now}, node) => !!(node.flags & (node.level < 2 ? DIRECT_MOVE
	: MOVABLE)) && !moved.has(node.id) && now - seen.get(node.id).since >= SETTLE_MS;

// Each `balance` tick, before any of its moves: who is on TURN and since when, a try that has run
// out of time, and what became of the viewers put under a friend.
export const friendWatch = (room) => {
	const {link, nodes, now} = room, kept = friendsOf(link), {since, trying, under} = kept;
	if (trying) {
		const node = nodes.get(trying.viewer), friend = nodes.get(trying.friend);
		if (trying.reached) trying.held = !!node && !!friend && !!able(room, node, friend);
		if (now - trying.at >= ANSWER_MS) {
			kept.trying = null;
			wait(kept, trying.viewer, trying.friend, now, !trying.held);
		}
	}
	// One missing from the reports is judged when it is back. One beneath its friend directly stays
	// watched, if a try put it there: to lose that route later is a failure too.
	for (const [viewer, {friend, at, tried}] of [...under]) {
		const node = nodes.get(viewer);
		if (!node || now - at < ANSWER_MS) continue;
		const there = node.parent === friend;
		if (there && !onTurn(node)) continue;
		if (there || tried) wait(kept, viewer, friend, now, true);
		under.delete(viewer);
	}
	for (const id of [...since.keys()]) {
		const node = nodes.get(id);
		if (!node || !onTurn(node)) since.delete(id);
	}
	for (const node of nodes.values()) {
		const was = since.get(node.id);
		if (onTurn(node) && (!was || was.parent !== node.parent)) {
			since.set(node.id, {at: now, parent: node.parent});
		}
	}
};
// The try to start, when none is under way: {node, target}, a move only in what `agreed` reads of
// it. The viewer longest on TURN first, then by id; its friends by the levels the tree would have,
// then the load on their upload, then round-robin.
export const friendTry = (room) => {
	const {link, nodes, now, parents} = room, kept = friendsOf(link);
	if (off() || kept.trying) return null;
	const due = [...kept.since].filter(([id, {at}]) => now - at >= TURN_MS
		&& movable(room, nodes.get(id))).sort((one, other) => one[1].at - other[1].at
		|| one[0] - other[0]);
	const order = (id) => {
		const named = link.named && link.named.get(id);
		return named ? named.order : 0;
	};
	for (const [id] of due) {
		const node = nodes.get(id), sub = subtree(node, nodes);
		let best = null;
		for (const friend of nodes.values()) {
			if (waits(link, id, friend.id, now) || !able(room, node, friend, sub)) continue;
			const load = friend.children + pendingAt(link, friend.id, now, parents);
			const place = {node, target: friend, levels: Math.max(sub.rest, friend.level + sub.height),
				load: (load + 1) / rated(friend.upload), order: order(friend.id)};
			if (!best || (place.levels - best.levels || place.load - best.load
				|| place.order - best.order) < 0) best = place;
		}
		if (best) return best;
	}
	return null;
};
// Starts the try `friendTry` chose. It holds no place: the viewer is only asked.
export const tryOut = ({link, now}, {node, target}) => {
	friendsOf(link).trying = {viewer: node.id, friend: target.id, parent: node.parent, at: now,
		reached: false, held: false};
	outgoing(link, node.id, 'try', {friend: target.id});
};
// Viewer `from` says it reaches `friend` directly. Only the one under try is heard.
export const reach = (link, from, friend) => {
	const trying = link.friends && link.friends.trying;
	if (trying && trying.viewer === from && trying.friend === Number(friend)) trying.reached = true;
};
// The move a try ends in, an ordinary planned one: while the viewer is still on TURN under the
// same source, may be moved, and the friend can still help it.
export const friendMove = (room) => {
	const {link, nodes} = room, trying = friendsOf(link).trying;
	if (!trying || !trying.reached) return null;
	const node = nodes.get(trying.viewer), friend = nodes.get(trying.friend);
	if (!node || !friend || !onTurn(node) || node.parent !== trying.parent
		|| !movable(room, node)) return null;
	const can = able(room, node, friend);
	// Off a seat, it is not promoted straight back (seats.js's `noted`).
	return can && {node, target: friend, tried: true, place: can.place,
		kind: node.level === 1 ? 'seat' : undefined};
};
// A move that can't wait is made: a try under way is over, and its pair waits the shortest wait.
export const needed = (link, now) => {
	const kept = friendsOf(link), trying = kept.trying;
	if (!trying) return;
	kept.trying = null;
	wait(kept, trying.viewer, trying.friend, now, false);
};
// A planned move is sent: it ends the viewer's own try, and where it puts the viewer under
// someone, whether it stays there directly is watched (`friendWatch`).
export const issued = ({link, now}, {node, target, tried}) => {
	const kept = friendsOf(link), put = kept.under.get(node.id);
	// One that takes a viewer off the friend a try put it under: the two wait.
	if (put && put.tried && node.parent === put.friend && (!target || target.id !== put.friend)) {
		wait(kept, node.id, put.friend, now, true);
	}
	if (kept.trying && kept.trying.viewer === node.id) kept.trying = null;
	if (target) kept.under.set(node.id, {friend: target.id, at: now, tried: !!tried});
	else kept.under.delete(node.id);
};
// For a calm move's `veto`: a viewer that is not on TURN is never put back on it, on a seat the
// sharer's page reaches through TURN, or under a friend it failed with. Only a try goes back to
// such a pair, once its wait is over.
export const keepOff = ({link, now}) => (node, target) => {
	if (onTurn(node)) return false;
	if (!target) return peers.relayed(node.id) === true;
	const failed = link.friends && link.friends.waits.get(pairOf(node.id, target.id));
	return !!failed && (failed.step > 0 || now < failed.until);
};
// A member left: what was kept about it goes.
export const memberLeft = (link, id) => {
	const kept = link.friends;
	if (!kept) return;
	kept.since.delete(id);
	kept.under.delete(id);
	for (const [viewer, one] of kept.under) if (one.friend === id) kept.under.delete(viewer);
	for (const pair of [...kept.waits.keys()]) {
		if (pair.split(':').map(Number).includes(id)) kept.waits.delete(pair);
	}
	if (kept.trying && (kept.trying.viewer === id || kept.trying.friend === id)) kept.trying = null;
};
