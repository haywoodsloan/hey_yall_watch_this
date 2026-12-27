// What a share's full layer is given past the bits it is planned at (ladder.js): up to MOST times
// as many, wherever everyone's uploads carry them and only there.
//
// The rungs' own bits are what a room is planned by: who is put under whom, what an upload is
// taken to hold, which rung a slow one drops to. They are also low for a fast game (1080p60 in
// H.264 at 6 Mbit/s is the least YouTube asks of a live stream, and AV1's 3 is under it). Planning
// everything by more would put viewers further down the tree, and send a sharer with a small
// upload to a lower rung, for bits most uploads have to spare. So the plan stays at the rung's
// bits, and the encoder is given more on top of it, a step at a time, as WebRTC raises what it
// sends: STEP times as much every STEP_MS while nobody's picture says otherwise. The first sign
// of a queue takes all of it back within a second, before anything is lost and long before the
// upload is measured short (capacity.js) or the picture steps down (auto-quality.js), so a room
// that cannot carry more is where it was without this.
//
// The sharer's page decides it each TREE_MS, from what its own sending and the reports say:
//  - Nothing past the plan (`barred`) while the picture is stepped down, repeats the world layer, or
//    is watched by nobody; and while anyone gets the stream through the room's server, from its
//    relay or its TURN server: what crosses it is paid for by the byte and counted against that
//    viewer's allowance (limits.py), so there a stream keeps to what it always took.
//  - Back to the plan when anyone passes the full layer on to one viewer more than before
//    (`grown`), and already as that viewer asks (`unboost`): what they carried so far says nothing
//    of the copy more. The same when the share is planned in another codec or at another rung.
//  - Back to the plan on a sign of trouble (`troubled`): someone the full layer reaches late or in
//    fits and starts, or whose computer now asks for it in H.264 or with pictures it may skip, or
//    pictures the encoder had no room for. The step below the one that brought it is then the most
//    (`cap`) for `wait` ms, WAIT_MS at first and WAIT_TIMES as long each time after, up to
//    MOST_WAIT_MS; CLEAN_MS without trouble starts that over.
//  - Never more than fits in a measured upload, the sharer's or a forwarder's (`most`).
//  - Up a step once nothing of all that has happened for CALM_MS, and only while the encoder uses
//    what it has (USED): a still desktop takes next to nothing whatever it is given, and a quiet
//    picture proves nothing about what the uploads carry when it moves.
// The share's worker changes its encoder's bitrate in place, without a keyframe or a new
// configuration (encoder.worker.js's `reboost`), and by itself keeps to the plan while anyone
// watches through the relay.

import {FAN_OUT, QUEUED, SOUND_BITS, STEPPED, TURNED, branchNeeds, layerBits, queuedBelow, serving,
	weak} from './direct.js';
import {SAFE, page} from './capacity.js';
import {relayed} from './peers.js';
import {ASK_PLAIN, links} from './state.js';

export const MOST = 2, STEP = 1.15, STEP_MS = 3000, CALM_MS = 5000, USED = 0.7;
export const WAIT_MS = 20000, WAIT_TIMES = 4, MOST_WAIT_MS = 1280000, CLEAN_MS = 300000;
// What the encoder uses is read over so many seconds: a GPU's makes half as much in one second as in
// the next.
export const SECONDS = 3, MOVES = 10;
// Pictures lost in a second that say the encoder has no room: one or two are a hiccup.
export const LOST = 3;

// Who sends the full layer to how many, by id, the sharer 0: its direct viewers, those still
// connecting included, and each forwarder's by its report, conversions with the rest.
export const copiesOf = (link, nodes) => {
	const copies = new Map([[0, [...link.peers.values()].filter((peer) => peer.want).length]]);
	for (const node of nodes.values()) {
		if (node.children && branchNeeds(node.branch)) copies.set(node.id, node.children);
	}
	return copies;
};
const grown = (copies, before) => [...copies].some(([id, count]) => count > (before.get(id) || 0));
// Whether nothing past the plan is given now.
export const barred = (link, nodes) => {
	const {plan} = link, open = serving(link);
	return !plan || !!plan.alias || !(plan.bitrate > 0) || link.quality !== link.choice
		|| link.viewers > 0 || !open.some((peer) => peer.layer === 1)
		|| open.some((peer) => relayed(peer.id) === true)
		|| [...nodes.values()].some((node) => node.more & TURNED);
};
// How many viewers ask for the layer in H.264, or only with pictures they may skip.
const plainAsks = (link, nodes) => serving(link).filter((peer) => peer.want >= ASK_PLAIN).length
	+ [...nodes.values()].filter((node) => node.more & STEPPED).length;
// Whether the full layer reaches anyone late or in fits and starts now, by the sharer's own
// sending or by the reports.
export const troubled = (link, nodes, now) => serving(link).some((peer) => peer.layer === 1
		&& (peer.draining || weak(peer, now) || queuedBelow(link, peer, now)))
	|| [...nodes.values()].some((node) => branchNeeds(node.branch)
		&& (node.weak || node.more & QUEUED));
// The most the measured uploads carry of the layer for the viewers they have, as times its plan's
// bits: Infinity where none is measured. What the sharer's page sends besides (its small picture,
// its voice, streams it passes on) comes first, and a forwarder keeps room for one viewer more, up
// to FAN_OUT, or the next to come would be turned away for bits nobody needs.
export const most = (link, nodes, copies) => {
	const [world, full] = layerBits(link), bits = full - SOUND_BITS;
	const fits = (room, count) => (count ? (room / count - SOUND_BITS) / bits : Infinity);
	let least = Infinity;
	if (page.upload) {
		let others = 0;
		for (const other of links.values()) {
			if (other !== link && other.peers) others += other.outBits || 0;
		}
		for (const peer of link.peers.values()) if (!peer.want) others += world;
		least = fits(SAFE * page.upload - others, copies.get(0));
	}
	for (const [id, count] of copies) {
		const node = nodes.get(id);
		if (node && node.upload) {
			least = Math.min(least, fits(SAFE * node.upload, Math.min(FAN_OUT, count + 1)));
		}
	}
	return least;
};

// How much of its planned bits the encoder used from the first of the counts `seen` to the last, 1
// for all of them. An encoder deals its bits out by the picture, so a source that draws 40 a second
// at a 60 rung uses two thirds of the rate with every picture as short of bits as at 60: what is
// weighed is each picture's part. 0 for a picture that hardly moves (fewer than MOVES a second).
const usedOf = (seen, plan) => {
	const first = seen[0], last = seen[seen.length - 1], made = last.made - first.made;
	if (made < MOVES * (last.at - first.at) / 1000 || !made) return 0;
	return (last.bytes - first.bytes) * 8 / made / (plan.bitrate / plan.framerate);
};
const fresh = (now) => ({at: 1, since: now, calmAt: now, cap: MOST, capAt: -Infinity,
	wait: WAIT_MS, copies: new Map(), asks: 0, key: '', lost: 0, seen: []});
// How many times its planned bits a share's full layer is given now.
export const boostOf = (link) => (link.boost ? link.boost.at : 1);
// Back to the plan at once, ahead of a copy more: a viewer asks for the stream (direct.js's
// `asked`), is named a forwarder to go under (`claim`), or wants the full layer now (`fromViewer`).
// By the next look its copy is on its way beside the others, all of them at the bits only the
// others were known to fit at: every viewer's picture stood still for most of a second (Dec 27).
export const unboost = (link) => {
	const state = link.boost, now = performance.now();
	if (!state) return;
	state.calmAt = now;
	if (state.at <= 1) return;
	Object.assign(state, {at: 1, since: now});
	if (link.worker) link.worker.postMessage({type: 'boost', times: 1});
};
// Decides that for the next TREE_MS and tells the share's worker (`balance` calls it, with the
// reports as `survey` reads them).
export const boost = (link, nodes, now) => {
	const state = link.boost || (link.boost = fresh(now)), {plan} = link;
	const copies = copiesOf(link, nodes), asks = plainAsks(link, nodes);
	const key = plan ? `${plan.codec} ${plan.rung} ${plan.bitrate}` : '';
	const lost = (link.fullLost || 0) - state.lost;
	const seen = [...state.seen, {at: now, bytes: link.fullBytes || 0, made: link.fullFrames || 0}]
		.slice(-SECONDS - 1);
	const more = grown(copies, state.copies) || key !== state.key;
	const pained = troubled(link, nodes, now) || lost >= LOST || asks > state.asks;
	const was = state.at;
	Object.assign(state, {copies, asks, key, seen, lost: link.fullLost || 0});
	const settle = (at) => {
		if (at !== state.at) Object.assign(state, {at, since: now});
		if (at !== was && link.worker) link.worker.postMessage({type: 'boost', times: at});
	};
	if (barred(link, nodes)) {
		state.calmAt = now;
		return settle(1);
	}
	if (more) {
		state.calmAt = now;
		return settle(1);
	}
	if (pained) {
		if (was > 1) {
			const again = now - state.capAt < state.wait + CLEAN_MS;
			Object.assign(state, {cap: Math.max(1, was / STEP), capAt: now,
				wait: again ? Math.min(state.wait * WAIT_TIMES, MOST_WAIT_MS) : WAIT_MS});
		}
		state.calmAt = now;
		return settle(1);
	}
	const fits = Math.max(1, most(link, nodes, copies));
	if (was > fits) return settle(fits);
	if (state.cap < MOST && now - state.capAt >= state.wait) state.cap = MOST;
	const next = Math.min(was * STEP, MOST, state.cap, fits);
	if (next < was + 0.01 || now - state.calmAt < CALM_MS || now - state.since < STEP_MS
		|| usedOf(seen, plan) < USED * was) return;
	settle(next);
};
