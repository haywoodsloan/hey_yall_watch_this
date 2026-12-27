// Measured uploads, and the moves that keep each uplink within what it carries.
// Ported from Untitled Friends Game (scripts/media/web_media_capacity.gd).

import {
	DIRECT_MOVE, FAN_OUT, MAX_DEPTH, MOVABLE, MOVE_GAP_MS, SETTLE_MS, TAKES, TREE_MS, WORLD_BITS,
	branchNeeds, layerBits, letGo, pastPlan, pendingAt, queuedBelow, sendsAll, sendsEach, serving,
	sharerFanOut, subtree,
} from './direct.js';
import {wireRate} from './peers.js';
import {links} from './state.js';

// A measured upload (`meter`) carries at most SAFE of itself (`holds`); an unmeasured peer is
// weighed against NOMINAL bits a second. UPLOAD is the report's bucket shift (bits 3-5).
export const SAFE = 0.8, NOMINAL = 10000000, UPLOAD = 3;
// An upload as a rank or a weight sees it: a measure, but never more than NOMINAL, which is
// what an unmeasured one counts as: a measure is only ever made of a shortage or of an upload
// check that found less than plenty (upload-check.js), so one measured is never ranked above an
// uplink that has shown nothing less.
export const rated = (upload) => (upload ? Math.min(upload, NOMINAL) : NOMINAL);
// One uplink carries everything a page sends, its own shares and each stream it passes on, so
// its upload is measured once, for the page (the game measured each link by itself, having
// one stream): `upload` in bits a second, 0 until measured; `held`, the most the page was
// seen to send. A measure nothing has confirmed for `calm` ms lifts (`lift`); `failedAt`, when
// a limited window last came while it lifted (`shed`). `runAt` and `seenAt`: when the run of
// limited windows the page weighs began, and when the last came (`short`). `solidAt`: when the
// part of that run without a break began; `shortAt`, when the shortage began that a measure made
// early was taken from (`fresh`). `found`: what the last upload check found, in bits a second,
// until a shortage says otherwise; `told`, whether what the page takes its uplink for is a check's
// word; and `checks`, whether checks can be made, so that one looks again instead of a lift.
export const page = {upload: 0, held: 0, limitedAt: -Infinity, fadedAt: -Infinity, liftedAt: 0,
	lifting: false, calm: 0, shedAt: -Infinity, failedAt: -Infinity, runAt: -Infinity,
	seenAt: -Infinity, solidAt: -Infinity, shortAt: -Infinity, found: 0, told: false, checks: false};
// A limited window fades what was held before by FADE, so an uplink that got worse is believed
// within seconds. A link's need, as the page's other links see it, is its highest rate lately,
// without what it is given past its plan (`pastPlan`), fading OUT_FADE a window; a viewer let go
// takes its copy out of that at once (`eased`). A measure lifts LIFT a second once CALM_MS have
// gone by without a limited window, up to one copy more than the page was seen to send
// (`ceiling`) and never past TOP (the highest bucket), so an uplink that was weak only for a
// while gets its viewers back one at a time, each proving the next; one limited again after
// lifting waits CALM_TIMES as long the next time, up to MAX_CALM_MS: one that failed the first
// try is most likely that small for good, and each try is a viewer's picture (Dec 22: doubling
// tried a small uplink four times in ten minutes, this tries it twice).
export const FADE = 0.9, OUT_FADE = 0.9, LIFT = 0.03, TOP = 64000000;
export const CALM_MS = 30000, CALM_TIMES = 4, MAX_CALM_MS = 480000;
page.calm = CALM_MS;
// A limited window counts only once the shortage has lasted: limited windows that keep coming,
// none more than APART_MS after the last, for CONFIRM_MS since the first. One hiccup of the
// uplink (a few seconds when every viewer falls behind) is not its measure: what a page was
// seen to send is far less than its uplink carries when its screen is a still desktop, and such
// a measure moved one viewer under another for good (Dec 21). A measure that lifts is tried at
// once: a limited window then says the copy tried was one too many.
export const CONFIRM_MS = 10000, APART_MS = 15000;
// But one that begins within NEW_MS of a viewer the page took on, as at the start of a share, is
// that viewer's copy being too much (`fresh`): it counts after QUICK_MS of limited windows
// without a break (BREAK_MS), and what the page sends has been over since it began (`overFrom`).
// The page must still send at least STEADY of the most it was seen to: an uplink that is full
// keeps carrying what it can, and one that stalls carries next to nothing. The measure is then
// what the page sends now, not that most, which was the burst that filled the queue.
export const NEW_MS = 5000, QUICK_MS = 3000, BREAK_MS = 2500, STEADY = 0.25;
// Starts the page's measure over, as a new page would.
export const forget = () => Object.assign(page, {upload: 0, held: 0, limitedAt: -Infinity,
	fadedAt: -Infinity, liftedAt: 0, lifting: false, calm: CALM_MS, shedAt: -Infinity,
	failedAt: -Infinity, runAt: -Infinity, seenAt: -Infinity, solidAt: -Infinity,
	shortAt: -Infinity, found: 0, told: false, checks: false});
// Whether the measure has gone `calm` ms without a limited window by `now`: it may be too low.
export const calmed = (now) => !!page.upload && now - page.limitedAt >= page.calm;
// What an upload check found (upload-check.js): Infinity for an uplink quicker than anything here
// asks, its bits a second, or null where it could not say. The first is the page's measure from
// then on, before anyone's picture showed it, and what the page then sends past it has been too
// much since long enough to act on at once (`overFrom`). One that looks again at a measure
// (`calmed`) replaces it where it found AGAIN times as much, or as much less; else the next look
// waits CALM_TIMES as long, as after a lift that failed, and so does the one after a shortage
// that proved a figure wrong (`meter`). A shortage on an uplink called quick may be a busy
// computer's: the first look after it waits CALM_MS, and calls it quick again or not; the look
// after another such shortage waits CALM_TIMES as long. One made `beside` pictures the page was
// sending found less than the uplink carries, as they took their part, so it can raise a measure
// or call the uplink quick, and nothing else.
export const AGAIN = 1.15;
export const checked = (found, beside = false) => {
	const now = performance.now(), {upload, calm} = page;
	if (upload && !(found >= upload * AGAIN || (found && !beside && found <= upload / AGAIN))) {
		if (page.checks && calmed(now)) {
			Object.assign(page, {calm: Math.min(calm * CALM_TIMES, MAX_CALM_MS), limitedAt: now});
		}
		return;
	}
	if (!found || (beside && !upload && found < Infinity)) return;
	if (found < Infinity) {
		Object.assign(page, {upload: found, found, limitedAt: now, liftedAt: now, lifting: false,
			shortAt: now - OVER_MS});
	} else if (upload) {
		Object.assign(forget(), {calm: Math.min(calm * CALM_TIMES, MAX_CALM_MS)});
	}
	Object.assign(page, {told: true, checks: true});
};
// Whether the page sends anyone a picture.
export const carrying = () => [...links.values()].some((link) => link.peers && !link.voice
	&& serving(link).length > 0);
// When the page last took on a viewer of a picture, on any of its links.
const newest = () => {
	let at = -Infinity;
	for (const link of links.values()) {
		if (!link.peers || link.voice) continue;
		for (const peer of link.peers.values()) at = Math.max(at, peer.since);
	}
	return at;
};
// Whether the run of limited windows without a break up to `now`, with `total` sent lately, is a
// new viewer's copy being more than the uplink carries.
const fresh = (now, total) => now - page.solidAt >= QUICK_MS
	&& page.solidAt - newest() <= NEW_MS && total >= STEADY * page.held;
// Whether a limited window at `now`, which sent `total`, is one of a shortage that has lasted
// CONFIRM_MS, or is a new viewer's (`fresh`).
const short = (now, total) => {
	if (now - page.seenAt > APART_MS) page.runAt = now;
	if (now - page.seenAt > BREAK_MS) page.solidAt = now;
	page.seenAt = now;
	if (page.lifting || now - page.runAt >= CONFIRM_MS) return true;
	if (!fresh(now, total)) return false;
	if (!page.upload || page.told) Object.assign(page, {held: total, shortAt: page.solidAt});
	return true;
};
// Since when a link found over what the page's upload holds at `now` has been.
const overFrom = (now) => (now - page.shortAt < OVER_MS + QUICK_MS ? page.shortAt : now);
// What the page sent in the last window: what its connections put on the wire (peers.js's
// `wireRate`), or what its links' channels drained together where the browser does not say.
const sending = (now) => {
	const wired = wireRate(now);
	if (wired !== null) return wired;
	let sum = 0;
	for (const link of links.values()) if (link.peers) sum += link.outBits || 0;
	return sum;
};
// Whether the window since `since` was limited by this page's uplink: every viewer `link`
// serves fell behind in it, or says the stream reaches it later than usual (`queuedBelow`: a
// queue building on the way, which comes before any backlog here). One viewer alone says as
// much only where nobody else the page sends pictures to kept up: beside viewers who did, the
// trouble is that viewer's own.
const pressed = (link, peer, since, now) => peer.behindAt > since || queuedBelow(link, peer, now);
const limited = (link, open, since) => {
	const now = performance.now();
	if (!open.every((peer) => pressed(link, peer, since, now))) return false;
	if (open.length > 1) return true;
	for (const other of links.values()) {
		if (other === link || !other.peers || other.voice) continue;
		if (serving(other).some((peer) => !pressed(other, peer, since, now))) return false;
	}
	return true;
};
// The most a lifting measure reaches: what the page was seen to send (`held`) and one more copy
// of the largest any of its streams sends a viewer, as SAFE of it, so `holds` then passes one
// viewer more than the uplink has carried. Once that copy has gone out without a limited
// window, `held` rises, and the ceiling with it.
const ceiling = () => {
	let copy = WORLD_BITS;
	for (const link of links.values()) {
		if (!link.peers || link.voice) continue;
		copy = Math.max(copy, link.role === 'share' ? layerBits(link)[1] : sendsEach(link));
	}
	return (page.held + copy) / SAFE;
};
// A lift never lowers a measure that is already past its ceiling: a window drained that much.
// Where the page can check its uplink instead, it is never lifted (`checked`).
const lift = (now) => {
	if (page.checks || !calmed(now)) {
		page.liftedAt = now;
		return;
	}
	const seconds = (now - page.liftedAt) / 1000;
	if (seconds <= 0) return;
	page.liftedAt = now;
	page.lifting = true;
	page.upload = Math.max(page.upload,
		Math.min(ceiling(), TOP, page.upload * (1 + LIFT) ** seconds));
};
// `link` stops serving one of the `served` viewers it served: what the page's other links see
// it need (`out`) loses that viewer's copy at once, instead of fading over seconds while
// another stream's room is held for a copy nobody sends. The meter's window covering the drop
// still holds that viewer's bytes, so it leaves `out` as it is (`easedAt`).
export const eased = (link, served) => {
	if (!(served > 0) || !link.out) return;
	link.out *= (served - 1) / served;
	link.easedAt = performance.now();
};
// The balance spec's Capacity, each TREE_MS for a link serving viewers: the window's rate is
// what its channels drained (bytes handed to them, sound lanes too, less their backlogs'
// growth), and `inBits` what its own source sent it. In a `limited` window the page's upload
// becomes what all its links drained together, or what is still held of the most they ever did
// if that is more; a later window draining more raises it (not what a check found: what a page
// hands its connections in a burst still waits in the uplink's queue), and limited windows count
// only once they have lasted (`short`). Never limited, nor checked and found short, it stays 0
// (unmeasured), so only an uplink that could not keep up is ever weighed as weak. A window in
// which a viewer was let go (`eased`) leaves the link's `out` as it was: it still holds the bytes
// of the viewer gone. A
// limited window while the measure lifted, or past what a check found, is a tried copy that
// proved one too many (`failedAt`, which `shed` acts on at once).
export const meter = (link) => {
	if (!link.peers) return;
	const now = performance.now(), last = link.meter;
	if (last && now - last.at < TREE_MS) return;
	const open = serving(link), got = link.bytes || 0, backlogs = new Map();
	let grew = 0;
	for (const peer of link.peers.values()) {
		const backlog = (peer.dc ? peer.dc.bufferedAmount : 0)
			+ (peer.lane ? peer.lane.bufferedAmount : 0) + (peer.pics ? peer.pics.bufferedAmount : 0);
		backlogs.set(peer.id, backlog);
		if (last) grew += backlog - (last.backlogs.get(peer.id) || 0);
	}
	link.meter = {at: now, sent: link.directBytes, got, backlogs};
	if (!last) return;
	const seconds = (now - last.at) / 1000;
	const rate = Math.max(0, link.directBytes - last.sent - grew) * 8 / seconds;
	link.inBits = (got - last.got) * 8 / seconds;
	link.inPeak = Math.max(link.inBits, (link.inPeak || 0) * OUT_FADE);
	link.outBits = rate;
	if (!(link.easedAt > last.at)) {
		link.out = Math.max(rate / pastPlan(link), (link.out || 0) * OUT_FADE);
	}
	lift(now);
	if (!open.length) return;
	const total = sending(now);
	if (limited(link, open, last.at) && short(now, total)) {
		if (now - page.fadedAt >= TREE_MS) {
			page.held *= FADE;
			page.fadedAt = now;
		}
		page.held = Math.max(page.held, total);
		if (page.lifting || page.found) {
			page.calm = Math.min(page.calm * CALM_TIMES, MAX_CALM_MS);
			page.failedAt = now;
		}
		page.upload = page.held;
		Object.assign(page, {lifting: false, told: false, found: 0, limitedAt: now});
	} else {
		page.held = Math.max(page.held, total);
		if (page.upload && !page.told && total > page.upload) page.upload = total;
	}
};
// What `link` may send of the page's measured upload, in bits a second, as `holds` reads an
// upload: what is left once the page's other links' needs (`out`) are taken from it as SAFE of
// themselves, so `holds(uploadFor(link), bits)` is whether `bits` and those needs together fit
// within SAFE of the whole upload, and the spare stays a fifth of the uplink however many
// streams share it. The page's own shares come first: a share makes room only for the page's
// other shares, and a stream passed on for someone else fits in what is left. 0 while the page
// is unmeasured, and never 0 once it is, but for a voice: it is too small to be worth holding
// back, so it is never weighed (its bits still count against the rest).
export const uploadFor = (link) => {
	if (!page.upload || link.voice) return 0;
	let others = 0;
	for (const other of links.values()) {
		if (other === link || !other.peers || (link.role === 'share' && other.role !== 'share')) {
			continue;
		}
		others += other.out || 0;
	}
	return Math.max(1, page.upload - others / SAFE);
};
// `uploadFor` without what a lift has added to the measure past what the page was seen to send
// (`held`) or a check found: for a caller that must not act on a guess. 0 while unmeasured.
export const sureFor = (link) => {
	const up = uploadFor(link), sure = Math.max(page.held, page.found);
	return up ? Math.max(1, up - Math.max(0, page.upload - sure)) : 0;
};
// Whether a measured upload carries `bits` a second within SAFE; an unmeasured one (0) does.
export const holds = (upload, bits) => !upload || bits <= SAFE * upload;
// Whether `link` sends its viewers their copies on a guess, or would with one `more`: its uplink
// fell short, and only what a lift has added since holds that many.
export const guessing = (link, more = false) => !holds(sureFor(link),
	sendsAll(link) + (more ? sendsEach(link) : 0));
// The report's upload bucket: 0 unmeasured, else k (1 to 7) for 2^(k-1) Mbit/s, rounded down;
// `uploadOf` reads an entry's back in bits a second.
export const bucket = (upload) => (upload
	? Math.min(7, Math.max(1, Math.floor(Math.log2(upload / 1000000)) + 1)) : 0);
export const uploadOf = (flags) => {
	const k = (flags >> UPLOAD) & 7;
	return k ? 2 ** (k - 1) * 1000000 : 0;
};
// A wide report (direct.js's TREE_WIDE) says the same measure in a byte of its own, where a
// bucket rounds an 8 Mbit/s uplink down to 4: 0 unmeasured, else 1 to 255, twenty steps to
// each doubling from 100 kbit/s, rounded down. `fineOf` reads one back, and `entryUpload` a
// report entry's upload in bits a second: its fine byte where it has one, else its bucket.
export const fine = (upload) => (upload
	? Math.min(255, Math.max(1, Math.floor(20 * Math.log2(upload / 100000) + 1e-9) + 1)) : 0);
export const fineOf = (value) => (value ? 100000 * 2 ** ((value - 1) / 20) : 0);
export const entryUpload = (entry) => fineOf(entry[9] || 0) || uploadOf(entry[3]);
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
// A viewer a page took within TRIAL_MS before a limited window that came while its measure
// lifted is the copy that was being tried (`ceiling` lets `holds` pass one viewer more): `shed`
// lets it go at once.
export const TRIAL_MS = 15000;
// Each uploader's bits a second (`up`: the sharer, 0, counting its connecting viewers; a
// forwarder its viewers and those named to it lately), the room's `total`, and each one's
// `weight`, NOMINAL over its measure as `rated` (its report's, for a forwarder), so bits x weight
// is its share of its capacity in NOMINAL bits a second, and an unmeasured one's, or one measured
// past NOMINAL, is its bits. The sharer's
// is FAN_OUT / SHARER_FAN_OUT of that: with no stream in, its SHARER_FAN_OUT streams weigh as a
// forwarder's FAN_OUT.
export const loads = ({link, nodes, bits, sharer, now, parents}) => {
	const own = NOMINAL * FAN_OUT / (rated(uploadFor(link)) * sharerFanOut(link));
	const up = new Map([[0, sharer]]), weight = new Map([[0, own]]);
	let total = sharer;
	for (const node of nodes.values()) {
		const load = node.children + pendingAt(link, node.id, now, parents);
		up.set(node.id, load * bits[branchNeeds(node.branch)]);
		weight.set(node.id, NOMINAL / rated(node.upload));
		total += up.get(node.id);
	}
	return {up, weight, total};
};
// Whether the sharer's measured upload has carried what it sends (`sharer`) past SAFE for
// OVER_MS. A share short of upload steps its picture down within that time, fits again, and is as
// short once it climbs back (auto-quality.js leaves the number of viewers to the moves made here):
// so the time it was over before counts too (`overFor`), until it has been within SAFE for
// OVER_KEEP_MS, longer than a climb ever waits. Only while this is the one screen shared
// (`alone`): with several, the moves that made more of brought no one a better picture.
export const OVER_KEEP_MS = 180000;
export const overloaded = (link, sharer, now, alone = true) => {
	if (!alone) link.overFor = 0;
	if (holds(uploadFor(link), sharer)) {
		if (link.overSince) {
			const was = (link.overFor || 0) + now - link.overSince;
			Object.assign(link, {overFor: was < OVER_MS ? was : 0, overSince: 0, overAt: now});
		}
		return false;
	}
	if (!link.overSince) {
		link.overSince = overFrom(now);
		if (now - (link.overAt || 0) >= OVER_KEEP_MS) link.overFor = 0;
	}
	return now - link.overSince + (link.overFor || 0) >= OVER_MS;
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
export const overloadMove = (room, fit) => {
	const {link, nodes, bits, sharer, seen, moved, now, parents, veto} = room;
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
			const cap = target.upload, levels = Math.max(rest, target.level + height);
			const up = sharer - rate + bits[carries] - bits[needs];
			const misfit = bits[needs] === rate && bits[carries] === rate ? 0 : 1;
			if (inside.has(target.id) || target.shaky || !(target.flags & TAKES)
				|| (fit && misfit)
				|| load >= FAN_OUT || levels > MAX_DEPTH || up >= sharer
				|| !holds(cap, (load + 1) * bits[carries])
				|| (veto && veto(node, target))) continue;
			const named = link.named.get(target.id);
			const place = {node, target, levels, up, size, level: target.level,
				over: holds(uploadFor(link), up) ? 0 : 1, share: (load + 1) / rated(cap),
				misfit, order: named ? named.order : 0};
			if (!best || rank(place, best) < 0) best = place;
		}
	}
	return best;
};
// How many of the sharer's direct viewers are still on their way off (moved in the last
// MOVE_GAP_MS), or wait on the world layer for a converter (`waiting`, cover.js's SPARE_MS): no
// surplus either way, so neither the seat rules nor a surplus move takes a waiting viewer off.
export const leaving = ({link, moved, now, waiting}) => {
	let count = 0;
	for (const id of link.peers.keys()) {
		if ((moved.has(id) && now - moved.get(id) < MOVE_GAP_MS) || (waiting && waiting.has(id))) {
			count++;
		}
	}
	return count;
};
export const surplusMove = (room) => (room.link.peers.size - leaving(room)
	> sharerFanOut(room.link) ? overloadMove(room, true) : null);
// A lift, once no other move is due: while every viewer at the deepest level (the third or
// lower) is reported for SETTLE_MS, sets MOVABLE, has not moved lately, and all of them can be
// given places of their own at once (each a unit of room at least two levels up in a branch
// carrying its layer, whose bucket holds it, and which `veto` lets that viewer take: a place
// with room for two takes two), one of them moves to its place, where its new source's share
// stays within the room's peak, so the level an overload move added comes back off. A level
// that could not empty is never lifted from, since that move would be for nothing. The places
// are dealt (augmenting paths, the deepest viewers being few) best first: the new source's
// lowest share after it, the shallowest, the least loaded, then round-robin; the move is the
// first deepest viewer, in the reports' order, whose dealt place keeps within the peak.
export const liftMove = (given) => {
	const {link, nodes, deepest, bits, seen, moved, now, parents, up, weight, veto} = given;
	if (deepest < 3) return null;
	const peak = Math.max(...[...up].map(([id, value]) => value * weight.get(id)));
	const kind = (branch) => (bits[0] === bits[1] ? 0 : branchNeeds(branch));
	const places = [], deep = [];
	for (const node of nodes.values()) {
		if (node.level === deepest) {
			if (!(node.flags & MOVABLE) || moved.has(node.id)
				|| now - seen.get(node.id).since < SETTLE_MS) return null;
			deep.push(node);
		}
		const load = node.children + pendingAt(link, node.id, now, parents);
		const rate = bits[branchNeeds(node.branch)], cap = node.upload;
		if (node.level > deepest - 2 || node.shaky || !(node.flags & TAKES)) continue;
		let room = 0;
		while (load + room < FAN_OUT && holds(cap, (load + room + 1) * rate)) room++;
		const named = link.named.get(node.id);
		if (room) places.push({target: node, level: node.level, load, kind: kind(node.branch), room,
			to: (up.get(node.id) + rate) * weight.get(node.id), order: named ? named.order : 0});
	}
	places.sort((one, other) => one.to - other.to || one.level - other.level
		|| one.load - other.load || one.order - other.order);
	// Which places each deepest viewer may take, and who holds each place's room so far.
	const fits = new Map(deep.map((node) => [node, places.filter((entry) =>
		entry.kind === kind(node.branch) && !(veto && veto(node, entry.target)))]));
	const held = new Map(places.map((entry) => [entry, []])), dealt = new Map();
	const deal = (node, tried) => {
		for (const entry of fits.get(node)) {
			if (tried.has(entry)) continue;
			tried.add(entry);
			const holders = held.get(entry);
			const bumped = holders.length < entry.room ? null
				: holders.find((other) => deal(other, tried));
			if (holders.length >= entry.room && !bumped) continue;
			if (bumped) holders.splice(holders.indexOf(bumped), 1);
			holders.push(node);
			dealt.set(node, entry);
			return true;
		}
		return false;
	};
	for (const node of deep) if (!deal(node, new Set())) return null;
	for (const node of deep) {
		const place = dealt.get(node);
		if (place.to <= peak) return Object.assign({}, place, {node});
	}
	return null;
};
// A forwarder whose share of the page's measured upload (`uploadFor`) has carried its viewers
// past SAFE for OVER_MS lets one go, the one bringing the fewest viewers, then the newest, as
// when it leaves (LEAVE, then its channel closes): it re-attaches through the sharer, which
// places it by the objective, a level deeper only where the shallower places are past SAFE.
// Another may go OVER_MS later, from whichever of the page's links is then still over: one
// viewer at a time for the whole page, which then sees what that freed. Within OVER_MS of a
// limited window that came while the measure lifted (`failedAt`), a link over that serves a
// viewer it took within TRIAL_MS lets the newest such go without waiting: that is the copy
// the lift was trying, and every viewer of the page is late while it stays.
export const shed = (link) => {
	if (link.role !== 'watch') return;
	const open = serving(link), now = performance.now();
	if (!open.length || holds(uploadFor(link), sendsAll(link, open))) {
		link.shedSince = 0;
		return;
	}
	link.shedSince = link.shedSince || overFrom(now);
	if (now - page.shedAt < OVER_MS) return;
	const tried = now - page.failedAt < OVER_MS
		? open.filter((one) => now - one.since < TRIAL_MS) : [];
	if (!tried.length && now - link.shedSince < OVER_MS) return;
	const size = (peer) => (peer.tree ? peer.tree.length : 1);
	const peer = tried.length
		? tried.reduce((one, other) => (other.since > one.since ? other : one))
		: open.reduce((one, other) => (size(other) < size(one)
			|| (size(other) === size(one) && other.since > one.since) ? other : one));
	letGo(link, peer);
	link.shedSince = page.shedAt = now;
};
