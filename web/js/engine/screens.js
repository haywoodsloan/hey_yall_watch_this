// One plan for every screen the room shares. Each sharer's page places and moves the viewers of
// its own screen (direct.js's `balance`), since a viewer follows only the sharer it watches, but
// the people who pass one screen on pass the others on too, each over one upload. So while
// several screens are shared, the sharers' pages tell each other what they have each person send
// (`tell`), on a channel between each two of them, and each plans on the whole of it:
// - nobody is given a viewer that takes them past what one upload is taken to carry over every
//   screen (`crowded`) while someone else has room;
// - what another page has just put on someone counts before their report can say so (`coming`);
// - a move that only evens things out must leave them more even over every screen (`worth`), so
//   one the other page's move has made pointless is not made;
// - and of two pages about to move a viewer to or from the same person, one does (`agreed`).
// Two screens then answer one person's short upload with one move, where each used to make its
// own. Every page still decides for its own screen alone and nobody leads, so there is nothing to
// hand over when a sharer stops or leaves. With one screen shared, or where the other sharer's
// page is from before this or cannot be reached, none of this has a say and a screen is planned as
// if it were the only one.
// direct.js and capacity.js import this module back, so what they export is only ever read inside
// a function here.

import {NOMINAL, SAFE, SHARE_STEP, holds, rated, sharerBits, uploadFor} from './capacity.js';
import {
	FAN_OUT, SHARER_FAN_OUT, branchNeeds, layerBits, pendingAt, survey,
} from './direct.js';
import {open} from './peers.js';
import {WIRE, links} from './state.js';

// The channel's label (an older page takes none by this name, and closes it), and its
// message: `[WIRE, SCREENS, next, n]`, u32 from and u32 to (whom the sender's next move, where
// `next` is 1, takes a viewer from and gives it to), then n entries of u32 id and u32 bits a
// second, all little-endian. An id of 0 is the sender itself. With it goes what its screen has
// people's GPUs convert, `[WIRE, WORKS, 0, n]` and n entries of u32 id and u32 pixels encoded a
// second (gpu.js), which a page from before that takes for nothing.
export const LABEL = 'screens', SCREENS = 19, WORKS = 20, HEAD = 12, ENTRY = 8, MOST = 64;
// What another page said counts until it has been silent this long, and a page takes at most RATE
// messages a second from it. A page says its plan every tick of `balance`, and between two
// at most every GAP_MS, when it has just given someone a viewer.
export const SILENT_MS = 5000, RATE = 40, GAP_MS = 100;
// A channel that closed is opened again after RETRY_MS, twice as long each time it closed before
// a word came, up to RETRY_MOST_MS: a page from before this closes it at once, every time.
export const RETRY_MS = 2000, RETRY_MOST_MS = 60000;
// How long a person's report may still show what they sent before another page changed it: a
// viewer that moves takes a second or two to go, and the report after that says so.
export const FLUX_MS = 4000;
// A page says a move at least this long before it makes it, so a page planning at the same moment
// has heard of it. Only the lowest id sharing makes its own at once: the others give way to it.
export const NOTICE_MS = 500;
// Bits a second below which what someone sends has not changed.
const STEP = 100000;
// An upload's byte in a report rounds down by up to this much (capacity.js's `fine`).
const ROUND = 2 ** (1 / 20);

// The other sharers' pages, by member id: {send, close, loads (bits a second by person, null until
// heard), works (pixels a second each person's GPU converts for that screen, the same way), at (when
// last heard), move (whom its next move touches, or null) and since when it has said that}.
const others = (link) => link.screens || (link.screens = new Map());
const heard = (link) => [...(link.screens || [])].filter(([, other]) => other.loads);
// Whether another screen's page is heard, so that there is more than one screen to plan for.
export const shared = (link) => heard(link).length > 0;
// What the other pages changed lately, by person: {more: [{bits, until}], less: until when}.
const changed = (link, before, after, now) => {
	const flux = link.flux || (link.flux = new Map());
	for (const id of new Set([...before.keys(), ...after.keys()])) {
		const by = (after.get(id) || 0) - (before.get(id) || 0);
		if (Math.abs(by) < STEP) continue;
		if (!flux.has(id)) flux.set(id, {more: [], less: -Infinity});
		if (by > 0) flux.get(id).more.push({bits: by, until: now + FLUX_MS});
		else flux.get(id).less = now + FLUX_MS;
	}
};
// What the other pages have put on person `id` lately, in bits a second, which their report may
// not show yet; and whether they have taken something off, which it may still show.
const coming = (link, id, now) => ((link.flux && link.flux.get(id)) || {more: []}).more
	.reduce((sum, one) => sum + (now < one.until ? one.bits : 0), 0);
const easing = (link, id, now) => !!link.flux && link.flux.has(id) && now < link.flux.get(id).less;
// What the other screens have person `id` send, in bits a second (0 is this page itself), and the
// same as a weight sees it: a sharer's own share counts as in capacity.js's `loads`, where its
// SHARER_FAN_OUT viewers weigh as a forwarder's FAN_OUT.
const elsewhere = (link, id) => heard(link).reduce((sum, [, other]) =>
	sum + (other.loads.get(id || link.me) || 0), 0);
const weighed = (link, id) => heard(link).reduce((sum, [from, other]) => sum
	+ (other.loads.get(id || link.me) || 0) * (from === id ? FAN_OUT / SHARER_FAN_OUT : 1), 0);
// A person's measured upload as their report gave it (what is left of it for this screen, 0
// unmeasured), less what the other pages have put on them since.
export const uploadNow = (link, id, upload, now) => (upload
	? Math.max(1, upload - coming(link, id, now) / SAFE) : 0);
// How many uploads as one is taken to carry (NOMINAL) person `id` would need besides the first to
// send `bits` of this screen and what the other screens have them send: 0 where one is enough, or
// no other screen has them send anything. Of two people past one upload, the less loaded is
// the better place.
export const crowding = (link, id, bits) => {
	const other = weighed(link, id);
	return other > 0 ? Math.max(0, Math.ceil((bits + other) / NOMINAL) - 1) : 0;
};
// Whether that is any.
export const crowded = (link, id, bits) => crowding(link, id, bits) > 0;
// The same of a viewer more under `target`.
export const crowds = ({link, bits, now, parents}, target) => !!target && crowded(link, target.id,
	(target.children + pendingAt(link, target.id, now, parents) + 1)
		* bits[branchNeeds(target.branch)]);
// Someone's share of what their upload carries with `bits` sent of this screen, over every screen,
// as capacity.js's `loads` weighs one: past what a measured upload holds, NOMINAL more, so that
// whoever cannot carry it comes before whoever only carries much.
const strain = ({link, nodes, now}, id, bits) => {
	const all = weighed(link, id) + bits * (id ? 1 : FAN_OUT / SHARER_FAN_OUT);
	if (!id) return all * NOMINAL / rated(uploadFor(link));
	const {upload} = nodes.get(id);
	const over = upload && !easing(link, id, now) && !holds(upload * ROUND, bits);
	return all * NOMINAL / rated(upload && upload + elsewhere(link, id) / SAFE)
		+ (over ? NOMINAL : 0);
};
// Whether a move that evens out the uploads (`peakMove`, `liftMove`) is worth it over every screen
// and not only this one: both people it moves a viewer between must end SHARE_STEP under what the
// one it leaves carries now.
export const worth = (room, node, target) => {
	const {link, bits, up} = room;
	if (!shared(link)) return true;
	const rate = bits[branchNeeds(node.branch)], from = node.parent || 0, to = target ? target.id : 0;
	const after = Math.max(strain(room, from, up.get(from) - rate),
		strain(room, to, up.get(to) + rate));
	return after <= strain(room, from, up.get(from)) - SHARE_STEP * NOMINAL;
};
// Whether a move that can wait may be made now, or must be said first (`link.next`) and made on a
// later tick if it is still the best: not while the person it takes a viewer from was relieved by
// another page lately, or the one it gives it to was given something, nor while another page is
// about to move a viewer to or from either (whoever said it first goes first, and of two that said
// it at once the lower id).
export const agreed = (link, {node, target}, now) => {
	const pages = heard(link);
	if (!pages.length) return true;
	const from = node.parent || link.me, to = target ? target.id : link.me, last = link.next;
	const same = !!last && last.node === node.id && last.from === from && last.to === to;
	link.next = null;
	const touches = ({move}) => !!move && [move.from, move.to].some((id) => id === from || id === to);
	if (easing(link, from, now) || coming(link, to, now) || pages.some(([id, other]) =>
		touches(other) && (id < link.me || !same || other.since < last.at))) return false;
	if (pages.every(([id]) => id > link.me) || (same && now - last.at >= NOTICE_MS)) return true;
	link.next = same ? last : {node: node.id, from, to, at: now};
	return false;
};

// Conversions of this screen, by the person whose GPU makes them, as cover.js plans and reads them:
// {work, bits, until}: pixels encoded a second (0 for one who only passes a conversion on), the bits
// a second each viewer of it is sent, and until when that stands unless `mark` says it again: by
// then a report says so, or it never came to be.
export const MARK_MS = 3000;
export const mark = (link, id, work, bits, now) =>
	(link.makes || (link.makes = new Map())).set(id, {work, bits, until: now + MARK_MS});
const made = (link, id, now) => {
	const one = link.makes ? link.makes.get(id) : null;
	return one && now < one.until ? one : {work: 0, bits: 0};
};
// What the other pages have had person `id`'s GPU convert since lately, in pixels a second, which
// their report may not say yet.
export const starting = (link, id, now) => (link.began || []).reduce((sum, one) =>
	sum + (one.id === id && now < one.until ? one.work : 0), 0);

// What this page has each person send, in bits a second: the viewers their reports give, those on
// their way to them more and those on their way off less, each at what they are sent (a conversion
// in H.264 is twice the stream it is made from), and this page's own share of it (0).
const planned = (link, nodes, now) => {
	const bits = layerBits(link), loads = new Map([[0, sharerBits(link, bits)]]), by = new Map();
	const goes = (viewer, to) => {
		const node = nodes.get(viewer), from = node ? node.parent : null;
		if (from === to) return;
		by.set(to, (by.get(to) || 0) + 1);
		if (node) by.set(from, (by.get(from) || 0) - 1);
	};
	for (const [id, named] of link.named || []) {
		for (const [viewer, until] of named.viewers) if (now < until) goes(viewer, id);
	}
	for (const [viewer, until] of link.invited || []) if (now < until) goes(viewer, 0);
	for (const node of nodes.values()) {
		const count = node.children + (by.get(node.id) || 0), needs = branchNeeds(node.branch);
		const each = Math.max(bits[needs], needs ? made(link, node.id, now).bits : 0);
		if (count > 0) loads.set(node.id, count * each);
	}
	return loads;
};
export const encode = (loads, move) => {
	const list = [...loads].filter(([, bits]) => bits > 0).slice(0, MOST);
	const bytes = new Uint8Array(HEAD + ENTRY * list.length), view = new DataView(bytes.buffer);
	bytes.set([WIRE, SCREENS, move ? 1 : 0, list.length]);
	view.setUint32(4, move ? move.from : 0, true);
	view.setUint32(8, move ? move.to : 0, true);
	list.forEach(([id, bits], at) => {
		view.setUint32(HEAD + ENTRY * at, id, true);
		view.setUint32(HEAD + ENTRY * at + 4, Math.round(bits), true);
	});
	return bytes;
};
export const encodeWorks = (works) => {
	const list = [...works].filter(([, work]) => work > 0).slice(0, MOST);
	const bytes = new Uint8Array(4 + ENTRY * list.length), view = new DataView(bytes.buffer);
	bytes.set([WIRE, WORKS, 0, list.length]);
	list.forEach(([id, work], at) => {
		view.setUint32(4 + ENTRY * at, id, true);
		view.setUint32(8 + ENTRY * at, Math.round(work), true);
	});
	return bytes;
};
export const decodeWorks = (bytes) => {
	if (bytes.length < 4 || bytes[0] !== WIRE || bytes[1] !== WORKS || bytes[2] !== 0
		|| bytes[3] > MOST || bytes.length !== 4 + ENTRY * bytes[3]) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), works = new Map();
	for (let at = 4; at < bytes.length; at += ENTRY) {
		works.set(view.getUint32(at, true), view.getUint32(at + 4, true));
	}
	return works;
};
// What member `from` said, as {loads, move}, or null for anything else.
export const decode = (from, bytes) => {
	if (bytes.length < HEAD || bytes[0] !== WIRE || bytes[1] !== SCREENS || bytes[2] > 1
		|| bytes[3] > MOST || bytes.length !== HEAD + ENTRY * bytes[3]) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), loads = new Map();
	const who = (at) => view.getUint32(at, true) || from;
	for (let at = HEAD; at < bytes.length; at += ENTRY) loads.set(who(at), view.getUint32(at + 4, true));
	return {loads, move: bytes[2] ? {from: who(4), to: who(8)} : null};
};
// Another sharer's page can be told: `way` is {send, close}.
export const meet = (link, id, way) => others(link).set(id, {...way, loads: null, works: null,
	move: null, at: performance.now(), since: 0});
// What it said is no longer so: it stopped sharing, cannot be reached, or fell silent.
const unheard = (link, id, now) => {
	const other = others(link).get(id);
	if (other && other.loads) changed(link, other.loads, new Map(), now);
	if (other) Object.assign(other, {loads: null, works: null, move: null});
};
export const part = (link, id, now = performance.now()) => {
	unheard(link, id, now);
	others(link).delete(id);
};
// Takes what member `from`'s page said. Its first word is no change: it has been so for a while.
export const hear = (link, from, bytes, now = performance.now()) => {
	const other = others(link).get(from), works = other && decodeWorks(bytes);
	if (works) {
		for (const [id, work] of other.works ? works : []) {
			const by = work - (other.works.get(id) || 0);
			if (by > 0) (link.began || (link.began = [])).push({id, work: by, until: now + FLUX_MS});
		}
		other.works = works;
		return true;
	}
	const said = other && decode(from, bytes);
	if (!said) return false;
	if (other.loads) changed(link, other.loads, said.loads, now);
	const still = said.move && other.move && said.move.from === other.move.from
		&& said.move.to === other.move.to;
	Object.assign(other, said, {at: now, since: still ? other.since : now});
	return true;
};
// Says this page's plan to the others: at the end of each `balance`, and between two when
// it has given someone a viewer (`screensTick`). `nodes` are its viewers (direct.js's `survey`).
export const tell = (link, nodes, now) => {
	if (!link.screens || !link.screens.size) return;
	const words = [encode(planned(link, nodes, now), link.next), encodeWorks([...(link.makes || [])]
		.map(([id]) => [id, made(link, id, now).work]))];
	Object.assign(link, {toldAt: now, toldOf: `${link.namings || 0}|${link.peers.size}`});
	for (const other of link.screens.values()) for (const bytes of words) other.send(bytes);
};
// Each `balance`, first: who fell silent, and what is no longer lately.
export const settled = (link, now) => {
	for (const [id, other] of link.screens || []) if (now - other.at >= SILENT_MS) unheard(link, id, now);
	link.began = (link.began || []).filter((one) => now < one.until);
	for (const [id, one] of [...link.makes || []]) if (now >= one.until) link.makes.delete(id);
	for (const [id, one] of link.flux || []) {
		one.more = one.more.filter((each) => now < each.until);
		if (!one.more.length && now >= one.less) link.flux.delete(id);
	}
};

// The channel to another sharer's page, which the lower id of the two opens, on the connection the
// two members share (peers.js). For the tests, `window.__hywtMediaNoScreens` makes a page as one
// from before it.
const off = () => !!globalThis.__hywtMediaNoScreens;
const take = (link, id, dc) => {
	let window = -Infinity, count = 0, spoke = false;
	const way = {dc, close: () => { try { dc.close(); } catch (e) { /* already closed */ } },
		send: (bytes) => {
			if (dc.readyState !== 'open' || dc.bufferedAmount > MOST * ENTRY * RATE) return;
			try { dc.send(bytes); } catch (e) { /* closing: `onclose` says it */ }
		}};
	meet(link, id, way);
	const current = () => (link.screens.get(id) || {}).dc === dc;
	dc.binaryType = 'arraybuffer';
	dc.onmessage = (event) => {
		const now = performance.now();
		if (now - window >= 1000) {
			window = now;
			count = 0;
		}
		if (++count > RATE || !current() || !(event.data instanceof ArrayBuffer)) return;
		spoke = hear(link, id, new Uint8Array(event.data), now) || spoke;
	};
	dc.onclose = () => {
		if (!current()) return;
		part(link, id);
		const last = link.screensWait.get(id) || {wait: RETRY_MS / 2};
		const wait = spoke ? RETRY_MS : Math.min(last.wait * 2, RETRY_MOST_MS);
		link.screensWait.set(id, {wait, at: performance.now() + wait});
	};
};
// Each tick of a screen's share: a channel to each of `sharers` (the other members sharing a
// screen now), none to anyone else, and this page's plan said again where it just changed.
export const screensTick = (link, sharers, now = performance.now()) => {
	if (off() || link.voice || !link.peers) return;
	const waits = link.screensWait || (link.screensWait = new Map());
	for (const [id, other] of [...others(link)]) {
		if (sharers.includes(id)) continue;
		part(link, id, now);
		other.close();
	}
	for (const id of [...waits.keys()]) if (!sharers.includes(id)) waits.delete(id);
	for (const id of sharers) {
		if (link.screens.has(id) || link.me > id || now < (waits.get(id) || {at: 0}).at) continue;
		const dc = open(id, LABEL);
		if (dc) take(link, id, dc);
		else waits.set(id, {wait: RETRY_MS, at: now + RETRY_MS});
	}
	if (link.screens.size && link.toldOf !== `${link.namings || 0}|${link.peers.size}`
		&& now - (link.toldAt || -Infinity) >= GAP_MS) tell(link, survey(link, now).nodes, now);
};
// A channel by that label member `from` opened to this page's screen share, link `id`; false where
// it shares none, or the channel is not the other's to open.
export const attachScreens = (id, from, dc) => {
	const link = links.get(id);
	if (off() || !link || link.role !== 'share' || link.voice || !link.peers || from > link.me) return false;
	if (!link.screensWait) link.screensWait = new Map();
	const last = others(link).get(from);
	if (last) {
		part(link, from);
		last.close();
	}
	take(link, from, dc);
	return true;
};
// The share is over: so are its channels.
export const closeScreens = (link) => {
	const all = [...(link.screens || new Map()).values()];
	if (link.screens) link.screens.clear();
	for (const other of all) if (other.close) other.close();
};
