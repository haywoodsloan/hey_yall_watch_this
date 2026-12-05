// Where a sharer sends a viewer that offers: itself, forwarders, a wait, or the relay.
// Ported from Untitled Friends Game (scripts/media/web_media_joins.gd).

import {NOMINAL, holds, sharerBits, uploadFor, uploadOf} from './capacity.js';
import {
	CONNECT_MS, FAN_OUT, MAX_DEPTH, MAX_VIA, OWN_FULL, REJOIN_MS, SIGNALS, SLOW_MS, STAY_MS, TAKES,
	WAIT_MS, WEAK, claim, layerBits, maxDirect, pendingAt, serving, sharerFanOut, weak,
} from './direct.js';

// The forwarders a sharer names for a viewer, from its direct viewers' reports, ranked as the
// balance spec ranks the tree each makes: the fewest levels (counting the subtree a
// re-attaching viewer brings), then a branch carrying the viewer's own layer (a forest per
// layer, so no branch carries a layer it does not need), then the shallowest down to
// MAX_DEPTH, the least loaded for its measured upload (its report's bucket, else NOMINAL;
// counting those named in the last PENDING_MS) and the longest since named, so later viewers go
// round-robin. A branch carries the layer its direct viewer gets; a viewer counts as in-world
// unless a report says it, or one it serves, watches full screen. A forwarder that is full, or
// not reported yet, is a last resort. A weak viewer's subtree is passed over (one the sharer's
// own channel to fell behind lately, or whose report sets WEAK), as is the asking viewer's
// own. Without reports (a room
// without `media_tree`) every direct viewer is a forwarder with none of its own.
// A strict call (with a slot to `spare`) names only reported forwarders with room down to
// MAX_DEPTH whose bucket holds the viewer too; `route` places the viewer elsewhere only when
// there are none.
export const forwarders = (link, from, spare) => {
	const now = performance.now();
	if (!link.named) {
		link.named = new Map();
		link.namings = 0;
	}
	const depth = new Map(), blocked = new Set(), mine = new Set(), found = [];
	const parents = new Map();
	for (const peer of serving(link)) {
		for (const [id, parent] of peer.tree || [[peer.id, 0]]) {
			if (!parents.has(id)) parents.set(id, parent);
		}
	}
	let deepest = 0, top = 0, carried = 1, layer = 0;
	for (const peer of serving(link)) {
		const branch = peer.want ? 1 : 0, told = !!peer.tree;
		for (const [id, parent, children, flags] of peer.tree || [[peer.id, 0, 0, TAKES]]) {
			if (depth.has(id) || (parent && !depth.has(parent))) continue;
			const level = parent ? depth.get(parent) + 1 : 1;
			depth.set(id, level);
			if (id === from || mine.has(parent)) {
				top = mine.size ? top : level;
				mine.add(id);
				carried = Math.max(carried, level - top + 1);
				if (flags & OWN_FULL) layer = 1;
				continue;
			}
			deepest = Math.max(deepest, level);
			if ((parent ? blocked.has(parent) : weak(peer, now)) || flags & WEAK) {
				blocked.add(id);
				continue;
			}
			if (level >= MAX_DEPTH || !(flags & TAKES)) continue;
			const named = link.named.get(id), load = children + pendingAt(link, id, now, parents);
			found.push({id, level, load, full: load >= FAN_OUT ? 1 : 0, told,
				order: named ? named.order : 0, branch, up: uploadOf(flags)});
		}
	}
	for (const id of [...link.named.keys()]) if (!depth.has(id)) link.named.delete(id);
	const bits = layerBits(link);
	for (const entry of found) {
		entry.levels = Math.max(deepest, entry.level + carried);
		entry.other = entry.branch === layer ? 0 : 1;
		entry.share = (entry.load + 1) / (entry.up || NOMINAL);
		entry.fits = holds(entry.up, (entry.load + 1) * bits[Math.max(entry.branch, layer)]);
	}
	const ranked = spare ? found.filter((entry) => entry.told && !entry.full && entry.fits
		&& entry.levels <= MAX_DEPTH) : found;
	ranked.sort((one, other) => one.full - other.full || one.levels - other.levels
		|| one.other - other.other || one.level - other.level || one.share - other.share
		|| one.order - other.order);
	const via = ranked.slice(0, MAX_VIA).map((entry) => entry.id);
	if (via.length) claim(link, via[0], from, now);
	return via;
};
// Whether a forwarder may soon take a viewer the sharer cannot place within SHARER_FAN_OUT: a
// direct viewer still connecting, or in a tree room open and not reported yet; a viewer named
// in the last PENDING_MS and not reported yet, on its way to a forwarder with a level to spare
// under MAX_DEPTH; or a reported forwarder with room whose report set TAKES within SLOW_MS and
// no longer does (briefly behind). `from`, its subtree and a slow branch never count.
export const soon = (link, from) => {
	const now = performance.now(), depth = new Map(), reported = new Set();
	for (const peer of link.peers.values()) {
		if (peer.id === from || peer.demoted || now - peer.since >= CONNECT_MS) continue;
		if (!peer.open || (link.tree && !peer.tree)) return true;
	}
	for (const peer of serving(link)) {
		for (const [id, parent, children, flags] of peer.tree || []) {
			reported.add(id);
			if (weak(peer, now) || flags & WEAK || id === from || depth.has(id)
				|| (parent && !depth.has(parent))) continue;
			const level = parent ? depth.get(parent) + 1 : 1, took = link.took && link.took.get(id);
			depth.set(id, level);
			if (!(flags & TAKES) && took && now - took < SLOW_MS && children < FAN_OUT
				&& level < MAX_DEPTH) return true;
		}
	}
	for (const [id, named] of link.named || []) {
		if (!depth.has(id) || depth.get(id) + 1 >= MAX_DEPTH) continue;
		for (const [viewer, until] of named.viewers) {
			if (viewer !== from && now < until && !reported.has(viewer)) return true;
		}
	}
	return false;
};
// Where the sharer sends an ask `waited` ms old: to a
// free direct slot below SHARER_FAN_OUT its measured upload holds (`holds`); else to forwarders
// (`forwarders`: with a slot to spare up to MAX_DIRECT, only reported ones with room); else,
// while one may soon take it (`soon`), nowhere yet, for up to WAIT_MS (REJOIN_MS for a viewer
// re-attaching); then, only as a last resort, to that spare slot, else to the relay. A viewer
// coming `back` from the relay (return.js) waits, unbounded and unanswered, for the slot below
// SHARER_FAN_OUT or a forwarder with room once the sharer serves no surplus: never the last
// resort. A `blind` viewer, one whose connection to the sharer cannot be made, goes to
// forwarders alone: any of them, or coming back only one with room, and it waits for that.
// Returns 'direct', the `via` list, 'wait' or 'relay'.
export const route = (link, from, waited, back, blind) => {
	const bits = layerBits(link), now = performance.now();
	const spare = link.peers.size < maxDirect(link)
		&& holds(uploadFor(link), sharerBits(link, bits) + bits[0]);
	const held = link.waiting ? link.waiting.size : 0;
	if (blind) {
		const named = forwarders(link, from, back);
		if (named.length) return named;
		return back && held < SIGNALS ? 'wait' : 'relay';
	}
	if (back && link.peers.size > sharerFanOut(link)) return held < SIGNALS ? 'wait' : 'relay';
	if (spare && link.peers.size < sharerFanOut(link)) return 'direct';
	const via = forwarders(link, from, spare || back);
	if (via.length) return via;
	if (back) return held < SIGNALS ? 'wait' : 'relay';
	const seen = link.known && link.known.get(from);
	const bound = seen && now - seen < STAY_MS ? REJOIN_MS : WAIT_MS;
	if (waited < bound && held < SIGNALS && soon(link, from)) {
		return 'wait';
	}
	return spare ? 'direct' : 'relay';
};
