// A watch's forms (watch.js): the full layer as sent, in H.264, at half the frame rate, or not
// at all for a rest, stepped down when the decoder falls behind and up again after each rest,
// the request each form makes, and what the viewer is told of it (`lowered`). Every step takes
// the clock it is given.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {
	ASK_IF, ASK_STEPPED, DROPPABLE, FORMS, FULL, KEY, LAYERS, links,
} from '../../../web/js/engine/state.js';
import {
	HELD_MS, PLAIN_WAIT_MS, REST_MOST_MS, REST_MS, SLOW_MS, SLOW_TIMES, WATCHED_GRACE_MS, ask,
	configure, declines, freshLadder, handle, isPlainOnly, judged, lowered, pageFocused,
	pageWatched, plainWait,
	request, resetForms, restore, rested, setPlainOnly, slowDecode, smallHeight, watchedFor,
} from '../../../web/js/engine/watch.js';

const SECOND = 1000, MINUTE = 60000;
// A watch's ladder fields as watch.js's `watcher` starts them, on a source offering FORMS and
// decoding a strong full layer.
const watchLink = (more = {}) => ({role: 'watch', form: isPlainOnly() ? 2 : 1, ...freshLadder(),
	behind: [], slowAt: [], fullRefused: false, plainAt: 0,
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
	// Climbing goes on while the page is hidden.
	pageWatched(false);
	const resting = watchLink({form: 0, upAt: 1});
	rested(resting, 1);
	assert.equal(resting.form, 3);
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
	// On AV1: H.264 while out of focus, then AV1 again at once when focus comes back.
	const strong = listed(watchLink());
	// On H.264: half the rate while at the window (proven), then the world layer while out of
	// focus, which a return takes back to half the rate and no higher.
	const plain = listed(watchLink({codec: 'avc1', strongIn: false}));
	let now = fallBehind(plain, 0);
	assert.equal(plain.form, 3);
	pageFocused(false, now + SECOND);
	now = fallBehind(strong, now + 2 * SECOND);
	now = fallBehind(plain, now + 100);
	assert.deepEqual([strong.form, plain.form], [2, 0]);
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
	const link = listed(watchLink());
	pageFocused(false, 0);
	let now = fallBehind(link, SECOND);
	now = fallBehind(link, now + 100);
	assert.deepEqual([link.form, link.returnForm], [3, 1]);
	pageFocused(true, now + SECOND);
	assert.equal(link.form, 1);
});

test('a proven form left again out of focus soon after its retry is not tried on return', () => {
	const link = listed(watchLink());
	let now = fallBehind(link, 0);
	// Back at AV1 by the usual timing, then out of focus and behind again within HELD_MS.
	now = link.tryAt[1];
	rested(link, now);
	pageFocused(false, now + SECOND);
	now = fallBehind(link, now + MINUTE);
	assert.deepEqual([link.form, link.proven[1], link.returnForm], [2, true, -1]);
	assert.equal(link.tryAt[1] - now, 2 * REST_MS, 'a retry that failed');
	pageFocused(true, now + SECOND);
	assert.deepEqual([link.form, link.climbed], [2, false]);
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
	assert.deepEqual([link.form, link.proven[1], link.returnForm], [2, false, 1]);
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
	assert.deepEqual([link.form, link.returnForm, link.slowAt], [2, 1, []]);
	now = now + 2 * MINUTE;
	pageFocused(true, now);
	assert.equal(link.form, 1);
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
	// A climb short of the return form keeps it.
	now = fallBehind(link, now + HELD_MS + 2 * SECOND);
	now = fallBehind(link, now + 100);
	now = fallBehind(link, now + 100);
	assert.deepEqual([link.form, link.returnForm], [0, 1]);
	rested(link, now + REST_MS);
	assert.deepEqual([link.form, link.returnForm], [3, 1]);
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
	assert.equal(plain.form, 2);
	fallBehind(plain, 4 * MINUTE);
	assert.deepEqual([plain.form, plain.returnForm], [3, 1]);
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

test('a strong configuration this browser cannot decode takes the page to H.264', async () => {
	globalThis.VideoDecoder = {isConfigSupported: async () => ({supported: false})};
	const body = (codec) => new TextEncoder().encode(JSON.stringify({video: {codec, width: 2560,
		height: 1440, framerate: 60}}));
	const link = listed(watchLink({layer: 0, codec: 'avc1', strongIn: false}));
	await configure(link, body('av01.0.13M.08'), 1);
	assert.equal(isPlainOnly(), true);
	assert.equal(link.fullRefused, false);
	assert.equal(link.strongIn, true);
	resetForms();
	// From a source without FORMS, or an H.264 one, it is refused for this watch for good.
	const old = listed(watchLink({layer: 0, caps: LAYERS}));
	await configure(old, body('av01.0.13M.08'), 1);
	assert.deepEqual([isPlainOnly(), old.fullRefused], [false, true]);
	const big = listed(watchLink({layer: 0}));
	await configure(big, body('avc1.42e033'), 1);
	assert.deepEqual([isPlainOnly(), big.fullRefused], [false, true]);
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
	// Half the frame rate, only on a layered full layer.
	assert.deepEqual(seen({form: 3, layered: true}), {what: 'half', cause: 'behind'});
	assert.equal(seen({form: 3, layer: 0, layered: true}), null);
	// H.264 for everyone because of this page: a held strong plan.
	assert.deepEqual(seen({form: 2, plainIn: true}), {what: 'plain', cause: 'behind'});
	assert.deepEqual(seen({form: 3, plainIn: true}), {what: 'plain', cause: 'behind'});
	setPlainOnly(true);
	assert.deepEqual(seen({form: 2, plainIn: true}), {what: 'plain', cause: 'browser'});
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
