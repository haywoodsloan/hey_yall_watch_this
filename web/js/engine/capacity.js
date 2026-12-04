// Measured uploads, and the moves that keep each uplink within what it carries.
// Ported from Untitled Friends Game (scripts/media/web_media_capacity.gd).

import {
	DIRECT_MOVE, FAN_OUT, LEAVE, LEAVE_MS, MAX_DEPTH, MOVABLE, MOVE_GAP_MS, SETTLE_MS, TAKES,
	TREE_MS, branchNeeds, control, deliver, dropPeer, pendingAt, serving, sharerFanOut, subtree,
} from './direct.js';

// A measured upload (`meter`) carries at most SAFE of itself (`holds`); an unmeasured peer is
// weighed against NOMINAL bits a second. UPLOAD is the report's bucket shift (bits 3-5).
export const SAFE = 0.8, NOMINAL = 10000000, UPLOAD = 3;
// The balance spec's Capacity, each TREE_MS for a link serving viewers: the window's rate is
// what its channels drained (bytes handed to them less their backlogs' growth), and `inBits`
// what its own source sent it. A window in which every viewer it serves fell behind (`fanout`)
// is limited: `upload` becomes the larger of its rate and the most a window with nobody behind
// drained (`held`), and a later window draining more raises it. Never limited, it stays 0
// (unmeasured), so only an uplink that could not keep up is ever weighed as weak.
export const meter = (link) => {
	if (!link.peers) return;
	const now = performance.now(), last = link.meter;
	if (last && now - last.at < TREE_MS) return;
	const open = serving(link), got = link.bytes || 0, backlogs = new Map();
	let grew = 0;
	for (const peer of link.peers.values()) {
		const backlog = peer.dc ? peer.dc.bufferedAmount : 0;
		backlogs.set(peer.id, backlog);
		if (last) grew += backlog - (last.backlogs.get(peer.id) || 0);
	}
	link.meter = {at: now, sent: link.directBytes, got, backlogs};
	if (!last) return;
	const seconds = (now - last.at) / 1000;
	const rate = Math.max(0, link.directBytes - last.sent - grew) * 8 / seconds;
	link.inBits = (got - last.got) * 8 / seconds;
	if (!open.length) return;
	if (open.every((peer) => peer.behindAt > last.at)) {
		link.upload = Math.max(rate, link.held || 0);
	} else {
		link.held = Math.max(link.held || 0, rate);
		if (link.upload && rate > link.upload) link.upload = rate;
	}
};
// Whether a measured upload carries `bits` a second within SAFE; an unmeasured one (0) does.
export const holds = (upload, bits) => !upload || bits <= SAFE * upload;
// The report's upload bucket: 0 unmeasured, else k (1 to 7) for 2^(k-1) Mbit/s, rounded down;
// `uploadOf` reads an entry's back in bits a second.
export const bucket = (upload) => (upload
	? Math.min(7, Math.max(1, Math.floor(Math.log2(upload / 1000000)) + 1)) : 0);
export const uploadOf = (flags) => {
	const k = (flags >> UPLOAD) & 7;
	return k ? 2 ** (k - 1) * 1000000 : 0;
};
// What the sharer uploads to its direct viewers, those still connecting included.
export const sharerBits = (link, bits) => {
	let sum = 0;
	for (const peer of link.peers.values()) sum += bits[peer.want ? 1 : 0];
	return sum;
};
// The balance spec's When: a link past SAFE for OVER_MS sheds load, and a planned move must
// lower the room's total upload by TOTAL_STEP bits a second or TOTAL_SHARE of it, or its
// busiest uplink's share of its capacity by SHARE_STEP.
export const OVER_MS = 5000, TOTAL_STEP = 1000000, TOTAL_SHARE = 0.1, SHARE_STEP = 0.1;
// Each uploader's bits a second (`up`: the sharer, 0, counting its connecting viewers; a
// forwarder its viewers and those named to it lately), the room's `total`, and each one's
// `weight`, NOMINAL over its measure (its bucket for a forwarder), so bits x weight is its share
// of its capacity in NOMINAL bits a second, and an unmeasured one's is its bits. The sharer's
// is FAN_OUT / SHARER_FAN_OUT of that: with no stream in, its SHARER_FAN_OUT streams weigh as a
// forwarder's FAN_OUT.
export const loads = ({link, nodes, bits, sharer, now, parents}) => {
	const own = NOMINAL * FAN_OUT / ((link.upload || NOMINAL) * sharerFanOut(link));
	const up = new Map([[0, sharer]]), weight = new Map([[0, own]]);
	let total = sharer;
	for (const node of nodes.values()) {
		const load = node.children + pendingAt(link, node.id, now, parents);
		up.set(node.id, load * bits[branchNeeds(node.branch)]);
		weight.set(node.id, NOMINAL / (uploadOf(node.flags) || NOMINAL));
		total += up.get(node.id);
	}
	return {up, weight, total};
};
// Whether the sharer's measured upload has carried what it sends (`sharer`) past SAFE for
// OVER_MS.
export const overloaded = (link, sharer, now) => {
	if (holds(link.upload, sharer)) link.overSince = 0;
	else link.overSince = link.overSince || now;
	return !!link.overSince && now - link.overSince >= OVER_MS;
};
// An overload move, once the sharer is `overloaded`, even while a choice settles, or a surplus
// move (`surplusMove`, only into a branch already carrying the moved viewers' layer), as soon as
// a forwarder has room, while the sharer serves more than SHARER_FAN_OUT directly besides any
// already on their way off:
// one of its direct viewers reported for SETTLE_MS whose report sets DIRECT_MOVE goes, with its
// own viewers, under a forwarder with room in another branch whose bucket holds what it would
// then send, where the sharer uploads less; the moves that may add a level, down to MAX_DEPTH.
// Ties go to the sharer back within SAFE, the fewest levels, the sharer's lowest upload after
// it, a branch already carrying the moved viewers' layer, the fewest viewers moved, the
// shallowest, the least loaded for its upload, then round-robin.
export const overloadMove = ({link, nodes, bits, sharer, seen, moved, now, parents}, fit) => {
	const rank = (one, other) => one.over - other.over || one.levels - other.levels
		|| one.up - other.up || one.misfit - other.misfit || one.size - other.size
		|| one.level - other.level || one.share - other.share || one.order - other.order;
	let best = null;
	for (const node of nodes.values()) {
		if (node.level > 1 || !(node.flags & DIRECT_MOVE) || moved.has(node.id)
			|| now - seen.get(node.id).since < SETTLE_MS) continue;
		const {inside, height, full, rest, size} = subtree(node, nodes);
		const rate = bits[branchNeeds(node.branch)];
		for (const target of nodes.values()) {
			const load = target.children + pendingAt(link, target.id, now, parents);
			const needs = branchNeeds(target.branch), carries = needs || full ? 1 : 0;
			const cap = uploadOf(target.flags), levels = Math.max(rest, target.level + height);
			const up = sharer - rate + bits[carries] - bits[needs];
			const misfit = bits[needs] === rate && bits[carries] === rate ? 0 : 1;
			if (inside.has(target.id) || target.branch.slow || !(target.flags & TAKES)
				|| (fit && misfit)
				|| load >= FAN_OUT || levels > MAX_DEPTH || up >= sharer
				|| !holds(cap, (load + 1) * bits[carries])) continue;
			const named = link.named.get(target.id);
			const place = {node, target, levels, up, size, level: target.level,
				over: holds(link.upload, up) ? 0 : 1, share: (load + 1) / (cap || NOMINAL),
				misfit, order: named ? named.order : 0};
			if (!best || rank(place, best) < 0) best = place;
		}
	}
	return best;
};
export const surplusMove = (room) => {
	// A direct viewer moved in the last MOVE_GAP_MS is still on its way off.
	const {link, moved, now} = room;
	let leaving = 0;
	for (const id of link.peers.keys()) {
		if (moved.has(id) && now - moved.get(id) < MOVE_GAP_MS) leaving++;
	}
	return link.peers.size - leaving > sharerFanOut(link) ? overloadMove(room, true) : null;
};
// A lift, once no other move is due: while every viewer at the deepest level (the third or
// lower) is reported for SETTLE_MS, sets MOVABLE, has not moved lately and fits a place with
// room at least two levels up in a branch carrying its layer, whose bucket holds it, one of
// them moves there, where its new source's share stays within the room's peak, so the level an
// overload move added comes back off. Ties go to the new source's lowest share after it, the
// shallowest, the least loaded, then round-robin.
export const liftMove = ({link, nodes, deepest, bits, seen, moved, now, parents, up, weight}) => {
	if (deepest < 3) return null;
	const peak = Math.max(...[...up].map(([id, value]) => value * weight.get(id)));
	const kind = (branch) => (bits[0] === bits[1] ? 0 : branchNeeds(branch));
	const free = [0, 0], places = [], deep = [];
	for (const node of nodes.values()) {
		if (node.level === deepest) {
			if (!(node.flags & MOVABLE) || moved.has(node.id)
				|| now - seen.get(node.id).since < SETTLE_MS) return null;
			deep.push(node);
			free[kind(node.branch)]--;
		}
		const load = node.children + pendingAt(link, node.id, now, parents);
		const rate = bits[branchNeeds(node.branch)], cap = uploadOf(node.flags);
		if (node.level > deepest - 2 || node.branch.slow || !(node.flags & TAKES)) continue;
		let room = 0;
		while (load + room < FAN_OUT && holds(cap, (load + room + 1) * rate)) room++;
		free[kind(node.branch)] += room;
		const named = link.named.get(node.id);
		if (room) places.push({target: node, level: node.level, load, kind: kind(node.branch),
			to: (up.get(node.id) + rate) * weight.get(node.id), order: named ? named.order : 0});
	}
	if (free[0] < 0 || free[1] < 0) return null;
	places.sort((one, other) => one.to - other.to || one.level - other.level
		|| one.load - other.load || one.order - other.order);
	for (const node of deep) {
		const place = places.find((entry) => entry.kind === kind(node.branch) && entry.to <= peak);
		if (place) return Object.assign({}, place, {node});
	}
	return null;
};
// A forwarder whose measured upload has carried its viewers past SAFE for OVER_MS lets one go,
// the one bringing the fewest viewers, then the newest, as when it leaves (LEAVE, then its
// channel closes): it re-attaches through the sharer, which places it by the objective, a
// level deeper only where the shallower places are past SAFE. Another may go OVER_MS later.
export const shed = (link) => {
	if (link.role !== 'watch') return;
	const open = serving(link), now = performance.now();
	if (!open.length || holds(link.upload, open.length * (link.inBits || 0))) {
		link.shedSince = 0;
		return;
	}
	link.shedSince = link.shedSince || now;
	if (now - link.shedSince < OVER_MS) return;
	const size = (peer) => (peer.tree ? peer.tree.length : 1);
	const peer = open.reduce((one, other) => (size(other) < size(one)
		|| (size(other) === size(one) && other.since > one.since) ? other : one));
	deliver(link, peer, control(LEAVE, 0));
	dropPeer(link, peer.id, LEAVE_MS);
	link.shedSince = now;
};
