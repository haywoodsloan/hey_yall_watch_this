// What a share and a watch ask the server around a network cut (Dec 21): a share whose relay
// socket was lost asks for one new ticket at a time, and a direct watch's connect wait counts only
// while its page's room connection is up.

import assert from 'node:assert/strict';
import {afterEach, beforeEach, test} from 'node:test';

globalThis.document = {createElement: () => ({}), addEventListener() {}, hidden: false};
let clock = 100000;
performance.now = () => clock;

const {engine} = await import('../../../web/js/engine/index.js');
const {DIRECT_TIMEOUT_MS, RELINK_MS, Share, TICKET_TIMEOUT_MS, Watcher} =
	await import('../../../web/js/streams.js');

const real = {...engine};
let stats = null, up = true;
const asks = [], relinks = [], stops = [];
const env = {
	me: 2, mediaUrl: 'wss://relay', online: () => up, away: () => false, sharing: () => true,
	requestTicket: (...ask) => {
		asks.push(ask);
		return true;
	},
	keysFor: () => null, signal: () => {}, peerSignal: () => {}, repairKeys: () => {},
};

beforeEach(() => {
	Object.assign(engine, {
		supported: true, rtc: true, share: () => 7, direct: () => 9, canvas: () => {},
		tick: () => stats, mute: () => {}, signals: () => [], keys: () => {},
		relink: (link, url, ticket) => relinks.push(ticket), stop: (link) => stops.push(link),
		peers: {reachable: () => true, relayed: () => false},
	});
	stats = null;
	up = true;
	asks.length = relinks.length = stops.length = 0;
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
