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
// For the watches of streams.js.
globalThis.document = {createElement: () => ({}), addEventListener() {}, hidden: false};

const direct = await import('../../../web/js/engine/direct.js');
const friend = await import('../../../web/js/engine/friend.js');
const {links} = await import('../../../web/js/engine/state.js');
const peers = await import('../../../web/js/engine/peers.js');
const {engine} = await import('../../../web/js/engine/index.js');
const {Watcher} = await import('../../../web/js/streams.js');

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

const real = engine.tryFriend;
afterEach(() => {
	links.clear();
	peers.reset();
	engine.tryFriend = real;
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

// This page's watch (member 2) of member 1's screen, live and settled on member `peer`.
const watcher = (peer = 1, kind = 'screen') => {
	const made = new Watcher({me: 2, signal() {}, sharing: () => true}, 1, kind);
	Object.assign(made, {link: 9, direct: true, peer, forwarded: peer !== 1, started: true,
		stats: {state: 'live', orphan: ''}});
	return made;
};

test('a watch tries the friend its sharer names, and ignores the rest', () => {
	const asked = [];
	engine.tryFriend = (...args) => asked.push(args);
	watcher().onSignal(1, 'try', {friend: 7});
	assert.deepEqual(asked, [[9, 1, 7]]);
	// Forwarded: `try` still comes from the sharer.
	watcher(5).onSignal(1, 'try', {friend: 7});
	assert.deepEqual(asked, [[9, 1, 7], [9, 1, 7]]);
	asked.length = 0;
	watcher(5).onSignal(5, 'try', {friend: 7});
	watcher(5).onSignal(1, 'try', {friend: 5});
	watcher().onSignal(1, 'try', {friend: 2});
	watcher().onSignal(1, 'try', {friend: 1});
	watcher(1, 'mic').onSignal(1, 'try', {friend: 7});
	Object.assign(watcher(), {moving: true}).onSignal(1, 'try', {friend: 7});
	Object.assign(watcher(), {direct: false}).onSignal(1, 'try', {friend: 7});
	const connecting = watcher();
	connecting.stats = {state: 'connecting', orphan: ''};
	connecting.onSignal(1, 'try', {friend: 7});
	assert.deepEqual(asked, []);
});

test('while a watch moves, Relayed says what the source it left was', () => {
	peers.sawRoute(1, true);
	peers.sawRoute(7, false);
	const made = watcher();
	assert.equal(made.relayed, true);
	Object.assign(made, {peer: 7, forwarded: true, moving: true, movedFrom: 1});
	assert.equal(made.relayed, true);
	Object.assign(made, {moving: false, movedFrom: 0});
	assert.equal(made.relayed, false);
});

test('Via names the friend who sends a screen that has come through TURN', () => {
	peers.sawRoute(7, false);
	const made = watcher(7);
	assert.equal(made.via, 0, 'never through TURN: an ordinary viewer of a friend');
	made.turned = true;
	assert.equal(made.via, 7);
	for (const change of [{moving: true}, {forwarded: false}, {direct: false}, {started: false}]) {
		assert.equal(Object.assign(watcher(7), {turned: true}, change).via, 0, JSON.stringify(change));
	}
	peers.sawRoute(7, true);
	assert.equal(made.via, 0, 'Relayed then');
	peers.sawRoute(7, null);
	assert.equal(made.via, 0, 'not yet looked at');
	made.forget();
	assert.equal(made.turned, false);
});

test('a watch remembers that its screen came through TURN', () => {
	const made = new Watcher({me: 2, signal() {}, sharing: () => true, keysFor: () => null,
		online: () => true}, 1, 'screen');
	Object.assign(made, {link: 9, direct: true, peer: 1, phase: 2, liveSince: 0, started: true});
	const {tick, signals} = engine;
	engine.tick = () => ({state: 'live', orphan: '', frames: 1, audio: 0});
	engine.signals = () => [];
	try {
		peers.sawRoute(1, false);
		made.update(clock);
		assert.equal(made.turned, false);
		peers.sawRoute(1, true);
		made.update(clock);
		assert.equal(made.turned, true);
		peers.sawRoute(1, false);
		made.update(clock);
		assert.equal(made.turned, true);
	} finally {
		Object.assign(engine, {tick, signals});
	}
});
