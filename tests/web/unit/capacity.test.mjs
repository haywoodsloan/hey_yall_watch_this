// One upload measure for the whole page: what a page's links send is counted together, each
// link is left what the others do not need, and a measure is neither made on one slow viewer's
// word nor kept for ever.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

let clock = 1000;
performance.now = () => clock;

const {
	CALM_MS, FADE, MAX_CALM_MS, OVER_MS, TOP, forget, holds, meter, page, shed, uploadFor, uploadOf,
} = await import('../../../web/js/engine/capacity.js');
const {LEAVE, TREE_MS, accepting, treeBytes} = await import('../../../web/js/engine/direct.js');
const {links} = await import('../../../web/js/engine/state.js');

const MBIT = 1000000;
let ids = 100;
// A link serving `viewers` open viewers, as direct.js keeps one.
const link = (role, viewers, more = {}) => {
	// `caps`: its source reads balance reports (direct.js's BALANCE and MOVES).
	const made = {id: ids++, role, state: 'live', peers: new Map(), directBytes: 0, bytes: 0,
		reached: true, heardAt: clock, caps: 12, ...more};
	for (let i = 0; i < viewers; i++) {
		const id = ids++;
		made.peers.set(id, {id, open: true, behindAt: -Infinity, since: clock, sent: [],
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

afterEach(() => {
	links.clear();
	forget();
});

test('everything a page sends is measured as one upload', () => {
	const share = link('share', 2), pass = link('watch', 1);
	second([share, 0], [pass, 0]);
	second([share, 3 * MBIT], [pass, MBIT]);
	assert.equal(page.upload, 0, 'unmeasured while everyone keeps up');
	assert.equal(uploadFor(share), 0);
	// The share's viewers all fall behind: the uplink carried what both links sent together.
	second([share, 3 * MBIT, true], [pass, MBIT]);
	assert.equal(page.upload, 4 * MBIT);
	// The page's own share comes first, and the stream it passes on gets what is left.
	assert.equal(uploadFor(share), 4 * MBIT);
	assert.equal(uploadFor(pass), MBIT);
	// A voice is never held back, though what it sends counts against the rest.
	const voice = link('share', 3, {voice: true});
	second([share, 3 * MBIT], [pass, MBIT], [voice, 0]);
	second([share, 3 * MBIT], [pass, MBIT], [voice, 200000]);
	assert.equal(page.upload, 4200000, 'the page was seen to send that much more');
	assert.equal(uploadFor(voice), 0);
	assert.equal(uploadFor(share), 4 * MBIT);
	assert.equal(uploadFor(pass), MBIT);
	assert.ok(!holds(uploadFor(pass), MBIT), 'the passed-on stream no longer fits within SAFE');
});

test('a forwarder tells its source what the page has left for that stream', () => {
	const share = link('share', 2), pass = link('watch', 1);
	second([share, 0], [pass, 0]);
	second([share, 5 * MBIT, true], [pass, 3 * MBIT]);
	assert.equal(page.upload, 8 * MBIT);
	// 8 Mbit/s measured, 5 of them the page's own share's: the report says 2 (3, rounded down
	// to its bucket), not 8, and the forwarder takes no third viewer of 3 Mbit/s.
	const flags = treeBytes(pass)[4 + 9];
	assert.equal(uploadOf(flags), 2 * MBIT);
	assert.equal(accepting(pass), false);
});

test('one slow viewer among others keeping up does not make the page weak', () => {
	const share = link('share', 2), pass = link('watch', 1);
	second([share, 0], [pass, 0]);
	for (let i = 0; i < 5; i++) second([share, 3 * MBIT], [pass, MBIT, true]);
	assert.equal(page.upload, 0);
	// Alone on the page, the same viewer is all there is to go by.
	links.delete(share.id);
	second([pass, MBIT, true]);
	assert.equal(page.upload, 4 * MBIT * FADE, 'most of what the page sent before still counts');
});

test('an uplink that got worse is believed within seconds', () => {
	const share = link('share', 3);
	second([share, 0]);
	second([share, 12 * MBIT]);
	second([share, 6 * MBIT, true]);
	assert.equal(page.upload, 12 * MBIT * FADE, 'not at once: it carried 12 a moment ago');
	for (let i = 0; i < 8; i++) second([share, 6 * MBIT, true]);
	assert.equal(page.upload, 6 * MBIT);
});

test('a measure nothing confirms lifts, and waits longer once it proved right', () => {
	const share = link('share', 2);
	second([share, 0]);
	second([share, 4 * MBIT, true]);
	assert.equal(page.upload, 4 * MBIT);
	// Calm: the viewers keep up at a lower rate, and the measure stays for CALM_MS.
	for (let at = 0; at < CALM_MS - TREE_MS; at += TREE_MS) second([share, 2 * MBIT]);
	assert.equal(page.upload, 4 * MBIT);
	for (let i = 0; i < 30; i++) second([share, 2 * MBIT]);
	assert.ok(page.upload > 8 * MBIT && page.upload < 12 * MBIT, `lifted to ${page.upload}`);
	// Tried again and found wanting: back to what it carries, and twice the wait.
	second([share, 4 * MBIT, true]);
	assert.equal(page.upload, 4 * MBIT);
	assert.equal(page.calm, CALM_MS * 2);
	for (let at = 0; at < CALM_MS * 2 - TREE_MS; at += TREE_MS) second([share, 2 * MBIT]);
	assert.equal(page.upload, 4 * MBIT);
	// Left alone long enough it reaches the top and stays there.
	for (let i = 0; i < 600; i++) second([share, 2 * MBIT]);
	assert.equal(page.upload, TOP);
	assert.ok(page.calm <= MAX_CALM_MS);
});

test('an overloaded page lets go of one passed-on viewer at a time, never its own', () => {
	const share = link('share', 2), one = link('watch', 2), two = link('watch', 2);
	second([share, 0], [one, 0], [two, 0]);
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
