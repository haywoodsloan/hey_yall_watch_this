// The one connection two members share, played between copies of peers.js over a stand-in for
// WebRTC: what the browsers and the server would do between them, minus the network.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';
import {setImmediate} from 'node:timers';

// The clock every page reads.
let clock = 1000;
performance.now = () => clock;

const settle = async () => {
	for (let round = 0; round < 8; round++) await new Promise((resolve) => setImmediate(resolve));
};

class FakeChannel extends EventTarget {
	constructor(label) {
		super();
		this.label = label;
		this.readyState = 'connecting';
		this.twin = null;
		this.onopen = this.onclose = this.onmessage = null;
	}

	opened() {
		if (this.readyState !== 'connecting') return;
		this.readyState = 'open';
		if (this.onopen) this.onopen();
	}

	close() {
		if (this.readyState === 'closed') return;
		this.readyState = 'closed';
		queueMicrotask(() => {
			if (this.onclose) this.onclose();
			this.dispatchEvent(new Event('close'));
		});
		if (this.twin) this.twin.close();
	}
}

// Whether two connections that finished their handshake find a route to each other.
let routable = () => true;
class FakeConnection {
	static made = [];

	constructor(config) {
		this.config = config;
		this.number = FakeConnection.made.push(this);
		this.connectionState = 'new';
		this.channels = [];
		this.candidates = [];
		this.other = null;
		this.offerer = 0;
		this.localDescription = this.remoteDescription = null;
		this.onicecandidate = this.ondatachannel = this.onconnectionstatechange = null;
	}

	createDataChannel(label) {
		const channel = new FakeChannel(label);
		this.channels.push(channel);
		if (this.connectionState === 'connected') queueMicrotask(() => this.carry(channel));
		return channel;
	}

	// The other end hears of a channel this end made.
	carry(channel) {
		if (channel.twin || channel.readyState !== 'connecting' || !this.other) return;
		const twin = new FakeChannel(channel.label);
		twin.twin = channel;
		channel.twin = twin;
		this.other.channels.push(twin);
		twin.readyState = 'open';
		channel.opened();
		if (this.other.ondatachannel) this.other.ondatachannel({channel: twin});
	}

	async createOffer() {
		return {type: 'offer', sdp: `offer ${this.number}`};
	}

	async createAnswer() {
		return {type: 'answer', sdp: `answer ${this.offerer} ${this.number}`};
	}

	async setLocalDescription(description) {
		this.localDescription = description;
		// As in a browser, a candidate is found in a later task: after whatever waited for this.
		setImmediate(() => {
			if (this.onicecandidate && this.connectionState !== 'closed') {
				this.onicecandidate({candidate: {candidate: `candidate:${this.number}`, sdpMid: '0',
					sdpMLineIndex: 0}});
			}
		});
	}

	async setRemoteDescription(description) {
		if (this.remoteDescription) throw new Error('described twice');
		this.remoteDescription = description;
		const [kind, first, second] = description.sdp.split(' ');
		if (kind === 'offer') this.offerer = Number(first);
		else this.meet(FakeConnection.made[Number(second) - 1]);
	}

	meet(other) {
		if (!routable(this, other) || other.connectionState === 'closed') return;
		this.other = other;
		other.other = this;
		for (const end of [this, other]) {
			end.connectionState = 'connected';
			if (end.onconnectionstatechange) end.onconnectionstatechange();
		}
		for (const end of [this, other]) for (const channel of [...end.channels]) end.carry(channel);
	}

	async addIceCandidate(found) {
		this.candidates.push(found.candidate);
	}

	close() {
		this.connectionState = 'closed';
		for (const channel of this.channels) channel.close();
	}
}
globalThis.RTCPeerConnection = FakeConnection;

// A room of pages, and the signals between them as the server would pass them on.
const pages = new Map();
const queue = [];
const page = async (me) => {
	const peers = await import(`../../../web/js/engine/peers.js?page=${me}&run=${Math.random()}`);
	const made = {me, peers, arrived: [], takes: () => true};
	peers.configure({me, ice: [{urls: 'stun:example.test'}],
		send: (to, signal, payload) => queue.push({from: me, to, signal, payload}),
		incoming: (from, label, channel) => {
			made.arrived.push({from, label, channel});
			return made.takes(label);
		}});
	pages.set(me, made);
	return made;
};
// Passes on every signal sent so far, and those sent because of them; `drop` names kinds lost.
const deliver = async (drop = []) => {
	await settle();
	while (queue.length) {
		const {from, to, signal, payload} = queue.shift();
		if (!drop.includes(signal) && pages.has(to)) pages.get(to).peers.inbound(from, signal, payload);
		await settle();
	}
};
const sent = () => queue.map((entry) => `${entry.from}>${entry.to} ${entry.signal}`);
const ended = (channel) => {
	const heard = {closed: false};
	channel.onclose = () => { heard.closed = true; };
	return heard;
};

afterEach(() => {
	for (const each of pages.values()) each.peers.reset();
	pages.clear();
	queue.length = 0;
	FakeConnection.made.length = 0;
	routable = () => true;
});

test('the lower id offers, whichever of the two wants the connection', async () => {
	const one = await page(1), two = await page(2);
	const channel = two.peers.open(1, '1:screen');
	assert.equal(channel.readyState, 'connecting');
	assert.deepEqual(sent(), ['2>1 call']);
	await deliver();
	assert.equal(channel.readyState, 'open', 'a channel made in wait opens with the connection');
	assert.deepEqual(one.arrived.map(({from, label}) => [from, label]), [[2, '1:screen']]);
	assert.equal(FakeConnection.made.length, 2, 'one connection each');
	assert.deepEqual(FakeConnection.made[0].config.iceServers, [{urls: 'stun:example.test'}]);
	assert.deepEqual(one.peers.held(), [{id: 2, state: 'open', channels: ['1:screen']}]);
	assert.deepEqual(two.peers.held(), [{id: 1, state: 'open', channels: ['1:screen']}]);
	// Each side's candidates reached the other, tagged for this connection.
	assert.deepEqual(FakeConnection.made.map((made) => made.candidates.length), [1, 1]);
});

test('both wanting it at once still make one connection, carrying both their channels', async () => {
	const one = await page(1), two = await page(2);
	const mine = one.peers.open(2, '2:mic'), theirs = two.peers.open(1, '1:mic');
	await deliver();
	assert.equal(FakeConnection.made.length, 2);
	assert.equal(mine.readyState, 'open');
	assert.equal(theirs.readyState, 'open');
	assert.deepEqual(two.arrived.map(({label}) => label), ['2:mic']);
	assert.deepEqual(one.arrived.map(({label}) => label), ['1:mic']);
});

test('more streams ride the connection the two already share, with no more signals', async () => {
	const one = await page(1), two = await page(2);
	two.peers.open(1, '1:screen');
	await deliver();
	const second = two.peers.open(1, '1:mic'), third = one.peers.open(2, '2:screen');
	await settle();
	assert.deepEqual(sent(), []);
	assert.equal(second.readyState, 'open');
	assert.equal(third.readyState, 'open');
	assert.equal(FakeConnection.made.length, 2);
	assert.deepEqual(one.peers.held()[0].channels.sort(), ['1:mic', '1:screen', '2:screen']);
});

test('a channel nobody here expects is closed', async () => {
	const one = await page(1), two = await page(2);
	one.takes = (label) => label !== '9:screen';
	const stray = two.peers.open(1, '9:screen'), heard = ended(stray);
	await deliver();
	assert.equal(stray.readyState, 'closed');
	assert.ok(heard.closed);
	assert.deepEqual(one.peers.held()[0].channels, []);
});

test('a pair that cannot connect is blocked, for longer each time, until it connects', async () => {
	const one = await page(1), two = await page(2);
	routable = () => false;
	const attempt = async (blockedFor) => {
		const channel = one.peers.open(2, '2:screen'), heard = ended(channel);
		await deliver();
		assert.equal(channel.readyState, 'connecting');
		clock += one.peers.CONNECT_MS + 1;
		one.peers.tick();
		assert.ok(heard.closed, 'whoever held the channel hears');
		assert.ok(!one.peers.reachable(2));
		assert.equal(one.peers.open(2, '2:screen'), null);
		// The other side hears the connection is given up, and counts the failure too.
		await deliver();
		assert.deepEqual(two.peers.held(), []);
		assert.ok(!two.peers.reachable(1));
		clock += blockedFor - 2;
		assert.ok(!one.peers.reachable(2));
		clock += 2;
		assert.ok(one.peers.reachable(2));
	};
	await attempt(one.peers.BLOCK_MS);
	await attempt(one.peers.BLOCK_MS * 2);
	await attempt(one.peers.BLOCK_MS * 4);
	routable = () => true;
	const channel = two.peers.open(1, '1:screen');
	await deliver();
	assert.equal(channel.readyState, 'open');
	// Connected once, the next failure starts from the shortest block again.
	one.peers.drop(2);
	two.peers.drop(1);
	routable = () => false;
	await attempt(one.peers.BLOCK_MS);
});

test('a connection that carries nothing for a while is closed, and both sides let go', async () => {
	const one = await page(1), two = await page(2);
	const channel = two.peers.open(1, '1:screen');
	await deliver();
	clock += one.peers.IDLE_MS * 3;
	one.peers.tick();
	two.peers.tick();
	assert.equal(one.peers.held().length, 1, 'a stream is on it');
	channel.close();
	await settle();
	one.peers.tick();
	clock += one.peers.IDLE_MS - 1;
	one.peers.tick();
	assert.equal(one.peers.held().length, 1);
	clock += 2;
	one.peers.tick();
	assert.deepEqual(one.peers.held(), []);
	assert.deepEqual(sent(), ['1>2 bye']);
	await deliver();
	assert.deepEqual(two.peers.held(), []);
	// Nothing failed: the two may connect again at once.
	assert.ok(one.peers.reachable(2) && two.peers.reachable(1));
	const again = one.peers.open(2, '2:screen');
	await deliver();
	assert.equal(again.readyState, 'open');
	assert.equal(FakeConnection.made.length, 4);
});

test('a signal for a connection since replaced is dropped', async () => {
	const one = await page(1), two = await page(2);
	one.peers.open(2, '2:screen');
	await settle();
	const offer = queue.find((entry) => entry.signal === 'offer');
	const stale = {...offer.payload, session: offer.payload.session + 1};
	two.peers.inbound(1, 'candidate', {session: stale.session, media: '0', index: 0,
		candidate: 'candidate:stale'});
	one.peers.inbound(2, 'answer', {session: stale.session, sdp: 'answer 1 9'});
	one.peers.inbound(2, 'bye', {session: stale.session});
	await deliver();
	assert.deepEqual(one.peers.held().map((pair) => pair.state), ['open']);
	assert.ok(!FakeConnection.made.some((made) => made.candidates.includes('candidate:stale')));
	// The higher id never offers, and an offer from it is not taken.
	two.peers.inbound(1, 'call', {});
	one.peers.inbound(2, 'offer', {session: 5, sdp: 'offer 9'});
	await deliver();
	assert.equal(FakeConnection.made.length, 2);
});

test('a call from someone who lost the connection replaces it', async () => {
	const one = await page(1), two = await page(2);
	const old = one.peers.open(2, '2:screen'), heard = ended(old);
	await deliver();
	// The other page starts over without a word, as one that loaded again would.
	two.peers.reset();
	const fresh = two.peers.open(1, '1:screen');
	await deliver();
	assert.ok(heard.closed, 'the stream on the old connection hears it is gone');
	assert.equal(fresh.readyState, 'open');
	assert.deepEqual(one.peers.held(), [{id: 2, state: 'open', channels: ['1:screen']}]);
});

test('a call that crosses an offer already on its way is left to that offer', async () => {
	const one = await page(1), two = await page(2);
	one.peers.ensure(2);
	two.peers.ensure(1);
	await settle();
	assert.deepEqual(sent().sort(), ['1>2 candidate', '1>2 offer', '2>1 call']);
	await deliver();
	assert.equal(FakeConnection.made.length, 2);
	assert.deepEqual(one.peers.held().map((pair) => pair.state), ['open']);
});

test('a member who leaves takes the connection and what was known of reaching it', async () => {
	const one = await page(1), two = await page(2);
	routable = () => false;
	const channel = one.peers.open(2, '2:mic'), heard = ended(channel);
	await deliver();
	clock += one.peers.CONNECT_MS + 1;
	one.peers.tick();
	assert.ok(heard.closed && !one.peers.reachable(2));
	one.peers.drop(2);
	assert.ok(one.peers.reachable(2));
	// A page that becomes someone else starts with nothing.
	two.peers.configure({me: 7, send: () => {}, incoming: () => true});
	assert.deepEqual(two.peers.held(), []);
	assert.ok(!one.peers.reachable(1), 'nobody connects to themselves');
});

test('a connection that loses its route is replaced after a few seconds, not blocked', async () => {
	const one = await page(1), two = await page(2);
	const channel = two.peers.open(1, '1:screen');
	await deliver();
	assert.equal(channel.readyState, 'open');
	const [first, second] = FakeConnection.made;
	const state = (connection, value) => {
		connection.connectionState = value;
		connection.onconnectionstatechange();
	};
	// A blip: the route comes back within LOST_MS, and nothing changes.
	state(second, 'disconnected');
	clock += two.peers.LOST_MS - 1;
	two.peers.tick();
	state(second, 'connected');
	clock += two.peers.LOST_MS;
	two.peers.tick();
	assert.equal(two.peers.held().length, 1);
	// Gone for good: both ends let go, the stream's channel closes, and the pair may try again.
	const heard = ended(channel);
	state(second, 'disconnected');
	state(first, 'disconnected');
	clock += two.peers.LOST_MS + 1;
	two.peers.tick();
	assert.deepEqual(sent(), ['2>1 bye']);
	await deliver();
	assert.equal(heard.closed, true);
	assert.deepEqual(two.peers.held(), []);
	assert.deepEqual(one.peers.held(), []);
	assert.equal(two.peers.reachable(1), true);
	assert.equal(one.peers.reachable(2), true);
});

test('a connection through a TURN relay is told from a direct one by its chosen route', async () => {
	const {peers} = await page(1);
	const stats = (local, remote, more = []) => new Map([
		{id: 'T', type: 'transport', selectedCandidatePairId: 'P'},
		{id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R'},
		{id: 'L', type: 'local-candidate', candidateType: local},
		{id: 'R', type: 'remote-candidate', candidateType: remote},
		...more,
	].map((report) => [report.id, report]));
	assert.equal(peers.relayedIn(stats('host', 'srflx')), false);
	assert.equal(peers.relayedIn(stats('relay', 'host')), true);
	assert.equal(peers.relayedIn(stats('prflx', 'relay')), true);
	// A relay candidate that was gathered but not chosen says nothing.
	assert.equal(peers.relayedIn(stats('host', 'host', [
		{id: 'X', type: 'local-candidate', candidateType: 'relay'}])), false);
	assert.equal(peers.relayedIn(new Map()), null, 'no route chosen yet');
	assert.equal(peers.relayed(2), null, 'unknown until a connection is looked at');
});

test('what the connections put on the wire is their transports\' count, looked at each second', async () => {
	const {peers} = await page(1);
	const stats = (...reports) => new Map(reports.map((report, at) => [`${at}`, report]));
	const pair = (bytesSent) => ({type: 'candidate-pair', bytesSent});
	assert.equal(peers.sentIn(stats({type: 'transport', bytesSent: 900}, pair(500), pair(400),
		{type: 'data-channel', bytesSent: 7000})), 900);
	assert.equal(peers.sentIn(stats({type: 'transport'}, pair(500), pair(400))), 900,
		'a browser whose transport says nothing');
	assert.equal(peers.sentIn(stats({type: 'data-channel', bytesSent: 7000})), null);

	const one = await page(2);
	await page(3);
	const wide = async (after, sent) => {
		clock += after;
		for (const [connection, bytes] of sent) {
			connection.getStats = async () => stats({type: 'transport', bytesSent: bytes});
		}
		one.peers.tick();
		await settle();
		return one.peers.wireRate(clock);
	};
	one.peers.open(3, 'a');
	await deliver();
	const [first] = FakeConnection.made;
	assert.equal(await wide(1000, [[first, 1000]]), null, 'one look is no rate');
	assert.equal(await wide(1000, [[first, 126000]]), 1000000);
	assert.equal(await wide(500, [[first, 900000]]), 1000000, 'not looked at again so soon');
	assert.equal(await wide(500, [[first, 251000]]), 1000000);
	assert.equal(one.peers.wireRate(clock + peers.WIRE_FRESH_MS), null, 'an old look says nothing');
});

test('a page reaches someone directly once any connection it looked at is not relayed', async () => {
	const {peers} = await page(1);
	assert.equal(peers.anyDirect(), false, 'nothing seen');
	peers.sawRoute(2, true);
	peers.sawRoute(3, true);
	assert.equal(peers.anyDirect(), false, 'only relayed routes');
	assert.equal(peers.relayed(2), true);
	peers.sawRoute(4, false);
	assert.equal(peers.anyDirect(), true);
	peers.sawRoute(4, null);
	assert.equal(peers.relayed(4), null);
	assert.equal(peers.anyDirect(), false, 'forgotten');
	peers.sawRoute(4, false);
	peers.reset();
	assert.equal(peers.anyDirect(), false, 'after reset');
	assert.equal(peers.relayed(2), null);
});

test('a route is read afresh and saved, and asking makes no connection', async () => {
	const one = await page(1);
	await page(2);
	assert.equal(await one.peers.route(2), null);
	assert.equal(FakeConnection.made.length, 0, 'nothing is dialed for a look');
	one.peers.open(2, 'a');
	assert.equal(await one.peers.route(2), null, 'nothing to read before it connects');
	await deliver();
	const [first] = FakeConnection.made;
	const through = (type) => new Map([
		{id: 'T', type: 'transport', selectedCandidatePairId: 'P'},
		{id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R'},
		{id: 'L', type: 'local-candidate', candidateType: type},
		{id: 'R', type: 'remote-candidate', candidateType: 'host'},
	].map((report) => [report.id, report]));
	first.getStats = async () => through('relay');
	assert.equal(await one.peers.route(2), true);
	assert.equal(one.peers.relayed(2), true);
	first.getStats = async () => through('host');
	assert.equal(await one.peers.route(2), false, 'not what was seen last');
	assert.equal(one.peers.relayed(2), false);
	// A look that finds no route says so, whatever was seen before.
	first.getStats = async () => new Map();
	assert.equal(await one.peers.route(2), null);
	assert.equal(one.peers.relayed(2), false);
	// One answered after a later one is dropped, and saves nothing.
	let answer;
	first.getStats = () => new Promise((resolve) => { answer = resolve; });
	const late = one.peers.route(2);
	first.getStats = async () => through('host');
	assert.equal(await one.peers.route(2), false);
	answer(through('relay'));
	assert.equal(await late, null);
	assert.equal(one.peers.relayed(2), false);
	// So is one for a connection since closed.
	first.getStats = () => new Promise((resolve) => { answer = resolve; });
	const gone = one.peers.route(2);
	one.peers.drop(2);
	answer(through('relay'));
	assert.equal(await gone, null);
	assert.equal(one.peers.relayed(2), null);
});

test('a channel nobody takes keeps an idle connection at both ends for a while', async () => {
	const one = await page(1), two = await page(2);
	const channel = two.peers.open(1, '1:screen');
	await deliver();
	channel.close();
	await settle();
	clock += one.peers.IDLE_MS - 1;
	one.takes = () => false;
	two.peers.open(1, 'hywt-try');
	await deliver();
	assert.deepEqual(one.peers.held()[0].channels, [], 'closed at once');
	clock += one.peers.IDLE_MS - 1;
	one.peers.tick();
	two.peers.tick();
	await deliver();
	assert.deepEqual([one.peers.held().length, two.peers.held().length], [1, 1]);
});
