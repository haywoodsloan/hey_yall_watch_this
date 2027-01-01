// A watch's forms (watch.js): the full layer as sent, in H.264, at half the frame rate, or not
// at all for a rest, stepped down when the decoder falls behind and up again after each rest,
// the request each form makes, and what the viewer is told of it (`lowered`). Every step takes
// the clock it is given.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {AV1, H264, HEVC} from '../../../web/js/engine/codecs.js';
import {setCaps} from '../../../web/js/engine/convert.js';
import {
	ASK_AV1, ASK_HEVC, ASK_IF, ASK_PLAIN, ASK_STEPPED, CONVERTS, DROPPABLE, FORMS, FULL,
	FULL_QUEUE, KEY, LAYER, LAYERS, STRONG, WIRE, links,
} from '../../../web/js/engine/state.js';
import {
	AWAY_MS, HELD_FREE, HELD_MS, LARGE_MOST_MS, LARGE_MS, PLAIN_WAIT_MS, REST_MOST_MS, REST_MS, SLOW_MS, SLOW_TIMES,
	WATCHED_GRACE_MS, ask, away,
	awaits, cannotDecode, configure, declines, decodes, freshLadder, handle, holds, isPlainOnly,
	judged, lowered, pageFocused, pageWatched, plainWait,
	request, resetForms, restore, rested, setNoLarge, setPlainOnly, slowDecode, smallHeight, takesNow,
	watchedFor, watcher,
} from '../../../web/js/engine/watch.js';

const SECOND = 1000, MINUTE = 60000;
// A watch's ladder fields as watch.js's `watcher` starts them, on a source offering FORMS and
// decoding a strong full layer.
const watchLink = (more = {}) => ({role: 'watch', form: isPlainOnly() ? 2 : 1, ...freshLadder(),
	behind: [], slowAt: [], fullRefused: false, plainAt: 0, queue: [],
	asked: 0, askedAt: -1e9, caps: LAYERS | FORMS, layer: 1, codec: 'av01',
	strongIn: true, noFull: false, forwarded: false, skipped: 0, needKey: false, ...more});
// SLOW_TIMES slow pictures from `at`, 100 ms apart; the time of the last.
const fallBehind = (link, at) => {
	for (let count = 0; count < SLOW_TIMES; count++) slowDecode(link, at + count * 100);
	return at + (SLOW_TIMES - 1) * 100;
};

// A watch in the engine's table, as `configure` checks before it acts on an answer.
let ids = 900;
const listed = (link) => {
	link.id = ids++;
	links.set(link.id, link);
	return link;
};

afterEach(() => {
	resetForms();
	links.clear();
	setCaps(null);
});

test('three slow pictures within ten seconds step a strong full layer down to H.264', () => {
	assert.deepEqual([SLOW_TIMES, SLOW_MS, REST_MS, REST_MOST_MS, HELD_MS, WATCHED_GRACE_MS,
		PLAIN_WAIT_MS], [3, 10000, 30 * SECOND, 5 * MINUTE, 2 * MINUTE, 5 * SECOND, 5000]);
	const link = watchLink();
	// Spread out, slow pictures are a passing hitch.
	for (let at = 0; at < 10; at++) assert.equal(slowDecode(link, at * 6000), false);
	assert.equal(link.form, 1);
	assert.equal(slowDecode(link, 60000), false);
	assert.equal(slowDecode(link, 65000), false);
	assert.equal(slowDecode(link, 69999), true);
	assert.equal(link.form, 2);
	assert.equal(link.upAt, 69999 + REST_MS);
	assert.equal(link.tryAt[1], 69999 + REST_MS, 'AV1 waits a rest before it is tried again');
	// The forms it fell to (room.js tells the person of 3 and 0 only: H.264 looks the same).
	assert.deepEqual(link.behind, [2]);
	assert.equal(isPlainOnly(), false);
});

test('H.264 that falls behind goes to half the frame rate, then to the world layer', () => {
	const link = watchLink({codec: 'avc1', strongIn: false});
	fallBehind(link, 0);
	assert.equal(link.form, 3, 'a plain full layer from form 1 goes to 3');
	fallBehind(link, 1000);
	assert.equal(link.form, 0);
	assert.deepEqual(link.behind, [3, 0]);
	// At form 0 there is nothing left to fall behind on.
	assert.equal(slowDecode(link, 2000), false);
	const two = watchLink({form: 2, codec: 'avc1'});
	fallBehind(two, 0);
	assert.equal(two.form, 3);
});

test('a source without FORMS goes straight to the world layer and back to the full one', () => {
	const link = watchLink({caps: LAYERS});
	const at = fallBehind(link, 0);
	assert.equal(link.form, 0);
	assert.deepEqual(link.behind, [0]);
	rested(link, at + REST_MS - 1);
	assert.equal(link.form, 0, 'still resting');
	rested(link, at + REST_MS);
	assert.equal(link.form, 1);
	assert.equal(link.upAt, 0, 'nothing is due at the top');
});

test('falling behind on AV1 never takes this page to H.264 for good', () => {
	const watches = [watchLink(), watchLink(), watchLink()];
	let now = 0;
	for (let time = 0; time < 5; time++) {
		for (const link of watches) {
			link.form = 1;
			now = fallBehind(link, now + 1);
			assert.equal(link.form, 2);
		}
	}
	assert.equal(isPlainOnly(), false);
	// Each climbs back to AV1 once its wait has passed, and a new watch starts there.
	for (const link of watches) {
		rested(link, 1e9);
		assert.equal(link.form, 1);
		assert.equal(request(link, true, 0), 1);
	}
	assert.equal(watchLink().form, 1);
});

test('a slide from AV1 to the world layer climbs back one form every rest', () => {
	const link = watchLink();
	let now = fallBehind(link, 0);
	now = fallBehind(link, now + 100);
	now = fallBehind(link, now + 100);
	assert.equal(link.form, 0);
	assert.deepEqual(link.behind, [2, 3, 0]);
	const fell = now, forms = [];
	for (let at = fell; at <= fell + 4 * REST_MS; at += 100) {
		const was = link.form;
		rested(link, at);
		if (link.form !== was) forms.push([link.form, at - fell]);
	}
	assert.deepEqual(forms, [[3, REST_MS], [2, 2 * REST_MS], [1, 3 * REST_MS]]);
	assert.equal(link.upAt, 0, 'nothing is due at the top');
});

test('a retry that fails soon doubles that form\'s wait; one that held starts it again', () => {
	const link = watchLink();
	// AV1 falls to H.264, and each time it is retried it falls again within HELD_MS.
	let now = fallBehind(link, 0);
	const waits = [];
	for (let time = 0; time < 6; time++) {
		waits.push((link.tryAt[1] - now) / SECOND);
		now = link.tryAt[1];
		rested(link, now);
		assert.equal(link.form, 1, 'retried once its wait has passed');
		now = fallBehind(link, now + HELD_MS - SECOND);
		assert.equal(link.form, 2);
	}
	waits.push((link.tryAt[1] - now) / SECOND);
	assert.deepEqual(waits, [30, 60, 120, 240, 300, 300, 300]);
	// Not before: the rest alone does not bring it back.
	rested(link, link.upAt);
	assert.equal(link.form, 2);
	// A retry that holds longer than HELD_MS before it falls starts that form's wait again.
	now = link.tryAt[1];
	rested(link, now);
	now = fallBehind(link, now + HELD_MS + 1);
	assert.equal(link.tryAt[1] - now, REST_MS);
});

test('a form keeps what it learned while the watch slides further', () => {
	const link = watchLink();
	let now = fallBehind(link, 0);
	// AV1 retried twice and failed at once each time: it now waits two minutes.
	for (let time = 0; time < 2; time++) {
		now = link.tryAt[1];
		rested(link, now);
		now = fallBehind(link, now + SECOND);
	}
	assert.equal(link.tryAt[1] - now, 4 * REST_MS);
	const oneAt = link.tryAt[1];
	// Further down to 3 and 0, then back up: 3 and 2 a rest apart, 1 only after its own wait.
	now = fallBehind(link, now + 100);
	now = fallBehind(link, now + 100);
	assert.equal(link.form, 0);
	assert.equal(link.tryAt[1], oneAt, 'falling out of 2 and 3 leaves form 1\'s wait alone');
	rested(link, now + REST_MS);
	assert.equal(link.form, 3);
	rested(link, now + 2 * REST_MS);
	assert.equal(link.form, 2, 'a form it never fell out of waits for nothing more');
	rested(link, now + 3 * REST_MS - 1);
	assert.equal(link.form, 2, 'form 1 still waits');
	assert.ok(oneAt > now + 3 * REST_MS - 1);
	rested(link, oneAt);
	assert.equal(link.form, 1);
});

test('a hidden page is not judged, nor just after it is visible again', () => {
	globalThis.EncodedVideoChunk = class { constructor(init) { Object.assign(this, init); } };
	globalThis.__hywtMediaDecodeQueue = 100;
	const decoder = {state: 'configured', decodeQueueSize: 0, decode: () => {}};
	const strained = () => {
		const link = watchLink({videoDecoder: decoder});
		for (let count = 0; count < SLOW_TIMES; count++) {
			link.needKey = false;
			handle(link, 2, FULL | KEY, new Uint8Array(12));
		}
		return link;
	};
	// Node has no document: a page counts as visible, and three slow pictures step it down.
	assert.equal(strained().form, 2);
	pageWatched(false);
	const hidden = strained();
	assert.equal(hidden.form, 1, 'hidden: not counted');
	assert.deepEqual(hidden.slowAt, []);
	assert.equal(hidden.needKey, true, 'the picture is still skipped');
	pageWatched(true);
	assert.equal(strained().form, 1, 'within the grace: not counted');
	pageWatched(false);
	pageWatched(true, performance.now() - WATCHED_GRACE_MS);
	assert.equal(strained().form, 2, 'after the grace: counted');
	// Climbing goes on while the page is hidden, from the world layer straight to AV1.
	pageWatched(false);
	const resting = watchLink({form: 0, upAt: 1});
	rested(resting, 1);
	assert.equal(resting.form, 1);
	delete globalThis.__hywtMediaDecodeQueue;
	delete globalThis.EncodedVideoChunk;
});

test('a shown page is judged whether or not its window has focus, but not just after a return',
	() => {
		// Shown throughout, its window losing focus (a second monitor): still judged.
		pageFocused(false, 10 * SECOND);
		assert.equal(judged(10 * SECOND), true);
		// Focus back is a return: a grace, as after being shown again.
		pageFocused(true, 20 * SECOND);
		assert.equal(judged(20 * SECOND + WATCHED_GRACE_MS - 1), false);
		assert.equal(judged(20 * SECOND + WATCHED_GRACE_MS), true);
		// Hidden, then shown again while focused: not judged while hidden, then a grace.
		pageWatched(false, 40 * SECOND);
		assert.equal(judged(50 * SECOND), false);
		pageWatched(true, 60 * SECOND);
		assert.equal(judged(60 * SECOND + WATCHED_GRACE_MS - 1), false);
		assert.equal(judged(60 * SECOND + WATCHED_GRACE_MS), true);
		// Shown again without focus: the grace for being shown, and no return.
		pageFocused(false, 70 * SECOND);
		pageWatched(false, 80 * SECOND);
		pageWatched(true, 90 * SECOND);
		assert.equal(judged(90 * SECOND + WATCHED_GRACE_MS - 1), false);
		assert.equal(judged(90 * SECOND + WATCHED_GRACE_MS), true);
		// Focus while hidden is no return either; being shown then is.
		pageWatched(false, 100 * SECOND);
		pageFocused(true, 110 * SECOND);
		assert.equal(judged(110 * SECOND + WATCHED_GRACE_MS), false, 'hidden');
		pageWatched(true, 200 * SECOND);
		assert.equal(judged(200 * SECOND + WATCHED_GRACE_MS - 1), false);
		assert.equal(judged(200 * SECOND + WATCHED_GRACE_MS), true);
	});

test('a step-down while the person is at the window is not retried when they come back', () => {
	const link = listed(watchLink());
	let now = fallBehind(link, 0);
	assert.equal(link.form, 2);
	assert.deepEqual([link.proven[1], link.returnForm], [true, -1]);
	// Blur, then focus: no return form, so nothing is tried.
	pageFocused(false, now + SECOND);
	pageFocused(true, now + 2 * SECOND);
	assert.deepEqual([link.form, link.climbed], [2, false]);
	// Hidden, then shown: the same.
	pageWatched(false, now + 3 * SECOND);
	pageWatched(true, now + MINUTE);
	assert.deepEqual([link.form, link.climbed], [2, false]);
	// The usual timing brings it back.
	now = link.tryAt[1];
	rested(link, now);
	assert.equal(link.form, 1);
});

test('a step-down while the window is out of focus is retried once on focus, no higher', () => {
	// On AV1: the world layer while out of focus, never H.264 for everyone, then AV1 again at once
	// when focus comes back.
	const strong = listed(watchLink());
	// On H.264: half the rate while at the window (proven), then the world layer while out of
	// focus, which a return takes back to half the rate and no higher.
	const plain = listed(watchLink({codec: 'avc1', strongIn: false}));
	let now = fallBehind(plain, 0);
	assert.equal(plain.form, 3);
	pageFocused(false, now + SECOND);
	now = fallBehind(strong, now + 2 * SECOND);
	now = fallBehind(plain, now + 100);
	assert.deepEqual([strong.form, plain.form], [0, 0]);
	assert.deepEqual([strong.returnForm, plain.returnForm], [1, 3]);
	assert.deepEqual([strong.proven[1], plain.proven[3]], [false, false]);
	plain.slowAt = [now];
	pageFocused(true, now + MINUTE);
	assert.deepEqual([strong.form, strong.climbed, strong.upAt, strong.returnForm],
		[1, true, 0, -1]);
	assert.deepEqual([plain.form, plain.climbed, plain.upAt, plain.returnForm],
		[3, true, now + MINUTE + REST_MS, -1]);
	assert.deepEqual(plain.slowAt, [], 'slow pictures are forgotten on a return');
	// Once: the next blur and focus try nothing more.
	plain.form = 0;
	pageFocused(false, now + 2 * MINUTE);
	pageFocused(true, now + 3 * MINUTE);
	assert.equal(plain.form, 0);
});

test('two unsure step-downs go back to the first form left', () => {
	// At the window, AV1 to H.264; then out of focus, where a watch already asking for H.264 is
	// stepped as usual.
	const link = listed(watchLink());
	let now = fallBehind(link, 0);
	assert.equal(link.form, 2);
	Object.assign(link, {codec: 'avc1', strongIn: false, plainIn: true});
	pageFocused(false, now + SECOND);
	now = fallBehind(link, now + 2 * SECOND);
	assert.deepEqual([link.form, link.returnForm], [3, 2]);
	now = fallBehind(link, now + 100);
	assert.deepEqual([link.form, link.returnForm], [0, 2]);
	pageFocused(true, now + SECOND);
	assert.equal(link.form, 2);
});

test('a proven form left again out of focus soon after its retry is not tried, H.264 is', () => {
	const link = listed(watchLink());
	let now = fallBehind(link, 0);
	// Back at AV1 by the usual timing, then out of focus and behind again within HELD_MS.
	now = link.tryAt[1];
	rested(link, now);
	pageFocused(false, now + SECOND);
	now = fallBehind(link, now + MINUTE);
	// The world layer, not H.264 for everyone; the return takes it to the H.264 it needs.
	assert.deepEqual([link.form, link.proven[1], link.returnForm], [0, true, 2]);
	assert.equal(link.tryAt[1] - now, 2 * REST_MS, 'a retry that failed');
	pageFocused(true, now + SECOND);
	assert.deepEqual([link.form, link.climbed, link.returnForm], [2, true, -1]);
});

test('a proven mark lapses once that form held', () => {
	const link = listed(watchLink());
	let now = fallBehind(link, 0);
	now = link.tryAt[1];
	rested(link, now);
	// AV1 held for longer than HELD_MS of watched time, then fell with nobody at the window:
	// unsure again, so it is tried on the return.
	pageFocused(false, now + HELD_MS);
	now = fallBehind(link, now + HELD_MS + SECOND);
	assert.deepEqual([link.form, link.proven[1], link.returnForm], [0, false, 1]);
	pageFocused(true, now + SECOND);
	assert.equal(link.form, 1);
});

test('a window shown again without focus is no return', () => {
	const link = listed(watchLink());
	pageFocused(false, 0);
	let now = fallBehind(link, SECOND);
	link.slowAt = [now];
	pageWatched(false, now + SECOND);
	pageWatched(true, now + MINUTE);
	assert.deepEqual([link.form, link.returnForm, link.slowAt], [0, 1, []]);
	now = now + 2 * MINUTE;
	pageFocused(true, now);
	assert.equal(link.form, 1);
});

test('out of focus, a watch behind on AV1 rests on the world layer, not H.264 for everyone', () => {
	// Hidden, it is not judged at all.
	pageWatched(false, 0);
	assert.equal(judged(MINUTE), false);
	pageWatched(true, MINUTE);
	pageFocused(false, MINUTE);
	// Unproven: the world layer, and AV1 again at once on the return.
	const strong = listed(watchLink());
	let now = fallBehind(strong, 2 * MINUTE);
	assert.deepEqual([strong.form, strong.returnForm, strong.behind], [0, 1, [0]]);
	assert.equal(request(strong, true, 0), 0, 'it asks for nothing but the world layer');
	pageFocused(true, now + SECOND);
	assert.deepEqual([strong.form, strong.upAt, strong.returnForm], [1, 0, -1]);
	// Proven too much at the window, then retried and behind again out of focus: the world layer
	// still, and the return goes straight to the H.264 this computer needs.
	now = fallBehind(strong, now + MINUTE);
	assert.deepEqual([strong.form, strong.proven[1]], [2, true]);
	now = strong.tryAt[1];
	rested(strong, now);
	pageFocused(false, now + SECOND);
	now = fallBehind(strong, now + 2 * SECOND);
	assert.deepEqual([strong.form, strong.returnForm], [0, 2]);
	pageFocused(true, now + SECOND);
	assert.deepEqual([strong.form, strong.upAt, strong.returnForm],
		[2, now + SECOND + REST_MS, -1]);
});

test('out of focus, a share someone else holds to H.264 is not held there by this watch', () => {
	pageFocused(false, 0);
	const held = {codec: 'avc1', strongIn: false, plainIn: true};
	const unsure = listed(watchLink(held));
	let now = fallBehind(unsure, SECOND);
	assert.deepEqual([unsure.form, unsure.returnForm], [0, 1]);
	pageFocused(true, now + SECOND);
	assert.equal(unsure.form, 1);
	// Proven at the window (1 to 3 there), then behind again out of focus soon after its retry.
	const proven = listed(watchLink(held));
	now = fallBehind(proven, now + 2 * SECOND);
	assert.deepEqual([proven.form, proven.proven[1]], [3, true]);
	while (proven.form !== 1) rested(proven, now = proven.upAt);
	pageFocused(false, now + SECOND);
	now = fallBehind(proven, now + 2 * SECOND);
	assert.deepEqual([proven.form, proven.returnForm], [0, 3]);
	pageFocused(true, now + SECOND);
	assert.equal(proven.form, 3);
});

test('at the window, or asking for H.264 already, a watch steps down as usual', () => {
	// Attended on AV1: H.264, which everyone then gets.
	const strong = watchLink();
	fallBehind(strong, 0);
	assert.equal(strong.form, 2);
	pageFocused(false, SECOND);
	// Out of focus at form 2: 3, then 0.
	const two = watchLink({form: 2, codec: 'avc1', strongIn: false, plainIn: true});
	let now = fallBehind(two, 2 * SECOND);
	assert.equal(two.form, 3);
	fallBehind(two, now + 100);
	assert.equal(two.form, 0);
	// Out of focus on a share in H.264 anyway: the world layer too, so nothing it asks for can
	// hold the share back should it turn to AV1. Proven at the window first, its return form is
	// the half rate it would have gone to.
	const plain = watchLink({codec: 'avc1', strongIn: false});
	now = fallBehind(plain, 3 * SECOND);
	assert.deepEqual([plain.form, plain.returnForm], [0, 1]);
	pageFocused(true, now + SECOND);
	const slow = watchLink({codec: 'avc1', strongIn: false});
	now = fallBehind(slow, now + 10 * SECOND);
	assert.deepEqual([slow.form, slow.proven[1]], [3, true]);
	while (slow.form !== 1) rested(slow, now = Math.max(slow.upAt, slow.tryAt[slow.form - 1]));
	pageFocused(false, now + SECOND);
	now = fallBehind(slow, now + 2 * SECOND);
	assert.deepEqual([slow.form, slow.returnForm], [0, 3]);
	// A browser that cannot decode AV1 steps 2 to 3 to 0 whether attended or not.
	setPlainOnly(true);
	for (const focus of [true, false]) {
		pageFocused(focus, now + SECOND);
		const only = watchLink({codec: 'avc1', strongIn: false, plainIn: true});
		now = fallBehind(only, now + 10 * SECOND);
		assert.equal(only.form, 3);
		now = fallBehind(only, now + 100);
		assert.equal(only.form, 0);
	}
});

test('not attended, a watch resting on the world layer climbs straight to AV1', () => {
	const resting = (more) => watchLink({form: 0, upAt: 10, ...more});
	for (const away of [() => pageFocused(false, 0), () => pageWatched(false, 0)]) {
		resetForms();
		away();
		const link = resting();
		rested(link, 9);
		assert.equal(link.form, 0, 'still resting');
		rested(link, 10);
		assert.deepEqual([link.form, link.climbed, link.upAt], [1, true, 0]);
		// Form 1's own wait still counts: it waits for that, never going to H.264 meanwhile.
		const waiting = resting({tryAt: [0, 100, 0, 0]});
		rested(waiting, 10);
		assert.equal(waiting.form, 0);
		rested(waiting, 99);
		assert.equal(waiting.form, 0);
		rested(waiting, 100);
		assert.equal(waiting.form, 1);
	}
	// Attended, it climbs one form as before.
	resetForms();
	const link = resting();
	rested(link, 10);
	assert.equal(link.form, 3);
	// A browser that cannot decode AV1 climbs as before whether attended or not.
	setPlainOnly(true);
	pageFocused(false, 0);
	const only = resting();
	rested(only, 10);
	assert.equal(only.form, 3);
});

test('climbing back, or trying again now, forgets the return form', () => {
	const link = listed(watchLink());
	pageFocused(false, 0);
	let now = fallBehind(link, SECOND);
	assert.equal(link.returnForm, 1);
	now = link.tryAt[1];
	rested(link, now);
	assert.deepEqual([link.form, link.returnForm], [1, -1]);
	now = fallBehind(link, now + HELD_MS + SECOND);
	assert.equal(link.returnForm, 1);
	assert.equal(restore(link, now + SECOND), true);
	assert.equal(link.returnForm, -1);
	// A climb short of the return form keeps it: a browser that cannot decode AV1 climbs from 0
	// to 3 out of focus as at the window (one that can climbs straight to 1).
	setPlainOnly(true);
	const only = listed(watchLink({codec: 'avc1', strongIn: false, plainIn: true}));
	now = fallBehind(only, now + 100);
	assert.deepEqual([only.form, only.returnForm], [3, 2]);
	now = fallBehind(only, now + 100);
	assert.deepEqual([only.form, only.returnForm], [0, 2]);
	rested(only, only.upAt);
	assert.deepEqual([only.form, only.returnForm], [3, 2]);
});

test('a return leaves a full layer refused for good, and a lowering the browser caused', () => {
	const refused = listed(watchLink({form: 0, fullRefused: true, returnForm: 1}));
	// A strong layer still coming after asking for H.264 rests the watch: the source's doing.
	const source = listed(watchLink({form: 2, strongIn: true, plainAt: 1}));
	plainWait(source, PLAIN_WAIT_MS + 1);
	assert.deepEqual([source.form, source.returnForm], [0, -1]);
	const share = listed({role: 'share', form: 0, slowAt: [1], returnForm: 1});
	pageFocused(false, MINUTE);
	pageFocused(true, 2 * MINUTE);
	assert.equal(refused.form, 0);
	assert.equal(source.form, 0);
	assert.deepEqual([share.form, share.slowAt], [0, [1]], 'a share is not a watch');
	// A page that cannot decode AV1 goes back as far as H.264.
	const plain = listed(watchLink());
	pageFocused(false, 3 * MINUTE);
	fallBehind(plain, 3 * MINUTE + SECOND);
	setPlainOnly(true);
	assert.deepEqual([plain.form, plain.returnForm], [0, 1]);
	pageFocused(true, 5 * MINUTE);
	assert.deepEqual([plain.form, plain.upAt], [2, 0]);
});

test('a watch tried again on a return that falls again soon doubles its wait', () => {
	const link = listed(watchLink());
	pageFocused(false, 0);
	let now = fallBehind(link, SECOND);
	assert.equal(link.tryAt[1] - now, REST_MS);
	pageFocused(true, now + 10 * MINUTE);
	assert.equal(link.form, 1);
	// It falls a minute after the return, at the window: AV1 waits twice as long, and it is a
	// legitimate step-down, which the next return does not try.
	now = fallBehind(link, now + 11 * MINUTE);
	assert.equal(link.form, 2);
	assert.equal(link.tryAt[1] - now, 2 * REST_MS);
	pageFocused(false, now + SECOND);
	pageFocused(true, now + MINUTE);
	assert.equal(link.form, 2);
});

test('the watched clock runs only while the page is watched', () => {
	assert.equal(watchedFor(0), 0);
	assert.equal(watchedFor(5 * SECOND), 5 * SECOND);
	pageWatched(false, 10 * SECOND);
	assert.equal(watchedFor(10 * MINUTE), 10 * SECOND, 'stopped while unwatched');
	pageWatched(false, 11 * MINUTE);
	pageWatched(true, 20 * MINUTE);
	assert.equal(watchedFor(20 * MINUTE + 4 * SECOND), 14 * SECOND);
	pageWatched(true, 21 * MINUTE);
	assert.equal(watchedFor(21 * MINUTE), MINUTE + 10 * SECOND, 'telling it twice changes nothing');
});

test('a retry made while nobody watched fails soon by watched time, not the wall clock', () => {
	const link = watchLink();
	let now = fallBehind(link, 0);
	// Nobody watches when AV1 is retried, nor for ten minutes after.
	pageWatched(false, now);
	now = link.tryAt[1];
	rested(link, now);
	assert.equal(link.form, 1);
	pageWatched(true, now + 10 * MINUTE);
	// It falls a minute after the person is back: a retry that failed, so its wait doubles.
	now = fallBehind(link, now + 11 * MINUTE);
	assert.equal(link.tryAt[1] - now, 2 * REST_MS);
	// The next retry is watched for longer than HELD_MS before it falls: its wait starts again.
	now = link.tryAt[1];
	rested(link, now);
	pageWatched(false, now + MINUTE);
	pageWatched(true, now + 30 * MINUTE);
	now = fallBehind(link, now + 30 * MINUTE + HELD_MS);
	assert.equal(link.tryAt[1] - now, REST_MS);
});

test('trying again now takes a watch to its best form at once', () => {
	for (const start of [2, 3, 0]) {
		const link = watchLink();
		let now = fallBehind(link, 0);
		while (link.form !== start) now = fallBehind(link, now + 100);
		const waits = [...link.wait];
		assert.equal(restore(link, now + SECOND), true);
		assert.equal(link.form, 1, `from ${start}`);
		assert.deepEqual(link.tryAt, [0, 0, 0, 0]);
		assert.deepEqual([link.upAt, link.slowAt], [0, []]);
		assert.deepEqual(link.wait, waits, 'the waits are kept');
		assert.equal(request(link, true, 0), 1);
		// Falling again soon is a retry that failed: AV1 waits twice as long.
		now = fallBehind(link, now + 2 * SECOND);
		assert.equal(link.form, 2);
		assert.equal(link.tryAt[1] - now, 2 * REST_MS);
	}
	// Nothing to do at the top, or for a full layer refused for good.
	const top = watchLink();
	assert.equal(restore(top, 0), false);
	assert.equal(top.climbed, false);
	const refused = watchLink({form: 0, fullRefused: true});
	assert.equal(restore(refused, 0), false);
	assert.equal(refused.form, 0);
	// A page that cannot decode AV1 goes as far as H.264.
	setPlainOnly(true);
	const plain = watchLink({form: 3, tryAt: [0, 0, 5e9, 5e9]});
	assert.equal(restore(plain, 0), true);
	assert.equal(plain.form, 2);
	assert.equal(restore(plain, 0), false);
	assert.equal(restore({role: 'share', form: 0}, 0), false);
});

test('a watch asks for its form while its page or its viewers want the full layer', () => {
	const link = watchLink();
	assert.equal(request(link, false, 0), 0);
	assert.equal(request(link, true, 0), 1);
	// Its viewers' request climbs past its own form, and its own form past theirs.
	assert.equal(request(link, false, 2), 2);
	assert.equal(request(link, true, 3), 3);
	link.form = 3;
	assert.equal(request(link, false, 1), 3);
	// Resting at form 0, or refusing the layer for good, it asks for the world layer whatever
	// its viewers want; so does one whose full layer stopped.
	link.form = 0;
	assert.equal(request(link, true, 3), 0);
	Object.assign(link, {form: 1, fullRefused: true});
	assert.equal(request(link, true, 2), 0);
	Object.assign(link, {fullRefused: false, noFull: true});
	assert.equal(request(link, true, 0), 0);
});

test('a source without FORMS is asked for the full layer at most, and never in a plain form', () => {
	const link = watchLink({caps: LAYERS});
	assert.equal(request(link, true, 0), 1);
	assert.equal(request(link, false, 3), 1);
	link.form = 2;
	assert.equal(request(link, true, 0), 0);
	link.form = 3;
	assert.equal(request(link, true, 3), 0);
	setPlainOnly(true);
	assert.equal(request(watchLink({caps: LAYERS}), true, 0), 0);
});

test('a forwarded watch names the form it takes without asking for the full layer', () => {
	// It is sent whatever its source receives, so it says which form it could take (ASK_IF).
	const link = watchLink({forwarded: true, form: 2});
	assert.equal(request(link, false, 0), ASK_IF | 2);
	link.form = 3;
	assert.equal(request(link, false, 0), ASK_IF | 3);
	// Resting, it names the lightest form, and asks for nothing whoever wants the layer.
	link.form = 0;
	assert.equal(request(link, true, 2), ASK_IF | 3);
	// At form 1 it takes whatever it is sent, and passes on the form a viewer of its own named.
	link.form = 1;
	assert.equal(request(link, false, 0), 0);
	assert.equal(request(link, false, 0, 2), ASK_IF | 2);
	assert.equal(request(link, false, 0, 3), ASK_IF | 3);
	// Once it or a viewer wants the layer the request is a real one, in the highest form named.
	assert.equal(request(link, true, 0, 3), 3);
	assert.equal(request(link, false, 1, 2), 2);
	// Refusing the layer for good it names no form of its own.
	Object.assign(link, {form: 2, fullRefused: true});
	assert.equal(request(link, true, 0), 0);
	assert.equal(request(link, true, 0, 3), ASK_IF | 3);
	// A watch whose source is the sharer or the relay is moved by its request alone, and a source
	// without FORMS is named nothing.
	assert.equal(request(watchLink({form: 2}), false, 0, 3), 0);
	assert.equal(request(watchLink(), false, 0, 2), 0);
	assert.equal(request(watchLink({forwarded: true, form: 2, caps: LAYERS}), false, 0), 0);
	setPlainOnly(true);
	assert.equal(request(watchLink({forwarded: true}), false, 0), ASK_IF | 2);
});

test('a forwarded watch resting while not attended names no form of its own', () => {
	const link = watchLink({forwarded: true, form: 0});
	assert.equal(request(link, false, 0), ASK_IF | ASK_STEPPED);
	for (const away of [() => pageFocused(false, 0), () => pageWatched(false, 0)]) {
		resetForms();
		away();
		assert.equal(request(link, false, 0), 0);
		assert.equal(request(link, true, 0), 0);
		// Its viewers' requests and named forms still pass through.
		assert.equal(request(link, false, 0, ASK_PLAIN), ASK_IF | ASK_PLAIN);
		assert.equal(request(link, true, ASK_STEPPED), ASK_IF | ASK_STEPPED);
	}
	// A browser that cannot decode AV1 names 3 while it rests, attended or not.
	setPlainOnly(true);
	assert.equal(request(link, false, 0), ASK_IF | ASK_STEPPED);
});

test('a watch holds the share to H.264 only by its own form', () => {
	// Taking the layer at 2 or 3 while its page or a viewer wants it.
	assert.equal(holds(watchLink({form: 2}), true, 0), true);
	assert.equal(holds(watchLink({form: 3}), true, 0), true);
	assert.equal(holds(watchLink({form: 3}), false, 1), true);
	assert.equal(holds(watchLink({form: 2}), false, 0), false, 'nothing wants the layer');
	// At form 1 it is not the cause, even when a viewer below asks for H.264 through it.
	assert.equal(holds(watchLink(), true, 0), false);
	assert.equal(holds(watchLink(), true, ASK_PLAIN), false);
	assert.equal(holds(watchLink(), false, ASK_STEPPED, ASK_STEPPED), false);
	// Resting at form 0, it holds nothing, unless it is forwarded and names 3 of its own.
	assert.equal(holds(watchLink({form: 0}), true, 0), false);
	const resting = watchLink({forwarded: true, form: 0});
	assert.equal(holds(resting, false, 0), true);
	pageFocused(false, 0);
	assert.equal(holds(resting, false, 0), false, 'not attended, it names nothing of its own');
	resetForms();
	// A forwarded watch at 2 names it even with nothing wanting the layer; refusing the layer
	// for good it names nothing.
	assert.equal(holds(watchLink({forwarded: true, form: 2}), false, 0), true);
	assert.equal(holds(watchLink({forwarded: true, form: 2, fullRefused: true}), true, 0), false);
	// A source without FORMS is never asked for H.264.
	assert.equal(holds(watchLink({caps: LAYERS, form: 2}), true, 0), false);
	assert.equal(holds(watchLink({caps: LAYERS, form: 3, forwarded: true}), false, 0), false);
	// A page that cannot decode AV1 holds it too: the sharer leaves out those it already names.
	setPlainOnly(true);
	assert.equal(holds(watchLink(), true, 0), true);
});

test('asking notes whether the watch holds the share to H.264', () => {
	const link = watchLink({form: 2, accepted: true, dc: {readyState: 'open', send: () => {}}});
	ask(link, true, 0, 0, 1000);
	assert.equal(link.holds, true);
	// Even within ASK_MS of its last ask, when nothing is sent.
	link.form = 1;
	ask(link, true, 0, 0, 1001);
	assert.equal(link.holds, false);
});

test('a request that only names a form is sent to a forwarder, never the relay', () => {
	const sent = [];
	const out = {readyState: 'open', send: (bytes) => sent.push([...bytes])};
	const link = watchLink({forwarded: true, form: 2, accepted: true, dc: out});
	ask(link, false, 0, 0, 1000);
	assert.deepEqual(sent, [[2, 5, 0, ASK_IF | 2]]);
	assert.equal(link.plainAt, 0, 'nothing was asked for, so nothing is waited for');
	plainWait(link, 1e9);
	assert.equal(link.form, 2);
	// Going full screen makes it a real request.
	ask(link, true, 0, 0, 2000);
	assert.deepEqual(sent.at(-1), [2, 5, 0, 2]);
	assert.equal(link.plainAt, 2000);
	const relayed = watchLink({forwarded: true, form: 2, accepted: true,
		ws: {readyState: 1, send: (bytes) => sent.push([...bytes])}});
	ask(relayed, false, 0, 0, 1000);
	assert.equal(sent.length, 2);
});

test('on the relay a watch that was converted for holds its plain request while spared', () => {
	// Within SPARE_MS of its last converted picture (cover.js) the page's Watcher says `spared`.
	setPlainOnly(true);
	const sent = [];
	const link = watchLink({form: 2, layer: 0, accepted: true, spared: true, fullScreen: true,
		ws: {readyState: 1, send: (bytes) => sent.push([...bytes])}});
	ask(link, true, 0, 0, 1000);
	assert.deepEqual(sent, [], 'it asks the relay for no more than the small picture');
	assert.equal(link.holds, false, 'and does not tell the sharer it holds the share');
	assert.deepEqual(lowered(link), {what: 'small', cause: 'waiting', height: 720});
	link.spared = false;
	ask(link, true, 0, 0, 2000);
	assert.deepEqual(sent, [[WIRE, LAYER, 0, ASK_PLAIN]], 'then it asks as before');
	assert.equal(link.holds, true);
	// On a direct channel a spared watch asks as ever: the sharer's page answers it (`absorb`).
	const out = [];
	const direct = watchLink({form: 2, layer: 0, accepted: true, spared: true, fullScreen: true,
		dc: {readyState: 'open', send: (bytes) => out.push([...bytes])}});
	ask(direct, true, 0, 0, 1000);
	assert.deepEqual(out, [[WIRE, LAYER, 0, ASK_PLAIN]]);
	assert.equal(direct.holds, true);
	assert.deepEqual(lowered(direct), {what: 'small', cause: 'waiting', height: 720},
		'it waits on the world layer at the sharer');
	// Once a converter's stream comes, or the room's H.264, nothing more is said of the wait.
	assert.equal(lowered({...direct, forwarded: true, layer: 1, convertedIn: true}).what,
		'converted');
	assert.equal(lowered({...direct, layer: 1, plainIn: true}).what, 'plain');
});

test('a stick lets a picture over 1080p go, and keeps to the small one on the relay for a while',
	async () => {
		globalThis.VideoDecoder = class {
			static async isConfigSupported() { return {supported: true}; }

			configure() { this.state = 'configured'; }

			close() { this.state = 'closed'; }
		};
		const body = (width, height, more = {}) => new TextEncoder().encode(JSON.stringify({video: {
			codec: 'avc1.640033', width, height, framerate: 60, ...more}, audio: null, epoch: 0}));
		const make = (more) => listed(watchLink({fullScreen: true, accepted: true, layer: 0,
			codec: 'avc1', strongIn: false, queue: [], sounds: [], audioKey: '',
			stash: [null, null], ...more}));
		const large = (link, now) => configure(link, body(2560, 1440), 1, 0, now);
		// Any other page plays it.
		const other = make({});
		await large(other, 0);
		assert.deepEqual([declines(other), other.layer], [false, 1]);
		setNoLarge(true);
		// In anyone's stream it is let go, and the picture it has stays.
		const fed = make({forwarded: true});
		await large(fed, 0);
		assert.deepEqual([declines(fed), fed.layer, fed.fullRefused, fed.form], [true, 0, false, 1]);
		assert.equal(fed.largeUntil, 0, 'its source is told by the sharer, and it asks as ever');
		await configure(fed, body(1920, 1080, {converted: true, from: 'avc1'}), 1, 0, 1);
		assert.deepEqual([declines(fed), fed.layer, fed.convertedFor], [false, 1, 'avc1']);
		assert.equal(lowered(fed), null, 'made smaller for it: nothing it could do better');
		// On the relay it asks for the small picture until the room's may have shrunk.
		const sent = [];
		const link = make({ws: {readyState: 1, send: (bytes) => sent.push([...bytes])}});
		await large(link, 1000);
		ask(link, true, 0, 0, 1000 + LARGE_MS - 1);
		assert.deepEqual(sent, [], 'no more than the small picture');
		ask(link, true, 0, 0, 1000 + LARGE_MS);
		assert.equal(sent.length, 1);
		assert.equal(sent[0][1], LAYER);
		assert.ok(sent[0][3] >= 1, 'then the full one again');
		// Still too large: twice as long each time, to a most.
		const waits = [];
		for (let time = 0, at = 1e6; time < 6; time++, at += 1e6) {
			await large(link, at);
			waits.push(link.largeUntil - at);
		}
		assert.deepEqual(waits, [2, 4, 8, 16, 16, 16].map((times) => times * LARGE_MS));
		assert.equal(LARGE_MOST_MS, 16 * LARGE_MS);
		await configure(link, body(1920, 1080), 1, 0, 1e7);
		assert.deepEqual([link.largeUntil, link.largeWait, declines(link)], [0, 0, false]);
		delete globalThis.VideoDecoder;
	});

test('a stick that lost its converter holds its request to the relay, whatever codec it takes', () => {
	const sent = [];
	const link = watchLink({layer: 0, accepted: true, spared: true, fullScreen: true,
		ws: {readyState: 1, send: (bytes) => sent.push([...bytes])}});
	setNoLarge(true);
	ask(link, true, 0, 0, 1000);
	assert.deepEqual(sent, []);
	assert.deepEqual(lowered(link), {what: 'small', cause: 'waiting', height: 720});
	link.spared = false;
	ask(link, true, 0, 0, 2000);
	assert.equal(sent.length, 1);
	assert.equal(lowered(link), null);
});

test('a page is away once it has been hidden for ten seconds, and back the moment it shows', () => {
	assert.equal(AWAY_MS, 10000);
	assert.equal(away(0), false);
	pageWatched(false, 1000);
	assert.equal(away(1000 + AWAY_MS - 1), false);
	assert.equal(away(1000 + AWAY_MS), true);
	pageWatched(true, 50000);
	assert.equal(away(50000), false);
	// Hidden again: the ten seconds start over.
	pageWatched(false, 51000);
	assert.equal(away(52000), false);
	assert.equal(away(51000 + AWAY_MS), true);
	// A window shown without focus is not away: someone may watch it on another monitor.
	pageWatched(true, 70000);
	pageFocused(false, 70000);
	assert.equal(away(100000), false);
});

test('an away watch asks only for its viewers and names nothing', () => {
	setPlainOnly(true);
	const direct = watchLink({form: 2});
	assert.equal(request(direct, true, 0), 2);
	assert.equal(holds(direct, true, 0), true);
	// index.js's tick gives an away watch `wanted` false.
	direct.away = true;
	assert.equal(request(direct, false, 0), 0, 'the world layer');
	assert.equal(holds(direct, false, 0), false);
	assert.equal(request(direct, false, 1), 1, 'its viewers\' request, not its own form');
	assert.equal(request(direct, false, 3), 3);
	assert.equal(holds(direct, false, 1), false);
	const forwarded = watchLink({form: 2, forwarded: true});
	assert.equal(request(forwarded, false, 0), ASK_IF | 2, 'shown with a small tile, it names its form');
	forwarded.away = true;
	assert.equal(request(forwarded, false, 0), 0);
	assert.equal(request(forwarded, false, 0, 3), ASK_IF | 3, 'what its viewers name still goes up');
	assert.equal(holds(forwarded, false, 0), false);
	forwarded.away = false;
	assert.equal(request(forwarded, true, 0), 2, 'shown again, it asks as before');
	// A source without FORMS sends the full layer as it is, which a watch at form 2 cannot play:
	// away or not, that watch does not ask for it.
	const older = watchLink({form: 2, caps: LAYERS, away: true});
	assert.equal(request(older, false, 1), 0);
	assert.equal(request({...older, away: false}, false, 1), 0);
});

test('an away watch at form 1 asks for the world layer, and for the full layer while a viewer under it wants it', () => {
	const link = watchLink({form: 1, away: true});
	assert.equal(request(link, false, 0), 0);
	assert.equal(request(link, false, 1), 1);
	assert.equal(holds(link, false, 1), false);
});

test('a strong full layer still arriving five seconds after asking for H.264 rests the watch', () => {
	const sent = [];
	const link = watchLink({form: 2, accepted: true, dc: {readyState: 'open',
		send: (bytes) => sent.push([...bytes])}});
	ask(link, true, 0, 0, 1000);
	assert.deepEqual(sent, [[2, 5, 0, 2]]);
	assert.equal(link.plainAt, 1000);
	plainWait(link, 1000 + PLAIN_WAIT_MS - 1);
	assert.equal(link.form, 2);
	ask(link, true, 0, 0, 1000 + PLAIN_WAIT_MS);
	assert.equal(link.form, 0);
	assert.equal(link.upAt, 1000 + PLAIN_WAIT_MS + REST_MS);
	assert.equal(link.tryAt[2], 1000 + PLAIN_WAIT_MS + REST_MS, 'the plain form it left waits too');
	assert.deepEqual(link.behind, [], 'no source to blame on this computer');
	assert.deepEqual(sent, [[2, 5, 0, 2], [2, 5, 0, 0]]);
	// One that got H.264 in time stays.
	const fine = watchLink({form: 2, asked: 2, plainAt: 1000, strongIn: false});
	plainWait(fine, 1e9);
	assert.equal(fine.form, 2);
	// A forwarder that asked for H.264 only for a viewer keeps its own form, and the AV1 it
	// decodes until the plain layer comes.
	const forwarder = watchLink({form: 1, asked: 2, plainAt: 1000});
	plainWait(forwarder, 1e9);
	assert.equal(forwarder.form, 1);
	assert.equal(declines(forwarder), false);
});

test('a strong configuration this browser cannot decode takes that watch to H.264', async () => {
	globalThis.VideoDecoder = {isConfigSupported: async () => ({supported: false})};
	const body = (codec) => new TextEncoder().encode(JSON.stringify({video: {codec, width: 2560,
		height: 1440, framerate: 60}}));
	const link = listed(watchLink({layer: 0, codec: 'avc1', strongIn: false}));
	await configure(link, body('av01.0.13M.08'), 1);
	assert.deepEqual([link.form, link.strongNo, link.fullRefused, link.strongIn],
		[2, true, false, true]);
	// The page may still decode the other strong codec, so it is not plain for every watch.
	assert.deepEqual([decodes('av01'), decodes('hvc1'), isPlainOnly()], [false, true, false]);
	// An HEVC one, marked STRONG, does the same; with neither decoded the page is plain only.
	const other = listed(watchLink({layer: 0, codec: 'avc1', strongIn: false}));
	await configure(other, body('hvc1.1.6.L150.B0'), 1, STRONG);
	assert.deepEqual([other.form, other.strongNo, other.fullRefused, other.strongIn],
		[2, true, false, true]);
	assert.deepEqual([decodes('hvc1'), isPlainOnly()], [false, true]);
	resetForms();
	assert.deepEqual([decodes('av01'), decodes('hvc1'), isPlainOnly()], [true, true, false]);
	// From a source without FORMS, or an H.264 one, it is refused for this watch for good.
	const old = listed(watchLink({layer: 0, caps: LAYERS}));
	await configure(old, body('av01.0.13M.08'), 1);
	assert.deepEqual([isPlainOnly(), old.fullRefused, !!old.strongNo], [false, true, false]);
	const big = listed(watchLink({layer: 0}));
	await configure(big, body('avc1.42e033'), 1);
	assert.deepEqual([isPlainOnly(), big.fullRefused, !!big.strongNo], [false, true, false]);
	delete globalThis.VideoDecoder;
});

test('a page that plays one strong codec starts at the top, and is barred only where the '
	+ 'other is sent', async () => {
	// As engine/index.js finds at load on a browser with HEVC and no AV1 (an older Safari).
	cannotDecode('av01');
	assert.deepEqual([isPlainOnly(), decodes('av01'), decodes('hvc1')], [false, false, true]);
	assert.equal(watcher({}).form, 1);
	// Asked whether it decodes a configuration, the browser says yes to all but AV1.
	let asked = 0;
	globalThis.VideoDecoder = class {
		static async isConfigSupported(config) {
			asked++;
			return {supported: !config.codec.startsWith('av01')};
		}

		configure() { this.state = 'configured'; }

		close() { this.state = 'closed'; }
	};
	const body = (video) => new TextEncoder().encode(JSON.stringify({video: {width: 1920,
		height: 1080, framerate: 60, ...video}, audio: null, epoch: 0}));
	const fresh = () => listed(watchLink({fullScreen: true, layer: 0, codec: 'avc1',
		strongIn: false, queue: [], sounds: [], audioKey: '', stash: [null, null]}));
	// A share in HEVC plays as sent.
	const hevc = fresh();
	await configure(hevc, body({codec: 'hvc1.1.6.L123.B0'}), 1, STRONG);
	assert.deepEqual([hevc.form, !!hevc.strongNo, hevc.codec, hevc.layer], [1, false, 'hvc1', 1]);
	assert.equal(lowered(hevc), null);
	// A share in AV1 is turned away at once, without asking the browser again, and the watch
	// asks for H.264.
	const av1 = fresh();
	asked = 0;
	configure(av1, body({codec: 'av01.0.09M.08'}), 1, STRONG);
	assert.deepEqual([av1.form, av1.strongNo, asked, av1.layer], [2, true, 0, 0]);
	assert.equal(declines(av1), true);
	assert.deepEqual(request(av1, true, 0), ASK_PLAIN);
	// Its return and its rests take it no higher than H.264.
	assert.equal(restore(av1, 1000), false);
	await configure(av1, body({codec: 'avc1.64002a', plain: true}), 1);
	assert.deepEqual([av1.form, av1.strongNo, av1.codec, av1.plainFor], [2, true, 'avc1', 'av01']);
	assert.deepEqual(lowered(av1), {what: 'plain', cause: 'browser', codec: 'av01'});
	// The sharer moves to a quality its GPU encodes in HEVC, and says so while it is held to
	// H.264: the bar lifts, and the watch asks for the layer as sent again.
	await configure(av1, body({codec: 'avc1.64002a', plain: true, instead: 'hvc1'}), 1);
	assert.deepEqual([av1.form, av1.strongNo, av1.plainFor], [1, false, 'hvc1']);
	assert.equal(lowered(av1), null);
	assert.deepEqual(request(av1, true, 0), 1);
	// A watch that joins a share already held to H.264 for someone else, in place of the AV1
	// this page cannot play, is barred by that layer's own word: it asks for H.264 too, so the
	// share does not return to AV1 under it, and is told its browser is a reason. One in place
	// of HEVC bars nothing.
	const late = fresh();
	await configure(late, body({codec: 'avc1.64002a', plain: true}), 1);
	assert.deepEqual([late.form, late.strongNo, late.codec, late.plainFor],
		[2, true, 'avc1', 'av01']);
	assert.deepEqual(lowered(late), {what: 'plain', cause: 'browser', codec: 'av01'});
	assert.deepEqual(request(late, true, 0), ASK_PLAIN);
	const fine = fresh();
	await configure(fine, body({codec: 'avc1.64002a', plain: true, instead: 'hvc1'}), 1);
	assert.deepEqual([fine.form, !!fine.strongNo, fine.plainFor], [1, false, 'hvc1']);
	assert.equal(lowered(fine), null);
	// A source that takes no forms is asked for none.
	const older = fresh();
	older.caps = 0;
	await configure(older, body({codec: 'avc1.64002a', plain: true}), 1);
	assert.deepEqual([older.form, !!older.strongNo], [1, false]);
	// A watch below H.264 for falling behind keeps its form when the bar lifts, and climbs.
	const slow = fresh();
	configure(slow, body({codec: 'av01.0.09M.08'}), 1, STRONG);
	Object.assign(slow, {form: 3, upAt: 5000});
	await configure(slow, body({codec: 'avc1.64002a', plain: true, instead: 'hvc1'}), 1);
	assert.deepEqual([slow.form, slow.strongNo], [3, false]);
	rested(slow, 5000);
	rested(slow, 5000 + REST_MS);
	assert.equal(slow.form, 1);
	// Nothing lifts a bar on a page that plays no strong codec at all.
	cannotDecode('hvc1');
	assert.equal(isPlainOnly(), true);
	const none = fresh();
	assert.equal(watcher({}).form, 2);
	await configure(none, body({codec: 'avc1.64002a', plain: true, instead: 'hvc1'}), 1);
	assert.deepEqual([none.form, !!none.strongNo], [2, false]);
	delete globalThis.VideoDecoder;
});

// The full layer as a converter sends it (watch.js's `fullVideo`), in family `codec`.
const convertedIn = (codec, more = {}) => ({strongIn: codec !== H264, convertedIn: true,
	codec: codec === HEVC ? 'hvc1' : codec === AV1 ? 'av01' : 'avc1',
	fullVideo: {width: 1920, height: 1080, framerate: 60, kind: 'converted', codec, text: false},
	...more});

test('a watch says which strong codecs it takes: all it plays, but not after falling behind', () => {
	// At its best form, every strong codec the page plays.
	assert.equal(takesNow(watchLink()), AV1 | HEVC);
	// Behind on AV1, it takes HEVC only where its GPU decodes it: never another strong codec
	// for the CPU of a computer that could not keep up with one.
	const link = watchLink();
	fallBehind(link, 0);
	assert.deepEqual([link.form, link.slowOn], [2, AV1]);
	assert.equal(takesNow(link), 0, 'no GPU decoder known');
	setCaps(null, AV1 | HEVC);
	assert.equal(takesNow(link), HEVC);
	setCaps(null, AV1);
	assert.equal(takesNow(link), 0);
	// With pictures it may skip, none: strong codecs are never layered.
	setCaps(null, AV1 | HEVC);
	assert.equal(takesNow(watchLink({form: 3, slowOn: AV1})), 0);
	// Back at its best form it takes them all again, and a new fall starts afresh.
	Object.assign(link, {form: 1, codec: 'hvc1'});
	assert.equal(takesNow(link), AV1 | HEVC);
	fallBehind(link, 60000);
	assert.deepEqual([link.form, link.slowOn, takesNow(link)], [2, HEVC, AV1]);
	// A watch only barred from its share's codec takes the other the page plays, on the GPU
	// or not: its computer fell behind on nothing.
	setCaps(null);
	cannotDecode('av01');
	assert.equal(takesNow(watchLink()), HEVC);
	assert.equal(takesNow(watchLink({form: 2, strongNo: true})), HEVC);
	// A forwarded watch resting where it is sent the layer all the same takes none, nor does
	// any watch of a page that plays no strong codec.
	assert.equal(takesNow(watchLink({form: 0, forwarded: true, strongNo: true})), 0);
	cannotDecode('hvc1');
	assert.equal(takesNow(watchLink({form: 2})), 0);
});

test('a watch behind on a converter\'s strong layer gives that codec up before its form', () => {
	setCaps(null, AV1 | HEVC);
	const link = watchLink({caps: LAYERS | FORMS | CONVERTS});
	let now = fallBehind(link, 0);
	assert.equal(takesNow(link), HEVC);
	// A converter sends it HEVC, which it takes: it decodes that at form 2, and waiting for a
	// plain codec does not rest it.
	Object.assign(link, convertedIn(HEVC), {plainAt: now});
	assert.equal(declines(link), false);
	plainWait(link, now + PLAIN_WAIT_MS);
	assert.equal(link.form, 2);
	// Behind on that too: it stays at form 2 and takes no strong codec any more, so its
	// request brings H.264, and the HEVC still coming is turned away.
	now = fallBehind(link, now + 20000);
	assert.deepEqual([link.form, link.slowOn, takesNow(link)], [2, AV1 | HEVC, 0]);
	assert.deepEqual(link.slowAt, [], 'H.264 starts with a clean count');
	assert.equal(declines(link), true);
	// Behind on H.264 as well, it goes on down as ever.
	Object.assign(link, convertedIn(H264));
	fallBehind(link, now + 20000);
	assert.equal(link.form, 3);
	// A strong layer it did not say it takes (the share's own, still arriving) is no reason to
	// stay: at form 2 that falls to form 3 as before.
	const plain = watchLink({form: 2, slowOn: AV1, fullVideo: {codec: AV1, kind: 'strong'}});
	fallBehind(plain, 0);
	assert.equal(plain.form, 3);
});

test('a watch that asked for another codec decodes what still comes only where one is on its '
	+ 'way', () => {
	// Forwarded, from a source new enough to convert or pass the request on: it keeps
	// decoding the strong layer it plays until another codec comes.
	const strong = {fullVideo: {codec: AV1, kind: 'strong'}};
	const waiting = watchLink({form: 2, forwarded: true, caps: LAYERS | FORMS | CONVERTS,
		...strong});
	assert.deepEqual([awaits(waiting), declines(waiting)], [true, false]);
	// From the sharer or the relay, or an older source, it lets the layer go as before.
	assert.equal(declines(watchLink({form: 2, caps: LAYERS | FORMS | CONVERTS, ...strong})), true);
	assert.equal(declines(watchLink({form: 2, forwarded: true, ...strong})), true);
	// One whose page cannot play that codec has nothing to decode it with.
	cannotDecode('av01');
	assert.deepEqual([awaits(waiting), declines(waiting)], [false, true]);
});

test('a request says which strong codecs are taken, to a source that converts, never the relay',
	() => {
		const sent = [];
		const out = {readyState: 'open', send: (bytes) => sent.push([...bytes])};
		const link = watchLink({caps: LAYERS | FORMS | CONVERTS, accepted: true, dc: out});
		ask(link, true, 0, 0, 1000);
		assert.deepEqual(sent.at(-1), [2, 5, 0, 1 | ASK_AV1 | ASK_HEVC]);
		// For a viewer below that asks for a plain codec and takes only HEVC (direct.js's
		// `takenBelow`): what both take.
		ask(link, true, ASK_PLAIN, ASK_PLAIN, 3000, HEVC);
		assert.deepEqual(sent.at(-1), [2, 5, 0, ASK_PLAIN | ASK_HEVC]);
		ask(link, true, ASK_PLAIN, ASK_PLAIN, 5000, 0);
		assert.deepEqual(sent.at(-1), [2, 5, 0, ASK_PLAIN]);
		// Its own form: behind on AV1 with no GPU decoder for HEVC, it takes neither.
		link.form = 2;
		link.slowOn = AV1;
		ask(link, true, 0, 0, 7000);
		assert.deepEqual(sent.at(-1), [2, 5, 0, ASK_PLAIN]);
		// A source that does not read the bits, and the relay, get the form alone.
		const old = watchLink({accepted: true, dc: out});
		ask(old, true, 0, 0, 1000);
		assert.deepEqual(sent.at(-1), [2, 5, 0, 1]);
		const relayed = watchLink({caps: LAYERS | FORMS | CONVERTS, accepted: true,
			ws: {readyState: 1, send: (bytes) => sent.push([...bytes])}});
		ask(relayed, true, 0, 0, 1000);
		assert.deepEqual(sent.at(-1), [2, 5, 0, 1]);
	});

test('a converted layer leaves a bar where it is, and tells the viewer what it was made from',
	async () => {
		// A browser with HEVC and no AV1, watching a share in AV1.
		cannotDecode('av01');
		globalThis.VideoDecoder = class {
			static async isConfigSupported(config) {
				return {supported: !config.codec.startsWith('av01')};
			}

			configure() { this.state = 'configured'; }

			close() { this.state = 'closed'; }
		};
		const body = (video) => new TextEncoder().encode(JSON.stringify({video: {width: 1920,
			height: 1080, framerate: 60, ...video}, audio: null, epoch: 0}));
		const link = listed(watchLink({fullScreen: true, layer: 0, codec: 'avc1', strongIn: false,
			forwarded: true, caps: LAYERS | FORMS | CONVERTS, queue: [], sounds: [],
			audioKey: '', stash: [null, null]}));
		configure(link, body({codec: 'av01.0.09M.08', hint: 'text'}), 1, STRONG);
		assert.deepEqual([link.form, link.strongNo, link.layer], [2, true, 0]);
		assert.deepEqual(link.fullVideo, {width: 1920, height: 1080, framerate: 60, kind: 'strong',
			codec: AV1, text: true});
		assert.equal(takesNow(link), HEVC);
		// A converter makes HEVC of it: the watch plays that at form 2, still barred from the
		// share's own codec, and its page says what it gets and why.
		await configure(link, body({codec: 'hvc1.1.6.L123.B0', converted: true, from: 'av01'}), 1,
			STRONG);
		assert.deepEqual([link.form, link.strongNo, link.layer, link.codec, link.convertedFor],
			[2, true, 1, 'hvc1', 'av01']);
		assert.equal(link.fullVideo.kind, 'converted');
		assert.deepEqual(lowered(link), {what: 'converted', cause: 'browser', codec: 'av01',
			to: 'hvc1'});
		// H.264 from a converter says the same of itself.
		await configure(link, body({codec: 'avc1.64002a', converted: true, from: 'av01'}), 1);
		assert.deepEqual(lowered(link), {what: 'converted', cause: 'browser', codec: 'av01',
			to: 'avc1'});
		// The share itself moving to HEVC lifts the bar.
		await configure(link, body({codec: 'hvc1.1.6.L123.B0'}), 1, STRONG);
		assert.deepEqual([link.form, link.strongNo, link.convertedFor], [1, false, '']);
		assert.equal(lowered(link), null);
		// A computer that fell behind is told so, with the codec an HEVC share was made from.
		const slow = watchLink({fullScreen: true, form: 2, ...convertedIn(H264),
			convertedFor: 'hvc1'});
		assert.deepEqual(lowered(slow), {what: 'converted', cause: 'behind', codec: 'hvc1',
			to: 'avc1'});
		delete globalThis.VideoDecoder;
	});

test('a decoder waiting for pictures the page still holds is not one that fell behind', () => {
	globalThis.EncodedVideoChunk = class { constructor(init) { Object.assign(this, init); } };
	const decoded = [], closed = [];
	const decoder = {state: 'configured', decodeQueueSize: 12,
		decode: (chunk) => decoded.push(chunk)};
	const picture = new Uint8Array(12);
	const held = (count) => Array.from({length: count}, (unused, at) => ({
		close: () => closed.push(at)}));
	const plain = {codec: 'avc1', strongIn: false, videoDecoder: decoder};
	// A GPU's decoder lends a few pictures at a time and stops until one comes back. With ten
	// waiting their turn to play, the pictures in its queue are the page's doing: they are
	// decoded all the same, and count against nobody.
	assert.equal(HELD_FREE, 2);
	const waiting = watchLink({...plain, queue: held(10)});
	for (let count = 0; count < SLOW_TIMES + 2; count++) {
		handle(waiting, 2, FULL | KEY, picture);
	}
	assert.equal(decoded.length, SLOW_TIMES + 2);
	assert.deepEqual([waiting.form, waiting.slowAt, waiting.needKey], [1, [], false]);
	// With next to nothing decoded to show, the same queue is a decoder that cannot keep up.
	const starved = watchLink({...plain, queue: held(1)});
	for (let count = 0; count < SLOW_TIMES; count++) {
		starved.needKey = false;
		handle(starved, 2, FULL | KEY, picture);
	}
	assert.equal(starved.form, 3);
	assert.equal(decoded.length, SLOW_TIMES + 2, 'none of those was decoded');
	// More in all than the queues were made to hold: the oldest decoded picture goes unseen,
	// as from a full queue, and the stream goes on.
	decoder.decodeQueueSize = FULL_QUEUE - 9;
	const flooded = watchLink({...plain, queue: held(10)});
	handle(flooded, 2, FULL | KEY, picture);
	assert.deepEqual([flooded.queue.length, closed, flooded.needKey, flooded.slowAt],
		[9, [0], false, []]);
	assert.equal(decoded.length, SLOW_TIMES + 3);
	// A test's feigned queue is a decoder that fell behind, whatever the page holds.
	decoder.decodeQueueSize = 0;
	globalThis.__hywtMediaDecodeQueue = 100;
	const feigned = watchLink({...plain, queue: held(10)});
	handle(feigned, 2, FULL | KEY, picture);
	assert.deepEqual([feigned.needKey, feigned.slowAt.length], [true, 1]);
	delete globalThis.__hywtMediaDecodeQueue;
	delete globalThis.EncodedVideoChunk;
});

test('a strong layer back after the watch had what it asked for is waited out afresh',
	async () => {
		// A browser with HEVC and no AV1, under a converter, on a share in AV1.
		cannotDecode('av01');
		globalThis.VideoDecoder = class {
			static async isConfigSupported(config) {
				return {supported: !config.codec.startsWith('av01')};
			}

			configure() { this.state = 'configured'; }

			close() { this.state = 'closed'; }
		};
		const body = (video) => new TextEncoder().encode(JSON.stringify({video: {width: 1920,
			height: 1080, framerate: 60, ...video}, audio: null, epoch: 0}));
		const link = listed(watchLink({fullScreen: true, layer: 0, codec: 'avc1', strongIn: false,
			forwarded: true, caps: LAYERS | FORMS | CONVERTS, queue: [], sounds: [],
			audioKey: '', stash: [null, null], accepted: true,
			dc: {readyState: 'open', send: () => {}}}));
		configure(link, body({codec: 'av01.0.09M.08'}), 1, STRONG, 900);
		ask(link, true, 0, 0, 1000);
		assert.deepEqual([link.form, link.plainAt], [2, 1000]);
		await configure(link, body({codec: 'hvc1.1.6.L123.B0', converted: true, from: 'av01'}), 1,
			STRONG, 1200);
		ask(link, true, 0, 0, 30000);
		assert.equal(link.form, 2);
		// A minute on its converter stops, and what its source passes on is the share's own AV1
		// again: its request for another codec has yet to climb to the sharer, so the five
		// seconds run from now, not from when it first asked.
		configure(link, body({codec: 'av01.0.09M.08'}), 1, STRONG, 61000);
		ask(link, true, 0, 0, 61300);
		assert.deepEqual([link.form, link.plainAt], [2, 61000]);
		ask(link, true, 0, 0, 61000 + PLAIN_WAIT_MS - 1);
		assert.equal(link.form, 2);
		// The same layer configured again (the sharer's encoder restarted) starts no new wait.
		configure(link, body({codec: 'av01.0.09M.08', hint: 'text'}), 1, STRONG, 64000);
		assert.equal(link.plainAt, 61000);
		ask(link, true, 0, 0, 61000 + PLAIN_WAIT_MS);
		assert.equal(link.form, 0, 'five seconds of it still rest the watch');
		delete globalThis.VideoDecoder;
	});

test('at half the frame rate droppable pictures are skipped before decoding', () => {
	const decoded = [];
	globalThis.EncodedVideoChunk = class { constructor(init) { Object.assign(this, init); } };
	const decoder = {state: 'configured', decodeQueueSize: 0, decode: (chunk) => decoded.push(chunk)};
	const link = watchLink({form: ASK_STEPPED, codec: 'avc1', strongIn: false, layered: true,
		videoDecoder: decoder});
	const picture = new Uint8Array(12);
	handle(link, 2, FULL | KEY, picture);
	handle(link, 2, FULL | DROPPABLE, picture);
	handle(link, 2, FULL, picture);
	assert.deepEqual(decoded.map((chunk) => chunk.type), ['key', 'delta']);
	assert.equal(link.skipped, 1);
	assert.equal(link.needKey, false, 'a skipped picture asks for no keyframe');
	// Back at form 2 they decode again at once.
	link.form = 2;
	handle(link, 2, FULL | DROPPABLE, picture);
	assert.equal(decoded.length, 3);
	// A strong full layer this watch turned away is not decoded.
	Object.assign(link, {strongIn: true});
	handle(link, 2, FULL, picture);
	assert.equal(decoded.length, 3);
	assert.equal(link.needKey, true);
	// A forwarded watch resting at form 0 is sent the layer all the same, and decodes it as at
	// form 3; one whose source moves it by its request lets it go.
	Object.assign(link, {strongIn: false, form: 0, forwarded: true});
	assert.equal(declines(link), false);
	handle(link, 2, FULL | KEY, picture);
	handle(link, 2, FULL | DROPPABLE, picture);
	assert.equal(decoded.length, 4);
	assert.equal(link.skipped, 2);
	link.forwarded = false;
	assert.equal(declines(link), true);
	handle(link, 2, FULL | KEY, picture);
	assert.equal(decoded.length, 4);
	delete globalThis.EncodedVideoChunk;
});

test('a viewer is told what it gets less than it could, and why', () => {
	const seen = (more) => lowered(watchLink({fullScreen: true, plainIn: false, layered: false,
		...more}));
	// Its page does not want the full layer, or it is not a watch: nothing to tell.
	assert.equal(seen({fullScreen: false, form: 0}), null);
	assert.equal(lowered({role: 'share', fullScreen: true, form: 0}), null);
	// The full layer refused for good, or the world layer for a rest, at its picture's height:
	// 720 until the world layer's configuration says.
	const small = (cause, height = 720) => ({what: 'small', cause, height});
	assert.deepEqual(seen({fullRefused: true}), small('browser'));
	assert.deepEqual(seen({form: 0, behind: [2, 3, 0]}), small('behind'));
	assert.deepEqual(seen({form: 0}), small('behind'));
	assert.deepEqual(seen({form: 0, worldHeight: 540}), small('behind', 540));
	setPlainOnly(true);
	assert.deepEqual(seen({form: 0}), small('browser'));
	assert.deepEqual(seen({form: 0, behind: [0]}), small('behind'));
	resetForms();
	// A forwarded watch at form 0 decodes what it is sent as at form 3.
	assert.deepEqual(seen({form: 0, forwarded: true, layered: true}),
		{what: 'half', cause: 'behind'});
	assert.equal(seen({form: 0, forwarded: true}), null);
	// Sent only the world layer, since nobody in its branch wants the full one, it rests there
	// like any other.
	const under = {form: 0, forwarded: true, layer: 0};
	assert.deepEqual(seen(under), small('behind'));
	assert.deepEqual(seen({...under, strongNo: true}), small('browser'));
	assert.deepEqual(seen({...under, strongNo: true, behind: [2, 3, 0]}), small('behind'));
	// Half the frame rate, only on a layered full layer.
	assert.deepEqual(seen({form: 3, layered: true}), {what: 'half', cause: 'behind'});
	assert.equal(seen({form: 3, layer: 0, layered: true}), null);
	// H.264 for everyone because of this page: a held strong plan, with the codec it would be
	// in (AV1 where the watch was told nothing).
	const plain = (cause, codec = 'av01') => ({what: 'plain', cause, codec});
	assert.deepEqual(seen({form: 2, plainIn: true}), plain('behind'));
	assert.deepEqual(seen({form: 3, plainIn: true}), plain('behind'));
	assert.deepEqual(seen({form: 2, plainIn: true, plainFor: 'hvc1'}), plain('behind', 'hvc1'));
	// A watch barred from its share's strong codec is lowered by the browser, as is every watch
	// of a page that plays none.
	assert.deepEqual(seen({form: 2, plainIn: true, plainFor: 'hvc1', strongNo: true}),
		plain('browser', 'hvc1'));
	assert.deepEqual(seen({form: 0, strongNo: true}), small('browser'));
	setPlainOnly(true);
	assert.deepEqual(seen({form: 2, plainIn: true}), plain('browser'));
	resetForms();
	// Form 1, or form 2 on a share in H.264 anyway, costs nobody anything.
	assert.equal(seen({form: 1}), null);
	assert.equal(seen({form: 1, plainIn: true}), null);
	assert.equal(seen({form: 2}), null);
});

test('a watch notes the height of the world layer\'s picture from its configuration', async () => {
	globalThis.VideoDecoder = class {
		configure() { this.state = 'configured'; }
		close() { this.state = 'closed'; }
	};
	const link = listed(watchLink({fullScreen: true, form: 0, queue: [], sounds: [],
		audioKey: '', stash: [null, null]}));
	const body = (height) => new TextEncoder().encode(JSON.stringify({video: {
		codec: 'avc1.42e01f', width: height * 16 / 9, height, framerate: 30}, audio: null,
		epoch: 0}));
	await configure(link, body(720), 0);
	assert.equal(smallHeight(link), 720);
	await configure(link, body(540), 0);
	assert.deepEqual(lowered(link), {what: 'small', cause: 'behind', height: 540});
	// A full layer's configuration says nothing of the world layer's picture.
	link.form = 1;
	await configure(link, body(1080), 1);
	assert.equal(smallHeight(link), 540);
	assert.equal(smallHeight({}), 720);
	delete globalThis.VideoDecoder;
});
