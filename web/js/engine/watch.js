// Watching: opening sealed bodies, decoding, and playing them on the sound's clock.
// Ported from Untitled Friends Game (scripts/media/web_media_watch.gd).

import {output, screens} from './audio.js';
import {chain} from './comfort.js';
import {
	AV1, HEVC, STRONG_CODECS, codecBit, familyOfBit, largeRung, naturalRung,
} from './codecs.js';
import {convertChunk, convertFrame, convertOwn, gpuDecodes} from './convert.js';
import {askKey, replayed} from './direct.js';
import {laneCarries} from './lane.js';
import {STRONG_FAMILIES, familyOf} from './ladder.js';
import {riseHeard, riseState} from './rise.js';
import {LINGER_MS, sealKit} from './seal.js';
import {
	AAD_BITS, ACCEPTED, ASK_FULL, ASK_IF, ASK_MS, ASK_PLAIN, ASK_STEPPED, ASK_TAKES, AUDIO, BAND,
	BUDGET,
	CONFIG, CONVERTS, DROPPABLE, END, ENDING, FORMS, FULL, FULL_QUEUE, KEY, LAYER, LAYERS, LEAD,
	LEAD_MIN, MAX_BODY,
	OWN_HOLD, OWN_SPARE, OWN_START, OWN_STEP, OWN_WARMUP, OWN_WINDOW, QUEUE, START, STRONG, TRIM,
	VIDEO, VOICE_START, WIRE, audible, create, fail, links, running, supported,
} from './state.js';
import {SYNC_GIVE_UP, SYNC_STALE, SYNC_TOL} from './sync.js';
import {syncArrived, syncPicture, syncSlot} from './timing.js';

// Being live comes first: a picture or sound that comes more than SYNC_STALE after its time
// is what a stall held back, and is skipped rather than played late or run through. Sound
// that stays that late for SYNC_GIVE_UP seconds, or pictures for STALE_MS, are a slower path
// instead, and play.
export const STALE_MS = 3000;
// A decoder that fails mid-stream (a GPU's that was reset, one fed a damaged picture) is set up
// again in place, starting at the next keyframe, which the watch asks for: up to BREAKS times
// within BREAK_MS. More than that is a decoder that cannot do the stream, and the watch fails
// as before, so that its route is tried again.
export const BREAKS = 3, BREAK_MS = 10000;
// A watch takes the full layer in one of four forms, the best its computer manages: 1, as sent
// (AV1 or HEVC on a strong plan); 2, in H.264 (ASK_PLAIN); 3, in H.264 skipping every DROPPABLE
// picture, half the frame rate (ASK_STEPPED); 0, not at all, the world layer for a rest.
// A decoder that cannot keep up with the full layer (SLOW_TIMES full-layer pictures within
// SLOW_MS that find its queue full) steps down: from a layer in a strong codec to 2, else to 3, and
// from 3 to 0, or straight to 0 from a source that does not offer FORMS (and from 1 while the
// page is not attended: below). A watch climbs back one form (0, 3, 2, 1) every REST_MS after
// its last fall (from 0 straight to 1 while not attended: below), but never into a form sooner
// than that form's own wait (`wait`, `tryAt`) after it last fell out of it. A form's wait is
// REST_MS; a form that fails again within HELD_MS of being stepped up into doubles its wait, up
// to REST_MOST_MS, and one that held longer than HELD_MS before it fell starts again at REST_MS.
// So a slide from 1 to 0 in one busy moment is back at the top about three rests later, and
// nothing learned from falling behind lasts for good.
export const SLOW_TIMES = 3, SLOW_MS = 10000, REST_MS = 30000, REST_MOST_MS = 300000;
// A full queue is only a decoder that fell behind while the page has next to nothing decoded
// to show. A GPU's decoder lends out a few pictures at a time (in Chromium its reference
// pictures and six more: ten for H.264 at 1080p, twelve for HEVC, fourteen for AV1) and stops
// until the page gives one back, and the page keeps decoded pictures for their time to play: at
// 60 a second the room's delay is more pictures than that. So with HELD_FREE or more waiting
// to play, a long queue is the page's own doing and nobody is behind (measured on a GPU,
// 2026-12-18: every 1080p60 watch in H.264 was taken for one that could not keep up).
export const HELD_FREE = 2;
export const HELD_MS = 120000;
// Which slow pictures count, and which step-downs are tried again when the person comes back.
// The page is shown while it is visible (`!document.hidden`, from `visibilitychange`) and
// focused while its window has focus (`document.hasFocus()` as it loads, then the window's
// `focus` and `blur`); it is attended while it is both.
//
// A slow picture counts toward stepping down while the page is shown, focused or not, except
// within WATCHED_GRACE_MS of its becoming shown or of a return (below). A hidden page is not
// judged (nobody sees its pictures), but it does climb.
//
// A step-down for falling behind while the page is attended is legitimate: the form it left is
// marked proven too much for this computer, and the watch forgets its return form. One while
// the page is not attended (shown, with its window out of focus) is unsure, since the browser
// may be saving resources for a window nobody is at, unless the form it left is proven: the
// watch keeps the best form it left in unsure step-downs since the last return (`returnForm`).
// A proven mark lapses once that form held: a step-down out of a form that was not a failed
// retry (climbed into and left within HELD_MS of watched time) clears the form's mark first.
//
// While any viewer asks for form 2 or 3 the sharer sends the full layer to everyone in H.264,
// at about twice the bits, so only a person at the window may begin asking for one. A page
// that is not attended steps down from form 1 to 0, the world layer, which costs nobody else
// anything, instead of to 2 or 3, whatever the full layer's codec is then: a share in H.264
// anyway can turn to a strong codec later, and a request left standing would hold it back.
// Where form 1 is proven its return form is the form the step would otherwise have gone to (2
// from a strong codec, else 3, unless it already has a better one), so a person who comes back
// is taken at once to the H.264 form this computer needs. A page that is not attended and can
// decode its share's strong codec also climbs from 0 straight to 1 (`rested`), and a forwarded
// watch of one names no form of its own while it rests (`request`). A watch already at 2 or 3
// began asking while someone was at the window, and steps and climbs as usual; so does one
// whose page cannot decode its share's strong codec (`plainBound`).
//
// A return is the page becoming attended again: focus gained while shown, or shown again while
// focused. Shown without focus (a covered window on another monitor uncovered) is no return.
// On a return every watch's slow pictures are forgotten, and each with a return form better
// than the form it is at goes to it at once, never above `topForm` nor for a full layer refused
// for good, counted as a climb as `restore` does; the return form is then forgotten. A watch
// without one keeps to its usual climbs (`rested`). Climbing to the return form or past it,
// and "Try again now", forget it too. `watchedFor` is a clock that runs only while the page is
// shown, so a retry that fails soon after the person comes back counts as one that failed at
// once. Playwright's own pages report themselves visible and focused throughout, so the browser
// tests override `document.hidden` and dispatch `blur` and `focus` on the window.
//
// A page hidden for AWAY_MS is away; shown without focus it is not, since it may be on a second
// monitor with someone watching. An away watch asks as if its tile did not want the full layer:
// with no viewers it takes the world layer, its own form adds nothing to what its viewers ask
// for, and a forwarded one names no form, so a page nobody sees never holds a share in H.264
// nor costs anyone a full copy. Its report does not change (`OWN_FULL` is the person's choice).
// It asks as before on the first tick after the page shows again.
export const WATCHED_GRACE_MS = 5000;
// A page hidden for AWAY_MS (minimized, another tab in front, or its window covered) is away:
// nobody sees its pictures, so each of its screen watches takes the small picture and asks for
// nothing of its own until the page shows again (`away`, read once a tick into `link.away`).
export const AWAY_MS = 10000;
// A screen popped into a window of its own is shown by that window: all of the above goes by
// its visibility instead of the page's (`link.view`, ui/popouts.js). Each window is a view; the
// page's own is one. Focus is one for them all: moving it between them is neither leaving nor
// returning, nor is moving a screen from one view to another. So while any pop-out is open a
// `blur` is only noted, and settled on an upkeep tick at least FOCUS_SETTLE_MS later by asking
// every window whether it has focus (`settleFocus`), and while one opens or closes it waits
// (`holdFocus`).
export const FOCUS_SETTLE_MS = 200;
// A view: whether its window is visible, since when, the watched clock, and its `hasFocus`.
const freshView = (hasFocus = () => false) => ({shown: true, shownAt: -Infinity,
	returnedAt: -Infinity, hiddenAt: -Infinity, clockFrom: 0, clocked: 0, hasFocus});
const page = freshView(() => typeof document !== 'undefined'
	&& typeof document.hasFocus === 'function' && document.hasFocus());
// The pop-outs' views, the holds on a blur, and when the blur waiting to be settled came.
const views = new Set();
let focused = true, focusHolds = 0, blurredAt = null;
const viewOf = (link) => (link && link.view) || page;
export const attended = (view) => (view || page).shown && focused;
// The forms in order of quality, best first: 1, 2, 3, 0.
const rank = (form) => (form === 0 ? 4 : form);
const better = (form, than) => rank(form) < rank(than);
// `view` becomes attended again at `now`: each of its watches' return form, at once.
const returned = (view, now) => {
	view.returnedAt = now;
	for (const link of links.values()) {
		if (link.role !== 'watch' || viewOf(link) !== view) continue;
		link.slowAt = [];
		const back = link.returnForm, top = topForm(link);
		link.returnForm = -1;
		if (!(back >= 0) || link.fullRefused) continue;
		const form = better(back, top) ? top : back;
		if (!better(form, link.form)) continue;
		link.form = form;
		link.climbed = true;
		link.climbedAt = watchedFor(now, view);
		link.upAt = form === top ? 0 : now + REST_MS;
	}
};
// `view` (or none) is now visible or not (`on`), and the page's windows have focus or not.
const turned = (view, on, focus, now) => {
	const all = [page, ...views], was = all.map((each) => attended(each));
	if (view && on && !view.shown) {
		view.shownAt = view.clockFrom = now;
		for (const link of links.values()) {
			if (link.role === 'watch' && viewOf(link) === view) link.slowAt = [];
		}
	} else if (view && !on && view.shown) {
		view.clocked += Math.max(0, now - view.clockFrom);
		view.hiddenAt = now;
	}
	if (view) view.shown = on;
	focused = focus;
	all.forEach((each, at) => {
		if (!was[at] && attended(each)) returned(each, now);
	});
};
// For the page's `visibilitychange`, and for tests: whether the page is visible now, at `now`.
export const pageWatched = (on, now = performance.now()) => turned(page, !!on, focused, now);
// For the `focus` and `blur` of any of the page's windows, and for tests.
export const pageFocused = (on, now = performance.now()) => {
	if (!on && (focusHolds > 0 || views.size > 0)) {
		blurredAt = now;
		return;
	}
	blurredAt = null;
	turned(null, false, !!on, now);
};
// Keeps a `blur` waiting while a window opens or closes, and lets it go.
export const holdFocus = () => { focusHolds++; };
export const releaseFocus = () => { focusHolds = Math.max(0, focusHolds - 1); };
// Settles a `blur` that waited, from the upkeep tick.
export const settleFocus = (now = performance.now()) => {
	if (blurredAt === null || focusHolds > 0 || now - blurredAt < FOCUS_SETTLE_MS) return;
	blurredAt = null;
	turned(null, false, [page, ...views].some((each) => each.hasFocus()), now);
};
// A pop-out's view, visible or not as it opens, and `hasFocus` to ask its window.
export const newView = (on, now = performance.now(), hasFocus = undefined) => {
	const view = freshView(hasFocus);
	view.shown = !!on;
	view.clockFrom = now;
	if (!on) view.hiddenAt = now;
	views.add(view);
	return view;
};
// For a pop-out's `visibilitychange`.
export const viewWatched = (view, on, now = performance.now()) => turned(view, !!on, focused, now);
export const dropView = (view) => { views.delete(view); };
// How long, in milliseconds, `view` (the page) has been shown by `now`, all told.
export const watchedFor = (now = performance.now(), view = null) => {
	const of = view || page;
	return of.clocked + (of.shown ? Math.max(0, now - of.clockFrom) : 0);
};
// Whether `view` (the page) has been hidden for AWAY_MS by `now`. One that loaded hidden is
// away from the start.
export const away = (now = performance.now(), view = null) => {
	const of = view || page;
	return !of.shown && now - of.hiddenAt >= AWAY_MS;
};
// Whether a slow picture at `now` counts toward stepping down.
export const judged = (now, view = null) => {
	const of = view || page;
	return of.shown && now - of.shownAt >= WATCHED_GRACE_MS
		&& now - of.returnedAt >= WATCHED_GRACE_MS;
};
// Moves a watch to `view` (null for the page), with the time its climb has held.
export const moveView = (link, view, now = performance.now()) => {
	const held = watchedFor(now, link.view) - link.climbedAt;
	link.view = view || null;
	link.climbedAt = watchedFor(now, link.view) - held;
};
if (typeof document !== 'undefined') {
	page.shown = !document.hidden;
	focused = typeof document.hasFocus !== 'function' || document.hasFocus();
	document.addEventListener('visibilitychange', () => pageWatched(!document.hidden));
	if (typeof window !== 'undefined') {
		window.addEventListener('focus', () => pageFocused(true));
		window.addEventListener('blur', () => pageFocused(false));
	}
}
// A watch that asked for a plain codec and still gets a strong full layer PLAIN_WAIT_MS later has
// a source that cannot give one (an older sharer): it goes to form 0 for a rest. The wait runs
// from its request, or from when such a layer came back after one it takes (`configure`): a
// converter that stops hands its viewers the share's own layer again, and their requests need
// a moment to reach the sharer.
export const PLAIN_WAIT_MS = 5000;
// This page decodes no strong codec at all, neither AV1 nor HEVC: no watch then asks for the
// full layer as sent. The strong codecs it cannot decode are kept by family (`undecodable`:
// 'av01', 'hvc1'), each asked once at load (engine/index.js) or answered so by
// `isConfigSupported` for a configuration; a page that decodes one of the two starts every watch
// at form 1, and a watch whose share then sends the other is barred from form 1 by itself
// (`strongNo`, set by `configure`, or by `reconfigure` for a plain layer that stands in for
// it). The bar lifts when the plain layer it gets instead says the share would now send a strong
// codec the page does decode (`reconfigure`, the sharer's `instead`). Falling behind never sets
// either.
let plainOnly = false;
const undecodable = new Set();
export const isPlainOnly = () => plainOnly;
// Whether a watch takes the full layer only in a plain codec: the page decodes no strong codec,
// or not the one this watch's share sends.
const plainBound = (link) => plainOnly || !!(link && link.strongNo);
// The form a watch starts at, and the best it may step up to.
const topForm = (link) => (plainBound(link) ? 2 : 1);
// Whether a watch is below its best form because this computer fell behind, not because this
// browser cannot decode the full layer as sent: what `lowered` calls 'behind'. Only form 0 can
// be either; below the best form, any other is behind.
const fellBehind = (link) => !link.fullRefused && link.form !== topForm(link)
	&& (link.form !== 0 || !plainBound(link) || (link.behind || []).includes(0));
export const setPlainOnly = (on) => {
	plainOnly = !!on;
	if (!plainOnly) return;
	for (const link of links.values()) if (link.role === 'watch' && link.form === 1) link.form = 2;
};
// This page cannot decode the strong codec of `family`. Once it can decode none, it is
// `plainOnly`.
export const cannotDecode = (family) => {
	undecodable.add(familyOf(family));
	if (STRONG_FAMILIES.every((each) => undecodable.has(each))) setPlainOnly(true);
};
export const decodes = (family) => !undecodable.has(familyOf(family));
// Bars a watch from form 1: its share's strong codec is one this page cannot decode. `unbar`
// lifts that: a watch whose best form was 2 goes to 1, and one below climbs there as usual.
const bar = (link) => {
	link.strongNo = true;
	if (link.form !== 1) return;
	link.form = 2;
	// It is at form 2 for its browser, not for falling behind on anything (`takesNow`).
	link.slowOn = 0;
};
const unbar = (link) => {
	link.strongNo = false;
	if (link.form === 2) link.form = 1;
};
// This device plays nothing over 1080p (reach.js, a stick in the TV app alone), so a watch lets go
// a larger full layer, whatever its codec, and keeps the picture it has (`declines`). The sharer
// and its converters know it from the room's list and send no such layer (cover.js); this is for
// what was on its way, and for the relay, which passes on what the sharer sends. There the watch
// takes the small picture for LARGE_MS, longer than the sharer's page takes to shrink the whole
// room's picture for it (size.js, after cover.js's SPARE_MS), and twice as long each time the
// layer is still too large.
export const LARGE_MS = 30000, LARGE_MOST_MS = 480000;
let noLarge = false;
export const setNoLarge = (on) => { noLarge = !!on; };
const largeIn = (link, video, now) => {
	link.tooLarge = noLarge && !!video && largeRung(naturalRung(Number(video.width),
		Number(video.height), Number(video.framerate)));
	link.largeWait = !link.tooLarge || !link.ws ? 0
		: Math.min(link.largeWait ? link.largeWait * 2 : LARGE_MS, LARGE_MOST_MS);
	link.largeUntil = link.largeWait ? now + link.largeWait : 0;
};
// For tests: the page as it loaded.
export const resetForms = () => {
	plainOnly = noLarge = false;
	undecodable.clear();
	Object.assign(page, freshView(page.hasFocus));
	views.clear();
	focused = true;
	focusHolds = 0;
	blurredAt = null;
};
// Whether this watch names H.264 for the full layer while it rests at form 0: a forwarded one,
// which is sent the layer whenever its branch wants it, on a page that cannot decode its share's
// strong codec or that someone is at (`ownRequest`).
const restsPlain = (link) => link.form === 0 && !link.fullRefused && !!link.forwarded
	&& (plainBound(link) || attended(link.view));
// Whether this watch asks for another codec than its share's strong one now: at a plain form
// (where a watch barred from that codec always is, unless it rests), or resting where it is
// sent the layer all the same. The sharer's page places such a viewer where a converter covers
// it (cover.js). One resting as the sharer's own direct viewer gets the world layer there, and
// is best left to it.
export const plainNeed = (link) => link.form >= ASK_PLAIN || restsPlain(link);
// Whether it takes the layer only with pictures it may skip (direct.js's STEPPED): at form 3,
// or resting so, when it decodes the layer it is sent as at form 3.
export const steppedNeed = (link) => link.form === ASK_STEPPED || restsPlain(link);
// The strong codecs this watch takes the full layer in now (codecs.js's family bits), for its
// reports and requests. At form 1, those this page decodes. At form 2, what is left of them
// after why it is there: every one the page decodes for a watch only barred from its share's
// codec (a browser without AV1 takes a share's AV1 converted to HEVC); for one that fell
// behind on strong codecs (`slowOn`), only another, and only where this page's GPU decodes it
// (convert.js's `gpuDecodes`): a computer that could not keep up with one strong codec is not
// handed another for its CPU; and none for one there for any other reason (climbing back from
// half the frame rate on a share in H.264). None where it needs pictures it may skip (strong
// codecs are never layered), nor on a page that decodes none.
const decodable = () => (decodes('av01') ? AV1 : 0) | (decodes('hvc1') ? HEVC : 0);
export const takesNow = (link) => {
	if (plainOnly || link.form === ASK_STEPPED || restsPlain(link)) return 0;
	if (link.form !== ASK_PLAIN) return decodable();
	const slow = link.slowOn || 0;
	if (!slow) return link.strongNo ? decodable() : 0;
	return decodable() & ~slow & gpuDecodes();
};
// Whether the strong full layer this watch is sent at a plain form is one it takes there: a
// converter's, in a strong codec its request said it takes.
const takenIn = (link) => link.form === ASK_PLAIN && !!link.fullVideo
	&& !!(takesNow(link) & link.fullVideo.codec);
// A watch's ladder as `watcher` starts it: each form's wait and earliest retry (index 1 to 3),
// when its next step up is due, whether it climbed into its form (`climbed`) and when, on the
// watched clock (`climbedAt`), the forms proven too much for this computer (`proven`, by form),
// and the form a return goes back to (`returnForm`, -1 for none).
export const freshLadder = () => ({wait: [0, REST_MS, REST_MS, REST_MS], tryAt: [0, 0, 0, 0],
	upAt: 0, climbed: false, climbedAt: 0, proven: [false, false, false, false],
	returnForm: -1});
// The height of the world layer's picture this watch gets, from that layer's last configuration
// (encoder.worker.js's `refit` moves it with the sharer's choice): 720 until one arrives.
export const smallHeight = (link) => (link && link.worldHeight > 0 ? link.worldHeight : 720);
// Whether the full layer this watch decodes now is in a strong codec (AV1 or HEVC), which not
// every browser decodes.
const strongCodec = (link) => link.layer === 1 && STRONG_FAMILIES.includes(familyOf(link.codec));
// Steps a watch's form down to `form` at `now`: the form it leaves waits before it is tried
// again (twice as long as last time if it was a retry that failed within HELD_MS of watched
// time, else REST_MS), and the next step up of any kind is a rest away. One that fell behind
// (`behind`) notes the form it reached, for the badge to say why, and is legitimate or unsure
// (above): it marks the form it left proven, or keeps it as the return form.
export const stepDown = (link, form, now, behind) => {
	const from = link.form;
	let retry = false;
	if (from >= 1 && from <= 3) {
		retry = link.climbed && watchedFor(now, link.view) - link.climbedAt < HELD_MS;
		link.wait[from] = retry ? Math.min(link.wait[from] * 2, REST_MOST_MS) : REST_MS;
		link.tryAt[from] = now + link.wait[from];
	}
	if (behind) {
		const proven = link.proven || (link.proven = [false, false, false, false]);
		if (!retry) proven[from] = false;
		if (attended(link.view)) {
			proven[from] = true;
			link.returnForm = -1;
		} else if (!proven[from] && (!(link.returnForm >= 0) || better(from, link.returnForm))) {
			link.returnForm = from;
		}
	}
	link.form = form;
	link.climbed = false;
	link.upAt = now + REST_MS;
	link.slowAt = [];
	if (behind && !link.behind.includes(form)) link.behind.push(form);
};
// Counts a full-layer picture the decoder had no room for at `now`; true when the watch stepped
// down for it. The step is the usual one (1 to 2 on a strong codec, else 1 to 3; 2 to 3; 3 to 0;
// to 0 from a source without FORMS), except that a watch at form 1 whose page is not attended goes to 0
// instead (above), and its return form is the usual step's where `stepDown` left none better.
export const slowDecode = (link, now) => {
	const times = (link.slowAt || []).filter((at) => now - at < SLOW_MS);
	times.push(now);
	link.slowAt = times;
	if (times.length < SLOW_TIMES || link.fullRefused || !link.form) return false;
	const forms = !!(link.caps & FORMS), strong = strongCodec(link);
	// The strong codecs it fell behind on, for what it takes at form 2 (`takesNow`): afresh
	// from form 1, and one more at form 2, where a converter's strong layer it said it takes
	// and could not keep up with is given up for another codec before the form is.
	if (strong && link.form === 1) link.slowOn = codecBit(link.codec);
	if (forms && takenIn(link)) {
		link.slowOn = (link.slowOn || 0) | link.fullVideo.codec;
		link.slowAt = [];
		return true;
	}
	const usual = link.form === 1 && forms && strong ? 2
		: forms && link.form !== 3 ? 3 : 0;
	const spared = !!usual && link.form === 1 && !attended(link.view);
	stepDown(link, spared ? 0 : usual, now, true);
	if (spared && (!(link.returnForm >= 0) || better(usual, link.returnForm))) {
		link.returnForm = usual;
	}
	return true;
};
// Steps a watch up one form once its rest has passed by `now` and the form above has waited
// long enough: 0 to 3 (to 1 from a source without FORMS), 3 to 2, 2 to 1, never past `topForm`.
// Nothing is due at the top. Climbing goes on whether the page is watched or not, but a page
// that is not attended and can decode its share's strong codec climbs from 0 straight to 1, once
// form 1's own wait allows, never into H.264 (above).
export const rested = (link, now) => {
	const top = topForm(link);
	if (link.form === top || !link.upAt || now < link.upAt) return;
	const next = link.form === 0 && !plainBound(link) && !attended(link.view) ? top
		: Math.max(link.form === 0 ? (link.caps & FORMS ? 3 : 1) : link.form - 1, top);
	if (now < (link.tryAt[next] || 0)) return;
	link.form = next;
	link.climbed = true;
	link.climbedAt = watchedFor(now, link.view);
	link.upAt = next === top ? 0 : now + REST_MS;
	if (link.returnForm >= 0 && !better(link.returnForm, next)) link.returnForm = -1;
};
// The person's "Try again now" (ui/lowered-badge.js): a watch below its top form that has not
// refused the full layer for good goes straight to the top at `now`, every form's retry due at
// once, and forgets its return form. It counts as a climb, so falling again soon doubles the
// top form's wait as usual; the waits themselves are kept. Whether it did anything.
export const restore = (link, now) => {
	const top = topForm(link);
	if (!link || link.role !== 'watch' || link.fullRefused || link.form === top) return false;
	link.form = top;
	link.climbed = true;
	link.climbedAt = watchedFor(now, link.view);
	link.upAt = 0;
	link.tryAt = [0, 0, 0, 0];
	link.slowAt = [];
	link.returnForm = -1;
	return true;
};
// A watch that takes the full layer only in a plain codec, asked for one at `plainAt` and still
// gets a strong full layer PLAIN_WAIT_MS later goes to form 0. One that asked only for its
// viewers keeps its own form, and a converter's strong layer in a codec the watch said it
// takes (`takenIn`) is what it asked for.
export const plainWait = (link, now) => {
	if (link.form >= ASK_PLAIN && link.strongIn && !takenIn(link) && link.plainAt
		&& now - link.plainAt >= PLAIN_WAIT_MS) stepDown(link, 0, now, false);
};
// Whether a watch turns away a strong full layer: its own form is all that counts, so a
// forwarder that asked for a plain codec for a viewer decodes the strong one until the plain
// layer comes.
export const plainWanted = (link) => link.form !== 1;
// Whether a watch lets go the full layer it is sent: one it refuses for good, one it rests from,
// one larger than this device plays, or a strong one while it takes the layer only in a plain
// codec. A forwarded watch is sent whatever layer its source receives and has nothing else to show,
// so at form 0 it decodes that as at form 3 instead.
export const declines = (link) => !!link.fullRefused || !!link.tooLarge
	|| (!link.form && !link.forwarded)
	|| (!!link.strongIn && plainWanted(link) && !takenIn(link) && !awaits(link));
// Whether a watch that stepped down to a plain form keeps decoding the strong layer it is still
// sent as best it can: a forwarded one whose page decodes that codec, from a source new enough
// to offer CONVERTS. Its request is on its way to a converter or the sharer, and until another
// codec comes (a moment, or a move under a converter: cover.js) a picture that stutters beats
// one that stands still. Its slow pictures count for nothing meanwhile (`handle`).
export const awaits = (link) => !!link.forwarded && link.form >= ASK_PLAIN
	&& !!(link.caps & CONVERTS) && !!link.fullVideo
	&& decodes(familyOfBit(link.fullVideo.codec));
// What this page's watch gets of a full layer its page wants (`fullScreen`) that is less than it
// could: null, or {what, cause}. `what` is 'plain' (H.264 for everyone, where the sharer would
// send a strong codec, whose family is `codec`: 'av01' or 'hvc1'), 'half' (half the frame rate),
// 'small' (the world layer, with its picture's `height`: `smallHeight`), or 'converted' (what
// another viewer's computer makes of the share's strong codec for this one, convert.js, which
// costs the rest of the room nothing: `codec` is the family this page did not take and `to` the
// one it gets; a picture only made smaller, for a stick, says nothing); `cause` is 'browser' (this
// browser cannot decode it), 'behind' (this computer could not keep up), or 'waiting' (the small
// picture, while the computer that converted for this page has stopped for a moment: `link.spared`,
// cover.js's SPARE_MS). Form 2 on a share in H.264 anyway costs nobody anything, and says nothing.
export const lowered = (link) => {
	if (!link || link.role !== 'watch' || !link.fullScreen) return null;
	if (link.fullRefused) return {what: 'small', cause: 'browser', height: smallHeight(link)};
	if (link.spared && (link.form >= ASK_PLAIN || noLarge) && !link.forwarded && link.layer !== 1) {
		return {what: 'small', cause: 'waiting', height: smallHeight(link)};
	}
	// A forwarded watch at form 0 is still sent the full layer while its branch wants it, and
	// shows that as at form 3 (below).
	if (link.form === 0 && !(link.forwarded && link.layer === 1)) {
		const cause = fellBehind(link) ? 'behind' : 'browser';
		return {what: 'small', cause, height: smallHeight(link)};
	}
	if ((link.form === 3 || link.form === 0) && link.layer === 1 && link.layered) {
		return {what: 'half', cause: 'behind'};
	}
	if (link.form !== 1 && link.layer === 1 && link.plainIn) {
		return {what: 'plain', cause: plainBound(link) ? 'browser' : 'behind',
			codec: link.plainFor || 'av01'};
	}
	if (link.form !== 1 && link.layer === 1 && link.convertedIn && link.convertedFor !== 'avc1') {
		return {what: 'converted', cause: plainBound(link) ? 'browser' : 'behind',
			codec: link.convertedFor || 'av01', to: familyOf(link.codec)};
	}
	return null;
};
// The request a watch makes (state.js's ASK_*). `wanted` is whether its page wants the full
// layer, `below` the highest request among the viewers it serves that ask for the layer, and
// `named` the highest form any of them takes it in, asking for it or not. A watch that takes
// the layer (not resting at form 0, refusing it for good, or with a full layer that stopped)
// asks, when it or a viewer wants it, for the highest of its own form and theirs; a source
// without FORMS is asked at most for the full layer as sent, and by a watch taking a plain codec
// not at all. Any other watch asks for the world layer, but a forwarded one, which is sent the
// full layer whenever another in its branch wants it, names the form it and its viewers could
// take (ASK_IF; 3 while it rests, but nothing of its own while it rests on a page that is not
// attended and can decode the strong codec) without asking for the layer: its source turns its
// own request to that form only while something wants the layer, so nothing is kept up for it.
export const request = (link, wanted, below, named = below) => {
	const forms = !!(link.caps & FORMS), least = Math.max(below || 0, named || 0);
	const own = ownRequest(link, wanted, below);
	if (!own) return 0;
	if (own.takes) {
		const most = Math.max(own.form, least);
		return forms ? most : own.form >= ASK_PLAIN ? 0 : Math.min(most, ASK_FULL);
	}
	const form = Math.max(own.form, least);
	return form >= ASK_PLAIN ? ASK_IF | form : 0;
};
// What a watch's own form puts into its `request`, apart from its viewers': {takes, form} for
// one that takes the layer while it or a viewer wants it (`takes`, its request a real one) or a
// forwarded watch of a source with FORMS (naming `form` with ASK_IF), else null (it asks for
// the world layer whatever its viewers want).
const ownRequest = (link, wanted, below) => {
	if (link.form && !link.fullRefused && !(link.noFull && link.layer) && (wanted || below)) {
		// Away, it asks only for its viewers: its own form adds nothing to theirs. A source
		// without FORMS sends the full layer as it is, which one taking a plain codec cannot
		// play, so there it asks as before.
		return {takes: true, form: link.away && link.caps & FORMS ? ASK_FULL : link.form};
	}
	if (!link.forwarded || !(link.caps & FORMS)) return null;
	// Away, it names no form either: nothing is turned to H.264 for a page nobody sees.
	if (link.away) return {takes: false, form: 0};
	const resting = plainBound(link) || attended(link.view) ? ASK_STEPPED : 0;
	return {takes: false, form: link.fullRefused ? 0 : !link.form ? resting
		: link.form >= ASK_PLAIN ? link.form : 0};
};
// Whether this watch's own form, not one its viewers asked for or named, makes its request one
// for H.264 (asked, or named with ASK_IF): what it tells the sharer with `behind`, for the
// sharer's badge to name this person (streams.js). A source without FORMS is never asked for
// H.264, and a watch at form 1 whose request only a viewer raises is not the cause: that viewer
// tells the sharer itself. It does not ask which codec the share is in.
export const holds = (link, wanted, below) => {
	const own = ownRequest(link, wanted, below);
	return !!own && !!(link.caps & FORMS) && own.form >= ASK_PLAIN;
};
// Drops the sound a watch scheduled to play from `at` on: it is moving up to what is live.
export const cut = (link, at) => {
	for (const sound of link.sounds) {
		if (sound.end > at) try { sound.source.stop(at); } catch (e) { /* already over */ }
	}
	link.sounds = link.sounds.filter((sound) => sound.end <= at);
	link.next = null;
};
// This watch's own lead: {ahead, slow, fast, second, from, changed}, the lead it
// plays at when nothing sets its time, and each second's latest and soonest arrival.
export const ownLead = (link) => link.own || (link.own = {ahead: link.voice ? VOICE_START : OWN_START, slow: [], fast: [],
	second: null, from: null, changed: -Infinity});
// The band a lead is trimmed back within, and past which a burst is skipped: LEAD's band and
// budget, the band scaled with the lead.
export const ownBand = (ahead) => BAND * ahead / LEAD;
export const ownBudget = (ahead) => ahead + BUDGET - LEAD;
// Counts something stamped `stamp` (s) arriving at `now` on the playing clock, and moves the
// lead to what its latest arrival needs: a lead at the bottom of its band still covers it with
// OWN_SPARE to go. More is taken at once; less, after OWN_HOLD and by at most OWN_STEP.
export const ownHeard = (link, now, stamp) => {
	const own = ownLead(link), offset = now - stamp, second = Math.floor(now);
	if (own.from === null) own.from = now;
	if (now - own.from < OWN_WARMUP) return;
	if (own.second === null || second > own.second) {
		const passed = own.second === null ? OWN_WINDOW : second - own.second;
		for (let i = 0; i < Math.min(OWN_WINDOW, passed); i++) {
			own.slow.unshift(null);
			own.fast.unshift(null);
		}
		own.slow.length = own.fast.length = OWN_WINDOW;
		own.second = second;
	}
	own.slow[0] = Math.max(own.slow[0] ?? -Infinity, offset);
	own.fast[0] = Math.min(own.fast[0] ?? Infinity, offset);
	const slow = own.slow.filter((value) => value !== null);
	const fast = own.fast.filter((value) => value !== null);
	const need = Math.max(...slow) - Math.min(...fast);
	const want = Math.min(LEAD, Math.max(LEAD_MIN, (need + OWN_SPARE) * LEAD / (LEAD - BAND)));
	if (want > own.ahead) {
		own.ahead = want;
		own.changed = now;
	} else if (slow.length >= OWN_WINDOW / 2 && want < own.ahead - SYNC_TOL
		&& now - own.changed >= OWN_HOLD) {
		own.ahead = Math.max(want, own.ahead - OWN_STEP);
		own.changed = now;
	}
};
// A new anchor (a new clock, or decoders started over) measures afresh, keeping the lead.
export const reanchor = (link, now, stamp) => {
	if (link.anchor === null && link.own) {
		Object.assign(link.own, {slow: [], fast: [], second: null, from: null});
	}
	link.anchor = now + ownLead(link).ahead - stamp;
	link.next = null;
};
// Where sound at `stamp` (s) lasting `length` starts on the playing clock, reading `now`, on
// this watch's own lead: {at, speed}, or null to skip it. Sound that comes close to where the
// last ends starts there, or `gap` seconds after it where sound was lost in between.
export const leadSlot = (link, now, stamp, length, gap = 0) => {
	const own = ownLead(link);
	const ahead = own.ahead, budget = ownBudget(ahead), band = ownBand(ahead);
	if (link.anchor === null) reanchor(link, now, stamp);
	let at = link.anchor + stamp;
	if (link.next !== null && Math.abs(at - link.next - gap) < 0.03) at = link.next + gap;
	// What a stall held back is skipped, the anchor staying where it was, so the watch goes on
	// from what arrives in time rather than from where it stopped.
	if (now - at > SYNC_STALE) {
		if (link.missed === null) link.missed = now;
		if (now - link.missed < SYNC_GIVE_UP) return null;
	} else {
		link.missed = null;
	}
	if (at - now < 0.02 || at - now > ahead + 1) {
		reanchor(link, now, stamp);
		at = link.anchor + stamp;
	}
	const lead = at - now;
	link.lead = lead;
	// A lead past the budget (a burst after a stall) skips sound without a gap, the picture
	// following the anchor, until the lead is back within its band.
	if (lead > budget) link.catchUp = true;
	else if (lead <= ahead + band) link.catchUp = false;
	if (link.catchUp) {
		link.anchor -= length;
		return null;
	}
	ownHeard(link, now, stamp);
	const speed = lead > ahead + band ? 1 + TRIM : lead < ahead - band ? 1 - TRIM : 1;
	link.anchor += length / speed - length;
	return {at, speed};
};
// Sound lost on the lane (lane.js) that its second copy did not bring leaves a gap from `from`
// to `to` on the playing clock: the last sound played covers its start, backwards (so it starts
// where that one ended) and fading out, and the sound after the gap fades in (`FADE_IN`), rather
// than a click and a hole, or the sound spliced shut around it. WebRTC's NetEQ stretches the
// last sound's pitch to cover a loss; this is the plain version of that. True where it covered
// any of it.
export const FADE_IN = 0.004;
export const conceal = (link, ctx, from, to) => {
	const last = link.lastSound;
	const start = Math.max(from, ctx.currentTime + 0.005);
	const span = Math.min(to - start, last ? last.duration : 0);
	if (span < 0.002) return false;
	const rate = last.sampleRate, frames = Math.round(span * rate);
	const back = ctx.createBuffer(last.numberOfChannels, frames, rate);
	for (let c = 0; c < last.numberOfChannels; c++) {
		const plane = last.getChannelData(c), out = back.getChannelData(c), end = plane.length - 1;
		for (let i = 0; i < frames; i++) out[i] = plane[end - i] * (1 - i / frames);
	}
	const source = ctx.createBufferSource();
	source.buffer = back;
	source.connect(link.head || link.gain);
	source.start(start);
	link.sounds.push({source, end: start + span});
	link.concealed = (link.concealed || 0) + 1;
	return true;
};
// `sent` is the chunk's own stamp (us), which the decoder's output may not keep; `lost`, how
// many sounds the lane lost just before it.
export const play = (link, data, sent, lost = 0) => {
	const ctx = running();
	if (links.get(link.id) !== link || !ctx || link.clock !== 'audio') return data.close();
	const frames = data.numberOfFrames, channels = Math.min(2, data.numberOfChannels);
	const stamp = (sent === undefined ? data.timestamp : sent) / 1e6;
	const length = frames / data.sampleRate;
	// After a direct watch moves, sound its new source replays is not played twice.
	if (link.replay && replayed(link, 'heard', stamp + length)) return data.close();
	link.heard = stamp + length;
	const now = ctx.currentTime;
	// In step with the room, the sharer's time for the chunk plus the shared delay sets its slot.
	let slot = syncSlot(link, ctx, now, stamp, length);
	if (slot === undefined) slot = leadSlot(link, now, stamp, length, lost * length);
	else if (slot) {
		// A slot the room's lower delay moved before sound already scheduled is skipped until
		// that has played, rather than heard twice; one just before it joins it, the anchor
		// following so the steering trims the difference. One far before it is a watch moving
		// up to what is live: the scheduled sound is dropped instead.
		if (link.next !== null && slot.at < link.next) {
			if (link.next - slot.at > SYNC_STALE) cut(link, slot.at);
			else if (link.next - slot.at > 0.03) slot = null;
			else {
				link.anchor += link.next - slot.at;
				slot.at = link.next;
			}
		}
		if (slot) link.lead = slot.at - now;
	}
	if (!link.videoDecoder && link.epoch !== null) {
		link.latency = performance.timeOrigin + performance.now()
			+ (link.lead + (ctx.outputLatency || 0)) * 1000 - (link.epoch + stamp * 1000);
	}
	if (!slot) {
		link.unplayed = (link.unplayed || 0) + 1;
		return data.close();
	}
	const gapped = lost > 0 && link.next !== null && !!link.gain
		&& conceal(link, ctx, link.next, slot.at);
	const buffer = ctx.createBuffer(channels, frames, data.sampleRate);
	try {
		for (let c = 0; c < channels; c++) {
			const plane = new Float32Array(frames);
			data.copyTo(plane, {planeIndex: c, format: 'f32-planar'});
			buffer.copyToChannel(plane, c);
		}
	} catch (e) {
		const mixed = new Float32Array(frames * data.numberOfChannels);
		data.copyTo(mixed, {planeIndex: 0, format: 'f32'});
		for (let c = 0; c < channels; c++) {
			const plane = new Float32Array(frames);
			for (let i = 0; i < frames; i++) plane[i] = mixed[i * data.numberOfChannels + c];
			buffer.copyToChannel(plane, c);
		}
	}
	data.close();
	if (gapped) {
		const fade = Math.min(frames, Math.round(FADE_IN * data.sampleRate));
		for (let c = 0; c < channels; c++) {
			const plane = buffer.getChannelData(c);
			for (let i = 0; i < fade; i++) plane[i] *= i / fade;
		}
	}
	const speed = slot.speed;
	const source = ctx.createBufferSource();
	source.buffer = buffer;
	source.playbackRate.value = speed;
	source.connect(outlet(link, ctx));
	source.start(slot.at);
	link.next = slot.at + length / speed;
	link.lastSound = buffer;
	while (link.sounds.length && link.sounds[0].end <= now) link.sounds.shift();
	link.sounds.push({source, end: link.next});
	link.audio++;
};
// Where a watch's sound goes: the front of its chain (comfort.js), which leads to its volume, and
// on through the page's limiter so a stream turned up past 100% does not clip (a screen's by way of
// the bus that turns it down while a friend talks). A voice's chain measures how loud it is,
// ahead of the listener's own volume for it. A voice on call audio goes the same way (call.js's
// `hear`).
export const outlet = (link, ctx) => {
	if (!link.gain) {
		link.gain = ctx.createGain();
		link.gain.gain.value = link.level;
		link.chain = chain(ctx, link.voice ? 'voice' : 'screen', link.gain,
			{meter: link.voice, clean: link.clean});
		link.head = link.chain.head;
		link.gauge = link.chain.meter;
		if (link.voice) seat(link);
		else link.gain.connect(screens(ctx));
	}
	return link.head;
};
// How fast a voice moves to a new place: by hand at once, or slid over about 0.2 s where a card
// moved it (s, the time constant).
const MOVE_S = 0.01, SLIDE_S = 0.05;
// Puts a voice where its `place` says (voice-places.js), after its volume: a percent from -100
// (left) to 100, or null to play it as it came. A placed voice is mixed to mono, and only the far
// ear is turned down, so a centered one sounds as it does unplaced and no move makes it louder.
export const seat = (link) => {
	const gain = link.gain, ctx = gain.context, place = link.place;
	if (typeof place !== 'number') {
		if (link.spot === null) return;
		gain.disconnect();
		leaveSeat(link);
		gain.connect(output(ctx));
		return;
	}
	const ears = [1 - Math.max(0, place) / 100, 1 + Math.min(0, place) / 100];
	const spot = link.spot;
	if (!spot) {
		const mono = ctx.createGain(), merger = ctx.createChannelMerger(2);
		mono.channelCount = 1;
		mono.channelCountMode = 'explicit';
		const sides = ears.map((level, ear) => {
			const side = ctx.createGain();
			side.gain.value = level;
			mono.connect(side).connect(merger, 0, ear);
			return side;
		});
		merger.connect(output(ctx));
		gain.disconnect();
		gain.connect(mono);
		link.spot = {mono, sides, merger, place};
	} else if (spot.place !== place) {
		for (const [ear, side] of spot.sides.entries()) {
			side.gain.setTargetAtTime(ears[ear], ctx.currentTime, link.slide ? SLIDE_S : MOVE_S);
		}
		spot.place = place;
	}
};
// Lets a placed voice's nodes go.
export const leaveSeat = (link) => {
	const spot = link.spot;
	link.spot = null;
	if (!spot) return;
	for (const node of [spot.mono, ...spot.sides, spot.merger]) {
		try { node.disconnect(); } catch (e) { /* already gone */ }
	}
};
// Chromium stamps a sound decoder's output from its first chunk on by counting samples, so a
// gap in what it is fed (a watch that moved kept its decoder) would shift every later chunk
// by the gap. Each Opus packet decodes to one chunk, in order, so each chunk plays at the
// stamp its packet was sent with.
export const soundDecoder = (link, setup) => {
	const stamps = [], gaps = [];
	const decoder = new AudioDecoder({
		output: (data) => {
			const sent = stamps.shift(), lost = gaps.shift() || 0;
			return link.audioDecoder === decoder ? play(link, data, sent, lost) : data.close();
		},
		error: () => {
			if (link.audioDecoder !== decoder) return;
			link.audioDecoder = null;
			if (!mend(link)) return fail(link, 'codec');
			try {
				soundDecoder(link, setup);
			} catch (e) {
				fail(link, 'codec');
			}
		},
	});
	decoder.configure(setup);
	link.audioDecoder = decoder;
	link.audioStamps = stamps;
	link.audioGaps = gaps;
};
// Whether a decoder of `link` that failed may be set up again (`BREAKS`), counting this one.
export const mend = (link, now = performance.now()) => {
	if (links.get(link.id) !== link || (link.state !== 'live' && link.state !== 'connecting')) {
		return false;
	}
	const breaks = (link.breaks || []).filter((at) => now - at < BREAK_MS);
	breaks.push(now);
	link.breaks = breaks;
	const mended = breaks.length <= BREAKS;
	if (mended) link.remade = (link.remade || 0) + 1;
	return mended;
};
export const soundIn = (link, stamp, data, lost = 0) => {
	const decoder = link.audioDecoder;
	if (!decoder || decoder.state !== 'configured') return;
	decoder.decode(new EncodedAudioChunk({type: 'key', timestamp: stamp, data}));
	link.audioStamps.push(stamp);
	link.audioGaps.push(lost);
};
export const closeCoder = (coder) => {
	if (coder && coder.state !== 'closed') {
		try { coder.close(); } catch (e) { /* already closed */ }
	}
};
export const closeVideo = (link) => {
	closeCoder(link.videoDecoder);
	link.videoDecoder = null;
	for (const frame of link.queue) frame.close();
	link.queue = [];
	link.needKey = true;
};
export const decoders = (link) => {
	closeVideo(link);
	closeCoder(link.audioDecoder);
	link.audioDecoder = null;
	link.audioKey = '';
	link.anchor = link.next = null;
};
// A configuration for `layer` (0 world, 1 full). Moving between layers keeps the sound, and
// with it the clock the picture follows; a full layer without video has stopped until the
// sharer restores it. One this browser cannot decode is in a strong codec (STRONG: AV1 or HEVC;
// or an older sharer's AV1 that does not say so), and from a source that offers FORMS the watch
// then takes the full layer only in H.264 (`bar`), as does every later watch of a share in that
// codec (`cannotDecode`); any other (a 1440p60 rung on a weaker device) is refused for good.
// Either way
// the watch keeps its picture and asks again. A full layer's configuration that arrives while
// the watch `declines` the layer is let go, so the decoder stays where it is; asking again
// brings the layer back.
// `strongIn` says the layer last configured is the full layer in a strong codec.
export const configure = (link, body, layer, flags = 0, now = performance.now()) => {
	let config;
	try {
		config = JSON.parse(new TextDecoder().decode(body));
	} catch (e) {
		return fail(link, 'codec');
	}
	const video = config.video && typeof config.video.codec === 'string'
		? {codec: config.video.codec, codedWidth: config.video.width,
			codedHeight: config.video.height, optimizeForLatency: true} : null;
	if (!layer && video && config.video.height > 0) link.worldHeight = config.video.height;
	const family = video ? familyOf(video.codec) : '';
	if (layer || video) {
		link.strongIn = !!layer && !!video && (!!(flags & STRONG) || family === 'av01');
	}
	if (layer) link.plainIn = !!video && config.video.plain === true;
	if (layer) link.convertedIn = !!video && config.video.converted === true;
	// What the full layer is, for a watch that may convert it (convert.js): its picture, and
	// whether it is the sharer's own strong plan ('strong'), another viewer's conversion
	// ('converted'), H.264 only for a viewer that asked ('held'), or H.264 by the sharer's own
	// plan ('plain'); the family it is in, or for 'held' would be in (`codec`, codecs.js's bit);
	// and whether the sharer says its picture is text (`text`). Unknown on the world layer.
	const kind = link.convertedIn ? 'converted' : link.strongIn ? 'strong'
		: link.plainIn ? 'held' : 'plain';
	link.fullVideo = !layer || !video ? null : {width: Number(config.video.width),
		height: Number(config.video.height), framerate: Number(config.video.framerate), kind,
		codec: codecBit(kind === 'held' ? config.video.instead || 'av01' : config.video.codec),
		text: config.video.hint === 'text'};
	// What the stream was planned at when it last changed, and when (direct.js's `plannedIn`): the
	// small layer's, or one a page from before the plan said its bits sends, is not said.
	const planned = layer && video ? Number(config.video.bitrate) : 0;
	const look = `${layer}:${video && config.video.width}:${planned}`;
	if (look !== link.lookIn) {
		Object.assign(link, {lookIn: look, lookAt: now,
			planIn: planned > 0 && planned < 1e8 ? planned : 0});
	}
	// A strong codec this page is already known not to decode bars the watch at once; the
	// share's own strong codec, as sent, in one the page does decode lifts a bar an earlier
	// one set.
	if (link.strongIn && !decodes(family) && link.caps & FORMS) bar(link);
	else if (link.strongIn && decodes(family) && !link.convertedIn && link.strongNo
		&& !plainOnly) unbar(link);
	// A strong layer the watch does not take, come back after one it does: `plainWait` counts
	// from now.
	if (layer) {
		const unwanted = link.strongIn && !takenIn(link);
		if (unwanted && link.unwantedIn === false && link.plainAt) link.plainAt = now;
		link.unwantedIn = unwanted;
		largeIn(link, config.video, now);
	}
	if (layer && declines(link)) return;
	if (!layer || !video || typeof VideoDecoder.isConfigSupported !== 'function') {
		return reconfigure(link, config, layer, video);
	}
	return VideoDecoder.isConfigSupported(video).then((result) => !!result.supported,
		() => false).then((decodable) => {
		if (links.get(link.id) !== link) return;
		if (decodable) reconfigure(link, config, layer, video);
		else if (link.strongIn && link.caps & FORMS) {
			cannotDecode(family);
			bar(link);
		} else link.fullRefused = true;
	});
};
export const reconfigure = (link, config, layer, setup) => {
	const audioKey = JSON.stringify(config.audio || null);
	const kept = link.audioDecoder;
	if (audioKey === link.audioKey && kept && kept.state === 'configured') closeVideo(link);
	else decoders(link);
	link.audioKey = audioKey;
	link.layer = layer;
	if (typeof config.epoch === 'number' && isFinite(config.epoch)) link.epoch = config.epoch;
	if (layer) link.noFull = !setup;
	link.state = 'live';
	const rate = setup ? Number(config.video.framerate) : 0;
	link.rate = rate > 0 && rate <= 240 ? Math.round(rate) : 0;
	// A full layer encoded with two temporal layers marks every other picture DROPPABLE.
	link.layered = !!setup && layer === 1 && config.video.layers === 2;
	// A full layer in H.264 only because a viewer asked for it while the sharer's strong plan
	// would have run (encoder.worker.js's `plain`): someone is costing the room bandwidth.
	link.plainIn = !!setup && layer === 1 && config.video.plain === true;
	// The strong codec's family that layer would have been in: AV1 unless the sharer says HEVC.
	// One this page decodes lifts a bar an earlier strong codec of this share set. One it does
	// not sets the bar, as that codec's own configuration would: a watch that joins a share
	// already in H.264 for someone else then asks for H.264 too, so the share does not go back
	// to a codec it cannot play when that someone leaves, and is told its browser is a reason.
	link.plainFor = !link.plainIn ? '' : config.video.instead === 'hvc1' ? 'hvc1' : 'av01';
	if (link.plainIn && !plainOnly && link.caps & FORMS) {
		if (!decodes(link.plainFor)) bar(link);
		else if (link.strongNo) unbar(link);
	}
	// A full layer another viewer's computer made of the share's own (convert.js), and the family
	// that one is in, as the converter says it (`from`).
	link.convertedIn = !!setup && layer === 1 && config.video.converted === true;
	link.convertedFor = !link.convertedIn ? ''
		: ['hvc1', 'avc1'].includes(config.video.from) ? config.video.from : 'av01';
	// The full layer's decoder configuration, for a conversion's own decoder (convert.js): a
	// new one each time the layer is configured.
	link.fullSetup = setup && layer === 1 ? setup : null;
	if (setup) {
		link.codec = setup.codec.split('.')[0];
		pictureDecoder(link, setup);
	}
	if (!link.audioDecoder && config.audio && config.audio.codec === 'opus') {
		try {
			soundDecoder(link, {codec: 'opus', sampleRate: config.audio.sampleRate,
				numberOfChannels: config.audio.numberOfChannels});
		} catch (e) {
			link.error = 'codec';
		}
	}
};
// The layer's picture decoder, configured with `setup`. One that fails is set up again with
// the same configuration while `mend` allows: it starts at a keyframe, which the watch asks its
// source for (direct.js's `askKey`), and the pictures it held are dropped.
export const pictureDecoder = (link, setup) => {
	const decoder = new VideoDecoder({
		output: (frame) => {
			if (links.get(link.id) !== link || link.videoDecoder !== decoder) return frame.close();
			// A conversion takes the picture too until its own decoder has begun (convert.js).
			if (link.layer === 1 && link.conv && !convertOwn(link)) convertFrame(link, frame);
			if (link.videoOff) return frame.close();
			link.queue.push(frame);
			while (link.queue.length > (link.layer ? FULL_QUEUE : QUEUE)) {
				link.queue.shift().close();
			}
		},
		error: () => {
			if (link.videoDecoder !== decoder) return;
			closeVideo(link);
			if (!mend(link)) return fail(link, 'codec');
			pictureDecoder(link, setup);
			if (link.videoDecoder) askKey(link);
			else fail(link, 'codec');
		},
	});
	try {
		decoder.configure(setup);
		link.videoDecoder = decoder;
	} catch (e) {
		link.error = 'codec';
	}
};
// An opened body: a configuration, or a sound packet or video chunk after its f64 LE stamp.
// Counts a message that arrived at `at` (ms, this page's clock), stamped `ms` on the sharer's
// clock, toward how much later than usual the stream reaches this watch (rise.js). A test adds
// `__hywtMediaRise` ms to each, as a queue on the way would.
const risen = (link, at, ms) => {
	if (!link.rise) link.rise = riseState();
	riseHeard(link.rise, at, at - ms + (Number(globalThis.__hywtMediaRise) || 0));
};
export const handle = (link, kind, flags, plain, lost = 0, at = performance.now()) => {
	if (kind === CONFIG) return configure(link, plain, flags & FULL ? 1 : 0, flags);
	if (plain.length <= 8) return;
	const stamp = new DataView(plain.buffer, plain.byteOffset, 8).getFloat64(0, true);
	const data = plain.subarray(8);
	risen(link, at, stamp / 1000);
	if (kind === AUDIO) return soundIn(link, stamp, data, lost);
	const key = !!(flags & KEY), decoder = link.videoDecoder;
	// A conversion decodes the full layer for itself (convert.js), whatever this page shows.
	if (flags & FULL && link.layer && link.conv) convertChunk(link, key, stamp, data);
	// A picture the viewer turned off is not decoded; it counts as shown, so the watch is not
	// taken for one that never started, and the next one shown starts at a keyframe.
	if (link.videoOff) {
		if (!(flags & FULL) === !link.layer) link.uploaded++;
		link.needKey = true;
		return;
	}
	// A full layer this watch does not take, until its source moves it back; a strong one it
	// turned away leaves the next picture it decodes to start at a keyframe.
	if (flags & FULL && declines(link)) {
		link.needKey = true;
		return;
	}
	if (!decoder || decoder.state !== 'configured') return;
	// A watch that lost its place waits for a keyframe, and asks its source for one.
	if (link.needKey && !key) return askKey(link);
	// At form 3 (and at form 0, for a forwarded watch sent the full layer all the same) a
	// picture nothing refers to is skipped before it costs the decoder anything.
	if (flags & DROPPABLE && link.layer && (link.form === ASK_STEPPED || !link.form)) {
		link.skipped++;
		return;
	}
	// A test makes the decoder look busier than it is by `__hywtMediaDecodeQueue` pictures: one
	// that fell behind, whatever the page holds.
	const feigned = Number(globalThis.__hywtMediaDecodeQueue) || 0;
	const queued = decoder.decodeQueueSize + feigned;
	if (queued > 8 && (feigned || link.queue.length < HELD_FREE)) {
		link.needKey = true;
		askKey(link);
		// Only while the page is visible: a hidden page is not judged. Nor is a strong layer a
		// watch already asked to be spared (`awaits`).
		const now = performance.now();
		if (flags & FULL && judged(now, link.view) && !(link.strongIn && link.form !== 1 && !takenIn(link))) {
			slowDecode(link, now);
		}
		return;
	}
	// The decoder waits for pictures the page holds (HELD_FREE): its queue is theirs to wait
	// in. More in all than the page's own queue was made for, and the oldest decoded picture
	// goes unseen, as from a full queue.
	if (queued > 8 && queued + link.queue.length > (link.layer ? FULL_QUEUE : QUEUE)) {
		link.queue.shift().close();
	}
	link.needKey = false;
	pictureHeard(link, stamp / 1e6);
	decoder.decode(new EncodedVideoChunk({type: key ? 'key' : 'delta', timestamp: stamp, data}));
};
// A picture whole, stamped `stamp` (s), while the sound sets the watch's time and comes on its
// lane (lane.js): its arrival counts toward the lead (or in step, the need) as a sound's does, as
// WebRTC holds a call's sound back to play with its pictures. On the stream's channel the sound
// waited behind the pictures and its lead covered them; on the lane it does not, and a large
// picture (a keyframe on a narrow link) would come after its time. The sound's own steering
// moves to the new lead (`leadSlot`, `syncSteer`), so a picture never cuts the sound itself;
// one a stall held back past SYNC_STALE counts for nothing.
export const pictureHeard = (link, stamp) => {
	const ctx = running();
	if (!ctx || !laneCarries(link) || link.clock !== 'audio' || link.anchor === null
		|| !link.audio) return;
	const now = ctx.currentTime;
	if (syncArrived(link, ctx, now, stamp) || now - (link.anchor + stamp) > SYNC_STALE) return;
	ownHeard(link, now, stamp);
};
// Opens a sealed body in arrival order. One under a key the link lacks is dropped and counted,
// except a configuration, which waits in its layer's stash for the key. `lost`: how many sounds
// the lane lost before this one.
export const opened = (link, kind, flags, body, lost = 0) => {
	const at = performance.now();
	if (!link.kit.has(link.kit.idOf(body))) {
		link.unopened++;
		if (kind === CONFIG) link.stash[flags & FULL ? 1 : 0] = {body, flags};
		else if (kind === VIDEO) link.needKey = true;
		return;
	}
	if (kind === CONFIG) link.stash[flags & FULL ? 1 : 0] = null;
	const aad = new Uint8Array([WIRE, kind, flags & AAD_BITS]);
	link.opening = link.opening.then(() => link.kit.open(body, aad)).then((plain) => {
		if (links.get(link.id) !== link || (link.state !== 'connecting' && link.state !== 'live')) {
			return;
		}
		// The key the sharer seals the full layer with now, for what this watch converts.
		if (plain && flags & FULL) link.sealWith = link.kit.idOf(body);
		if (plain) return handle(link, kind, flags, plain, lost, at);
		link.unopened++;
		if (kind === VIDEO) link.needKey = true;
	}).catch(() => { /* the next body */ });
};
// A message from the watch's source. One in parts is put together in `held`: the link's own for
// the stream's channel and the relay, the picture lane's for that lane (pictures.js), so parts
// that come on the two at once never mix. ACCEPTED's second byte of capabilities (`caps2`) is
// one an older source does not send.
export const receive = (link, bytes, held = link) => {
	link.bytes += bytes.length;
	if (bytes.length < 3 || bytes[0] !== WIRE) return;
	const kind = bytes[1], flags = bytes[2];
	if (kind === ACCEPTED) {
		link.accepted = true;
		link.caps = bytes.length > 3 ? bytes[3] : 0;
		link.caps2 = bytes.length > 4 ? bytes[4] : 0;
		return;
	}
	if (kind !== CONFIG && kind !== VIDEO && kind !== AUDIO) return;
	if (flags & START) {
		held.parts = [bytes.subarray(3)];
		held.partBytes = bytes.length - 3;
		held.partKind = kind;
		held.partFlags = flags & (AAD_BITS | STRONG | DROPPABLE);
	} else if (held.parts && kind === held.partKind
		&& held.partBytes + bytes.length - 3 <= MAX_BODY) {
		held.parts.push(bytes.subarray(3));
		held.partBytes += bytes.length - 3;
	} else {
		held.parts = null;
		return;
	}
	if (!(flags & END)) return;
	const parts = held.parts;
	held.parts = null;
	let body = parts[0];
	if (parts.length > 1) {
		body = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
		let at = 0;
		for (const part of parts) {
			body.set(part, at);
			at += part.length;
		}
	}
	opened(link, kind, held.partFlags, body);
};
// A whole sound message that came on the lane (lane.js), after `lost` that never came: opened in
// turn with what comes on the stream's channel, whose message in parts it leaves as it was.
export const receiveWhole = (link, bytes, lost = 0) => {
	opened(link, bytes[1], bytes[2] & (AAD_BITS | STRONG | DROPPABLE), bytes.subarray(3), lost);
};
export const watcher = (options) => {
	const link = create('watch');
	Object.assign(link, {ws: null, queue: [], parts: null, partKind: 0, partFlags: 0,
		kit: sealKit(LINGER_MS), stash: [null, null], opening: Promise.resolve(),
		needKey: true, videoDecoder: null, audioDecoder: null, anchor: null, next: null,
		gain: null, gauge: null, head: null, chain: null, canvas: null, context: null, clock: '', uploaded: 0, caps: 0,
		asked: 0, askedAt: -1e9, noFull: false, fullRefused: false, slowAt: [],
		form: topForm(null), ...freshLadder(), behind: [], plainAt: 0, strongNo: false, slowOn: 0,
		strongIn: false, layered: false, plainIn: false, plainFor: '', convertedIn: false,
		convertedFor: '', fullVideo: null, tooLarge: false, largeWait: 0, largeUntil: 0, sealWith: 0,
		skipped: 0, forwarded: false, audioKey: '', epoch: null,
		catchUp: false, rate: 0, voice: !!(options && options.voice), videoOff: false,
		sounds: [], missed: null, staleAt: null, spared: false, away: false, view: null,
		place: options && typeof options.place === 'number' ? options.place : null, slide: false,
		spot: undefined, clean: (options && options.clean) || null});
	return link;
};
export const watch = (url, ticket, options) => {
	const link = watcher(options);
	if (!supported) {
		fail(link, 'unsupported');
		return link.id;
	}
	const ws = new WebSocket(url);
	link.ws = ws;
	ws.binaryType = 'arraybuffer';
	ws.onopen = () => ws.send(ticket);
	ws.onmessage = (event) => {
		if (links.get(link.id) === link && event.data instanceof ArrayBuffer) {
			receive(link, new Uint8Array(event.data));
		}
	};
	ws.onclose = (event) => {
		link.code = event.code;
		if (link.state !== 'connecting' && link.state !== 'live') return;
		if (!link.accepted) fail(link, 'rejected');
		else if (ENDING.includes(event.code)) link.state = 'ended';
		else fail(link, 'closed');
		decoders(link);
	};
	return link.id;
};
// Asks the source for the `request` this watch makes (`wanted`, whether the page wants the full
// layer, `below`, its viewers' highest request, and `named`, the highest form they take), over
// the relay or a direct channel, at
// most every ASK_MS, and only a source that has layers. A full layer that stopped sending
// pictures is left for the world layer, then asked for again: the relay moves the watch back
// only once the sharer restores it (a new keyframe). One this browser cannot decode stays
// refused; one its decoder could not keep up with is asked for again in a lower form, and in a
// higher one each REST_MS once that form's own wait has passed (`rested`), watched or not.
// It also notes whether its own form `holds` the share to H.264, for the watch's status.
export const ask = (link, wanted, below, named = below, now = performance.now(),
	taken = STRONG_CODECS) => {
	rested(link, now);
	plainWait(link, now);
	const out = link.ws && link.ws.readyState === 1 ? link.ws
		: link.dc && link.dc.readyState === 'open' ? link.dc : null;
	// The relay takes no ASK_IF: only a forwarder is ever sent one.
	const made = request(link, wanted, below, named);
	// On the relay within SPARE_MS of the last picture a converter made for it (`link.spared`,
	// from the page's Watcher), a watch keeps its request for a plain codec to itself and takes
	// the small picture: the relay would pass it to the sharer's worker, and the sharer's page is
	// finding it a converter again (cover.js). When the time is up it asks as before. So does one
	// that plays nothing over 1080p, which would be sent the layer too large, and one that was
	// (`largeIn`).
	const waits = out === link.ws && !(made & ASK_IF) && ((!!link.spared
		&& (made >= ASK_PLAIN || noLarge)) || now < (link.largeUntil || 0));
	link.holds = holds(link, wanted, below) && !waits;
	const form = out === link.ws && (made & ASK_IF || waits) ? 0 : made;
	// A page that reads them (CONVERTS) also hears which strong codecs this watch and the
	// viewers it serves (`taken`, direct.js's `takenBelow`) take.
	const want = out && out === link.dc && link.caps & CONVERTS
		? form | (takesNow(link) & taken) << ASK_TAKES : form;
	if (want === link.asked || now - link.askedAt < ASK_MS || !link.accepted
		|| !(link.caps & LAYERS) || !out) return;
	// `plainAt` is when the watch began asking for the layer in a plain codec, for `plainWait`.
	const plain = (value) => (value & ASK_STEPPED) >= ASK_PLAIN && !(value & ASK_IF);
	if (!plain(want)) link.plainAt = 0;
	else if (!plain(link.asked)) link.plainAt = now;
	link.asked = want;
	link.askedAt = now;
	try {
		out.send(new Uint8Array([WIRE, LAYER, 0, want]));
	} catch (e) { /* closing: the link settles */ }
};
// The clock a watch plays on: the page's sound clock while it runs, else the wall clock.
export const reclock = (link) => {
	const ctx = running();
	const clock = ctx ? 'audio' : 'wall';
	if (clock !== link.clock) {
		link.clock = clock;
		link.anchor = link.next = null;
	}
	return ctx;
};
// Turns a watch's picture off or on: off, its decoded pictures are dropped and no more decode.
export const pictureOff = (link, off) => {
	if (link.videoOff === !!off) return;
	link.videoOff = !!off;
	for (const frame of link.queue) frame.close();
	link.queue = [];
	link.needKey = true;
};
// Draws `frame` on the watch's canvas, sized to the picture.
export const draw = (link, frame) => {
	const canvas = link.canvas;
	if (!canvas) return;
	const width = frame.displayWidth, height = frame.displayHeight;
	if (canvas.width !== width || canvas.height !== height) {
		canvas.width = width;
		canvas.height = height;
	}
	if (!link.context) link.context = canvas.getContext('2d', {alpha: false});
	try {
		link.context.drawImage(frame, 0, 0, width, height);
	} catch (e) { /* a closed frame: the next one draws */ }
};
// Shows the decoded picture that is due now, once a display frame.
export const present = (link) => {
	const ctx = reclock(link);
	if (!link.queue.length) return;
	const now = audible(ctx, performance.now());
	const first = link.queue[0].timestamp / 1e6;
	const last = link.queue[link.queue.length - 1].timestamp / 1e6;
	// In step, the sound or the sharer's time holds the anchor.
	const wall = performance.now();
	const inStep = syncPicture(link, ctx, now, last,
		link.staleAt !== null && wall - link.staleAt >= STALE_MS);
	const ahead = ownLead(link).ahead;
	// A first frame, or one more than a second past the lead: the sharer's clock moved.
	if (!inStep && (link.anchor === null || link.anchor + first > now + ahead + 1)) {
		reanchor(link, now, first);
	}
	// Without sound nothing trims the lead, so a newest frame past its band (a burst, or a
	// sharer's clock running fast) brings the picture up to the lead, well inside the queue.
	else if (!inStep && !link.audio && link.anchor + last > now + ahead + ownBand(ahead)) {
		reanchor(link, now, last);
	}
	// Without sound, each newest frame's arrival sets the lead as a sound chunk's would.
	if (!inStep && !link.audio && last !== link.own.frame) {
		link.own.frame = last;
		ownHeard(link, now, last);
	}
	let chosen = null;
	while (link.queue.length && link.anchor + link.queue[0].timestamp / 1e6 <= now + 1 / 60) {
		if (chosen) chosen.close();
		chosen = link.queue.shift();
	}
	if (!chosen) return;
	// After a direct watch moves, pictures its new source replays are not shown twice.
	const stamp = chosen.timestamp / 1e6;
	if (link.replay && replayed(link, 'shown', stamp)) return chosen.close();
	// A picture a stall held back is not shown: the watch keeps the one it has until the
	// stream is live again, rather than running through what it missed.
	const late = now - (link.anchor + stamp);
	if (late > SYNC_STALE && link.uploaded) {
		if (link.staleAt === null) link.staleAt = wall;
		if (wall - link.staleAt < STALE_MS) {
			link.late = (link.late || 0) + 1;
			return chosen.close();
		}
	} else {
		link.staleAt = null;
	}
	link.shownStamp = stamp;
	if (!link.audio && !inStep && late > (link.uploaded ? SYNC_STALE : 1)) {
		reanchor(link, now, stamp);
	}
	if (link.epoch !== null) {
		link.latency = performance.timeOrigin + performance.now()
			- (link.epoch + chosen.timestamp / 1000);
	}
	link.width = chosen.displayWidth;
	link.height = chosen.displayHeight;
	link.uploaded++;
	draw(link, chosen);
	chosen.close();
};
