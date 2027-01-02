// The rules for catching up on marks and for the key check, driven by events and a clock.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {MarksSync} from '../../../web/js/marks-sync.js';

// A sync module for member `me` of a room owned by member 1, with a clock. `run(ms)` ticks
// every 100 ms and returns what it would send, each with the time it was sent (`at`).
const page = ({me = 3, resumed = false, supported = true, owner = 1, screens = []} = {}) => {
	const sync = new MarksSync();
	const facts = {connected: true, keysReady: true, owner, share: 1};
	let now = 0;
	sync.welcomed(now, {me, resumed, supported, members: [], screens});
	return {
		sync, facts,
		get now() {
			return now;
		},
		run(ms = 100) {
			const sent = [];
			for (const end = now + ms; now < end;) {
				now += 100;
				for (const action of sync.tick(now, facts)) sent.push({at: now, ...action});
			}
			return sent;
		},
	};
};
const brief = (sent) => sent.map(({type, to, lines}) => [type, to, lines].filter((part) =>
	part !== undefined).join(' '));

test('a new member asks everyone once it holds a key, and only once', () => {
	const ana = page();
	ana.facts.keysReady = false;
	assert.deepEqual(ana.run(5000), []);
	ana.facts.keysReady = true;
	assert.deepEqual(brief(ana.run(20000)), ['ask']);
});

test('a resumed page asks the owner first, then sends what it has and asks', () => {
	const ana = page({resumed: true});
	assert.deepEqual(brief(ana.run(100)), ['key']);
	assert.deepEqual(brief(ana.run(1000)), []);
	ana.sync.keyAnswered(false);
	assert.deepEqual(brief(ana.run(100)), ['have true', 'ask']);
	assert.deepEqual(ana.run(70000), [], 'the answered check is closed');
});

test('with no answer in 2 s it sends under the old key, and again when a new one comes', () => {
	const ana = page({resumed: true});
	assert.deepEqual(brief(ana.run(1900)), ['key']);
	assert.deepEqual(brief(ana.run(200)), ['have true', 'ask']);
	ana.run(1000);
	ana.sync.keyAnswered(true);
	assert.deepEqual(brief(ana.run(100)), ['have true', 'ask']);
});

test('a late answer with no new key sends nothing again', () => {
	const ana = page({resumed: true});
	ana.run(3000);
	ana.sync.keyAnswered(false);
	assert.deepEqual(ana.run(70000), []);
});

test('a lost request or answer is asked again, and then ever more slowly', () => {
	const ana = page({resumed: true});
	const asks = ana.run(130000).filter((each) => each.type === 'key').map((each) => each.at);
	assert.deepEqual(asks, [100, 6100, 12100, 72100]);
});

test('a new owner is asked at once, and a page that becomes owner asks nobody', () => {
	const ana = page({resumed: true});
	ana.run(1000);
	ana.facts.owner = 2;
	assert.deepEqual(brief(ana.run(100)), ['key']);
	ana.facts.owner = 3;
	assert.deepEqual(brief(ana.run(20000)).filter((each) => each === 'key'), []);
});

test('a resume sends a key request however many have gone before', () => {
	const ana = page();
	ana.run(1000);
	ana.sync.held(ana.now);
	ana.run(20000);
	ana.sync.cleared();
	ana.sync.welcomed(ana.now, {me: 3, resumed: true, supported: true, members: []});
	assert.equal(brief(ana.run(100))[0], 'key');
});

test('a resumed owner asks nobody and waits for its stand-in', () => {
	const ana = page({me: 1, resumed: true});
	assert.deepEqual(ana.run(1900), []);
	assert.deepEqual(brief(ana.run(200)), ['have true', 'ask']);
	const ben = page({me: 1, resumed: true});
	ben.run(500);
	ben.sync.keyAnswered(true);
	assert.deepEqual(brief(ben.run(100)), ['have true', 'ask']);
});

test('boxes held without a key ask the owner, at most 3 times in 20 s and then each minute', () => {
	const ana = page();
	ana.run(100);
	ana.sync.held(ana.now);
	assert.deepEqual(ana.run(1900), []);
	const sent = [];
	// More boxes arrive all along: the 2 s runs from the first.
	for (let second = 0; second < 140; second++) {
		ana.sync.held(ana.now);
		sent.push(...ana.run(1000));
	}
	const keys = sent.filter((each) => each.type === 'key').map((each) => each.at);
	assert.equal(keys.filter((at) => at < keys[0] + 20000).length, 3);
	for (let n = 3; n < keys.length; n++) assert.ok(keys[n] - keys[n - 1] >= 60000);
	assert.ok(keys.length >= 4);
});

test('boxes that open before 2 s ask for nothing', () => {
	const ana = page();
	ana.run(100);
	ana.sync.held(ana.now);
	ana.run(1000);
	ana.sync.cleared();
	assert.deepEqual(ana.run(20000), []);
});

test('a held check that brings a key sends what the page has again', () => {
	const ana = page();
	ana.run(100);
	ana.sync.held(ana.now);
	ana.run(2000);
	ana.sync.keyAnswered(true);
	ana.sync.cleared();
	assert.deepEqual(brief(ana.run(100)), ['have true', 'ask']);
});

test('a box that waited too long asks its sender, at most every 30 s', () => {
	const ana = page({me: 1});
	ana.run(100);
	ana.sync.gaveUp(2);
	assert.deepEqual(brief(ana.run(100)), ['ask 2']);
	ana.sync.gaveUp(2);
	assert.deepEqual(ana.run(29000), []);
	assert.deepEqual(brief(ana.run(2000)), ['ask 2']);
});

test('one member asking every 2 s for 5 minutes gets at most 13 answers', () => {
	const ana = page();
	ana.run(100);
	let answers = 0;
	for (let n = 0; n < 150; n++) {
		ana.sync.asked(2);
		answers += ana.run(2000).filter((each) => each.type === 'have').length;
	}
	assert.ok(answers >= 10 && answers <= 13, `${answers} answers`);
});

test('an answer is never dropped, and starts over for a member who joins or returns', () => {
	const ana = page();
	ana.run(100);
	for (let n = 0; n < 3; n++) {
		ana.sync.asked(2);
		assert.deepEqual(brief(ana.run(2100)), ['have 2 true']);
	}
	ana.sync.asked(2);
	assert.deepEqual(ana.run(20000), []);
	assert.deepEqual(brief(ana.run(10000)), ['have 2 true'], 'it waited its turn');
	ana.sync.awayIs(ana.now, 2, true);
	ana.sync.asked(2);
	assert.deepEqual(ana.run(40000), [], 'nothing goes to someone away');
	ana.sync.awayIs(ana.now, 2, false);
	ana.sync.asked(2);
	assert.deepEqual(brief(ana.run(100)), ['have 2 true']);
});

test('lines wait while the allowance is nearly spent, and go after', () => {
	const ana = page();
	ana.run(100);
	ana.facts.share = .2;
	ana.sync.asked(2);
	assert.deepEqual(brief(ana.run(100)), ['have 2 false']);
	assert.deepEqual(ana.run(5000), []);
	ana.facts.share = .5;
	assert.deepEqual(brief(ana.run(100)), ['have 2 only']);
});

test('a screen with no word from its sharer is asked about, three times', () => {
	const ana = page({screens: [2]});
	const asks = ana.run(60000).filter((each) => each.to === 2);
	assert.deepEqual(asks.map((each) => each.at), [5000, 10000, 15000]);
	// The count starts over when the screen comes on again, or the sharer comes back.
	ana.sync.screen(ana.now, 2, false);
	ana.sync.screen(ana.now, 2, true);
	assert.equal(ana.run(60000).length, 3);
	ana.sync.awayIs(ana.now, 2, true);
	assert.deepEqual(ana.run(20000), []);
	ana.sync.awayIs(ana.now, 2, false);
	assert.equal(ana.run(60000).length, 3);
});

test('a screen whose sharer spoke is left alone until a mark carries a newer count', () => {
	const ana = page({screens: [2]});
	ana.sync.sharerSpoke(2, 1);
	assert.deepEqual(brief(ana.run(20000)), ['ask']);
	ana.sync.newerCount(ana.now, 2, 1);
	assert.deepEqual(ana.run(20000), []);
	ana.sync.newerCount(ana.now, 2, 2);
	assert.deepEqual(ana.run(4900), []);
	assert.deepEqual(brief(ana.run(200)), ['ask 2']);
	ana.sync.sharerSpoke(2, 2);
	assert.deepEqual(ana.run(20000), []);
});

test('a refused ask is not counted', () => {
	const ana = page({screens: [2]});
	ana.run(5000);
	ana.sync.refused([{to: 2}]);
	assert.equal(ana.run(60000).filter((each) => each.to === 2).length, 3);
});

test('a page with an older server only checks its keys', () => {
	const ana = page({resumed: true, supported: false, screens: [2]});
	assert.deepEqual(brief(ana.run(100)), ['key']);
	ana.sync.asked(2);
	ana.sync.keyAnswered(true);
	assert.deepEqual(ana.run(60000), []);
});

test('nothing is sent while the connection is down, and nothing is lost', () => {
	const ana = page({resumed: true});
	ana.facts.connected = false;
	assert.deepEqual(ana.run(10000), []);
	ana.facts.connected = true;
	assert.deepEqual(brief(ana.run(100)), ['key', 'have true', 'ask']);
});

test('only rising numbers made since this page joined are accepted', () => {
	const {sync} = page({me: 3});
	assert.equal(sync.accept(2, 1, 3), true);
	assert.equal(sync.accept(2, 1, 3), false, 'replayed');
	assert.equal(sync.accept(2, 5, 4), true);
	assert.equal(sync.accept(2, 4, 4), false);
	assert.equal(sync.accept(1, 9, 2), false, 'made before this page joined');
	assert.equal(sync.accept(1, 9.5, 4), false);
	// Away does not reset the numbers, so a box replayed after it draws nothing.
	sync.awayIs(0, 2, true);
	sync.awayIs(0, 2, false);
	sync.joined(2);
	assert.equal(sync.accept(2, 5, 4), false);
	sync.left(2);
	assert.equal(sync.accept(2, 1, 4), true);
});

test('a new membership starts clean', () => {
	const ana = page({screens: [2]});
	ana.run(100);
	ana.sync.asked(2);
	ana.sync.accept(2, 7, 3);
	ana.sync.welcomed(ana.now, {me: 8, resumed: false, supported: true, members: []});
	assert.deepEqual(brief(ana.run(100)), ['ask']);
	assert.equal(ana.sync.accept(2, 1, 8), true);
});
