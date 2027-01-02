// The viewer's side of trying a friend (engine/friend.js): it connects to the friend the sharer
// named, asks the connection for its route every second, and says `reached` when the route is
// direct. The stream it watches goes on as it was.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';
import {setImmediate} from 'node:timers';

let clock = 100000;
performance.now = () => clock;
// For `reattach`, which moves a watch only in a browser with WebRTC.
globalThis.RTCPeerConnection = class {};

const direct = await import('../../../web/js/engine/direct.js');
const friend = await import('../../../web/js/engine/friend.js');
const {links} = await import('../../../web/js/engine/state.js');

const SHARER = 1, SOURCE = 1, FRIEND = 7;
const settle = () => new Promise((resolve) => setImmediate(resolve));
let ids = 1700;
const watch = (more = {}) => {
	const link = {id: ids++, role: 'watch', direct: true, state: 'live', sharer: SOURCE,
		stream: '1:screen', outbox: [], peers: new Map(), dc: {readyState: 'open', close() {}},
		reached: true, forwarded: false, orphan: '', bytes: 1234, heard: 0, shownStamp: 0,
		layers: [direct.layerState(), direct.layerState(), direct.layerState()], ...more};
	links.set(link.id, link);
	return link;
};
// The connections, as `friend.js` asks about them: `routes` are what each look finds in turn
// (true: through TURN, false: direct, null: no route), the last one from then on.
const connections = (...routes) => {
	const net = {opened: [], looks: [], closed: 0,
		open: (id, label) => {
			net.opened.push([id, label]);
			return {close: () => net.closed++};
		},
		route: (id) => {
			net.looks.push(id);
			return Promise.resolve(routes.length > 1 ? routes.shift() : routes[0] ?? null);
		}};
	return net;
};
// `seconds` of the page's ticks, four a second.
const play = async (link, net, seconds) => {
	for (let at = 0; at < seconds * 4; at++) {
		clock += 250;
		friend.testTick(link, clock, net);
		await settle();
	}
};
const start = async (link, net, id = FRIEND) => {
	friend.startTest(link, SHARER, id, clock, net);
	await settle();
};
const reached = [{to: SHARER, signal: 'reached', payload: {friend: FRIEND}}];

afterEach(() => {
	links.clear();
	clock = 100000;
});

test('a route that turns direct is said once, to the sharer, and changes nothing else', async () => {
	// A forwarded watch: `reached` still goes to the stream's sharer.
	const link = watch({sharer: 5, forwarded: true}), net = connections(true, true, false);
	const before = {dc: link.dc, sharer: link.sharer, bytes: link.bytes, state: link.state};
	await start(link, net);
	assert.deepEqual(net.opened, [[FRIEND, 'hywt-try']]);
	assert.deepEqual(net.looks, [FRIEND], 'at once');
	await play(link, net, 1);
	assert.equal(net.looks.length, 2, 'and then every second');
	assert.deepEqual(link.outbox, []);
	await play(link, net, 9);
	assert.deepEqual(link.outbox, reached);
	assert.equal(net.looks.length, 3, 'the test is over');
	assert.equal(net.opened.length, 1, 'only the start dials');
	assert.deepEqual({dc: link.dc, sharer: link.sharer, bytes: link.bytes, state: link.state}, before);
});

test('a pair already connected directly is reached at once', async () => {
	const link = watch(), net = connections(false);
	await start(link, net);
	assert.deepEqual(link.outbox, reached);
});

test('a route that stays on TURN, or never forms, says nothing', async () => {
	for (const found of [true, null]) {
		const link = watch(), net = connections(found);
		await start(link, net);
		await play(link, net, 20);
		assert.deepEqual(link.outbox, [], `${found}`);
		assert.ok(net.looks.length >= 8 && net.looks.length <= 10, `${net.looks.length} looks`);
		assert.ok(!link.test);
	}
	// A pair that cannot be tried is not looked at.
	const link = watch(), net = connections(false);
	net.open = () => null;
	await start(link, net);
	await play(link, net, 5);
	assert.deepEqual([link.outbox, net.looks], [[], []]);
});

test('a look answered after the test is over, or replaced, says nothing', async () => {
	const link = watch();
	let answer;
	const slow = {open: () => ({}), route: () => new Promise((resolve) => { answer = resolve; })};
	await start(link, slow);
	const first = answer;
	clock += friend.TEST_MS + 1;
	first(false);
	await settle();
	assert.deepEqual(link.outbox, []);
	await start(link, slow);
	const second = answer;
	await start(link, slow, 8);
	second(false);
	await settle();
	assert.deepEqual(link.outbox, []);
});

test('a friend this page serves, directly or further down, is not tried', async () => {
	const served = new Map([[3, {id: 3, tree: [[3, 0, 1, 0], [FRIEND, 3, 0, 0]]}]]);
	for (const id of [3, FRIEND]) {
		const link = watch({peers: served}), net = connections(false);
		await start(link, net, id);
		assert.deepEqual([net.opened, link.outbox, !!link.test], [[], [], false]);
	}
});

test('a move, and a source lost, end the test', async () => {
	for (const end of [(link) => direct.reattach(link.id, 5, true),
		(link) => direct.orphan(link, 'left')]) {
		const link = watch(), net = connections(true);
		await start(link, net);
		assert.ok(link.test);
		end(link);
		assert.equal(link.test, null);
		await play(link, net, 3);
		assert.equal(net.looks.length, 1);
	}
});

test('the page\'s tick carries the test on', async () => {
	const link = watch({tickedAt: clock, heardAt: clock, heldAt: clock}), net = connections(true);
	await start(link, net);
	clock += 1000;
	// With the real connections, which know nothing of the friend: nothing is dialed or said.
	direct.watchDirect(link);
	await settle();
	assert.equal(link.test.asked, clock);
	assert.deepEqual(link.outbox, []);
});
