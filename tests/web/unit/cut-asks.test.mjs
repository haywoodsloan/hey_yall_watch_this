// What a share and a watch ask the server around a network cut (Dec 21): a share whose relay
// socket was lost asks for one new ticket at a time, and a direct watch's connect wait counts only
// while its page's room connection is up. And what a watch does whose forwarder is gone (Dec 27).

import assert from 'node:assert/strict';
import {afterEach, beforeEach, test} from 'node:test';

globalThis.document = {createElement: () => ({}), addEventListener() {}, hidden: false};
let clock = 100000;
performance.now = () => clock;

const {engine} = await import('../../../web/js/engine/index.js');
const {DIRECT_TIMEOUT_MS, FORWARD_TIMEOUT_MS, RELINK_MS, Share, TICKET_TIMEOUT_MS, Watcher} =
	await import('../../../web/js/streams.js');

const real = {...engine};
let stats = null, up = true;
const asks = [], relinks = [], stops = [], tried = [];
// Who is in the room, and which of them the server holds away.
let there = [], away = [];
const env = {
	me: 2, mediaUrl: 'wss://relay', online: () => up, sharing: () => true,
	away: (id) => away.includes(id), here: () => there.filter((id) => !away.includes(id)),
	requestTicket: (...ask) => {
		asks.push(ask);
		return true;
	},
	keysFor: () => null, signal: () => {}, peerSignal: () => {}, repairKeys: () => {},
};

beforeEach(() => {
	Object.assign(engine, {
		supported: true, rtc: true, share: () => 7, canvas: () => {},
		direct: (peer) => {
			tried.push(peer);
			return 9;
		},
		reattach: (link, peer) => {
			tried.push(peer);
			return true;
		},
		tick: () => stats, mute: () => {}, signals: () => [], keys: () => {},
		relink: (link, url, ticket) => relinks.push(ticket), stop: (link) => stops.push(link),
		peers: {reachable: () => true, relayed: () => false},
	});
	stats = null;
	up = true;
	there = [1, 3, 4, 5];
	away = [];
	asks.length = relinks.length = stops.length = tried.length = 0;
});
afterEach(() => Object.assign(engine, real));

// A share that went live (a microphone's: no quality steps to feed).
const sharing = () => {
	const share = new Share(env, 'mic', {});
	share.update(clock);
	share.onTicket('first');
	stats = {state: 'live', lost: false, dialing: false};
	share.update(clock);
	asks.length = 0;
	return share;
};

test('a share whose relay socket was lost asks for one new ticket at a time', () => {
	const share = sharing();
	stats.lost = true;
	share.update(clock);
	assert.equal(asks.length, 1, 'lost: it asks at once');
	clock += RELINK_MS + 1;
	share.update(clock);
	assert.equal(asks.length, 1, 'no answer yet: it waits for one');
	clock += TICKET_TIMEOUT_MS;
	share.update(clock);
	assert.equal(asks.length, 2, 'an ask that went unanswered is made again');
	share.onTicket('new');
	assert.deepEqual(relinks, ['new']);
	// The new socket is on its way: a newer ticket would only replace it.
	stats.dialing = true;
	clock += RELINK_MS + 1;
	share.update(clock);
	assert.equal(asks.length, 2);
	// It failed: the share asks again RELINK_MS after it handed the ticket over.
	stats.dialing = false;
	share.update(clock);
	assert.equal(asks.length, 3);
});

test('a share asks for no new socket while its room connection is down, and one once it is back',
	() => {
		const share = sharing();
		up = false;
		for (let i = 0; i < 10; i++) {
			clock += 1000;
			share.update(clock);
		}
		assert.equal(asks.length, 0);
		up = true;
		share.update(clock);
		assert.equal(asks.length, 1, 'its socket may have died unseen meanwhile');
		share.onTicket('new');
		assert.deepEqual(relinks, ['new']);
		clock += RELINK_MS + 1;
		share.update(clock);
		assert.equal(asks.length, 1, 'the new socket took: nothing more to ask');
	});

test('a direct watch waits out its room connection being down before it gives up on its route',
	() => {
		const watch = new Watcher(env, 1, 'screen');
		watch.linkDirect(1, clock, false);
		stats = {state: 'connecting', answered: true, frames: 0, audio: 0};
		const began = clock;
		watch.update(clock);
		// Down from one second in to nine: nothing can reach anyone meanwhile.
		up = false;
		for (clock = began + 1000; clock <= began + 9000; clock += 250) watch.update(clock);
		assert.equal(watch.link, 9, 'no route could form while the page was cut off');
		up = true;
		const back = clock;
		for (; clock <= back + DIRECT_TIMEOUT_MS - 250; clock += 250) watch.update(clock);
		assert.equal(watch.link, 9);
		assert.deepEqual(stops, []);
		clock = back + DIRECT_TIMEOUT_MS + 250;
		watch.update(clock);
		assert.deepEqual(stops, [9], 'connecting DIRECT_TIMEOUT_MS with its connection up');
	});

// A watch of member 1's screen that was sent to 3 for it, or else to 4.
const forwarded = (answered) => {
	const watch = new Watcher(env, 1, 'screen');
	watch.linkDirect(1, clock, false);
	watch.onForward({via: [3, 4]});
	stats = {state: 'connecting', answered, orphan: '', frames: 0, audio: 0};
	watch.update(clock);
	assert.deepEqual(tried, [1, 3]);
	return watch;
};

test('a watch whose forwarder leaves before the stream comes asks the next one at once', () => {
	for (const answered of [false, true]) {
		tried.length = 0;
		there = [1, 3, 4, 5];
		const watch = forwarded(answered);
		there = [1, 4, 5];
		clock += 50;
		watch.update(clock);
		assert.deepEqual(tried, [1, 3, 4], 'not after FORWARD_TIMEOUT_MS');
		there = [1, 5];
		clock += 50;
		watch.update(clock);
		assert.equal(watch.relayOnly, true, 'and the relay once none is left');
	}
});

test('a forwarder whose own connection to the room drops is waited for only if it had answered',
	() => {
		const watch = forwarded(true);
		away = [3];
		clock += 50;
		watch.update(clock);
		assert.deepEqual(tried, [1, 3], 'their two pages need the room no more');
		tried.length = 0;
		away = [];
		const other = forwarded(false);
		away = [3];
		clock += 50;
		other.update(clock);
		assert.deepEqual(tried, [1, 3, 4], 'it never heard the ask');
		clock += FORWARD_TIMEOUT_MS + 50;
		other.update(clock);
		assert.equal(other.relayOnly, true);
	});

test('a watch that is moving to a forwarder who leaves moves on at once', () => {
	const watch = forwarded(true);
	stats = {state: 'live', answered: true, orphan: '', frames: 9, audio: 0};
	watch.update(clock);
	watch.moving = true;
	watch.movedTo(4, true, clock);
	stats = {...stats, orphan: 'moving', answered: false};
	tried.length = 0;
	watch.update(clock);
	assert.deepEqual(tried, [], 'it is there: wait');
	there = [1, 3, 5];
	clock += 50;
	watch.update(clock);
	assert.deepEqual(tried, [1], 'the sharer is asked for another');
});
