// The sharer's own places (seats): who holds them, dealt by what each does for the room rather
// than who asked first, and the one move a viewer the stream reaches late is given. All of it
// runs on the sharer's page, from direct.js's `balance` and joins.js's `route`.
// direct.js and capacity.js import this module back, so what they export is only ever read
// inside a function here, never while the module loads.

import {holds, leaving, sharerBits, sureFor, uploadFor} from './capacity.js';
import {
	DIRECT_MOVE, FAN_OUT, MAX_DEPTH, MOVABLE, SETTLE_MS, TAKES, branchNeeds, demote, layerBits,
	maxDirect, pendingAt, sharerFanOut, subtree,
} from './direct.js';
import {syncSlowest} from './sync.js';
import {wallNow} from './timing.js';
import {uplinkOf} from './upload-check.js';

// A direct viewer that serves nobody and does not offer to (or is weak) for SEAT_MS is idle in
// its seat, and its seat may go to a viewer that passes the stream on.
export const SEAT_MS = 10000;
// A viewer moved off a seat is not promoted back to one for SEAT_REST_MS.
export const SEAT_REST_MS = 300000;
// A viewer seen idle in a seat for SEAT_MS is `dull` for DULL_MS after: it gets no swap seat in
// that time, since it would only sit idle in it again.
export const DULL_MS = 300000;
// The sharer serves one viewer past MAX_DIRECT (the swap seat) for at most SWAP_MS: by then the
// idle viewers have moved under it, or it goes to the relay (`bounce`). After a swap that ended
// so, nobody is taken past MAX_DIRECT for SWAP_REST_MS: one viewer after another asking would
// else keep the sharer sending a copy too many, each for nothing.
export const SWAP_MS = 15000, SWAP_REST_MS = 60000;
// A viewer below the sharer's own that the stream has reached late for LATE_MS is moved once
// to another forwarder (`reliefMove`), and not again for LATE_REST_MS.
export const LATE_MS = 10000, LATE_REST_MS = 300000;
// A relief that took a viewer one level further from the sharer and left it late is not undone
// for that alone: the way back is a second change of source for the viewer, so it must make the
// room better (Sloan, 2026-12-19). It is undone (`undoMove`) from UNDO_AFTER_MS to UNDO_UNTIL_MS
// after it, only where, for LATE_MS without a break, the viewer has been the last one on the
// deepest level (the tree gets a level shallower) or the room's slowest viewer has needed
// UNDO_GAIN_MS more delay than at any time in the LATE_MS before the relief (everyone plays at
// the delay the slowest needs, sync.js: the relief made that worse). Anything less is the same
// to the room, and the viewer stays where it is.
export const UNDO_AFTER_MS = 30000, UNDO_UNTIL_MS = 90000, UNDO_GAIN_MS = 50;

// What the share link keeps for these rules: when each direct viewer turned idle (`idleSince`)
// and those idle for a seat (`idle`), who is `dull` until when, who was moved off a seat
// (`unseated`) or relieved (`relieved`) and when, who a relief took a level further from the
// sharer (`lowered`, by id: `from` which source and `at` what time, the most delay the room
// `need`ed in the LATE_MS before, null if nobody said, and since when the way back has looked
// `better` for the room, 0 while it does not), the delay the room's slowest viewer needed each
// tick of the last LATE_MS (`needs`: {at, need}), when each viewer turned weak
// (`lateSince`), and since when the sharer has served past MAX_DIRECT (`overAt`, 0 while it does
// not), and until when no swap seat past MAX_DIRECT is given (`restUntil`). `dull`, `unseated`,
// `relieved` and `lowered` go by time alone: they outlive a viewer leaving the tree, so one that
// comes back (or is missing from the reports while it moves) is still known.
export const seatsOf = (link) => link.seats || (link.seats = {idleSince: new Map(),
	idle: new Set(), dull: new Map(), unseated: new Map(), lateSince: new Map(),
	relieved: new Map(), lowered: new Map(), needs: [], overAt: 0, restUntil: 0});
// The delay (ms) the room's slowest viewer needs now, as its NEEDs tell the sharer's page
// (timing.js), or null when none has said so lately. The needs carry no viewer's id, so this
// is the room's, not one viewer's.
const slowest = (link) => (link.timing && link.timing.delays
	? syncSlowest(link.timing.delays, wallNow()) : null);
// A direct viewer that has reported, serves nobody, and does not offer to or is weak: it holds a
// seat and passes the stream to nobody.
const idleNow = (node) => node.level === 1 && !!node.branch.peer.tree && node.children === 0
	&& node.kids.length === 0 && (!(node.flags & TAKES) || node.weak);
// A rank's last resort among places: the order the forwarder was last named in.
const orderOf = (link, id) => {
	const named = link.named && link.named.get(id);
	return named ? named.order : 0;
};

// Every `balance` tick, after its bookkeeping: who is idle, idle for a seat, dull and late, what
// has expired, what delay the room needs and whether a lowered viewer's way back would make the
// room better, and whether the sharer serves past MAX_DIRECT.
export const track = ({link, nodes, now}) => {
	const seats = seatsOf(link);
	for (const id of [...seats.idleSince.keys()]) {
		const node = nodes.get(id);
		if (!node || !idleNow(node)) seats.idleSince.delete(id);
	}
	for (const id of [...seats.lateSince.keys()]) {
		const node = nodes.get(id);
		if (!node || !node.weak) seats.lateSince.delete(id);
	}
	for (const node of nodes.values()) {
		if (idleNow(node)) {
			if (!seats.idleSince.has(node.id)) seats.idleSince.set(node.id, now);
			// Not from its first idle second: a page that has just joined offers nothing yet.
			if (now - seats.idleSince.get(node.id) >= SEAT_MS) seats.dull.set(node.id, now + DULL_MS);
		}
		if (node.weak && !seats.lateSince.has(node.id)) seats.lateSince.set(node.id, now);
	}
	seats.idle = new Set([...seats.idleSince].filter(([id, since]) => now - since >= SEAT_MS
		&& nodes.get(id).flags & DIRECT_MOVE).map(([id]) => id));
	for (const [id, until] of [...seats.dull]) if (now >= until) seats.dull.delete(id);
	for (const [id, at] of [...seats.unseated]) if (now - at >= SEAT_REST_MS) seats.unseated.delete(id);
	for (const [id, at] of [...seats.relieved]) if (now - at >= LATE_REST_MS) seats.relieved.delete(id);
	const most = slowest(link);
	for (const [id, low] of [...seats.lowered]) {
		if (now - low.at >= UNDO_UNTIL_MS) {
			seats.lowered.delete(id);
			continue;
		}
		const node = nodes.get(id);
		const last = !!node && ![...nodes.values()].some((other) => other !== node
			&& other.level >= node.level);
		const later = low.need !== null && most !== null && most - low.need >= UNDO_GAIN_MS;
		low.better = last || later ? low.better || now : 0;
	}
	seats.needs = seats.needs.filter((entry) => now - entry.at < LATE_MS);
	if (most !== null) seats.needs.push({at: now, need: most});
	let served = 0;
	for (const peer of link.peers.values()) if (!peer.demoted) served++;
	seats.overAt = served > maxDirect(link) ? seats.overAt || now : 0;
};

// Whether the sharer takes `from` as one viewer more (the swap seat) where it would otherwise
// wait or go to the relay for want of a seat: the sharer serves from SHARER_FAN_OUT to
// MAX_DIRECT, every one of them a reported viewer, nobody anywhere offers to take a viewer, some
// seat-holder is idle, `from` was not lately idle in a seat itself nor has an uplink too small to
// pass on what one of the idle gets (`uplinkOf`, what its own check found), and the sharer's upload
// holds one more copy of the world layer. The idle seat-holders then move under it (`seatSurplus`),
// which they could not do under anyone else. Past MAX_DIRECT that lasts SWAP_MS at most
// (`bounce`), and is not tried again for SWAP_REST_MS after one that ended so; at SHARER_FAN_OUT
// it is the slot a viewer coming back from the relay would never take otherwise, and with every
// seat idle it would wait there for good.
export const swaps = (link, from, now) => {
	const seats = link.seats, size = link.peers.size;
	if (link.voice || !seats || size < sharerFanOut(link) || size > maxDirect(link)
		|| (size === maxDirect(link) && now < seats.restUntil)) return false;
	for (const peer of link.peers.values()) {
		if (!peer.open || !peer.tree || peer.tree.some((entry) => entry[3] & TAKES)) return false;
	}
	if (!seats.idle.size || (seats.dull.get(from) || 0) > now) return false;
	const bits = layerBits(link);
	const least = Math.min(...[...seats.idle].map((id) => bits[(link.peers.get(id) || {}).want ? 1 : 0]));
	if (!holds(uplinkOf(from, now), least)) return false;
	return holds(uploadFor(link), sharerBits(link, bits) + bits[0]);
};

// A seat move: a seat-holder idle for a seat, reported for SETTLE_MS and not moved lately, goes
// to a place where it is a leaf: a forwarder with room, not weak, keeping the tree within
// MAX_DEPTH, whose upload holds it, and which `veto` lets it take. A place whose branch does not
// carry the viewer's layer at its rate is a misfit, skipped with `fit`. Ties go to the fewest
// levels, a fit, the deepest place (a leaf belongs at the bottom, so the shallow places stay for
// viewers that pass the stream on), the least loaded, round-robin, then the viewer idle longest.
export const seatMove = (room, fit) => {
	const {link, nodes, bits, seen, moved, now, parents, veto} = room;
	const seats = seatsOf(link);
	const rank = (one, other) => one.levels - other.levels || one.misfit - other.misfit
		|| other.level - one.level || one.load - other.load || one.order - other.order
		|| one.since - other.since;
	let best = null;
	for (const id of seats.idle) {
		const node = nodes.get(id);
		if (!node || node.level !== 1 || moved.has(id) || now - seen.get(id).since < SETTLE_MS) {
			continue;
		}
		const {full, rest} = subtree(node, nodes), rate = bits[branchNeeds(node.branch)];
		for (const target of nodes.values()) {
			const load = target.children + pendingAt(link, target.id, now, parents);
			const needs = branchNeeds(target.branch), carries = needs || full ? 1 : 0;
			const levels = Math.max(rest, target.level + 1);
			const misfit = bits[needs] === rate && bits[carries] === rate ? 0 : 1;
			if (target === node || target.shaky || !(target.flags & TAKES) || load >= FAN_OUT
				|| levels > MAX_DEPTH || !holds(target.upload, (load + 1) * bits[carries])
				|| (fit && misfit) || (veto && veto(node, target))) continue;
			const place = {node, target, kind: 'seat', levels, misfit, level: target.level, load,
				order: orderOf(link, target.id), since: seats.idleSince.get(id)};
			if (!best || rank(place, best) < 0) best = place;
		}
	}
	return best;
};
// While the sharer serves more than SHARER_FAN_OUT besides those on their way off, an idle
// seat-holder goes first, into a branch carrying its layer; past MAX_DIRECT (a swap seat to
// resolve) into any branch, as a joiner is placed in one when nothing else has room.
export const seatSurplus = (room) => {
	const {link} = room, left = link.peers.size - leaving(room);
	if (left <= sharerFanOut(link)) return null;
	return seatMove(room, true) || (left > maxDirect(link) ? seatMove(room, false) : null);
};

// Whether `node` may move up to a seat of the sharer's with its viewers, while the sharer sends
// `sharer` bits a second: it is below the sharer's own, forwards or offers to, is not weak and
// watches through none that is, follows planned moves, was reported for SETTLE_MS and not moved
// lately nor moved off a seat within SEAT_REST_MS, `veto` lets it go, and the sharer's sure
// upload (`sureFor`: a measure's crept part left out, so a guess never pulls a viewer onto the
// sharer) holds it. Its `subtree`, or null.
const rises = (room, node, sharer) => {
	const {link, nodes, bits, seen, moved, now, veto} = room;
	if (node.level < 2 || !(node.kids.length || node.flags & TAKES) || node.shaky
		|| !(node.flags & MOVABLE) || moved.has(node.id) || now - seen.get(node.id).since < SETTLE_MS
		|| seatsOf(link).unseated.has(node.id) || (veto && veto(node, null))) return null;
	const sub = subtree(node, nodes);
	return holds(sureFor(link), sharer + bits[sub.full ? 1 : 0]) ? sub : null;
};
// How many lifts (capacity.js's `liftMove`) have to follow before the tree is a level shallower,
// once `node` has risen to a seat of the sharer's with its viewers (`sub`) and, for a swap, the
// `idle` one that held it went under `target`: 0 where those moves alone do it, 1 where they
// leave one viewer on the deepest level and there is a place for it two levels up, else
// Infinity. Everyone plays at the delay the slowest viewer needs, so a level is what such a
// move buys, and one that buys none interrupts someone for nothing.
const lifts = (room, node, sub, idle = null, target = null) => {
	const {link, nodes, deepest, bits, now, parents, veto} = room;
	const levelOf = (other) => other.level - (sub.inside.has(other.id) ? node.level - 1 : 0);
	const left = [...nodes.values()].filter((other) => other !== idle && levelOf(other) >= deepest);
	const lands = target ? levelOf(target) + 1 : 0;
	if (lands === deepest) left.push(idle);
	if (!left.length && lands < deepest) return 0;
	if (left.length > 1 || lands > deepest) return Infinity;
	const [last] = left, needs = bits[branchNeeds(last.branch)];
	const takes = (other) => {
		const parent = other.id === node.parent;
		const load = other.children + pendingAt(link, other.id, now, parents)
			+ (other === target ? 1 : 0) - (parent ? 1 : 0);
		return levelOf(other) <= deepest - 2 && other !== idle && !other.shaky
			&& (parent || !!(other.flags & TAKES)) && load < FAN_OUT
			&& bits[branchNeeds(other.branch)] === needs && holds(other.upload, (load + 1) * needs)
			&& !(veto && veto(last, other));
	};
	return [...nodes.values()].some(takes) ? 1 : Infinity;
};
// A promotion: while the sharer serves fewer than SHARER_FAN_OUT, a viewer below it that
// `rises` moves up to the free seat where the tree gets shallower for it (`lifts`), at once first,
// then the one that saves the most levels (each of its viewers one level shorter), the
// shallowest, then by id. The sharer takes it when it asks (`invite`).
export const promoteMove = (room) => {
	const {link, nodes, sharer} = room;
	if (link.peers.size >= sharerFanOut(link)) return null;
	const rank = (one, other) => one.lifts - other.lifts || other.saves - one.saves
		|| one.level - other.level || one.node.id - other.node.id;
	let best = null;
	for (const node of nodes.values()) {
		const sub = rises(room, node, sharer);
		const place = sub && {node, target: null, invite: true, kind: 'promote',
			lifts: lifts(room, node, sub), saves: sub.size * (node.level - 1), level: node.level};
		if (place && place.lifts < Infinity && (!best || rank(place, best) < 0)) best = place;
	}
	return best;
};
// A swap, with every seat taken and none past SHARER_FAN_OUT: where a viewer below the sharer
// forwards (offering alone is not enough, so a small settled room is not reshuffled for nothing)
// and would rise once an idle seat-holder's copy is off the sharer, that idle seat-holder makes
// way (`seatMove`, into a branch carrying its layer), to a place from which the tree gets
// shallower (`lifts`), at once if there is one. The forwarder's promotion follows on a later tick
// (`promoteMove`).
export const swapMove = (room) => {
	const {link, nodes, bits, sharer, veto} = room;
	if (link.peers.size !== sharerFanOut(link)) return null;
	const forwarders = [...nodes.values()].filter((node) => node.kids.length);
	const pays = (idle, target, most) => {
		const left = sharer - bits[branchNeeds(idle.branch)];
		return forwarders.some((node) => {
			const sub = rises(room, node, left);
			return !!sub && lifts(room, node, sub, idle, target) <= most;
		});
	};
	const within = (most) => seatMove({...room, veto: (idle, target) =>
		!!(veto && veto(idle, target)) || !pays(idle, target, most)}, true);
	return within(0) || within(1);
};

// A relief: a viewer below the sharer's own that the stream has reached late for LATE_MS without
// a break, serving nobody, whose source is not weak (else `rescueMove` moves it), that follows
// planned moves, was reported for SETTLE_MS, not moved lately and not relieved within
// LATE_REST_MS, moves once to another forwarder: not weak, with room, whose upload holds it,
// where the sharer's upload holds any layer change, and which `veto` lets it take; a relief is
// never urgent, so a vetoed place is never used. Its place is one above it, where its path gets
// no longer; only where no such place has room (a full tree has none) one at its own level,
// a level further from the sharer, and only where the tree gets no deeper for it: what makes a
// viewer late with a healthy source is that one connection far more often than one hop more.
// Direct viewers are not relieved (their path is already the shortest: `swapMove` covers a weak
// one whose seat someone can use), and the sharer's own free seat is never a relief's place.
// The viewer late longest goes first, to a place no further from the sharer, the fewest levels,
// the shallowest place, the least loaded, then round-robin. A relief one level further from the
// sharer that leaves the viewer late is undone only where that makes the room better
// (`undoMove`).
export const reliefMove = (room) => {
	const {link, nodes, deepest, bits, sharer, seen, moved, now, parents, veto} = room;
	const seats = seatsOf(link);
	const rank = (one, other) => one.since - other.since || one.deeper - other.deeper
		|| one.levels - other.levels || one.level - other.level || one.load - other.load
		|| one.order - other.order;
	let best = null;
	for (const node of nodes.values()) {
		const since = seats.lateSince.get(node.id), source = nodes.get(node.parent);
		if (node.level < 2 || since === undefined || now - since < LATE_MS || node.children
			|| node.kids.length || !source || source.shaky || !(node.flags & MOVABLE)
			|| moved.has(node.id) || now - seen.get(node.id).since < SETTLE_MS
			|| seats.relieved.has(node.id)) continue;
		const {full, rest} = subtree(node, nodes);
		for (const target of nodes.values()) {
			const load = target.children + pendingAt(link, target.id, now, parents);
			const needs = branchNeeds(target.branch), carries = needs || full ? 1 : 0;
			const levels = Math.max(rest, target.level + 1);
			const deeper = target.level < node.level ? 0 : 1;
			if (target === node || target.id === node.parent || target.level > node.level
				|| (deeper && levels > deepest) || target.shaky
				|| !(target.flags & TAKES) || load >= FAN_OUT
				|| !holds(target.upload, (load + 1) * bits[carries])
				|| (carries > needs && !holds(uploadFor(link), sharer + bits[1] - bits[0]))
				|| (veto && veto(node, target))) continue;
			const place = {node, target, kind: 'relief', since, deeper, levels,
				level: target.level, load, order: orderOf(link, target.id)};
			if (!best || rank(place, best) < 0) best = place;
		}
	}
	return best;
};

// An undo: a viewer a relief took a level further from the sharer (`lowered`) goes back to the
// source it left, once UNDO_AFTER_MS have passed since the relief (and before UNDO_UNTIL_MS,
// when `track` forgets it), if the way back has looked `better` for the room for LATE_MS without
// a break (`track`: the tree a level shallower, or UNDO_GAIN_MS less delay to need; a viewer
// that is only still late stays, spared a second change of source), it is in the reports, still
// serves nobody, has been late for
// LATE_MS without a break, follows planned moves, was reported for SETTLE_MS and not moved
// lately, and that source is in the reports, is not its source now, is not weak, takes viewers,
// is at least two levels above it (so the way back shortens its path), has room, has an upload
// that holds one more and, where its branch would start carrying the full layer, the sharer's
// too, and `veto` lets it take the viewer. The viewer lowered first goes first. The old place is
// not kept for it: if someone took it, the viewer stays where it is. An undo is no relief: the
// viewer still gets no second relief within LATE_REST_MS.
export const undoMove = (room) => {
	const {link, nodes, bits, sharer, seen, moved, now, parents, veto} = room;
	const seats = seatsOf(link);
	const order = [...seats.lowered].sort((one, other) => one[1].at - other[1].at);
	for (const [id, {from, at, better}] of order) {
		const node = nodes.get(id), since = seats.lateSince.get(id), source = nodes.get(from);
		if (now - at < UNDO_AFTER_MS || !better || now - better < LATE_MS
			|| !node || node.children || node.kids.length
			|| since === undefined || now - since < LATE_MS || !(node.flags & MOVABLE)
			|| now - seen.get(id).since < SETTLE_MS || moved.has(id) || !source
			|| node.parent === from || source.shaky || !(source.flags & TAKES)
			|| source.level > node.level - 2) continue;
		const load = source.children + pendingAt(link, source.id, now, parents);
		const {full} = subtree(node, nodes);
		const needs = branchNeeds(source.branch), carries = needs || full ? 1 : 0;
		if (load >= FAN_OUT || !holds(source.upload, (load + 1) * bits[carries])
			|| (carries > needs && !holds(uploadFor(link), sharer + bits[1] - bits[0]))
			|| (veto && veto(node, source))) continue;
		return {node, target: source, kind: 'undo'};
	}
	return null;
};

// After a planned move is sent: a viewer moved off a seat is not promoted straight back, a
// relieved one is not relieved again, one a relief took a level further from the sharer is
// `lowered` (from its old source, with the most delay the room needed in the LATE_MS before),
// and an undo ends that.
export const noted = ({link, now}, move) => {
	const seats = seatsOf(link);
	if (move.kind === 'seat') seats.unseated.set(move.node.id, now);
	else if (move.kind === 'relief') {
		seats.relieved.set(move.node.id, now);
		if (move.deeper) {
			seats.lowered.set(move.node.id, {from: move.node.parent, at: now, better: 0,
				need: seats.needs.length ? Math.max(...seats.needs.map((entry) => entry.need)) : null});
		}
	} else if (move.kind === 'undo') seats.lowered.delete(move.node.id);
};
// A swap seat that has not resolved within SWAP_MS ends: the newest of the sharer's direct
// viewers goes to the relay (`demote`) and is dull for DULL_MS, so it is not given the seat
// again, and nobody is for SWAP_REST_MS; those that held seats before it are never sent away.
// Whether it sent one.
export const bounce = ({link, now}) => {
	const seats = seatsOf(link);
	if (!seats.overAt || now - seats.overAt < SWAP_MS) return false;
	seats.overAt = 0;
	let newest = null;
	for (const peer of link.peers.values()) {
		if (!peer.demoted && (!newest || peer.since > newest.since)) newest = peer;
	}
	if (!newest) return false;
	demote(link, newest);
	seats.dull.set(newest.id, now + DULL_MS);
	seats.restUntil = now + SWAP_REST_MS;
	return true;
};
