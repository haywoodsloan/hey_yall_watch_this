// A sharer's page as its planner reads it for one tick, for the tests of single rules (all of
// the *-rules tests but ask-rules.test.mjs): the tree is written down as its viewers would report
// it, with everything a report can say of each, so a test can set up what a room played second by
// second hardly ever comes to: two places alike but for one thing, a viewer on its way to someone,
// an upload that just holds one copy more. Nothing here decides anything: `survey`, `layerBits`
// and `loads` are the planner's own, and what they give is put together as direct.js's `balance`
// puts it.

import {channel, direct, makeRoom, sim, simulated} from './room-sim.mjs';

const capacity = await import('../../../web/js/engine/capacity.js');
const {pack} = await import('../../../web/js/engine/gpu.js');
const {AV1, H264, HEVC} = await import('../../../web/js/engine/codecs.js');

const {
	BUSY, DIRECT_MOVE, FAN_OUT, MOVABLE, OWN_FULL, PENDING_MS, PLAIN_IN, SAID, SHRINKS, STEPPED,
	TAKES, WEAK,
} = direct;

export const MBIT = 1000000;
// Someone who has been in the room for longer than any rule looks back.
const LONG = 3600000;

// The room of `tree`: viewers by name, those the sharer serves first, each {under, ...} with the
// viewers it serves in `under`, in the order the reports list them, which also gives them their
// ids, 1 and up (or `id`). What else a viewer may say, each with what it is when left out:
// `full` (true), it watches full screen; `asks`, a direct viewer's request (2 for H.264; the full
// layer where someone in its branch watches full screen); `takes`, it offers to take a viewer
// (while it has room); `without`, flags its report does not set (MOVABLE, say, on an older page);
// `weak`; `slow`, the sharer's own channel to it fell behind; `upload`, what it measured, in bits
// a second (none); `more`, more bits of a wide report (GUESS, say); `plays`, the strong codecs its
// browser takes (both); `stick`, it plays nothing over 1080p; `gpu`, what its GPU converts, and
// `work`, what that does besides;
// `busy`, it converts now; `open` (true), a direct viewer's channel has opened; `reports` (true),
// one has reported; `named`, the names of viewers just sent to it, who are not there yet; `turn`,
// how long ago in the order of namings it was named (0, never); and, in ms ago, `since`, when it
// came into the reports, `chose`, when it last went full screen or back, `moved`, when a planned
// move took it, and `joined`, when the sharer took it.
// `options`: those of `makeRoom`, but for `strong`, which is off unless said; `upload`, what the
// sharer's page measured (none); and `barred`, the names of those `veto` lets nobody be put under
// ('sharer' among them). Gives the room as the moves take it, with `ids` by name, and `said`, who
// a move moves where, by name.
export const planned = (tree, {upload = 0, barred = [], strong = false, ...options} = {}) => {
	const {share: link} = makeRoom({strong, ...options}), now = sim.clock, ids = {}, specs = [];
	const number = (list) => {
		for (const [name, spec] of Object.entries(list)) {
			ids[name] = spec.id || specs.length + 1;
			specs.push([name, spec]);
			number(spec.under || {});
		}
	};
	number(tree);
	Object.assign(capacity.page, {upload, held: upload, limitedAt: now});
	Object.assign(link, {named: new Map(), namings: 100, plan: {...link.plan, ...options.plan}});
	const entries = ([name, spec], parent) => {
		const below = Object.entries(spec.under || {});
		const flags = (spec.takes ?? below.length < FAN_OUT ? TAKES : 0)
			| (spec.full === false ? 0 : OWN_FULL) | (spec.weak ? WEAK : 0) | MOVABLE | DIRECT_MOVE;
		const {plays = AV1 | HEVC, gpu = null} = spec, enc = gpu ? gpu.enc : {};
		return [[ids[name], parent, below.length, flags & ~(spec.without || 0),
			SAID | (spec.busy ? BUSY : 0) | (spec.stepped ? STEPPED : 0) | (spec.more || 0),
			plays | (gpu ? (gpu.dec & (AV1 | HEVC)) << 2 : 0) | pack(spec.work || 0) << 4,
			enc[H264] || 0, enc[HEVC] || 0, enc[AV1] || 0, capacity.fine(spec.upload || 0),
			gpu ? (gpu.shrinks ? SHRINKS : 0) | (gpu.dec & H264 ? PLAIN_IN : 0) : 0],
		...below.flatMap((entry) => entries(entry, ids[name]))];
	};
	for (const [name, spec] of Object.entries(tree)) {
		const reports = entries([name, spec], 0), some = reports.some((entry) => entry[3] & OWN_FULL);
		link.peers.set(ids[name], {id: ids[name], open: spec.open ?? true, dc: channel(), layer: 0,
			want: spec.asks ?? (some ? 1 : 0), burst: 0, slow: 0, skip: false, waitingKey: false,
			behindAt: spec.slow ? now : -Infinity, since: now - (spec.joined ?? LONG),
			tree: spec.reports ?? true ? reports : null, asked: 0, named: 0, takes: 0});
	}
	const seen = new Map(), moved = new Map();
	for (const [name, spec] of specs) {
		if (spec.stick) link.no1440.add(ids[name]);
		seen.set(ids[name], {own: spec.full === false ? 0 : 1, at: now - (spec.chose ?? LONG),
			since: now - (spec.since ?? LONG)});
		if (spec.moved !== undefined) moved.set(ids[name], now - spec.moved);
		if (spec.named || spec.turn) {
			link.named.set(ids[name], {order: spec.turn ? link.namings - spec.turn : 0,
				viewers: new Map((spec.named || []).map((other) =>
					[ids[other] || other, now + PENDING_MS]))});
		}
	}
	Object.assign(link, {layerSeen: seen, moved});
	const {nodes, branches, deepest} = direct.survey(link, now), bits = direct.layerBits(link);
	for (const [name, spec] of specs) {
		// Exactly what it measured, where a report's byte rounds it down.
		const node = nodes.get(ids[name]);
		if (node && spec.upload) node.upload = spec.upload;
	}
	const parents = new Map([...nodes.values()].map((node) => [node.id, node.parent]));
	const room = {link, nodes, branches, deepest, bits, sharer: capacity.sharerBits(link, bits), seen,
		moved, now, parents, ids};
	const names = new Map(Object.entries(ids).map(([name, id]) => [id, name]));
	const placed = (target) => (target ? names.get(target.id) : 'sharer');
	room.veto = barred.length ? (node, target) => barred.includes(placed(target)) : undefined;
	room.said = (move) => (move ? [names.get(move.node.id), placed(move.target)] : null);
	return Object.assign(room, capacity.loads(room));
};
// The same tree with the viewers of everyone listed the other way round: of two places alike, a
// rule that says which comes first says the same in both, where one that takes whichever it
// meets first (or last) does not.
export const mirrored = (tree) => Object.fromEntries(Object.entries(tree).reverse()
	.map(([name, spec]) => [name, spec.under ? {...spec, under: mirrored(spec.under)} : spec]));
// One tick of `balance` on `room`, `ms` later: what it tells whom, by name, as [viewer, 'relay'] or
// [viewer, the sources it is named].
export const tick = (room, ms = 0) => {
	const {link, ids} = room, names = new Map(Object.entries(ids).map(([name, id]) => [id, name]));
	sim.clock += ms;
	link.outbox.length = 0;
	simulated(() => direct.balance(link));
	return link.outbox.map(({to, signal, payload}) => [names.get(to), signal === 'forward'
		? payload.via.map((id) => names.get(id)) : signal]);
};
