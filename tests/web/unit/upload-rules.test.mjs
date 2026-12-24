// What counts as a page's uplink being short, and what it does about it (capacity.js), and how the
// upload check reads its answers (upload-check.js): each time and limit at the moment it starts to
// hold and the one before. capacity.test.mjs and upload-check.test.mjs play whole shortages and
// whole checks.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 1000000;
performance.now = () => clock;

const {
	AGAIN, APART_MS, BREAK_MS, CALM_MS, CALM_TIMES, CONFIRM_MS, FADE, MAX_CALM_MS, NEW_MS, NOMINAL,
	OUT_FADE, OVER_KEEP_MS, OVER_MS, QUICK_MS, SAFE, STEADY, TRIAL_MS, bucket, calmed, carrying, checked,
	eased, entryUpload, fine, fineOf, forget, meter, overloaded, page, shed, uploadFor, uploadOf,
} = await import('../../../web/js/engine/capacity.js');
const {TREE_MS} = await import('../../../web/js/engine/direct.js');
const {sawWire} = await import('../../../web/js/engine/peers.js');
const {links} = await import('../../../web/js/engine/state.js');
const {
	DOUBLE_MS, FAST, HIGH_MS, OVER, ROOM_MS, SIZE, SPAN_MOST_MS, SPAN_MS, START, TOP, WIRE_SIZE, arriving,
	inFlight, judge, paced, reading, settle, take,
} = await import('../../../web/js/engine/upload-check.js');

const MBIT = 1000000;
let ids = 100;
const link = (role, viewers, more = {}) => {
	const made = {id: ids++, role, state: 'live', peers: new Map(), directBytes: 0, bytes: 0, ...more};
	for (let i = 0; i < viewers; i++) {
		const id = ids++;
		made.peers.set(id, {id, open: true, behindAt: -Infinity, since: clock - 1e6,
			dc: {bufferedAmount: 0, readyState: 'open', send() {}, close() {}}});
	}
	links.set(made.id, made);
	return made;
};
const first = (made) => [...made.peers.values()][0];

afterEach(() => {
	links.clear();
	forget();
	sawWire(0, -Infinity);
	clock += 1e6;
});

// One window, `ms` long, in which `made` sent `bits`, its viewers `behind` or not.
const goes = (made, ms, bits, behind = true) => {
	clock += ms;
	made.directBytes += bits / 8;
	if (behind) for (const peer of made.peers.values()) peer.behindAt = clock - 1;
	meter(made);
};

test('a shortage counts from its first limited window, once it has lasted without a gap', () => {
	const run = (gaps) => {
		forget();
		const made = link('share', 2);
		goes(made, 1000, 0, false);
		for (const gap of gaps) goes(made, gap, 3 * MBIT);
		links.clear();
		return page.upload > 0;
	};
	assert.equal(run([1000, CONFIRM_MS - 1]), false);
	assert.equal(run([1000, CONFIRM_MS]), true);
	assert.equal(run([1000, APART_MS]), true, 'the next one may be this long after');
	assert.equal(run([1000, APART_MS + 1]), false, 'and no longer: a new run');
});

test('a new viewer\'s shortage counts within seconds, if it is that viewer\'s', () => {
	const run = ({joined = 0, gaps = [1000, 1000, QUICK_MS - 1000], before = 0, bits = 3 * MBIT, voice = false}) => {
		forget();
		const made = link('share', 2);
		goes(made, 1000, before, false);
		page.held = before;
		const other = link(voice ? 'share' : 'watch', 1, {voice});
		first(voice ? other : made).since = clock + gaps[0] - joined;
		for (const gap of gaps) goes(made, gap, bits * gap / 1000);
		links.clear();
		return page.upload > 0;
	};
	assert.equal(run({}), true);
	assert.equal(run({gaps: [1000, 1000, QUICK_MS - 1001]}), false);
	assert.equal(run({joined: NEW_MS}), true);
	assert.equal(run({joined: NEW_MS + 1}), false, 'it had been there too long');
	assert.equal(run({voice: true}), false, 'someone new to a voice is no copy of a picture');
	// Without a break: windows no more than BREAK_MS apart.
	assert.equal(run({gaps: [1000, BREAK_MS, 1000]}), true);
	assert.equal(run({gaps: [1000, BREAK_MS + 1, 1000]}), false);
	// An uplink that stalled carries next to nothing, and that is no measure.
	assert.equal(run({before: 12 * MBIT, bits: STEADY * 12 * MBIT}), true);
	assert.equal(run({before: 12 * MBIT, bits: STEADY * 12 * MBIT - 10000}), false);
});

test('what a page is seen to send', () => {
	const made = link('share', 2), [one] = made.peers.values();
	goes(made, 1000, 0, false);
	assert.equal(made.meter.at, clock);
	goes(made, 1000, 4 * MBIT, false);
	assert.equal(made.outBits, 4 * MBIT);
	goes(made, 2000, 4 * MBIT, false);
	assert.equal(made.outBits, 2 * MBIT, 'over the time that went by');
	// What still waits in a channel has not been sent, and counts once it goes.
	one.dc.bufferedAmount = 125000;
	one.lane = {bufferedAmount: 62500};
	one.pics = {bufferedAmount: 62500};
	goes(made, 1000, 4 * MBIT, false);
	assert.equal(made.outBits, 2 * MBIT);
	one.dc.bufferedAmount = one.lane.bufferedAmount = one.pics.bufferedAmount = 0;
	goes(made, 1000, 0, false);
	assert.equal(made.outBits, 2 * MBIT);
	delete one.dc;
	goes(made, 1000, MBIT, false);
	assert.equal(made.outBits, MBIT, 'one still connecting has nothing waiting');
	// Not twice in a tick.
	const {meter: last} = made;
	clock += TREE_MS - 1;
	meter(made);
	assert.equal(made.meter, last);
	clock += 1;
	meter(made);
	assert.notEqual(made.meter, last);
	// What reaches a watch, and the most of it lately.
	made.bytes += 500000;
	goes(made, 1000, 0, false);
	assert.deepEqual([made.inBits, made.inPeak], [4 * MBIT, 4 * MBIT]);
	goes(made, 1000, 0, false);
	assert.deepEqual([made.inBits, made.inPeak], [0, 4 * MBIT * OUT_FADE]);
	assert.doesNotThrow(() => meter({}), 'a link that serves nobody');
});

test('what the page\'s other links need is kept for them, and only theirs', () => {
	Object.assign(page, {upload: 20 * MBIT, held: 20 * MBIT, limitedAt: clock});
	const share = link('share', 1, {out: 4 * MBIT}), second = link('share', 1, {out: 2 * MBIT});
	const pass = link('watch', 1, {out: MBIT});
	link('watch', 0, {peers: undefined, out: 9 * MBIT});
	assert.equal(uploadFor(share), 20 * MBIT - 2 * MBIT / SAFE);
	assert.equal(uploadFor(second), 20 * MBIT - 4 * MBIT / SAFE);
	assert.equal(uploadFor(pass), 20 * MBIT - 6 * MBIT / SAFE);
	assert.equal(uploadFor({...pass, voice: true}), 0);
	delete second.out;
	assert.equal(uploadFor(share), 20 * MBIT, 'one that has sent nothing needs nothing');
	share.out = 40 * MBIT;
	assert.equal(uploadFor(pass), 1, 'never none, which would mean unmeasured');
	// A viewer let go takes its copy off at once.
	eased(share, 2);
	assert.deepEqual([share.out, share.easedAt], [20 * MBIT, clock]);
	const idle = link('share', 0, {out: 5, easedAt: 1});
	eased(idle, 0);
	assert.deepEqual([idle.out, idle.easedAt], [5, 1]);
});

test('one viewer falling behind is the uplink\'s doing only where nobody else kept up', () => {
	const run = (other) => {
		forget();
		const made = link('share', 1), beside = other && other();
		goes(made, 1000, 0, false);
		for (let at = 0; at <= CONFIRM_MS; at += 1000) {
			if (beside && beside.late) first(beside).behindAt = clock + 999;
			goes(made, 1000, 3 * MBIT);
		}
		links.clear();
		return page.upload > 0;
	};
	assert.equal(run(), true);
	assert.equal(run(() => link('watch', 1)), false);
	assert.equal(run(() => link('watch', 1, {late: true})), true);
	assert.equal(run(() => link('share', 1, {voice: true})), true, 'a voice keeps up with anything');
	assert.equal(run(() => link('watch', 0, {peers: undefined})), true, 'nor does one it only watches');
	assert.equal(run(() => link('watch', 0)), true);
});

test('what is held of a measure fades once a tick, for all the links', () => {
	const one = link('share', 2), two = link('watch', 2);
	Object.assign(page, {upload: 10 * MBIT, held: 10 * MBIT, runAt: clock - CONFIRM_MS, seenAt: clock,
		limitedAt: clock});
	for (const made of [one, two]) goes(made, 0, 0, false);
	clock += 1000;
	for (const made of [one, two]) {
		for (const peer of made.peers.values()) peer.behindAt = clock - 1;
		meter(made);
	}
	assert.equal(page.held, 10 * MBIT * FADE);
	assert.equal(page.fadedAt, clock);
});

test('a look that finds about the same makes the next one wait longer', () => {
	const at = (found, {beside = false, checks = true, ago = CALM_MS} = {}) => {
		Object.assign(page, {upload: 10 * MBIT, held: 10 * MBIT, calm: CALM_MS, checks,
			limitedAt: clock - ago});
		checked(found && found * MBIT, beside);
		return [page.upload / MBIT, page.calm / CALM_MS];
	};
	assert.deepEqual(at(10), [10, CALM_TIMES]);
	assert.deepEqual(at(null), [10, CALM_TIMES]);
	assert.deepEqual(at(10, {checks: false}), [10, 1]);
	assert.deepEqual(at(10, {ago: CALM_MS - 1}), [10, 1], 'one that was not due');
	assert.deepEqual(at(10 * AGAIN), [11.5, 1]);
	assert.deepEqual(at(11.49), [10, CALM_TIMES]);
	assert.deepEqual(at(10 / AGAIN), [10 / AGAIN, 1]);
	assert.deepEqual(at(8.7), [10, CALM_TIMES]);
	assert.deepEqual(at(5, {beside: true}), [10, CALM_TIMES], 'beside pictures less says nothing');
	assert.deepEqual(at(20, {beside: true}), [20, 1]);
	page.calm = MAX_CALM_MS;
	assert.equal(calmed(clock), false);
	page.limitedAt = clock - MAX_CALM_MS;
	assert.equal(calmed(clock), true);
	checked(null);
	assert.equal(page.calm, MAX_CALM_MS, 'and no longer than that');
	forget();
	assert.equal(calmed(clock), false, 'nothing measured');
	checked(5 * MBIT, true);
	assert.equal(page.upload, 0, 'nor is a first look beside pictures a measure');
	checked(Infinity, true);
	assert.deepEqual([page.upload, page.told, page.checks], [0, true, true], 'but a quick uplink is one');
	forget();
	page.lifting = true;
	checked(5 * MBIT);
	assert.deepEqual([page.upload, page.lifting], [5 * MBIT, false], 'what a check found is no lift');
	forget();
	checked(null);
	assert.deepEqual([page.told, page.checks], [false, false]);
	checked(Infinity);
	assert.deepEqual([page.upload, page.told, page.checks], [0, true, true]);
});

test('whether the page sends anyone a picture', () => {
	assert.equal(carrying(), false);
	link('share', 1, {voice: true});
	link('watch', 0, {peers: undefined});
	link('watch', 0);
	assert.equal(carrying(), false);
	const pass = link('watch', 1);
	assert.equal(carrying(), true);
	first(pass).open = false;
	assert.equal(carrying(), false);
});

test('an upload that is over adds up its spells, for as long as they belong together', () => {
	const made = link('share', 1);
	Object.assign(page, {upload: 10 * MBIT, held: 10 * MBIT, limitedAt: clock});
	const over = 9 * MBIT, under = 7 * MBIT, start = clock;
	const at = (ms, bits, alone) => overloaded(made, bits, start + ms, alone);
	assert.equal(at(0, over), false);
	assert.equal(at(OVER_MS - 1, over), false);
	assert.equal(at(OVER_MS, over), true);
	assert.equal(at(OVER_MS, 8 * MBIT), false, 'just within');
	assert.equal(made.overFor, 0, 'a spell that was acted on is over');
	assert.equal(made.overSince, 0);
	// Two of three seconds.
	at(10000, over);
	at(13000, under);
	assert.equal(made.overFor, 3000);
	at(20000, over);
	assert.equal(at(21999, over), false);
	assert.equal(at(22000, over), true);
	at(22000, under);
	// A minute within, and it starts anew: longer than a climb ever waits.
	at(30000, over);
	at(33000, under);
	at(33000 + OVER_KEEP_MS - 1, over);
	assert.equal(made.overFor, 3000);
	at(33000 + OVER_KEEP_MS - 1, under);
	at(33000 + 2 * OVER_KEEP_MS - 1, over);
	assert.equal(made.overFor, 0);
	// With another screen shared each spell is its own.
	at(500000, under);
	made.overFor = 4000;
	at(500000, over, false);
	assert.equal(made.overFor, 0);
	assert.equal(at(500000 + OVER_MS - 1, over, false), false);
	assert.equal(at(500000 + OVER_MS, over, false), true);
});

test('whom a page lets go when it carries too much', () => {
	const big = [[1], [2], [3]], rows = [
		['the one that brings fewest', [{tree: big}, {tree: [[1]]}, {tree: big}], 1],
		['of those the newest', [{since: 5}, {since: 9}, {since: 7}], 1],
		['however new one is that brings more', [{since: 5}, {tree: big, since: 9}], 0],
		['the first of two that came at once', [{since: 5}, {since: 5}], 0],
	];
	const gone = (peers, change = () => {}) => {
		Object.assign(page, {upload: MBIT, held: MBIT, limitedAt: clock, shedAt: -Infinity,
			failedAt: -Infinity});
		const made = link('watch', peers.length, {inBits: 3 * MBIT, shedSince: clock - OVER_MS});
		const list = [...made.peers.values()];
		list.forEach((peer, i) => Object.assign(peer, {tree: null, since: 0}, peers[i]));
		change(made);
		shed(made);
		links.clear();
		const left = list.findIndex((peer) => !made.peers.has(peer.id));
		return left < 0 ? null : left;
	};
	for (const [why, peers, expected] of rows) assert.equal(gone(peers), expected, why);
	assert.equal(gone([{tree: [[1]], since: 5}, {since: 9}]), 1, 'one that says nothing brings itself');
	assert.equal(gone([{tree: [[1], [2]], since: 9}, {since: 5}]), 1);
	const two = [{since: 1}, {since: 2}];
	// The time over starts anew once it was within its upload.
	const within = link('watch', 2, {inBits: 3 * MBIT, shedSince: clock - OVER_MS});
	Object.assign(page, {upload: 20 * MBIT, held: 20 * MBIT, limitedAt: clock});
	shed(within);
	assert.equal(within.shedSince, 0);
	links.clear();
	assert.equal(gone(two, (made) => { made.shedSince = clock - OVER_MS + 1; }), null);
	assert.equal(gone(two, (made) => { made.role = 'share'; }), null, 'a share makes moves instead');
	assert.equal(gone(two, () => { page.shedAt = clock - OVER_MS + 1; }), null, 'one at a time');
	assert.equal(gone(two, () => { page.shedAt = clock - OVER_MS; }), 1);
	// While the measure was being tried, the copy that was tried goes at once.
	const tried = (age, failed = 0) => gone([{since: clock - age, tree: big}, {since: 0}], (made) => {
		made.shedSince = 0;
		page.failedAt = clock - failed;
	});
	assert.equal(tried(TRIAL_MS - 1), 0);
	assert.equal(tried(TRIAL_MS), null);
	assert.equal(tried(0, OVER_MS - 1), 0);
	assert.equal(tried(0, OVER_MS), null);
	assert.equal(gone([{since: clock - 5}, {since: clock - 3}, {since: clock - 4}], (made) => {
		made.shedSince = 0;
		page.failedAt = clock;
	}), 1, 'the newest of those');
});

test('an upload in a report is rounded down, and never to nothing', () => {
	assert.deepEqual([0, 1, 1e6, 2e6 - 1, 2e6, 32e6, 64e6, 1e9].map(bucket), [0, 1, 1, 1, 2, 6, 7, 7]);
	assert.deepEqual([0, 1, 7].map((k) => uploadOf(k << 3)), [0, 1e6, 64e6]);
	assert.deepEqual([0, 1, 1e5, 2e5, 1e12].map(fine), [0, 1, 1, 21, 255]);
	assert.deepEqual([0, 1, 21, 41].map(fineOf), [0, 1e5, 2e5, 4e5]);
	assert.equal(entryUpload([1, 0, 0, 2 << 3]), 2e6);
	assert.equal(entryUpload([1, 0, 0, 2 << 3, 0, 0, 0, 0, 0, 41]), 4e5);
});

// The upload check. Words that say `bits` a second arrived from `from` to `to` ms after the first,
// one each `gap` ms, every message `late` ms behind the soonest.
const bytesAt = (bits, ms) => bits / 8000 * ms / WIRE_SIZE * SIZE;
const heard = (state, bits, to, {late = 0, gap = 10, trip = 40, lost = 0} = {}) => {
	const [from, had] = state.heard[state.heard.length - 1];
	for (let ms = from + gap; ms <= to; ms += gap) {
		const bytes = had + bytesAt(bits, ms - from);
		take(state, 5000 + ms - late + trip, bytes, ms, 5000 + ms - late, bytes / SIZE + lost);
	}
	return state;
};

test('what the words of a check say of the messages', () => {
	const state = reading();
	take(state, 1040, SIZE, 0, 1000, 1);
	assert.deepEqual([state.trip, state.least, state.late, state.lost], [40, -1000, 0, 0]);
	take(state, 1080, 3 * SIZE, 30, 1010, 3);
	assert.deepEqual([state.trip, state.late, state.since], [40, 20, Infinity]);
	take(state, 1090, 4 * SIZE, 50, 1020, 4);
	assert.deepEqual([state.late, state.since], [HIGH_MS / 2, 50], 'late from here on');
	take(state, 1100, 5 * SIZE, 70, 1030, 5);
	assert.equal(state.since, 50);
	take(state, 1110, 6 * SIZE, 71, 1050, 6);
	assert.equal(state.since, Infinity, 'and no longer');
	// A word that says nothing new, or comes out of turn, is nothing.
	const {length} = state.heard;
	take(state, 1111, 6 * SIZE, 80, 1051, 6);
	take(state, 1111, 7 * SIZE, 60, 1051, 7);
	assert.equal(state.heard.length, length);
	take(state, 1040, 7 * SIZE, 90, 1060, 7);
	assert.equal(state.trip, 0, 'a clock that is off makes no trip shorter than none');
});

test('a lost message spoils a check only where no queue explains it', () => {
	const told = (late, lost, then) => {
		const state = reading();
		take(state, 1040, SIZE, 0, 1000, 1);
		take(state, 1050, 2 * SIZE, 10 + late, 1010, 2 + lost);
		if (then !== undefined) take(state, 1070, 3 * SIZE, 60 + then, 1060, 3 + lost);
		return state.spoiled;
	};
	assert.equal(told(0, 0), false);
	assert.equal(told(0, 1), true);
	assert.equal(told(HIGH_MS / 2, 1), false, 'a full queue drops some');
	assert.equal(told(HIGH_MS / 2 - 1, 1), true);
	assert.equal(told(HIGH_MS / 2, 1, HIGH_MS / 2), false);
	assert.equal(told(HIGH_MS / 2, 1, HIGH_MS / 4), false);
	assert.equal(told(HIGH_MS / 2, 1, HIGH_MS / 4 - 1), true, 'then the queue went away');
});

test('what a check makes of the uplink', () => {
	const said = (bits, to, options) => judge(heard(reading(), bits, to, options));
	assert.equal(judge(reading()), 0);
	assert.equal(said(FAST * 1.01, SPAN_MS), Infinity);
	assert.equal(said(FAST * 1.01, SPAN_MS - 10), 0, 'over a whole span');
	assert.equal(said(FAST * 0.99, 2 * SPAN_MS), 0, 'as fast as it was sent says nothing');
	// Late for a whole span, at the same rate as the span before.
	const slow = (late, more = {}) => {
		const state = heard(reading(), 3 * MBIT, 10);
		return heard(state, more.first || 3 * MBIT, 100, {late}).heard.length
			&& judge(heard(state, 3 * MBIT, more.to || 200, {late}));
	};
	assert.ok(Math.abs(slow(HIGH_MS / 2) - 3 * MBIT) < 0.02 * MBIT);
	assert.equal(slow(HIGH_MS / 2 - 1), 0);
	const steps = (before, now) => {
		const state = heard(reading(), before, 10);
		heard(state, before, SPAN_MS, {late: HIGH_MS});
		return judge(heard(state, now, 2 * SPAN_MS, {late: HIGH_MS}));
	};
	assert.ok(steps(3 * MBIT, 3.7 * MBIT));
	assert.equal(steps(3 * MBIT, 3.8 * MBIT), 0, 'it still rises');
	assert.ok(steps(3.7 * MBIT, 3 * MBIT));
	assert.equal(steps(3.8 * MBIT, 3 * MBIT), 0);
	// Over long trips a span is two of them, up to SPAN_MOST_MS.
	assert.equal(said(FAST * 1.01, 190, {trip: 100}), 0);
	assert.equal(said(FAST * 1.01, 200, {trip: 100}), Infinity);
	assert.equal(said(FAST * 1.01, SPAN_MOST_MS - 10, {trip: 400}), 0);
	assert.equal(said(FAST * 1.01, SPAN_MOST_MS, {trip: 400}), Infinity);
});

test('what a check that ran out of time makes of it', () => {
	const said = (bits, options) => settle(heard(reading(), bits, 100, options));
	assert.equal(said(NOMINAL * 1.01), Infinity, 'it kept up with more than anyone is counted on for');
	assert.equal(said(NOMINAL * 0.99), null);
	assert.equal(said(NOMINAL * 1.01, {late: 0, trip: 400}), Infinity);
	const late = heard(heard(reading(), 12 * MBIT, 10), 12 * MBIT, 100, {late: HIGH_MS});
	assert.equal(settle(late), null, 'nor one that was late for all of the last span');
	const lately = heard(heard(reading(), 12 * MBIT, 60), 12 * MBIT, 100, {late: HIGH_MS});
	assert.equal(settle(lately), Infinity, 'but for a moment');
	const known = heard(heard(reading(), 3 * MBIT, 10), 3 * MBIT, 200, {late: HIGH_MS});
	assert.ok(Math.abs(settle(known) - 3 * MBIT) < 0.02 * MBIT);
});

test('how fast a check sends, and how much it has on the way', () => {
	const none = reading();
	assert.equal(paced(none, START, DOUBLE_MS), 2 * START);
	assert.equal(paced(none, TOP, DOUBLE_MS), TOP);
	const far = heard(reading(), 3 * MBIT, 100, {trip: 100});
	assert.equal(paced(far, START, 120), 2 * START, 'no sooner than the last was heard of');
	const late = heard(heard(reading(), 4 * MBIT, 10), 4 * MBIT, 200, {late: HIGH_MS});
	assert.ok(Math.abs(paced(late, TOP, 5) - 4 * MBIT * OVER) < 0.03 * MBIT, 'just over what arrives');
	assert.ok(Math.abs(arriving(late) - 4 * MBIT) < 0.02 * MBIT);
	const almost = heard(heard(reading(), 4 * MBIT, 10), 4 * MBIT, 200, {late: HIGH_MS - 1});
	assert.equal(paced(almost, START, DOUBLE_MS), 2 * START);
	const crawl = heard(heard(reading(), 1000, 10), 1000, 200, {late: HIGH_MS});
	assert.equal(paced(crawl, TOP, 5), START / 4, 'nor slower than that');
	assert.equal(inFlight(none), START / 8000 * 2 * ROOM_MS);
	assert.ok(Math.abs(inFlight(late) - 4 * MBIT / 8000 * (40 + ROOM_MS)) < 400);
});
