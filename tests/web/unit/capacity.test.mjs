// One upload measure for the whole page: what a page's links send is counted together, each
// link is left what the others do not need, and a measure is neither made on one slow viewer's
// word, nor on one hiccup, nor kept for ever.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 1000;
performance.now = () => clock;

const {
	APART_MS, CALM_MS, CALM_TIMES, CONFIRM_MS, FADE, MAX_CALM_MS, NEW_MS, NOMINAL, OVER_MS,
	OVER_KEEP_MS, QUICK_MS, SAFE, TOP, TRIAL_MS, checked, fine, forget, guessing, holds, meter,
	overloaded, page, rated, shed, sureFor, uploadFor, uploadOf,
} = await import('../../../web/js/engine/capacity.js');
const {
	BALANCE, GUESS, LEAVE, PLAN_MS, SAID, TAKES, TREE_MS, TRIAL, WAIT_MS, WORLD_BITS, accepting,
	admit, demote, dropPeer, layerState, readTree, sendsAll, sendsEach, treeBytes,
} = await import('../../../web/js/engine/direct.js');
const {converted} = await import('../../../web/js/engine/convert.js');
const {forwarders, route, soon} = await import('../../../web/js/engine/joins.js');
const {sawWire} = await import('../../../web/js/engine/peers.js');
const {CONVERTS, links} = await import('../../../web/js/engine/state.js');

const MBIT = 1000000;
let ids = 100;
// A link serving `viewers` open viewers, as direct.js keeps one.
const link = (role, viewers, more = {}) => {
	// `caps`: its source reads balance reports (direct.js's BALANCE and MOVES).
	const made = {id: ids++, role, state: 'live', peers: new Map(), directBytes: 0, bytes: 0,
		reached: true, heardAt: clock, caps: 12, ...more};
	for (let i = 0; i < viewers; i++) {
		const id = ids++;
		made.peers.set(id, {id, open: true, behindAt: -Infinity, since: clock - NEW_MS - TREE_MS, sent: [],
			dc: {bufferedAmount: 0, readyState: 'open', send(bytes) { this.sent.push(bytes); },
				sent: [], close() {}}});
	}
	links.set(made.id, made);
	return made;
};
// A second goes by in which each link drained `bits` (its viewers `behind` or not) and, for a
// forwarder, got `bits` over its viewers from its own source.
const second = (...windows) => {
	clock += TREE_MS;
	for (const [made, bits, behind] of windows) {
		made.directBytes += bits / 8;
		made.bytes += made.peers.size ? bits / 8 / made.peers.size : 0;
		if (behind) for (const peer of made.peers.values()) peer.behindAt = clock - 1;
	}
	for (const [made] of windows) meter(made);
};
// The shortage lasts: CONFIRM_MS of such seconds, after which the next limited one counts.
const lasting = (...windows) => {
	for (let at = 0; at < CONFIRM_MS; at += TREE_MS) second(...windows);
};

// `made`'s viewers were all taken just now.
const joined = (made) => {
	for (const peer of made.peers.values()) peer.since = clock;
};

afterEach(() => {
	links.clear();
	forget();
	sawWire(0, -Infinity);
});

test('everything a page sends is measured as one upload', () => {
	const share = link('share', 2), pass = link('watch', 1);
	second([share, 0], [pass, 0]);
	second([share, 3 * MBIT], [pass, MBIT]);
	assert.equal(page.upload, 0, 'unmeasured while everyone keeps up');
	assert.equal(uploadFor(share), 0);
	// The share's viewers all fall behind: the uplink carried what both links sent together.
	lasting([share, 3 * MBIT, true], [pass, MBIT]);
	assert.equal(page.upload, 0, 'not while it may be a hiccup');
	second([share, 3 * MBIT, true], [pass, MBIT]);
	assert.equal(page.upload, 4 * MBIT);
	// The page's own share comes first, and the stream it passes on gets what is left within
	// SAFE of the whole: 4 less the share's 3 as SAFE of themselves.
	assert.equal(uploadFor(share), 4 * MBIT);
	assert.equal(uploadFor(pass), 4 * MBIT - 3 * MBIT / SAFE);
	// A voice is never held back, though what it sends counts against the rest.
	const voice = link('share', 3, {voice: true});
	second([share, 3 * MBIT], [pass, MBIT], [voice, 0]);
	second([share, 3 * MBIT], [pass, MBIT], [voice, 200000]);
	assert.equal(page.upload, 4200000, 'the page was seen to send that much more');
	assert.equal(uploadFor(voice), 0);
	assert.equal(uploadFor(share), 4200000 - 200000 / SAFE);
	assert.equal(uploadFor(pass), 4200000 - 3200000 / SAFE);
	assert.ok(!holds(uploadFor(pass), MBIT), 'the passed-on stream no longer fits within SAFE');
});

test('a forwarder tells its source what the page has left for that stream', () => {
	const share = link('share', 2), pass = link('watch', 1);
	second([share, 0], [pass, 0]);
	lasting([share, 5 * MBIT, true], [pass, 3 * MBIT]);
	second([share, 5 * MBIT, true], [pass, 3 * MBIT]);
	assert.equal(page.upload, 8 * MBIT);
	// 8 Mbit/s measured, 5 of them the page's own share's: the report says 1 (1.75, what is
	// left once the share's 5 are kept within SAFE, rounded down to its bucket), not 8, and the
	// forwarder takes no third viewer of 3 Mbit/s.
	const flags = treeBytes(pass)[4 + 9];
	assert.equal(uploadOf(flags), MBIT);
	assert.equal(accepting(pass), false);
});

test('one slow viewer among others keeping up does not make the page weak', () => {
	const share = link('share', 2), pass = link('watch', 1);
	second([share, 0], [pass, 0]);
	for (let i = 0; i < 5; i++) second([share, 3 * MBIT], [pass, MBIT, true]);
	assert.equal(page.upload, 0);
	// Alone on the page, the same viewer is all there is to go by.
	links.delete(share.id);
	lasting([pass, MBIT, true]);
	second([pass, MBIT, true]);
	assert.equal(page.upload, 4 * MBIT * FADE, 'most of what the page sent before still counts');
});

test('an uplink that got worse for good is believed within seconds of that', () => {
	const share = link('share', 3);
	second([share, 0]);
	second([share, 12 * MBIT]);
	lasting([share, 6 * MBIT, true]);
	second([share, 6 * MBIT, true]);
	assert.equal(page.upload, 12 * MBIT * FADE, 'not at once: it carried 12 a moment ago');
	for (let i = 0; i < 8; i++) second([share, 6 * MBIT, true]);
	assert.equal(page.upload, 6 * MBIT);
});

test('a hiccup is not a measure, however often it comes, but a shortage that lasts is', () => {
	// A still desktop to two viewers: 2.75 Mbit/s planned each, 1.5 sent in all. Every few
	// minutes the uplink stalls for a few seconds and both fall behind (Dec 21).
	const share = link('share', 2);
	second([share, 0]);
	for (let hiccup = 0; hiccup < 5; hiccup++) {
		for (let i = 0; i < 4; i++) second([share, 0.2 * MBIT, true]);
		for (let at = 0; at < 3 * APART_MS; at += TREE_MS) second([share, 1.5 * MBIT]);
		assert.equal(page.upload, 0, `hiccup ${hiccup}: unmeasured`);
	}
	assert.equal(page.held, 1.5 * MBIT, 'what was sent still counts');
	// Hiccups closer together are one shortage, and once it has lasted the uplink is weak.
	for (let i = 0; i < 2; i++) {
		for (let j = 0; j < 3; j++) second([share, MBIT, true]);
		for (let j = 0; j < 3; j++) second([share, MBIT]);
	}
	assert.equal(page.upload, 0, 'not before it has lasted');
	second([share, MBIT, true]);
	assert.equal(page.upload, 1.5 * MBIT * FADE);
});

test('a shortage that comes with a new viewer is that copy being too much, and counts soon', () => {
	const share = link('share', 2);
	second([share, 0]);
	joined(share);
	// Two copies of 6 Mbit/s asked of an uplink that carries 3.
	const began = clock + TREE_MS;
	for (let at = 0; at < QUICK_MS; at += TREE_MS) {
		second([share, 3 * MBIT, true]);
		assert.equal(page.upload, 0, 'not on its first seconds');
	}
	second([share, 3 * MBIT, true]);
	assert.equal(page.upload, 3 * MBIT);
	// What the page sends has been over since the shortage began, not since it was measured.
	assert.equal(overloaded(share, 6 * MBIT, clock), false);
	assert.equal(overloaded(share, 6 * MBIT, began + OVER_MS - 1), false);
	assert.equal(overloaded(share, 6 * MBIT, began + OVER_MS), true);
});

test('a share that steps down in time and climbs back too high is over for all of it', () => {
	const share = link('share', 2);
	checked(5 * MBIT);
	clock += OVER_MS + QUICK_MS;
	const rate = {high: 3 * MBIT, low: 2 * MBIT};
	const seconds = (bits, count, alone = true) => {
		let last;
		for (let i = 0; i < count; i++) {
			last = overloaded(share, bits * 2, clock += 1000, alone);
		}
		return last;
	};
	// Four seconds over, then the picture steps down, fits, and climbs back after a while.
	assert.equal(seconds(rate.high, 4), false);
	assert.equal(seconds(rate.low, 40), false);
	assert.equal(seconds(rate.high, 1), false);
	assert.equal(seconds(rate.high, 1), true, 'four seconds and one');
	// The move that made then counts from nothing, and so does a share that fitted for long.
	assert.equal(seconds(rate.low, 40), false);
	assert.equal(seconds(rate.high, 4), false);
	assert.equal(seconds(rate.low, OVER_KEEP_MS / 1000 + 1), false);
	assert.equal(seconds(rate.high, 4), false);
	// While others share too, each stretch counts by itself.
	assert.equal(seconds(rate.low, 40, false), false);
	assert.equal(seconds(rate.high, 4, false), false);
	assert.equal(seconds(rate.low, 40, false), false);
	assert.equal(seconds(rate.high, OVER_MS / 1000, false), false);
	assert.equal(seconds(rate.high, 1, false), true);
});

test('a forwarder lets a viewer it cannot carry go as soon', () => {
	const pass = link('watch', 1, {inBits: 3 * MBIT});
	second([pass, 0]);
	joined(pass);
	const began = clock + TREE_MS, [peer] = pass.peers.values();
	for (let at = 0; at <= QUICK_MS; at += TREE_MS) second([pass, 2.5 * MBIT, true]);
	shed(pass);
	assert.equal(pass.peers.size, 1);
	clock = began + OVER_MS;
	shed(pass);
	assert.equal(pass.peers.size, 0);
	assert.deepEqual(peer.dc.sent.map((bytes) => bytes[1]), [LEAVE]);
});

test('a converter counts each viewer at what it is sent, not every one at the conversion\'s', () => {
	// One viewer that takes the 3 Mbit/s stream as it comes and one it converts for, to 6: 9 of
	// the 12 it may send.
	const made = link('watch', 2, {inBits: 3 * MBIT, upstream: 1, layers: [{}, {strong: true}],
		conv: {state: 'ready', bitrate: 6 * MBIT - 160000, to: {codec: 'avc1.640028'}}});
	const [as, conv] = made.peers.values();
	Object.assign(as, {asked: 1, named: 1, takes: 1});
	Object.assign(conv, {asked: 2, named: 2, takes: 0});
	assert.deepEqual([as, conv].map((peer) => converted(made, peer)), [false, true]);
	assert.equal(sendsAll(made), 9 * MBIT);
	assert.equal(sendsAll(made, [conv]), 6 * MBIT);
	assert.equal(sendsEach(made), 6 * MBIT, 'the next one may need the conversion');
	Object.assign(page, {upload: 9 * MBIT / SAFE, held: 9 * MBIT / SAFE, limitedAt: clock});
	clock += OVER_MS;
	shed(made);
	clock += OVER_MS;
	shed(made);
	assert.equal(made.peers.size, 2, 'an upload that holds both keeps both');
	assert.equal(guessing(made), false);
	assert.equal(guessing(made, true), true);
	page.upload = page.held = 8 * MBIT / SAFE;
	shed(made);
	clock += OVER_MS;
	shed(made);
	assert.equal(made.peers.size, 1);
});

test('a stall, a broken run, or a shortage long after anyone came still has to last', () => {
	const share = link('share', 2);
	const start = () => {
		forget();
		second([share, 0]);
		joined(share);
		second([share, 1.5 * MBIT]);
	};
	// The uplink carries next to nothing for a while.
	start();
	for (let i = 0; i < 6; i++) second([share, 0.2 * MBIT, true]);
	assert.equal(page.upload, 0, 'a stall');
	// The viewers catch up in between.
	start();
	for (let i = 0; i < 2; i++) {
		for (let j = 0; j < 2; j++) second([share, 1.5 * MBIT, true]);
		for (let j = 0; j < 2; j++) second([share, 1.5 * MBIT]);
	}
	second([share, 1.5 * MBIT, true]);
	assert.equal(page.upload, 0, 'a broken run');
	// Nobody new for a while.
	start();
	for (let at = 0; at < NEW_MS; at += TREE_MS) second([share, 1.5 * MBIT]);
	for (let at = 0; at <= QUICK_MS; at += TREE_MS) second([share, 1.5 * MBIT, true]);
	assert.equal(page.upload, 0, 'no new copy to blame');
});

test('a page never measures more than its connections put on the wire', () => {
	const share = link('share', 2);
	second([share, 0]);
	const wired = (bits, behind) => {
		sawWire(3 * MBIT, clock + TREE_MS);
		second([share, bits, behind]);
	};
	// The channels gave up what waited too long, so they seem to drain twice the uplink.
	for (let at = 0; at <= CONFIRM_MS; at += TREE_MS) wired(6 * MBIT, true);
	assert.equal(page.upload, 3 * MBIT);
	wired(6 * MBIT);
	assert.equal(page.upload, 3 * MBIT, 'nor does a window that kept up raise it past that');
	// A browser that says nothing of it: what the channels drained, as before.
	clock += 5000;
	second([share, 30 * MBIT]);
	assert.equal(page.upload, 5 * MBIT);
});

test('a measure nothing confirms lifts, and waits longer once it proved right', () => {
	const share = link('share', 2);
	second([share, 0]);
	lasting([share, 4 * MBIT, true]);
	second([share, 4 * MBIT, true]);
	assert.equal(page.upload, 4 * MBIT);
	// Calm: the viewers keep up at a lower rate, and the measure stays for CALM_MS.
	for (let at = 0; at < CALM_MS - TREE_MS; at += TREE_MS) second([share, 2 * MBIT]);
	assert.equal(page.upload, 4 * MBIT);
	for (let i = 0; i < 10; i++) second([share, 2 * MBIT]);
	assert.ok(page.upload > 5 * MBIT && page.upload < 6 * MBIT, `lifted to ${page.upload}`);
	// No further than one more copy past what it carried: a viewer more, not a guess.
	const ceiling = (4 * MBIT + WORLD_BITS) / SAFE;
	for (let i = 0; i < 20; i++) second([share, 2 * MBIT]);
	assert.equal(page.upload, ceiling);
	// Tried again and found wanting: back to what it carries, and twice the wait.
	second([share, 4 * MBIT, true]);
	assert.equal(page.upload, 4 * MBIT);
	assert.equal(page.calm, CALM_MS * CALM_TIMES);
	for (let at = 0; at < CALM_MS * CALM_TIMES - TREE_MS; at += TREE_MS) second([share, 2 * MBIT]);
	assert.equal(page.upload, 4 * MBIT);
	// Left alone long enough it reaches that ceiling again and stays there.
	for (let i = 0; i < 600; i++) second([share, 2 * MBIT]);
	assert.equal(page.upload, ceiling);
	assert.ok(page.upload < TOP);
	assert.ok(page.calm <= MAX_CALM_MS);
});

test('an overloaded page lets go of one passed-on viewer at a time, never its own', () => {
	const share = link('share', 2), one = link('watch', 2), two = link('watch', 2);
	second([share, 0], [one, 0], [two, 0]);
	lasting([share, 4 * MBIT, true], [one, 2 * MBIT], [two, 2 * MBIT]);
	second([share, 4 * MBIT, true], [one, 2 * MBIT], [two, 2 * MBIT]);
	assert.equal(page.upload, 8 * MBIT);
	const left = () => [share, one, two].map((made) => made.peers.size);
	const all = [...one.peers.values(), ...two.peers.values()];
	const tend = () => {
		for (const made of [share, one, two]) shed(made);
	};
	tend();
	assert.deepEqual(left(), [2, 2, 2], 'not before it has lasted');
	clock += OVER_MS;
	tend();
	assert.deepEqual(left(), [2, 1, 2], 'one viewer goes');
	const gone = all.filter((peer) => !one.peers.has(peer.id) && !two.peers.has(peer.id));
	assert.deepEqual(gone.map((peer) => peer.dc.sent.map((bytes) => bytes[1])), [[LEAVE]],
		'told it is being let go');
	assert.equal(all.filter((peer) => !gone.includes(peer)).flatMap((peer) => peer.dc.sent).length,
		0, 'the ones that stay hear nothing');
	clock += OVER_MS - 1;
	tend();
	assert.deepEqual(left(), [2, 1, 2], 'the next waits to see what that freed');
	clock += 1;
	tend();
	assert.equal(left()[0], 2, 'the share keeps its own viewers');
	assert.equal(left()[1] + left()[2], 2);
});

// Links serving two viewers each, one taken long ago and one `ago` ms before a limited window
// that comes once the page's measure has lifted (`lifted`) or while it has not. Each link
// passes on 2.5 Mbit/s a viewer, past what the window measures.
const trial = (ago, lifted = true, count = 1) => {
	const made = Array.from({length: count}, () => link('watch', 2));
	const all = (bits, behind) => made.map((one) => [one, bits, behind]);
	second(...all(0));
	lasting(...all(4 * MBIT / count, true));
	second(...all(4 * MBIT / count, true));
	assert.equal(page.lifting, false);
	if (lifted) {
		for (let at = 0; at < CALM_MS + 10 * TREE_MS; at += TREE_MS) {
			second(...all(2 * MBIT / count));
		}
		assert.equal(page.lifting, true, 'calm: the measure lifts');
	}
	const [first, newest] = made.map((one) => [...one.peers.values()]).flat()
		.reduce((pair, peer, at) => (at % 2 ? [pair[0], [...pair[1], peer]]
			: [[...pair[0], peer], pair[1]]), [[], []]);
	for (const peer of first) peer.since = clock - 100000;
	for (const peer of newest) peer.since = clock + TREE_MS - ago;
	second(...all(5 * MBIT / count, true));
	return {made, newest};
};

test('a limited window while the measure lifts sends the tried viewer away at once', () => {
	const {made: [pass], newest: [tried]} = trial(TREE_MS);
	assert.equal(page.failedAt, clock);
	assert.ok(!holds(uploadFor(pass), 2 * 2.5 * MBIT), 'the link is over');
	shed(pass);
	assert.deepEqual([...pass.peers.keys()].includes(tried.id), false, 'the new copy goes');
	assert.equal(pass.peers.size, 1, 'and only it');
	assert.deepEqual(tried.dc.sent.map((bytes) => bytes[1]), [LEAVE]);
	assert.equal(page.calm, CALM_MS * CALM_TIMES, 'and the calm still grows');
});

test('one taken before the trial waits OVER_MS, as does one on a page that was not lifting', () => {
	for (const [ago, lifted] of [[TRIAL_MS + TREE_MS, true], [TREE_MS, false]]) {
		links.clear();
		forget();
		const {made: [pass]} = trial(ago, lifted);
		if (!lifted) assert.equal(page.failedAt, -Infinity, 'nothing was tried');
		shed(pass);
		assert.equal(pass.peers.size, 2, `waits (${ago}, ${lifted})`);
		clock += OVER_MS;
		shed(pass);
		assert.equal(pass.peers.size, 1, `then one goes (${ago}, ${lifted})`);
	}
});

test('a page lets its tried viewers go one at a time', () => {
	const {made: [one, two]} = trial(TREE_MS, true, 2);
	const left = () => one.peers.size + two.peers.size;
	shed(one);
	shed(two);
	assert.equal(left(), 3, 'one viewer for the whole page');
	clock += OVER_MS - 1;
	shed(one);
	shed(two);
	assert.equal(left(), 3, 'the other tried one waits to see what that freed');
});

test('the spare is a fifth of the whole upload, however many streams share it', () => {
	const pass = link('watch', 1), other = link('watch', 2, {out: 6 * MBIT});
	page.upload = 20 * MBIT;
	assert.equal(uploadFor(pass), 12.5 * MBIT);
	// 10 more and the other's 6 are SAFE of 20; a little more is not.
	assert.ok(holds(uploadFor(pass), 10 * MBIT));
	assert.ok(!holds(uploadFor(pass), 10.1 * MBIT));
	links.delete(other.id);
	assert.equal(uploadFor(pass), 20 * MBIT, 'alone, the stream has the whole upload');
});

test('a viewer let go stops counting at once, and the window that held it raises nothing', () => {
	const pass = link('watch', 2), other = link('watch', 1);
	page.upload = 20 * MBIT;
	second([pass, 0], [other, 0]);
	second([pass, 6 * MBIT], [other, MBIT]);
	assert.equal(pass.out, 6 * MBIT);
	assert.equal(uploadFor(other), 20 * MBIT - 6 * MBIT / SAFE);
	clock += 10;
	const [gone] = pass.peers.keys();
	dropPeer(pass, gone);
	assert.equal(pass.out, 3 * MBIT, 'one copy of two leaves with the viewer');
	assert.equal(uploadFor(other), 20 * MBIT - 3 * MBIT / SAFE, 'and the page\'s other links see it');
	// The window covering the drop still drained that viewer's bytes: it is not believed.
	second([pass, 6 * MBIT], [other, MBIT]);
	assert.equal(pass.out, 3 * MBIT);
	assert.ok(pass.outBits > 5 * MBIT, 'what the link drained is still said as it was');
	// The window after follows the rate again.
	second([pass, 4 * MBIT], [other, MBIT]);
	assert.equal(pass.out, 4 * MBIT);
});

test('a demoted viewer leaves the count once, not again when its channel closes', () => {
	const pass = link('watch', 2, {refused: new Map(), outbox: []});
	second([pass, 0]);
	second([pass, 6 * MBIT]);
	const [peer] = pass.peers.values();
	clock += 10;
	demote(pass, peer);
	assert.equal(pass.out, 3 * MBIT);
	dropPeer(pass, peer.id);
	assert.equal(pass.out, 3 * MBIT, 'a closed viewer was already taken out');
	// A link that measured nothing yet has nothing to take out.
	const fresh = link('watch', 2);
	dropPeer(fresh, [...fresh.peers.keys()][0]);
	assert.equal(fresh.out, undefined);
});

test('a lift stops one copy past what the uplink has proven, and never lowers a measure', () => {
	const pass = link('watch', 1);
	second([pass, 0]);
	lasting([pass, 5 * MBIT, true]);
	second([pass, 5 * MBIT, true]);
	assert.equal(page.upload, 5 * MBIT);
	assert.equal(page.held, 5 * MBIT);
	// Calm: it passes on 3 Mbit/s a viewer, so the measure lifts to what holds 5 and 3 more.
	for (let i = 0; i < 200; i++) second([pass, 3 * MBIT]);
	assert.equal(page.upload, 10 * MBIT);
	assert.equal(sureFor(pass), 5 * MBIT, 'what was proven, without the lift');
	assert.equal(uploadFor(pass), 10 * MBIT);
	// Once more was carried, the ceiling rises with it.
	page.held = 8 * MBIT;
	for (let i = 0; i < 60; i++) second([pass, 3 * MBIT]);
	assert.equal(page.upload, 13.75 * MBIT);
	// A measure past the ceiling stays.
	page.upload = 20 * MBIT;
	second([pass, 3 * MBIT]);
	assert.equal(page.upload, 20 * MBIT);
});

test('a forwarder says when it takes a viewer on a guess, to the sharer and to that viewer', () => {
	const pass = link('watch', 1, {outbox: [], refused: new Map(), layers: [layerState(), layerState()],
		upstream: 0, tree: true, caps: BALANCE | CONVERTS, inBits: 3 * MBIT});
	const [peer] = pass.peers.values();
	const says = () => {
		const [own] = readTree({id: 5, caps: BALANCE | CONVERTS}, treeBytes(pass));
		return [!!(own[3] & TAKES), !!(own[4] & GUESS)];
	};
	const told = () => {
		const sent = [];
		admit(pass, Object.assign(peer, {dc: {...peer.dc, send: (bytes) => sent.push(bytes)}}));
		return !!(sent[0][4] & TRIAL);
	};
	assert.deepEqual(says(), [true, false], 'nothing measured');
	assert.equal(told(), false);
	Object.assign(page, {upload: 3 * MBIT, held: 3 * MBIT, limitedAt: clock});
	assert.deepEqual(says(), [false, false], 'it carries not even the copy it sends');
	// A lift adds room for one copy more than it was seen to send.
	page.upload = 6 * MBIT / SAFE;
	assert.deepEqual(says(), [true, true]);
	assert.equal(told(), true, 'the viewer it took holds only by the lift');
	// What it was seen to send holds both: no guess.
	page.held = page.upload;
	assert.deepEqual(says(), [true, false]);
	assert.equal(told(), false);
});

test('a forwarder that only guesses it has room is named after every other', () => {
	const share = link('share', 0, {named: new Map(), namings: 0});
	const add = (id, more, up) => share.peers.set(id, {id, open: true, behindAt: -Infinity,
		since: clock, want: 0, tree: [[id, 0, 0, TAKES, SAID | more, 0, 0, 0, 0, fine(up)]],
		dc: {bufferedAmount: 0, readyState: 'open', send() {}, close() {}}});
	add(11, GUESS, 9 * MBIT);
	add(12, 0, 5 * MBIT);
	assert.deepEqual(forwarders(share, 999, false), [12, 11]);
	assert.deepEqual(forwarders(share, 999, true, GUESS), [11], 'only those that guess');
	add(13, 0, 0);
	add(14, 0, 0);
	// The sharer serves one more than SHARER_FAN_OUT. A viewer coming back from the relay waits
	// for a place while the surplus may still move to one, and tries a guess at once.
	assert.deepEqual(route(share, 999, 0, true, false), [11]);
	share.peers.get(11).tree[0][4] = SAID;
	assert.equal(route(share, 999, 0, true, false), 'wait');
});

test('what an upload check found is the measure at once, is sure, and is never lifted', () => {
	const pass = link('watch', 2);
	second([pass, 0]);
	second([pass, 6 * MBIT]);
	checked(4 * MBIT);
	assert.equal(page.upload, 4 * MBIT);
	assert.equal(sureFor(pass), 4 * MBIT);
	assert.equal(page.found, 4 * MBIT);
	// What the page sends has been too much all along: a viewer goes without waiting OVER_MS.
	shed(pass);
	assert.equal(pass.peers.size, 1);
	for (let at = 0; at < 2 * CALM_MS; at += TREE_MS) second([pass, 2 * MBIT]);
	assert.equal(page.upload, 4 * MBIT, 'another check looks again, nobody\'s picture does');
	// Where nobody is left to check with, it is lifted as before.
	page.checks = false;
	for (let at = 0; at < 10; at++) second([pass, 2 * MBIT]);
	assert.ok(page.upload > 4 * MBIT);
});

test('a shortage proves a check wrong: the measure is what the page sends, and the next look waits', () => {
	const pass = link('watch', 2);
	checked(20 * MBIT);
	second([pass, 0]);
	joined(pass);
	for (let at = 0; at <= QUICK_MS; at += TREE_MS) second([pass, 5 * MBIT, true]);
	second([pass, 5 * MBIT, true]);
	assert.equal(page.upload, 5 * MBIT);
	assert.equal(page.found, 0);
	assert.equal(page.calm, CALM_MS * CALM_TIMES);
});

test('a shortage on an uplink called quick is looked into soon, the next one later', () => {
	const pass = link('watch', 2);
	checked(Infinity);
	assert.equal(page.upload, 0);
	second([pass, 0]);
	const short = () => {
		lasting([pass, 5 * MBIT, true]);
		second([pass, 5 * MBIT, true]);
		assert.ok(page.upload > 0);
		assert.equal(page.checks, true);
	};
	// A busy computer's, say: the look after it finds the uplink as quick as it was.
	short();
	assert.equal(page.calm, CALM_MS);
	checked(Infinity, true);
	assert.equal(page.upload, 0);
	// Short again, it may be the check that is wrong.
	short();
	assert.equal(page.calm, CALM_MS * CALM_TIMES);
});

test('a forwarder whose stream has just started goes by what it was planned at', () => {
	const pass = link('watch', 0, {layers: [layerState(), layerState()], refused: new Map(),
		upstream: 0, tree: true, inBits: MBIT / 2, lookAt: clock, planIn: 6 * MBIT});
	assert.equal(accepting(pass), true, 'nothing measured');
	checked(3 * MBIT);
	assert.equal(accepting(pass), false, 'its first second says little');
	clock += PLAN_MS;
	pass.heardAt = clock;
	assert.equal(accepting(pass), true, 'a still desktop takes little');
	pass.inBits = 6 * MBIT;
	assert.equal(accepting(pass), false);
});

test('a sharer always takes its first viewer itself: the relay would take the same copy', () => {
	const share = link('share', 0, {named: new Map(), namings: 0, plan: {rung: 5}});
	checked(MBIT);
	assert.equal(route(share, 999, 0, false, false), 'direct');
	share.peers.set(5, {id: 5, open: true, behindAt: -Infinity, since: clock, want: 0,
		tree: [[5, 0, 0, 0, SAID, 0, 0, 0, 0, 0]],
		dc: {bufferedAmount: 0, readyState: 'open', send() {}, close() {}}});
	share.viewers = 1;
	assert.equal(route(share, 999, 0, false, false), 'relay', 'one more does not fit');
	share.viewers = 0;
	assert.equal(route(share, 999, 0, false, false), 'direct', 'the relay would need a copy too');
});

test('a second viewer waits until the share knows what a copy of its picture costs', () => {
	const ladder = {rungs: [{bitrate: 3.6 * MBIT}]};
	const share = link('share', 0, {named: new Map(), namings: 0, ladder, plan: null});
	checked(6 * MBIT);
	assert.equal(route(share, 5, 0, false, false), 'direct', 'the first waits for nothing');
	share.peers.set(5, {id: 5, open: true, behindAt: -Infinity, since: clock, want: 0,
		tree: [[5, 0, 0, TAKES, SAID, 0, 0, 0, 0, 0]],
		dc: {bufferedAmount: 0, readyState: 'open', send() {}, close() {}}});
	assert.equal(route(share, 999, 0, false, false), 'wait');
	assert.equal(route(share, 999, WAIT_MS, false, false), 'direct', 'but never for long');
	share.plan = {rung: 0, bitrate: 3.6 * MBIT};
	assert.deepEqual(route(share, 999, 200, false, false), [5], 'two copies do not fit');
});

test('nobody waits for a forwarder that has just found it cannot carry them', () => {
	const share = link('share', 0, {named: new Map(), namings: 0, took: new Map([[5, clock]])});
	const says = (up) => share.peers.set(5, {id: 5, open: true, behindAt: -Infinity, since: clock,
		want: 0, tree: [[5, 0, 0, 0, SAID, 0, 0, 0, 0, fine(up)]],
		dc: {bufferedAmount: 0, readyState: 'open', send() {}, close() {}}});
	says(0);
	assert.equal(soon(share, 999), true, 'briefly behind: it took viewers a moment ago');
	says(9 * MBIT);
	assert.equal(soon(share, 999), true);
	says(MBIT);
	assert.equal(soon(share, 999), false);
});

test('what is sure leaves out the lift, and is 0 unmeasured', () => {
	const pass = link('watch', 1), other = link('watch', 1, {out: 4 * MBIT});
	assert.equal(sureFor(pass), 0);
	page.upload = 12 * MBIT;
	page.held = 12 * MBIT;
	assert.equal(sureFor(pass), uploadFor(pass), 'nothing lifted: the measure is sure');
	assert.equal(sureFor(pass), 12 * MBIT - 4 * MBIT / SAFE);
	page.held = 9 * MBIT;
	assert.equal(sureFor(pass), 9 * MBIT - 4 * MBIT / SAFE);
	page.held = 0;
	assert.equal(sureFor(pass), 1, 'never 0 once measured');
	assert.equal(sureFor(link('share', 1, {voice: true})), 0, 'a voice is never weighed');
	links.delete(other.id);
});

test('a measured uplink never ranks above an unmeasured one', () => {
	assert.equal(rated(0), NOMINAL);
	assert.equal(rated(5 * MBIT), 5 * MBIT);
	assert.equal(rated(63 * MBIT), NOMINAL);
	// A sharer's direct viewers, alike but for the upload their reports say.
	const rank = (uploads, last) => {
		links.clear();
		const share = link('share', 0, {named: new Map(), namings: 1});
		const made = uploads.map((up) => {
			const id = ids++;
			share.peers.set(id, {id, open: true, behindAt: -Infinity, since: clock, want: 0,
				tree: [[id, 0, 0, TAKES, SAID, 0, 0, 0, 0, fine(up)]],
				dc: {bufferedAmount: 0, readyState: 'open', send() {}, close() {}}});
			return id;
		});
		// The one named last is where round-robin would not go next.
		share.named.set(made[last], {viewers: new Map(), order: 1});
		return forwarders(share, 999, false).map((id) => made.indexOf(id));
	};
	assert.deepEqual(rank([63 * MBIT, 0], 0), [1, 0], 'equals: the one named longer ago first');
	assert.deepEqual(rank([0, 63 * MBIT], 0), [1, 0]);
	assert.deepEqual(rank([0, 5 * MBIT], 0), [0, 1], 'a weak uplink after, whatever the order');
});
