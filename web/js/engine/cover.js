// Cover: how a sharer's page keeps its share in its strong codec (AV1 or HEVC) while some viewers
// cannot take the full layer so (a browser that cannot decode it, or a computer that cannot
// keep up with it).
//
// A viewer whose GPU can re-encode the stream says so in its report (convert.js's `offers`,
// direct.js's wide entries), and every viewer says which strong codecs it takes. A converter
// serves the viewers under it that do not take the stream as sent a stream of its own making,
// in the codec with the fewest bits that all of them take (codecs.js's `pickTarget`: the other
// strong codec, else H.264), and they pass that on to theirs: a sub-tree in another codec under
// one converter, the rest of the room as sent. The sharer's page, which places every viewer,
// puts those that need another codec where one covers them: under a converter, or under a
// viewer already getting a converted stream they take. `model` reads the room that way,
// `planCover` decides each second whether the room is covered and which viewer moves next,
// `coverJoin` places a joiner that needs covering, and `veto` keeps the other planned moves
// (direct.js's `balance`) from undoing it.
//
// The whole room in H.264 stays the fallback (Sloan, 2026-12-17): while the room is covered the
// share is not turned to H.264 by the requests that reach it (`link.absorb`, direct.js's
// `refresh`), but a viewer nothing can cover within COVER_MS, a request no report explains, or
// a room without a converter ends that at once, and the share goes out in H.264 for everyone
// exactly as before converters, until the room is covered again. A viewer that had a
// converter's stream and lost it ends it only SPARE_MS later, while a converter the room had in
// that time may still come back (below).
//
// A viewer that plays nothing over 1080p (a streaming stick: `link.no1440`) needs covering while
// the full layer is larger, whatever its codec (Sloan, 2027-01-01). So the model counts in forms, a
// codec and a size (codecs.js), and a share in H.264 is read this way too while it is that large
// and such a viewer is in the room. Nothing else changes for it: with no stick in the room, every
// choice is the one it was. Where the sticks are not covered, the whole room's picture goes down to
// 1080p instead (size.js).

import {holds, sureFor, uploadFor} from './capacity.js';
import {
	ANY_1080, ANY_FORM, AV1, H264, LARGE, STRONG_CODECS, codecBit, formFamily, formOf, formsOf,
	isLarge, largeRung, naturalRung, pickTarget, targetBits,
} from './codecs.js';
import {
	BUSY, DIRECT_MOVE, FAN_OUT, MAX_DEPTH, MOVABLE, OWN_FULL, SETTLE_MS, SOUND_BITS, TAKES,
	branchNeeds, maxDirect, pendingAt, sharerFanOut, subtree,
} from './direct.js';
import {relieves, rungWork} from './gpu.js';
import {crowding, mark, starting} from './screens.js';
import {ASK_PLAIN} from './state.js';

// A viewer left without a codec it takes has COVER_MS to be covered, by a move or a place being
// made for one, before the room falls back; its first GRACE_MS pass without judging, while
// reports that explain it may still be on their way, and a request for a plain codec that no
// report explains has as long. A viewer is sent to cover at most every COVER_RETRY_MS, and the
// room makes one such move every COVER_GAP_MS (the other planned moves wait MOVE_GAP_MS).
export const COVER_MS = 4000, COVER_RETRY_MS = 5000, COVER_GAP_MS = 1000, GRACE_MS = 1500;
// A share whose plan leaves its strong codec without any viewer asking it to (a computer that
// sends HEVC plans H.264 while its picture is text) is planned as still strong for KEEP_MS, so
// the room stays covered for when the codec comes back.
export const KEEP_MS = 60000;
// A viewer that had the stream from a converter and lost it (its converter went to the relay
// for a moment, or it did itself, or a rescue took it off a converter that stayed weak) is no
// reason for the whole room to turn to H.264 at once: most such gaps close by themselves. It
// waits on the world layer as the sharer's own direct viewer (direct.js's `refuses`), and the
// room stays as it is, for up to SPARE_MS after it last had the conversion, while a converter
// the room had in that time is still in the room (`link.here`) and its reports do not say it
// no longer converts (`lately`); then the fallback is what it always was. SPARE_MS is one visit
// to the relay and back: return.js's first wait (10 s), the probe, a second of reports, the
// cover move, and a conversion's start (2 s), with a few seconds to spare. It bounds a viewer's
// time at the small picture.
export const SPARE_MS = 20000;
// Whether viewer `id` had a converter's stream within SPARE_MS of `now`, as `planCover` last saw,
// while a converter the room had in that time is still in the room.
export const spares = (link, id, now) => !!link.coverSeen
	&& now - (link.coverSeen.get(id) ?? -Infinity) < SPARE_MS
	&& [...link.ableSeen].some(([seen, at]) => now - at < SPARE_MS
		&& (!link.here || link.here.has(seen)));

// Whether member `id` plays nothing over 1080p, as far as the room's list says.
export const isStick = (link, id) => !!link.no1440 && link.no1440.has(id);
// Whether member `id`'s browser may play `codec` (a family bit), as far as the room's list says. A
// stick converts nothing, whatever it plays.
const mayPlay = (link, id, codec) => !isStick(link, id)
	&& !(((link.cannot && link.cannot.get(id)) || 0) & codec);
// Whether one of the sharer's direct viewers may yet turn out to convert its `codec`: one that
// has not reported, as everyone has not in the first second or two of a share, and whose browser
// may play it.
export const unsaid = (link, codec) => [...link.peers.values()].some((peer) => !peer.demoted
	&& !peer.tree && mayPlay(link, peer.id, formFamily(codec)));
// Whether a viewer that does not take the codec does best to wait a moment for a place under a
// converter (joins.js's `route`): someone may yet turn out to be one, a direct viewer (`unsaid`) or,
// while none of those may play the codec, anyone else in the room (`link.here`), who may be about
// to ask. Placed at once, it would take a seat for a second or two, be moved under the converter,
// and leave the seat to be filled by moving someone else.
export const awaits = (link, codec, from) => !!link.tree && (unsaid(link, codec)
	|| (![...link.peers.keys()].some((id) => mayPlay(link, id, formFamily(codec)))
		&& [...(link.here || [])].some((id) => id !== from
			&& mayPlay(link, id, formFamily(codec)))));

// The strong codec a share's full layer is in (codecs.js's family bit), or would be but for a
// viewer asking for a plain codec (the plan's `instead`), or was within KEEP_MS (`strongWas`,
// which direct.js's `balance` notes each second); 0 for a share with none, the only time
// nothing needs covering.
export const strongOf = (link, now = performance.now()) => {
	const plan = link.plan;
	if (!plan || plan.alias) return 0;
	if (plan.strong) return codecBit(plan.codec) || AV1;
	if (plan.plain) return codecBit(plan.instead) || AV1;
	const was = link.strongWas;
	return was && now - was.at < KEEP_MS ? was.codec : 0;
};
// The rung a converter would re-encode this share's full layer from (codecs.js).
export const naturalOf = (link) =>
	naturalRung(link.plan.width, link.plan.height, link.plan.framerate);
// Whether a share's full layer is larger than a stick plays, with one in the room.
export const tooLarge = (link) => !!link.no1440 && link.no1440.size > 0 && !!link.plan
	&& !link.plan.alias && largeRung(naturalOf(link));
// Whether a share in H.264 by its own plan is one that converters make smaller for a stick.
const largePlain = (link, now) => !strongOf(link, now) && tooLarge(link)
	&& codecBit(link.plan.codec) === H264;
// Whether there is anyone a share's full layer may need converting for: it has a strong codec, or
// it is too large for a stick in the room.
export const needsCover = (link, now) => !!strongOf(link, now) || largePlain(link, now);
// Whether what the share sends now is what its converters convert: not while it goes out in H.264
// for a viewer that asked.
export const sentAs = (link, now) => !!(link.plan && link.plan.strong) || largePlain(link, now);
// What `model` needs to know of a share: the form it is sent in (its codec, at its size), the rung
// its pictures belong to, whether they are text, and whether a stick is in the room.
export const shareOf = (link, now) => {
	const natural = naturalOf(link);
	return {codec: formOf(strongOf(link, now) || H264, natural), natural,
		text: link.plan.hint === 'text', sticks: !!link.no1440 && link.no1440.size > 0};
};

// What a GPU with `caps` makes of a share for viewers that `accept` those forms, or null.
const convertedTo = (share, caps, accept) => {
	const to = pickTarget(caps, share.codec, share.natural, accept, share.text, false);
	return to && Object.assign(to, {form: formOf(to.codec, to.rung),
		bits: targetBits(to) + SOUND_BITS, accept});
};

// How a stream in form `got` spreads from `node` down: `visit(node, got, via, stuck, to)` for it and
// every viewer under it. `via` is the conversion it comes through ({conv, to}: the converter's
// node and what it makes, with its `form`, its `bits` a second and the forms its viewers
// `accept`), null for the stream as sent; `stuck`, it watches through a direct viewer the sharer
// turns away from the layer as sent (`root`: `node` is, or would be, a direct viewer), so no full
// layer reaches it; `to`, what it converts for its own viewers. A converter fed the stream as sent
// makes one stream (`pickTarget`) for all of its viewers whose requests say they, or those they
// pass it on to, do not take it (`own`), in a form everyone under them takes (`all`); where it
// can make none, they get it as sent.
const flow = (share, node, got, via, stuck, root, visit) => {
	const {codec} = share;
	let asking = [], to = null;
	if (got === codec && !via && node.able && !stuck) {
		asking = node.kids.filter((kid) => !(kid.own & codec));
		to = asking.length ? convertedTo(share, node.caps,
			asking.reduce((set, kid) => set & kid.all, ANY_FORM)) : null;
		if (!to) asking = [];
	}
	visit(node, got, via, stuck, to);
	const below = stuck || (root && !via && !(node.fit & codec));
	for (const kid of node.kids) {
		if (asking.includes(kid)) flow(share, kid, to.form, {conv: node, to}, false, false, visit);
		else flow(share, kid, got, via, below, false, visit);
	}
};
// Reads the room's nodes (direct.js's `survey`, parents first) for a share (`shareOf`). Each
// node gets:
// `fit`, the forms it takes (H.264 up to 1080p always); `shrinks`, its GPU would make a picture
// of this stream that a stick plays; `able`, it would make something of it; `all`, the forms it
// and everyone under it take; `own`, those its request to its source stands for (a converter
// answers for the viewers under it itself); `fed`, the form the full layer would reach it in; `by`,
// the converter it comes through, or null for the stream as sent, at `pbits` bits a second; `to`,
// what it converts for its own viewers ({codec, rung, form, bits, accept}), or null; `blocked`, it
// watches through a direct viewer the sharer turns away; and `open`, nothing gives it the layer in
// a form it takes.
export const model = (nodes, share) => {
	const list = [...nodes.values()], {codec, sticks} = share;
	for (const node of list) {
		node.fit = formsOf(node.takes, node.stick);
		node.shrinks = !!sticks && !!convertedTo(share, node.caps, ANY_1080);
		node.able = node.shrinks || !!convertedTo(share, node.caps, ANY_FORM);
	}
	for (let at = list.length - 1; at >= 0; at--) {
		const node = list[at];
		node.all = node.kids.reduce((set, kid) => set & kid.all, node.fit);
		// A converter from before sizes answers for no stick under it.
		const answers = node.able && (node.shrinks || !isLarge(codec) || !!(node.all & H264 << LARGE));
		node.own = answers ? node.fit : node.kids.reduce((set, kid) => set & kid.own, node.fit);
	}
	for (const top of list) {
		if (top.parent) continue;
		flow(share, top, codec, null, false, true, (node, got, via, stuck, to) => {
			Object.assign(node, {fed: got, by: via ? via.conv : null, pbits: via ? via.to.bits : 0,
				to, blocked: stuck, open: stuck || !(node.fit & got)});
		});
	}
	return list;
};
// A viewer that is not in the reports yet, as `model` would read it: it takes `takes`, and with
// `stick` nothing over 1080p.
const stranger = (id, takes, stick) => {
	const fit = formsOf(takes, stick);
	return {id, parent: -1, level: 0, kids: [], flags: 0, more: 0, takes, stick, caps: null, fit,
		all: fit, own: fit, shrinks: false, able: false, fed: 0, by: null, to: null, blocked: false,
		open: false};
};
const underOpen = (share, node) => node.blocked
	|| (node.level === 1 && !node.by && !(node.fit & share.codec));
// What `node` and those it brings would be fed under `target` (null: as the sharer's direct
// viewer): {got, via, stuck}, with `downs` where the conversion they would join has to change
// what it makes for them (its other viewers lose the codec they have), `fresh` where a
// converter with nothing to convert now would start. null where the conversion they would join
// could make nothing for them all, and would end for everyone in it.
const would = (share, node, target) => {
	const {codec} = share;
	if (!target) return {got: codec, via: null, stuck: false, downs: 0, fresh: false};
	const stuck = underOpen(share, target);
	const conv = target.by || (target.fed === codec && target.able && !stuck
		&& !(node.own & codec) ? target : null);
	if (!conv) return {got: target.fed, via: null, stuck, downs: 0, fresh: false};
	const has = conv.to, to = convertedTo(share, conv.caps, (has ? has.accept : ANY_FORM) & node.all);
	if (!to) return null;
	return {got: to.form, via: {conv, to}, stuck: false,
		downs: has && (has.codec !== to.codec || has.rung !== to.rung) ? 1 : 0,
		fresh: !has && !(conv.more & BUSY)};
};
// Whether a viewer that plays a larger picture than form `got` would get this share at 1080p, for a
// stick's sake or because that is all its converter makes.
const shrunk = (share, node, got) => !!share.sticks && isLarge(share.codec) && !isLarge(got)
	&& !!(node.fit & H264 << LARGE);
// What a feed leaves of `node` and its viewers: [how many get the layer in no form they take,
// how many of those get no picture at all (one the sharer turns away, or that watches through
// one it turns away, has the world layer), how many take the stream as sent and get a conversion].
const tally = (share, node, got, via, stuck, root) => {
	let open = 0, dark = 0, off = 0;
	flow(share, node, got, via, stuck, root, (seen, codec, through, held) => {
		if (held || !(seen.fit & codec)) {
			open++;
			if (!held && !(root && seen === node)) dark++;
		} else if (through && seen.fit & share.codec) off++;
	});
	return [open, dark, off];
};
// Whether moving `node` under `target` (null: to the sharer) leaves more viewers without a codec
// they take, or more of them without a picture they can play, or as many and more viewers in a
// conversion that could have had the stream as sent, or takes it from a strong codec to H.264, or
// from a larger picture to one made for a stick, or changes what a conversion makes for the viewers
// it has, or sets a converter to work that has nothing to convert now.
const worsens = (share) => (node, target) => {
	const [open, dark, off] = tally(share, node, node.fed, node.by ? {conv: node.by, to: node.by.to}
		: null, node.blocked, node.level === 1);
	const next = would(share, node, target);
	if (!next) return true;
	const [then, none, less] = tally(share, node, next.got, next.via, next.stuck, !target);
	// A direct viewer that waits on the world layer (SPARE_MS) waits for a converter alone.
	if (node.level === 1 && node.open && target && next.stuck) return true;
	return then > open || none > dark || (then === open && less > off) || next.downs > 0
		|| next.fresh || (!node.open && ((formFamily(next.got) === H264
			&& formFamily(node.fed) !== H264)
			|| (shrunk(share, node, next.got) && !shrunk(share, node, node.fed))));
};
// Whether `node` under `target` would be covered only through a viewer that takes the stream as
// sent and is fed a conversion, which it would then keep there: what `late` undoes, so a move
// that is not needed never makes it.
const pins = (share) => (node, target) => !!target && !(node.fit & share.codec) && !!target.by
	&& !!(target.fit & share.codec);
// What a viewer is sent a second: its branch's layer, at its conversion's bits where it gets one.
const linkBits = ({bits, sent}, node) => (!branchNeeds(node.branch) ? bits[0]
	: sent && node.by ? node.pbits : bits[1]);
// What `target` sends now, those named to it lately included.
const sends = (room, target) => {
	const {link, bits, now, parents} = room;
	const load = target.children + pendingAt(link, target.id, now, parents);
	return target.kids.reduce((sum, kid) => sum + linkBits(room, kid), 0)
		+ Math.max(0, load - target.kids.length) * bits[branchNeeds(target.branch)];
};
export const movable = (node) => !!(node.flags & (node.level < 2 ? DIRECT_MOVE : MOVABLE));
const orderOf = (link, id) => {
	const named = link.named && link.named.get(id);
	return named ? named.order : 0;
};
// Where a viewer that does not take the stream as sent is covered: under a viewer fed a
// conversion, or under a converter that gets the stream as sent, where what it would then be
// fed (`would`) is a codec it takes; with room, not weak, within MAX_DEPTH, whose upload holds
// what it would then send and, where its branch would start carrying the full layer for it, the
// sharer's too. `sub` is what the viewer brings (direct.js's `subtree`), and `count` how many
// such viewers the place must take (room and upload for each: the late move that takes a
// conversion off a busy GPU places all of its viewers, one a turn). Each place names the
// converter it comes through (`conv`) and what that one would make (`make`). The best first: one
// that keeps no viewer that takes the stream as sent in a conversion for it (`borrowed`), then
// one whose conversion need not change for it (`downs`), one that leaves it the larger picture it
// plays (`shrunk`: a stick's converter makes 1080p), one that brings it a strong codec where
// it takes one (`dull`: H.264 costs it and its source twice the bits), one it takes past no
// upload over all the screens shared (`busy`, screens.js's `crowding`), one that starts no new
// conversion (`fresh`), one that starts it on the GPU with the least to do besides, over every
// screen (`work`: one that shares no screen and converts none first, though a busy one that is
// the only one still converts), the fewest levels, the shallowest, the least loaded, then
// round-robin.
export const coverPlaces = (room, node, sub, count = 1) => {
	const {link, nodes, bits, sharer, now, parents, share} = room, found = [];
	for (const target of nodes.values()) {
		if (sub.inside.has(target.id) || target.shaky || target.blocked || target.open
			|| !(target.flags & TAKES)) continue;
		const next = would(share, node, target);
		if (!next || !next.via || !(node.fit & next.got)) continue;
		const load = target.children + pendingAt(link, target.id, now, parents);
		const levels = Math.max(sub.rest, target.level + sub.height);
		if (load + count > FAN_OUT || levels > MAX_DEPTH) continue;
		const needs = branchNeeds(target.branch), carries = needs || sub.full ? 1 : 0;
		const per = carries ? next.via.to.bits : bits[0];
		const total = sends(room, target) + count * per;
		if (!holds(target.upload, total)
			|| (carries > needs && !holds(uploadFor(link), sharer + bits[1] - bits[0]))) continue;
		found.push({target, got: next.got, conv: next.via.conv,
			borrowed: target.by && target.fit & share.codec ? 1 : 0, downs: next.downs,
			shrunk: shrunk(share, node, next.got) ? 1 : 0,
			dull: formFamily(next.got) === H264 && node.all & STRONG_CODECS ? 1 : 0,
			busy: crowding(link, target.id, total), fresh: next.fresh ? 1 : 0,
			work: next.fresh ? next.via.conv.work + starting(link, next.via.conv.id, now) : 0,
			make: next.via.to, levels, level: target.level, load, order: orderOf(link, target.id)});
	}
	return found.sort((one, other) => one.borrowed - other.borrowed || one.downs - other.downs
		|| one.shrunk - other.shrunk || one.dull - other.dull || one.busy - other.busy
		|| one.fresh - other.fresh || one.work - other.work || one.levels - other.levels
		|| one.level - other.level || one.load - other.load || one.order - other.order);
};
// A viewer is sent to `place`: its converter counts as converting this screen from now on, here and
// on the other sharers' pages (screens.js), before any report can say so.
export const begins = ({link, now}, {target, conv, make}) => {
	mark(link, target.id, 0, make.bits, now);
	mark(link, conv.id, rungWork(make.rung), make.bits, now);
};
// Where a viewer that takes the stream as sent gets it so: under a viewer that does, not itself
// in need of covering, with room, not weak, within MAX_DEPTH, whose upload holds it; or,
// `direct`, a free slot of the sharer's below SHARER_FAN_OUT. One that is no converter first (a
// converter's places are kept for those that need them), then as `coverPlaces`.
const sentPlaces = (room, node, sub) => {
	const {link, nodes, bits, sharer, now, parents, share} = room, found = [];
	const own = sub.full ? 1 : 0;
	if (link.peers.size < sharerFanOut(link) && holds(uploadFor(link), sharer + bits[own])) {
		found.push({target: null, spare: 0, levels: Math.max(sub.rest, sub.height), level: 0,
			load: 0, order: 0});
	}
	for (const target of nodes.values()) {
		if (sub.inside.has(target.id) || target.id === node.parent || target.shaky
			|| target.blocked || target.open || target.by || !(target.flags & TAKES)) continue;
		const load = target.children + pendingAt(link, target.id, now, parents);
		const levels = Math.max(sub.rest, target.level + sub.height);
		const needs = branchNeeds(target.branch), carries = needs || sub.full ? 1 : 0;
		if (load >= FAN_OUT || levels > MAX_DEPTH
			|| !holds(target.upload, sends(room, target) + bits[carries])
			|| (carries > needs && !holds(uploadFor(link), sharer + bits[1] - bits[0]))) continue;
		found.push({target, spare: target.able ? 1 : 0, levels, level: target.level, load,
			order: orderOf(link, target.id)});
	}
	const veto = worsens(share);
	return found.filter((place) => !veto(node, place.target))
		.sort((one, other) => one.spare - other.spare || one.levels - other.levels
			|| one.level - other.level || one.load - other.load || one.order - other.order);
};
// A converter that could cover a stuck viewer from another place in the tree, and cannot from its
// own: it watches through that viewer, or sits so deep that nothing fits under it. It moves, with
// its viewers, to where the stream comes as sent and the viewer then fits under it, or under one
// it converts for, within MAX_DEPTH: a place of `sentPlaces`, else a slot of the sharer's own up
// to MAX_DIRECT (`invite`).
const raiseMove = (room, stuck, tried) => {
	const {link, nodes, bits, sharer, share} = room;
	for (const [need, sub] of stuck) {
		for (const node of nodes.values()) {
			if (!node.able || node.level < 2 || node.shaky || !(node.flags & MOVABLE)
				|| tried.has(node.id)) continue;
			const to = convertedTo(share, node.caps, (node.to ? node.to.accept : ANY_FORM) & need.all);
			if (!to || !(need.fit & to.form)) continue;
			const own = subtree(node, nodes), rate = to.bits;
			// How far under the converter the first room is, and how many levels the viewer brings.
			let under = Infinity, height = 1;
			for (const id of own.inside) {
				const at = nodes.get(id);
				if ((at === node || at.by === node) && at.flags & TAKES && at.children < FAN_OUT
					&& holds(at.upload, sends(room, at) + rate)) {
					under = Math.min(under, at.level - node.level + 1);
				}
			}
			for (const id of sub.inside) {
				if (!own.inside.has(id)) height = Math.max(height, nodes.get(id).level - need.level + 1);
			}
			const fits = (level) => level + under + height <= MAX_DEPTH;
			const place = sentPlaces(room, node, own).find(({target, level}) => fits(level)
				&& !(target && sub.inside.has(target.id)));
			if (place) return {node, target: place.target};
			if (fits(0) && link.peers.size < maxDirect(link)
				&& holds(sureFor(link), sharer + bits[1])) return {node, target: null, invite: true};
		}
	}
	return null;
};
// Where a viewer that wants only the world layer, brings nobody who wants more, and does not take
// the stream as sent has it without anyone's codec changing, for when its branch carries the full
// layer for others: a direct slot of its own (up to MAX_DIRECT, with `invite`), or a forwarder
// in a branch that carries the world layer. Without it one small tile would turn a whole room to
// H.264. The forwarder first, the shallowest, the least loaded, then round-robin.
const restPlace = (room, node, sub) => {
	const {link, nodes, bits, sharer, now, parents} = room;
	if (sub.full) return null;
	const rank = (one, other) => one.level - other.level || one.load - other.load
		|| one.order - other.order;
	let best = null;
	for (const target of nodes.values()) {
		const load = target.children + pendingAt(link, target.id, now, parents);
		if (sub.inside.has(target.id) || target.shaky || !(target.flags & TAKES)
			|| branchNeeds(target.branch) || load >= FAN_OUT || target.level + sub.height > MAX_DEPTH
			|| !holds(target.upload, (load + 1) * bits[0])) continue;
		const place = {target, level: target.level, load, order: orderOf(link, target.id)};
		if (!best || rank(place, best) < 0) best = place;
	}
	if (best) return {node, target: best.target};
	return node.level > 1 && link.peers.size < maxDirect(link)
		&& holds(sureFor(link), sharer + bits[0]) ? {node, target: null, invite: true} : null;
};
// A move that makes a place for a viewer that has none (`stuck`, with what each brings): with
// `promote` (a viewer is left without a codec it takes), a converter kept from the stream as
// sent by the direct viewer it watches through goes to the sharer itself, to any slot up to
// MAX_DIRECT the sharer's upload holds (`invite`: the sharer takes it when it asks); else a
// converter with no room that could cover a stuck viewer lets one viewer that takes the stream
// as sent go to another place for it (`sentPlaces`); else, with `promote`, a converter that could
// cover one from elsewhere in the tree goes there (`raiseMove`).
export const roomMove = (room, stuck, tried, promote) => {
	const {link, nodes, bits, sharer, share} = room, {codec} = share;
	for (const node of promote ? nodes.values() : []) {
		if (!node.able || !node.blocked || node.weak || !(node.flags & MOVABLE)
			|| tried.has(node.id)) continue;
		if (link.peers.size < maxDirect(link) && holds(uploadFor(link), sharer + bits[1])) {
			return {node, target: null, invite: true};
		}
	}
	for (const [need, sub] of stuck) {
		for (const target of nodes.values()) {
			if (!target.able || target.shaky || target.blocked || target.open || target.by
				|| target.children < FAN_OUT || sub.inside.has(target.id)
				|| Math.max(sub.rest, target.level + sub.height) > MAX_DEPTH) continue;
			const to = convertedTo(share, target.caps, (target.to ? target.to.accept : ANY_FORM) & need.all);
			if (!to || !(need.fit & to.form)) continue;
			for (const kid of target.kids) {
				if (kid.by || !(kid.fit & codec) || !(kid.flags & MOVABLE) || tried.has(kid.id)
					|| kid.id === need.id) continue;
				const [place] = sentPlaces(room, kid, subtree(kid, nodes));
				if (place) return {node: kid, target: place.target};
			}
		}
	}
	return promote ? raiseMove(room, stuck, tried) : null;
};
// A viewer that takes the stream as sent and gets a conversion (it watches through one that is
// fed one), or no full layer at all (it watches through a direct viewer the sharer turns away),
// moves, with its own viewers, to where the stream comes as sent (`sentPlaces`), once reported
// for SETTLE_MS and not moved lately, while the layer is wanted in its branch or among those it
// brings. Where there is no such place, one that passes the stream on, or offers to, takes the
// sharer's last slot (up to MAX_DIRECT, `invite`): from there others have the stream as sent too,
// a seat-holder with nobody under it among them (seats.js's `seatSurplus`).
const fitMove = (room, tried) => {
	const {link, nodes, bits, sharer, seen, moved, now, share} = room, veto = worsens(share);
	let last = null;
	for (const node of nodes.values()) {
		if (!(node.fit & share.codec) || !(node.by || node.blocked) || !movable(node)
			|| node.level < 2 || moved.has(node.id) || tried.has(node.id)
			|| now - seen.get(node.id).since < SETTLE_MS) continue;
		const sub = subtree(node, nodes);
		if (!sub.full && !branchNeeds(node.branch)) continue;
		const [place] = sentPlaces(room, node, sub);
		if (place) return {node, target: place.target};
		if (!last && (node.kids.length || node.flags & TAKES) && !node.shaky
			&& link.peers.size < maxDirect(link) && holds(sureFor(link), sharer + bits[1])
			&& !veto(node, null)) last = {node, target: null, invite: true};
	}
	return last;
};
// Each TREE_MS on the sharer's page, with the room as `balance` read it. Returns `absorb`
// (whether requests for a plain codec leave the share as it is), `move` (a viewer to move now:
// {node, target, invite}), `veto` for the other planned moves, `late` (a move for when no other
// is due: a viewer that would be left without a codec it takes if its branch took the full
// layer; one that keeps a viewer that takes the stream as sent in a conversion, to a place out
// from under that viewer, or a place made for it; one that gets a picture made smaller for a
// stick, to where it gets a larger one; one in H.264 that a place would bring a strong codec; one
// converted for by a GPU with other work, to one with less, unless `bars` has something against
// that place; then `fitMove`), `pins` (whether a viewer under a place would keep that place's
// viewer in a conversion, for the calm moves), `covered` (the ids of those that do not take the
// stream as sent and have it from a converter), `waiting` (the ids of the sharer's direct viewers
// that wait on the world layer for a converter: SPARE_MS), and `fits` (whether a picture too large
// for the room's sticks may stay so: size.js), with `shrinks`, whether anyone makes it smaller now.
// A share with no strong codec has nothing to cover, but for a stick while it is too large for
// one (`needsCover`), and nothing of it is absorbed.
export const planCover = (room) => {
	const {link, nodes, branches, seen, moved, now} = room;
	room.sent = sentAs(link, now);
	if (!needsCover(link, now)) {
		link.needAt = null;
		link.looseAt = 0;
		link.coverSeen = link.ableSeen = null;
		// Until the worker has said what it makes, a share meant to be strong is taken to be.
		return {absorb: !link.plan && !!link.strong, move: null, veto: null, pins: null,
			late: () => null, covered: [], waiting: new Set(), fits: false, shrinks: false};
	}
	const share = room.share = shareOf(link, now), {codec} = share, family = strongOf(link, now);
	const list = model(nodes, share);
	const needAt = link.needAt || (link.needAt = new Map());
	// When each viewer that does not take the codec last had it from a converter (`coverSeen`),
	// and when each viewer last could convert (`ableSeen`), for SPARE_MS.
	const coverSeen = link.coverSeen || (link.coverSeen = new Map());
	const ableSeen = link.ableSeen || (link.ableSeen = new Map());
	for (const node of list) {
		if (!(node.fit & codec) && !node.open) coverSeen.set(node.id, now);
		if (node.able) ableSeen.set(node.id, now);
		if (node.to) mark(link, node.id, rungWork(node.to.rung), node.to.bits, now);
		else if (node.by) mark(link, node.id, 0, node.pbits, now);
	}
	for (const kept of [coverSeen, ableSeen]) {
		for (const [id, at] of [...kept]) if (now - at >= SPARE_MS) kept.delete(id);
	}
	// Whether a converter the room had within SPARE_MS may be back: it is in the room still
	// (`link.here`; while the page has not said, it may be), and the reports do not show it as one
	// that no longer converts (its bandwidth saver went on, or its GPU gave up). One the stream
	// only reaches late for now (weak) still counts; one that left, or gave up, is not waited for.
	// Nor does a report under SETTLE_MS old say so: a converter coming back from the relay is
	// first its return's probe (return.js), which takes no viewers and offers nothing until it
	// becomes the watch a moment later.
	const settling = (id) => !!seen && !!seen.get(id) && now - seen.get(id).since < SETTLE_MS;
	const lately = [...ableSeen.keys()].some((id) => (!link.here || link.here.has(id))
		&& (!nodes.has(id) || nodes.get(id).able || nodes.get(id).weak || settling(id)));
	// Whether a viewer left without a codec it takes waits on the world layer: the direct viewer
	// it is, or watches through, is one the sharer turns away from the layer as sent, and had a
	// converter's stream within SPARE_MS.
	const spared = (node) => {
		const top = nodes.get(node.branch.peer.id);
		return lately && !!top && top.open && coverSeen.has(top.id);
	};
	const tried = link.coverAt || (link.coverAt = new Map());
	for (const [id, at] of [...tried]) if (now - at >= COVER_RETRY_MS) tried.delete(id);
	const open = list.filter((node) => node.open);
	const urgent = open.filter((node) => branchNeeds(node.branch));
	for (const node of urgent) if (!needAt.has(node.id)) needAt.set(node.id, now);
	for (const id of [...needAt.keys()]) {
		if (!urgent.some((node) => node.id === id)) needAt.delete(id);
	}
	// A direct viewer asks for a plain codec and no report says who for. While the share's own
	// plan leaves its strong codec, converters make nothing and pass their viewers' requests on
	// (convert.js's `absorbs`), so then, and for GRACE_MS after, any viewer in the branch that
	// does not take the codec explains it.
	if (!room.sent && !link.plan.plain) link.passedAt = now;
	const passes = now - (link.passedAt ?? -Infinity) < GRACE_MS;
	const loose = !!family && branches.some((branch) => branch.peer.want >= ASK_PLAIN
		&& !list.some((node) => node.branch === branch
			&& (node.open || (passes && !(node.fit & codec)))));
	link.looseAt = loose ? link.looseAt || now : 0;
	const able = list.some((node) => node.able && !node.shaky && !node.blocked);
	// Whether everyone who does not take the codec wants only the world layer: a place that has
	// that layer is then all they need.
	const unfit = list.filter((node) => !(node.fit & codec));
	const small = unfit.length > 0 && unfit.every((node) => !(node.flags & OWN_FULL));
	const places = new Map(), subs = new Map();
	for (const node of open) {
		const sub = subtree(node, nodes);
		subs.set(node.id, sub);
		const [place] = movable(node) ? coverPlaces(room, node, sub) : [];
		const rest = !place && (able || lately || small) && movable(node)
			&& branchNeeds(node.branch) ? restPlace(room, node, sub) : null;
		if (place) places.set(node.id, {node, target: place.target, place});
		else if (rest) places.set(node.id, rest);
	}
	const stuck = urgent.filter((node) => !places.has(node.id))
		.map((node) => [node, subs.get(node.id)]);
	const makes = stuck.length ? roomMove(room, stuck, tried, true) : null;
	const making = now - (link.roomAt || -Infinity) < COVER_MS;
	// While a direct viewer that has just come may still say that it converts, a share that was
	// covered so far (as every share starts) stays so.
	const maybe = unsaid(link, family || H264);
	const way = (node) => {
		const age = now - needAt.get(node.id), last = tried.get(node.id);
		return age < GRACE_MS || spared(node) || (age < COVER_MS && (places.has(node.id)
			|| !!makes || making || maybe || (last !== undefined && now - last < COVER_MS)));
	};
	// A converter that may be back within SPARE_MS keeps the hope of cover too.
	const hope = able || lately || maybe || (small && urgent.every((node) => places.has(node.id)));
	const explained = !loose || now - link.looseAt < GRACE_MS;
	// What the share's codec costs somebody, and what its size costs a stick, are two questions: one
	// that goes out at 1080p for a stick nobody covers keeps its codec for everyone who takes it.
	const plain = urgent.filter((node) => node.blocked || !(node.fit & family));
	const absorb = !!family && hope && explained && (link.absorb ? plain.every(way) : !plain.length);
	const shrinks = list.some((node) => node.shrinks && !node.shaky && !node.blocked);
	// While the share goes out in H.264 for a viewer that asked, a stick's converter has to decode
	// that.
	const fits = (shrinks || lately || maybe) && urgent.every((node) => !node.stick || way(node))
		&& !(link.plan.plain && list.some(({stick, by}) => stick && by && !(by.caps.dec & H264)));
	let move = null;
	if (now - (link.coveredAt || -Infinity) >= COVER_GAP_MS) {
		const first = urgent.filter((node) => places.has(node.id) && !tried.has(node.id))
			.sort((one, other) => needAt.get(one.id) - needAt.get(other.id))[0];
		if (first) move = places.get(first.id);
		else if (makes && !making) {
			move = makes;
			link.roomAt = now;
		}
		if (move) {
			link.coveredAt = now;
			tried.set(move.node.id, now);
		}
	}
	const due = (node) => movable(node) && !tried.has(node.id) && !moved.has(node.id)
		&& now - seen.get(node.id).since >= SETTLE_MS;
	const send = (found) => {
		if (found) tried.set(found.node.id, now);
		return found;
	};
	const late = (bars) => {
		for (const node of open) {
			if (!branchNeeds(node.branch) && places.has(node.id) && due(node)) {
				return send(places.get(node.id));
			}
		}
		// A viewer covered only through one that takes the stream as sent, which gets the
		// conversion on its account, goes where it keeps nobody from the stream as sent, or a
		// place is made for it there. Never to a place still under that one (`up` and its
		// viewers): there it would keep `up` in the conversion all the same.
		const pinned = [];
		for (const node of list) {
			const up = node.parent ? nodes.get(node.parent) : null;
			if (node.fit & codec || node.open || !up || !(up.fit & codec) || !up.by
				|| !due(node)) continue;
			const sub = subtree(node, nodes), {inside} = subtree(up, nodes);
			const place = coverPlaces(room, node, sub).find((found) => !found.borrowed
				&& !found.downs && !inside.has(found.target.id));
			if (place) return send({node, target: place.target, place});
			pinned.push([node, sub]);
		}
		const made = pinned.length ? roomMove(room, pinned, tried, false) : null;
		if (made) return send(made);
		// A viewer whose picture is made smaller for a stick goes where it gets the larger one it
		// plays, and one in H.264 that takes a strong codec where a conversion brings it that,
		// without anyone else paying for it.
		for (const worse of [(node, got) => shrunk(share, node, got), (node, got) =>
			formFamily(got) === H264 && !!(node.all & STRONG_CODECS)]) {
			for (const node of list) {
				if (!node.by || node.open || !worse(node, node.fed) || !due(node)) continue;
				const place = coverPlaces(room, node, subtree(node, nodes))[0];
				if (place && !worse(node, place.got) && !place.borrowed && !place.downs) {
					return send({node, target: place.target, place});
				}
			}
		}
		// A converter whose GPU has other work too (its own screen share, or a conversion of
		// another screen) gives the viewers it converts for to one whose GPU has less, where that
		// is worth it (gpu.js's `relieves`), but only to a place with room and upload for all of
		// them (those still under it; one already sent from it is counted at its new place by
		// `pendingAt`), so its conversion really ends. Of a page's two conversions only one counts
		// the other, so only its tree ever moves for that.
		const leaving = (kid, by) => moved.has(kid.id) && !!link.cameFrom
			&& (link.cameFrom.get(kid.id) || {}).from === by.id;
		for (const node of list) {
			const by = node.by;
			if (!by || node.parent !== by.id || !(by.more & BUSY) || !by.work || !due(node)) continue;
			const count = by.kids.filter((kid) => kid.by === by
				&& (kid === node || !leaving(kid, by))).length;
			const place = coverPlaces(room, node, subtree(node, nodes), count).find((found) =>
				!found.borrowed && !found.downs && formFamily(found.got) === formFamily(node.fed)
				&& found.shrunk <= (shrunk(share, node, node.fed) ? 1 : 0) && found.conv !== by
				&& !found.busy && !bars(node, found.target)
				&& relieves(by.work, found.work, rungWork(by.to.rung), !found.fresh));
			if (place) return send({node, target: place.target, place});
		}
		return send(fitMove(room, tried));
	};
	// A room in H.264 for everyone with nobody in it who converts, or did lately, and someone who
	// wants the full layer and does not take the codec, has no codec to keep anyone in: its other
	// moves are planned as for a share without one.
	const mixed = room.sent || lately || small || list.some((node) => node.able);
	return {absorb, move, veto: mixed ? worsens(share) : null, pins: mixed ? pins(share) : null,
		late: mixed ? late : () => null,
		covered: list.filter((node) => !(node.fit & codec) && !node.open).map((node) => node.id),
		waiting: new Set(urgent.filter(spared).map((node) => node.branch.peer.id)), fits,
		shrinks};
};
// Where the sharer first sends a joiner (or a viewer re-attaching) that does not take the
// stream as sent, while the share has a strong codec: the id of the best place that covers it
// (`coverPlaces`), or 0 for none, when it is placed like anyone else and `planCover` takes it
// from there. `room` is the room as joins.js's `coverView` read it, and `takes` the strong
// codecs the viewer takes, for one the reports do not list yet. One they still list under a
// source has left that source to ask, or lost it (a converter whose bandwidth saver went on a
// moment ago still reads as one), and takes no place under it again for now (streams.js's
// `avoid`): that place is never the answer, or a viewer named it alone would go to the relay
// past a free slot of the sharer's.
export const coverJoin = (room, from, takes) => {
	const {nodes, deepest} = room, known = nodes.get(from);
	const node = known || stranger(from, takes, isStick(room.link, from));
	const sub = known ? subtree(known, nodes)
		: {inside: new Set([from]), height: 1, full: 0, rest: deepest, size: 1};
	const place = coverPlaces(room, node, sub).find((entry) => !known
		|| entry.target.id !== known.parent);
	if (place) begins(room, place);
	return place ? place.target.id : 0;
};
// Where a viewer that does not take the stream as sent, with no place that covers it, waits beside
// one that waits for a converter already (`spares`): under that direct viewer, which the sharer
// sends the world layer, or under one of its viewers, with room, so they all have the small
// picture through one of the sharer's seats, and the others stay free for the converter coming
// back. The shallowest such place, the least loaded, then round-robin: its id, or 0 for none.
export const waitJoin = (room, from) => {
	const {link, nodes, bits, now, parents} = room, known = nodes.get(from);
	const sub = known ? subtree(known, nodes) : {inside: new Set([from]), height: 1};
	const rank = (one, other) => one.level - other.level || one.load - other.load
		|| one.order - other.order;
	let best = null;
	for (const target of nodes.values()) {
		const top = nodes.get(target.branch.peer.id);
		if (!top || !top.open || !spares(link, top.id, now)) continue;
		const load = target.children + pendingAt(link, target.id, now, parents);
		if (sub.inside.has(target.id) || target.shaky || !(target.flags & TAKES)
			|| (known && target.id === known.parent) || load >= FAN_OUT
			|| target.level + sub.height > MAX_DEPTH
			|| !holds(target.upload, (load + 1) * bits[0])) continue;
		const place = {id: target.id, level: target.level, load, order: orderOf(link, target.id)};
		if (!best || rank(place, best) < 0) best = place;
	}
	return best ? best.id : 0;
};
