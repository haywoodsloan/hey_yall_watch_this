import assert from 'node:assert/strict';
import {afterEach, beforeEach, test} from 'node:test';

import {PING_INTERVAL_MS, SOCKET_TIMEOUT_MS} from '../../../web/js/net/protocol.js';
import {Signaling} from '../../../web/js/net/signaling.js';

// A WebSocket that records what the page sends and lets the test answer for the server.
class FakeSocket {
	constructor(url) {
		this.url = url;
		this.readyState = 0;
		this.sent = [];
		this.closed = false;
		FakeSocket.made.push(this);
	}

	send(text) {
		this.sent.push(JSON.parse(text));
	}

	close() {
		this.closed = true;
		this.readyState = 3;
	}

	opened() {
		this.readyState = 1;
		this.onopen();
	}

	says(message) {
		this.onmessage({data: JSON.stringify(message)});
	}
}

let realSocket, realInterval, intervals;
beforeEach(() => {
	FakeSocket.made = [];
	realSocket = globalThis.WebSocket;
	globalThis.WebSocket = FakeSocket;
	// The keep-alive must never be a repeating timer of the page's own (signaling.js's `tick`).
	realInterval = globalThis.setInterval;
	intervals = 0;
	globalThis.setInterval = (...args) => {
		intervals++;
		return realInterval(...args);
	};
});
afterEach(() => {
	globalThis.WebSocket = realSocket;
	globalThis.setInterval = realInterval;
});

// A membership whose socket has had its welcome; resolves with it and its socket.
const joined = async () => {
	const net = new Signaling('ws://room.test/ws');
	const welcome = net.open({name: 'Ana', pub: 'key'});
	const socket = FakeSocket.made[0];
	socket.opened();
	socket.says({type: 'welcome', id: 1, room: 'ABCDE', resume: 'token', members: []});
	await welcome;
	return {net, socket, at: performance.now()};
};
const pings = (socket) => socket.sent.filter((message) => message.type === 'ping').length;

test('the keep-alive pings on the upkeep tick every PING_INTERVAL_MS, not on a page timer', async () => {
	const {net, socket, at} = await joined();
	assert.equal(net.state, 'open');
	net.tick(at + PING_INTERVAL_MS - 50);
	assert.equal(pings(socket), 0);
	net.tick(at + PING_INTERVAL_MS + 10);
	assert.equal(pings(socket), 1);
	net.tick(at + PING_INTERVAL_MS + 60);
	assert.equal(pings(socket), 1, 'no second ping within the interval');
	// The server's pong keeps the socket heard, so pinging goes on.
	socket.says({type: 'pong'});
	net.tick(at + 2 * PING_INTERVAL_MS + 20);
	assert.equal(pings(socket), 2);
	assert.equal(intervals, 0, 'no repeating timer of the page\'s own');
	assert.equal(socket.closed, false);
	net.leave();
});

test('a socket heard from for longer than SOCKET_TIMEOUT_MS is given up and joined again',
	async () => {
		const {net, socket} = await joined();
		const states = [];
		net.onState = (state) => states.push(state);
		const heard = net.heardAt;
		net.tick(heard + SOCKET_TIMEOUT_MS - 10);
		assert.equal(net.state, 'open');
		net.tick(heard + SOCKET_TIMEOUT_MS + 10);
		assert.equal(socket.closed, true);
		assert.equal(net.state, 'reconnecting');
		assert.deepEqual(states, ['reconnecting']);
		net.stop('left');
	});

test('a tick does nothing before the welcome or after the membership ends', async () => {
	const net = new Signaling('ws://room.test/ws');
	net.tick(performance.now() + SOCKET_TIMEOUT_MS * 2);
	assert.equal(FakeSocket.made.length, 0);
	const {net: member, socket, at} = await joined();
	member.stop('left');
	member.tick(at + SOCKET_TIMEOUT_MS * 2);
	assert.equal(pings(socket), 0);
	assert.equal(socket.closed, false);
});
