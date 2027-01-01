// Where a sharer sends a viewer that offers: itself, forwarders, a wait, or the relay.
// Ported from Untitled Friends Game (scripts/media/web_media_joins.gd).

import {entryUpload, holds, rated, sharerBits, uploadFor} from './capacity.js';
import {STRONG_CODECS, formsOf, largeRung} from './codecs.js';
import {
	awaits, coverJoin, isStick, model, needsCover, sentAs, shareOf, spares, waitJoin,
} from './cover.js';
import {
	CONNECT_MS, FAN_OUT, GUESS, MAX_DEPTH, MAX_VIA, OWN_FULL, REJOIN_MS, SIGNALS, SLOW_MS, STAY_MS,
	TAKES, WAIT_MS, WEAK, claim, layerBits, maxDirect, pendingAt, serving, sharerFanOut, survey, weak,
} from './direct.js';
import {crowding, uploadNow} from './screens.js';
import {swaps} from './seats.js';

// How long a viewer coming back from the relay leaves a forwarder's room to the sharer's surplus:
// time for two planned moves. A surplus that has not moved by then has nowhere to go (every place
// would cost someone their codec, say), and the viewer takes the room itself: waiting for the
// surplus to end had left it on the relay for good.
const SURPLUS_MS = 10000;

// The room as cover.js reads it (`model`), for placing a viewer while the share has a strong
// codec, or a picture too large for a stick in the room; null otherwise, when nobody needs covering.
export const coverView = (link, now) => {
	if (!needsCover(link, now)) return null;
	const view = survey(link, now), bits = layerBits(link), share = shareOf(link, now);
	model(view.nodes, share);
	const parents = new Map([...view.nodes.values()].map((node) => [node.id, node.parent]));
	return Object.assign(view, {link, bits, sharer: sharerBits(link, bits), now, parents, share,
		sent: sentAs(link, now)});
};
// The strong codecs the viewer `from` takes the full layer in, as far as the sharer knows: what
// its reports said within STAY_MS (direct.js's `balance`), else every one but those the room's
// list says its browser cannot decode.
export const joinTakes = (link, from) => {
	const last = link.tookSeen && link.tookSeen.get(from);
	return last ? last.takes : STRONG_CODECS & ~((link.cannot && link.cannot.get(from)) || 0);
};

// Whether the viewer `from`, which takes the strong codecs `takes`, cannot take the share as sent.
const needy = (link, view, from, takes) => !!view
	&& !(formsOf(takes, isStick(link, from)) & view.share.codec);

// The forwarders a sharer names for a viewer, from its direct viewers' reports, ranked as the
// balance spec ranks the tree each makes: the fewest levels (counting the subtree a
// re-attaching viewer brings), then a branch carrying the viewer's own layer (a forest per
// layer, so no branch carries a layer it does not need), then the shallowest down to
// MAX_DEPTH, the least loaded for its measured upload (its report's, as capacity.js's `rated`;
// counting those named in the last PENDING_MS) and the longest since named, so later viewers go
// round-robin. A branch carries the layer its direct viewer gets; a viewer counts as in-world
// unless a report says it, or one it serves, watches full screen. A forwarder that is full, or
// not reported yet, is a last resort, and one that takes a viewer on a guess (GUESS) comes
// after every one that knows it can. A weak viewer's subtree is passed over (one the sharer's
// own channel to fell behind lately, or whose report sets WEAK), as is the asking viewer's
// own. Without reports (a room without `media_tree`) every direct viewer is a forwarder with none
// of its own. While other screens are shared too, one whom this viewer would take past one upload
// over all of them comes after every one with room, before the levels (`busy`, screens.js's
// `crowding`), but not where that would take the tree to MAX_DEPTH (`bottom`); and what another
// sharer's page has just put on someone is off its upload already.
// A strict call (with a slot to `spare`) names only reported forwarders with room down to
// MAX_DEPTH whose bucket holds the viewer too; `route` places the viewer elsewhere only when
// there are none. Naming one claims a place in it (`claim`), so `route` calls this once an ask.
// Nobody that does not offer to take a viewer is named: a seat-holder idle that way is moved
// under a forwarder by seats.js instead.
// While the share has a strong codec, or a picture too large for a stick (cover.js), a viewer that
// does not take it as sent is named the place that covers it first (`coverJoin`), and for any
// other a forwarder where the stream comes as sent ranks before one where it does not (`away`: it
// is fed a conversion, or watches through a direct viewer the sharer turns away), and, after the
// layer, one that is no converter before one that is (`kept`), so a converter's places stay free
// for the viewers that need them.
// With `last`, the forwarders named are the costly ones instead (direct.js's `heard`: reached
// through the TURN server, kept without TAKES), with room: `route`'s last resort before the
// relay, ranked and claimed the same way, and never a place that covers by converting. With
// `last` GUESS, only those that would take the viewer on a guess.
export const forwarders = (link, from, spare, last = false) => {
	const now = performance.now();
	if (!link.named) {
		link.named = new Map();
		link.namings = 0;
	}
	const view = coverView(link, now), takes = joinTakes(link, from);
	const plain = needy(link, view, from, takes);
	const cover = plain && !last ? coverJoin(view, from, takes) || waitJoin(view, from) : 0;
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
		for (const entry of peer.tree || [[peer.id, 0, 0, TAKES]]) {
			const [id, parent, children, flags] = entry;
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
			const guess = (entry[4] || 0) & GUESS ? 1 : 0;
			const open = last === true ? !!peer.costly && peer.costly.has(id)
				: !!(flags & TAKES) && (!last || !!guess);
			if (level >= MAX_DEPTH || !open) continue;
			const named = link.named.get(id), load = children + pendingAt(link, id, now, parents);
			const seen = view && !plain ? view.nodes.get(id) : null;
			found.push({id, level, load, full: load >= FAN_OUT ? 1 : 0, told,
				order: named ? named.order : 0, branch,
				up: uploadNow(link, id, entryUpload(entry), now),
				guess, away: seen && (seen.by || seen.blocked || seen.open) ? 1 : 0,
				kept: seen && seen.able ? 1 : 0});
		}
	}
	for (const id of [...link.named.keys()]) if (!depth.has(id)) link.named.delete(id);
	const bits = layerBits(link);
	for (const entry of found) {
		entry.levels = Math.max(deepest, entry.level + carried);
		entry.other = entry.branch === layer ? 0 : 1;
		entry.share = (entry.load + 1) / rated(entry.up);
		entry.bottom = entry.levels >= MAX_DEPTH ? 1 : 0;
		entry.busy = crowding(link, entry.id,
			(entry.load + 1) * bits[Math.max(entry.branch, layer)]);
		entry.fits = holds(entry.up, (entry.load + 1) * bits[Math.max(entry.branch, layer)]);
	}
	const ranked = spare || last ? found.filter((entry) => !entry.full && (!spare
		|| (entry.told && entry.fits && entry.levels <= MAX_DEPTH))) : found;
	ranked.sort((one, other) => one.full - other.full || one.guess - other.guess
		|| one.away - other.away || one.bottom - other.bottom || one.busy - other.busy
		|| one.levels - other.levels || one.other - other.other || one.kept - other.kept
		|| one.level - other.level || one.share - other.share || one.order - other.order);
	const rest = ranked.map((entry) => entry.id).filter((id) => id !== cover);
	const via = (cover ? [cover, ...rest] : rest).slice(0, MAX_VIA);
	if (via.length) claim(link, via[0], from, now);
	return via;
};
// Whether a forwarder may soon take a viewer the sharer cannot place within SHARER_FAN_OUT: a
// direct viewer still connecting, or in a tree room open and not reported yet; a viewer named
// in the last PENDING_MS and not reported yet, on its way to a forwarder with a level to spare
// under MAX_DEPTH; or a reported forwarder with room whose report set TAKES within SLOW_MS and
// no longer does (briefly behind, where its upload as reported would hold the viewer: one that has
// just found it cannot is no wait worth having). `from`, its subtree and a slow branch never count.
export const soon = (link, from) => {
	const now = performance.now(), depth = new Map(), reported = new Set();
	const bits = layerBits(link);
	for (const peer of link.peers.values()) {
		if (peer.id === from || peer.demoted || now - peer.since >= CONNECT_MS) continue;
		if (!peer.open || (link.tree && !peer.tree)) return true;
	}
	for (const peer of serving(link)) {
		for (const entry of peer.tree || []) {
			const [id, parent, children, flags] = entry;
			reported.add(id);
			if (weak(peer, now) || flags & WEAK || id === from || depth.has(id)
				|| (parent && !depth.has(parent))) continue;
			const level = parent ? depth.get(parent) + 1 : 1, took = link.took && link.took.get(id);
			depth.set(id, level);
			if (!(flags & TAKES) && took && now - took < SLOW_MS && children < FAN_OUT
				&& level < MAX_DEPTH
				&& holds(entryUpload(entry), (children + 1) * bits[peer.want ? 1 : 0])) return true;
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
// Whether the sharer has just taken another viewer that waits for a converter (cover.js's
// `spares`), which has not reported yet: the next one can go under it once it has (`waitJoin`).
const pairing = (link, from, now) => [...link.peers.values()].some((peer) => peer.id !== from
	&& !peer.demoted && !peer.tree && now - peer.since < CONNECT_MS && spares(link, peer.id, now));
// What the sharer will send with one viewer more, in bits a second, once everyone has said which
// layer they want: a viewer asks for the small one as it connects, and for the large one moments
// later. One that comes or has just come is taken to want what most of the others do, or the large
// one while there is nobody to go by.
const soonSent = (link, bits, now) => {
	const said = serving(link).filter((peer) => peer.want || now - peer.since >= WAIT_MS);
	const wants = said.filter((peer) => peer.want).length;
	const each = bits[2 * wants >= said.length ? 1 : 0];
	return wants * bits[1] + (said.length - wants) * bits[0]
		+ (link.peers.size + 1 - said.length) * each;
};
// Where the sharer sends an ask `waited` ms old: to a free direct slot below SHARER_FAN_OUT its
// measured upload holds with what those it has will ask for (`soonSent`), unless the viewer
// does not take the share's strong codec and a place covers it (`forwarders`); else to
// forwarders (`forwarders`: with a slot to spare up to MAX_DIRECT, or while it may still wait,
// only reported ones with room); else, while one may soon take it (`soon`), nowhere yet, for up
// to WAIT_MS (REJOIN_MS for a viewer re-attaching); then, only as a last resort, to that spare
// slot, else to the relay. A free slot below SHARER_FAN_OUT comes before the relay even where
// the upload does not hold it, while nobody else is on the relay (`alike`): the relay's copy
// goes up the same uplink.
// A viewer coming `back` from the relay (return.js) waits, unbounded and unanswered, for the
// slot below SHARER_FAN_OUT or a forwarder with room once the sharer serves no surplus (or that
// surplus has had SURPLUS_MS to move), or a forwarder that takes it on a guess even then: never
// the last resort. Where either would wait or go to the relay for want of a seat while every
// seat is idle-held and nobody takes a viewer, it is taken as one more instead (seats.js's
// `swaps`: the swap seat, which the idle seat-holders then move under). A `blind` viewer, one
// whose connection to the sharer cannot be made, goes to forwarders alone: any of them, or
// coming back only one with room, and it waits for that; it is never given the swap seat.
// Before each answer of the relay, or of a wait for a viewer coming back, a costly forwarder
// with room is tried (`forwarders` with `last`): a stream through it crosses the server as the
// relay's would, but the viewer is in the tree. So the order is a forwarder that costs nothing,
// a wait for one, the sharer's own spare seat, the swap seat, a costly forwarder, the relay.
// A viewer that does not take the share's strong codec, had a converter's stream within
// SPARE_MS (cover.js's `spares`), and has no place that covers it now waits for one on the
// world layer: beside another that waits, under it (`waitJoin`), else as the sharer's own
// direct viewer, on any seat up to MAX_DIRECT the sharer's upload holds one more world layer
// on, else on the relay. Under any other forwarder it would be sent a stream it cannot play.
// One that never had a converter waits, like one that may soon have a forwarder, while somebody
// may yet turn out to be one (cover.js's `awaits`): a seat taken now is given up again a second
// later, and the whole room would be in H.264 meanwhile.
// Those that lose a converter together all ask within milliseconds: where the next one would take
// the seat past SHARER_FAN_OUT, or finds none, and the sharer has just taken one that has not
// reported yet (`pairing`), it waits for that, a moment later, to go under it. The last seat given
// away left none for the converter, which came back below them on the small picture and could
// convert nothing (Dec 24). A seat below SHARER_FAN_OUT it takes: it would be moved up to it anyway.
// Those that wait so (`link.sparing`, from direct.js's `balance`) are no surplus that keeps a
// viewer coming back waiting: that viewer may be the converter they wait for.
// Returns 'direct', the `via` list, 'wait' or 'relay'.
export const route = (link, from, waited, back, blind) => {
	const bits = layerBits(link), now = performance.now();
	// Its first viewer it always takes: the relay would carry the same copy over the same upload.
	const some = link.peers.size, up = uploadFor(link);
	const spare = some < maxDirect(link) && (!some || holds(up, sharerBits(link, bits) + bits[0]));
	const roomy = spare && (!some || holds(up, soonSent(link, bits, now)));
	const held = link.waiting ? link.waiting.size : 0;
	// Called only once the earlier answers failed: it claims a place, so at most once an ask.
	const costly = () => forwarders(link, from, true, true);
	if (blind) {
		const named = forwarders(link, from, back);
		if (named.length) return named;
		const last = costly();
		return last.length ? last : back && held < SIGNALS ? 'wait' : 'relay';
	}
	// Until its worker has said what it makes, a share cannot tell what a second copy costs
	// (`layerBits` gives the small picture's rate for both), so that viewer waits a moment.
	// Nor can it tell whether one whose browser lacks a strong codec, or that plays nothing over
	// 1080p, needs a converter.
	const lacks = (!!link.strong && !!link.cannot && link.cannot.has(from))
		|| (isStick(link, from) && largeRung(link.wish ?? -1));
	if (((some && up) || lacks) && !link.plan && waited < WAIT_MS && held < SIGNALS) return 'wait';
	// The swap seat (seats.js's `swaps`) is taken wherever the viewer would otherwise wait or go
	// to the relay for want of a seat.
	const swap = () => swaps(link, from, now);
	let sparing = 0;
	for (const id of link.sparing || []) if (link.peers.has(id)) sparing++;
	const seated = some - sparing < sharerFanOut(link);
	// The relay takes a copy over the same upload, for one viewer as for ten: while it would be for
	// this one alone, a free seat costs no more, and others can go under a viewer in a seat.
	const alike = (there) => seated && (link.viewers || 0) <= there;
	if (back && waited < SURPLUS_MS && some - sparing > sharerFanOut(link)) {
		if (swap()) return 'direct';
		// No surplus move takes a place offered on a guess (direct.js's `balance`), so where nothing
		// else is offered the surplus stays, and the viewer coming back tries one meanwhile: it
		// keeps the relay's picture until the try has held (return.js).
		const tried = forwarders(link, from, true, GUESS);
		if (tried.length) return tried;
		const last = costly();
		return last.length ? last : held < SIGNALS ? 'wait' : 'relay';
	}
	// A viewer that does not take the share's strong codec goes where a converter covers it, or
	// beside those that wait for one (`placed`), ahead of a slot of the sharer's own, which would
	// send it the layer as sent.
	const view = coverView(link, now), takes = joinTakes(link, from);
	const plain = needy(link, view, from, takes);
	const placed = plain && !!(coverJoin(view, from, takes) || waitJoin(view, from));
	const waits = plain && !placed && spares(link, from, now);
	const seen = link.known && link.known.get(from);
	const bound = seen && now - seen < STAY_MS ? REJOIN_MS : WAIT_MS;
	if (plain && !placed && !waits && !back && waited < bound && held < SIGNALS
		&& awaits(link, view.share.codec, from)) return 'wait';
	if (waits && !(spare && some < sharerFanOut(link)) && waited < bound && held < SIGNALS
		&& pairing(link, from, now)) return 'wait';
	if ((waits ? spare : roomy && seated) && !placed) return 'direct';
	// One that waits for a converter and finds every seat taken is never put where it could play
	// nothing, which would turn the whole room to H.264: it waits for a place, or on the relay's
	// world layer, holding its request there (watch.js's `spared`).
	if (waits) {
		if (back) return held < SIGNALS ? 'wait' : 'relay';
		return waited < bound && held < SIGNALS && soon(link, from) ? 'wait' : 'relay';
	}
	// While a place may soon come free, only a forwarder known to have room is asked: one that is
	// full or has not reported yet may refuse, and the viewer would sit on the relay for the ten
	// seconds before it tries again.
	const wait = !back && waited < bound && held < SIGNALS && soon(link, from);
	const via = forwarders(link, from, spare || back || wait);
	if (via.length) return via;
	if (back) {
		if (swap() || alike(1)) return 'direct';
		const last = costly();
		return last.length ? last : held < SIGNALS ? 'wait' : 'relay';
	}
	if (wait) return 'wait';
	if (spare || swap() || alike(0)) return 'direct';
	const last = costly();
	return last.length ? last : 'relay';
};
