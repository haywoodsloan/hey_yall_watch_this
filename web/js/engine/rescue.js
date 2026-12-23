// The move that takes a viewer out from under a weak source.

import {holds, uploadFor} from './capacity.js';
import {
	FAN_OUT, MAX_DEPTH, MOVABLE, SETTLE_MS, TAKES, branchNeeds, maxDirect, pendingAt, sharerFanOut,
	subtree,
} from './direct.js';
// seats.js and this module meet in an import cycle through direct.js, so what it exports is only
// ever read inside a function here.
import {LATE_MS, seatsOf} from './seats.js';

// A rescue, each TREE_MS on the sharer's page once no overload move is due: a viewer whose
// source is weak (the stream reaches that source late, or in fits and starts: direct.js's
// WEAK, or the sharer's own word on a direct viewer) moves, with its own viewers, to a source
// that is not weak and watches through none that is. The weak viewer keeps watching where it
// is, with nobody behind it. The viewer moved is one whose report sets MOVABLE, reported for
// SETTLE_MS and not moved lately, and its place a forwarder with room whose bucket holds what
// it would then send, or a free direct slot below SHARER_FAN_OUT, wherever the sharer's
// upload holds what the move adds to it and the tree stays within MAX_DEPTH. Of several, the
// one bringing the most viewers along goes first; ties go to the fewest levels, the
// shallowest place, the least loaded, then round-robin. A place `veto` refuses (cover.js: it
// would leave a viewer without a codec it takes) is used only where there is no other, and, while
// the share is sending its strong codec (`sent`), only for a viewer whose source has been weak
// for LATE_MS without a break (seats.js's `lateSince`): a short stumble costs nobody a codec,
// which would turn the whole room to H.264. A room already in H.264 has no codec to lose.
// A viewer that has the stream from a converter (cover.js's `share`: it does not take the codec
// and is covered) may also take any seat of the sharer's up to MAX_DIRECT that the sharer's
// upload holds one more world layer on, taken when it asks (`invite`): there it waits on the
// world layer for another converter (cover.js's SPARE_MS). Of the vetoed places the sharer's
// own seat comes first: there the viewer has a picture, where under another viewer it would
// have none it can play.
export const rescueMove = ({link, nodes, bits, sharer, seen, moved, now, parents, veto, sent,
	share, waiting}) => {
	const rank = (one, other) => other.size - one.size || one.levels - other.levels
		|| one.level - other.level || one.load - other.load || one.order - other.order;
	// Of the vetoed places, those with a picture first: the sharer's own seat, then under a viewer
	// that waits there for a converter too, and so gets the world layer.
	const seat = (place) => (!place.target ? 0
		: waiting && waiting.has(place.target.branch.peer.id) ? 1 : 2);
	const rankLast = (one, other) => seat(one) - seat(other) || rank(one, other);
	let best = null, last = null;
	for (const node of nodes.values()) {
		const source = node.parent ? nodes.get(node.parent) : null;
		if (!source || !source.weak || !(node.flags & MOVABLE) || moved.has(node.id)
			|| now - seen.get(node.id).since < SETTLE_MS) continue;
		const {inside, height, full, rest, size} = subtree(node, nodes), own = full ? 1 : 0;
		const since = seatsOf(link).lateSince.get(source.id);
		const long = !sent || (since !== undefined && now - since >= LATE_MS);
		const places = link.peers.size < sharerFanOut(link)
			&& holds(uploadFor(link), sharer + bits[own])
			? [{target: null, level: 0, load: 0, order: 0, levels: Math.max(rest, height)}] : [];
		if (!places.length && share && !(node.fit & share.codec) && !node.open
			&& link.peers.size < maxDirect(link) && holds(uploadFor(link), sharer + bits[0])) {
			places.push({target: null, invite: true, level: 0, load: 0, order: 0,
				levels: Math.max(rest, height)});
		}
		for (const target of nodes.values()) {
			const load = target.children + pendingAt(link, target.id, now, parents);
			const needs = branchNeeds(target.branch), carries = needs || full ? 1 : 0;
			const levels = Math.max(rest, target.level + height);
			if (inside.has(target.id) || target.shaky || !(target.flags & TAKES) || load >= FAN_OUT
				|| levels > MAX_DEPTH || !holds(target.upload, (load + 1) * bits[carries])
				|| (carries > needs && !holds(uploadFor(link), sharer + bits[1] - bits[0]))) continue;
			const named = link.named.get(target.id);
			places.push({target, level: target.level, load, order: named ? named.order : 0, levels});
		}
		for (const place of places) {
			Object.assign(place, {node, size});
			// A place that keeps everyone in the codec they take first (cover.js's `veto`);
			// any other only when there is none and the source has stayed weak (or the room
			// is in H.264 as it is): being live comes before the codec.
			if (veto && veto(node, place.target)) {
				if (long && (!last || rankLast(place, last) < 0)) last = place;
			} else if (!best || rank(place, best) < 0) best = place;
		}
	}
	return best || last;
};
