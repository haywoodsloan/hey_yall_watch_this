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

// From here on, a server that restarted: time is the test's own, and only the upkeep tick moves
// it, as in a hidden tab, whose timers may run once a minute.
const TICK = 50, LOST = 120000;
const AUTH = 'a'.repeat(43);
const welcomeOf = (more = {}) => ({type: 'welcome', id: 1, room: 'ABCDE', resume: 'token',
	members: [], boot: 'first', ticket: 'signed.one', recovery: 0, ...more});
const world = (t) => {
	const clock = {now: 1000};
	t.mock.method(performance, 'now', () => clock.now);
	const timers = [];
	t.mock.method(globalThis, 'setTimeout', (...args) => timers.push(args));
	t.mock.method(globalThis, 'clearTimeout', () => {});
	return {
		clock, timers,
		pass(net, ms) {
			for (const end = clock.now + ms; clock.now < end;) {
				clock.now += TICK;
				net.tick(clock.now);
			}
		},
	};
};
const last = () => FakeSocket.made[FakeSocket.made.length - 1];
// The server refuses what the newest socket asked, and closes it.
const refuse = (reason, boot = 'second') => {
	const socket = last();
	socket.says({type: 'error', reason, fatal: true, ...(boot ? {boot} : {})});
	socket.readyState = 3;
	socket.onclose();
	return socket;
};
const lose = (socket) => {
	socket.readyState = 3;
	socket.onclose();
};
const member = async (t, more, hello = {}) => {
	const time = world(t);
	const net = new Signaling('ws://room.test/ws');
	const states = [], messages = [];
	net.onState = (state, why) => states.push(why ? `${state}:${why}` : state);
	net.onMessage = (message) => messages.push(message);
	const open = net.open({name: 'Ana', pub: 'key', room: 'ABCDE', ...hello});
	last().opened();
	last().says(welcomeOf(more));
	await open;
	states.length = 0;
	time.timers.length = 0;
	return {...time, net, states, messages};
};
// The next try, its socket open; what it asked.
const nextTry = ({net, pass}, within = 4000) => {
	const made = FakeSocket.made.length;
	for (let ms = 0; ms < within && FakeSocket.made.length === made; ms += TICK) pass(net, TICK);
	assert.equal(FakeSocket.made.length, made + 1, `a try within ${within} ms`);
	last().opened();
	return last().sent[0];
};

test('a server that restarted is sent the ticket once it says so, and not before', async (t) => {
	const page = await member(t, {}, {auth: AUTH});
	lose(last());
	const resume = nextTry(page);
	assert.equal(resume.resume, 'token');
	assert.equal('ticket' in resume, false, 'not known to have restarted yet');
	refuse('resume_expired');
	// At once, with no wait.
	last().opened();
	const join = last().sent[0];
	assert.equal(join.ticket, 'signed.one');
	assert.equal(join.auth, AUTH, 'for a room whose password is another by now');
	assert.equal('resume' in join || 'replaces' in join, false);
	assert.equal(page.net.restarting, true);
	last().says(welcomeOf({boot: 'second', ticket: 'signed.two', restored: true}));
	assert.equal(page.net.restarting, false);
	assert.equal(page.messages.at(-1).restored, true);
	// The next drop is of this server: back to a resume.
	lose(last());
	const again = nextTry(page);
	assert.equal('ticket' in again, false);
	assert.equal(again.resume, 'token');
});

test('a server that ran on, or one from before tickets, is never sent one', async (t) => {
	for (const boot of ['first', '']) {
		await t.test(boot || 'no boot', async (t) => {
			const page = await member(t);
			lose(last());
			nextTry(page);
			refuse('resume_expired', boot);
			last().opened();
			assert.equal('ticket' in last().sent[0], false);
			assert.equal('resume' in last().sent[0], false);
			// As it always was: the room is gone.
			refuse('room_not_found', boot);
			assert.deepEqual(page.states.at(-1), 'closed:room_not_found');
		});
	}
});

// A page whose place is surely gone: lost, and every try for it unanswered, for a minute.
const awayLong = (page) => {
	lose(last());
	for (let ms = 0; ms < 60000; ms += 4000) {
		if (!last().closed) lose(last());
		page.pass(page.net, 4000);
	}
	lose(last());
};
// What asks which start of the server answers: a hello of no version, which is refused uncounted.
const PROBE = {type: 'join', v: 0};

test('a page away long asks for its place no more, which would count as a failed join',
	async (t) => {
		for (const boot of ['first', '']) {
			await t.test(boot || 'no boot', async (t) => {
				const page = await member(t, {}, {auth: AUTH});
				awayLong(page);
				assert.deepEqual(nextTry(page), PROBE);
				refuse('protocol_version', boot);
				// The server ran on: in afresh at once, as ever, with no ticket.
				last().opened();
				const join = last().sent[0];
				assert.equal(join.auth, AUTH);
				assert.equal('resume' in join || 'ticket' in join, false);
				last().says(welcomeOf({id: 2, boot}));
				assert.equal(page.net.state, 'open');
				assert.equal(page.net.restarting, false);
				// The place it has now is asked for at the next drop.
				lose(last());
				assert.equal(nextTry(page).resume, 'token');
				page.net.stop('left');
			});
		}
	});

test('a page away long uses its ticket where the server restarted, which needs no password',
	async (t) => {
		const page = await member(t);
		awayLong(page);
		assert.deepEqual(nextTry(page), PROBE);
		refuse('protocol_version');
		assert.equal(page.net.restarting, true);
		last().opened();
		const join = last().sent[0];
		assert.equal(join.ticket, 'signed.one');
		assert.equal('resume' in join, false);
		page.net.stop('left');
	});

test('a page away long that is not told which start it is asks again', async (t) => {
	const page = await member(t);
	awayLong(page);
	assert.deepEqual(nextTry(page), PROBE);
	lose(last());
	assert.deepEqual(nextTry(page), PROBE);
	// A server that wants a newer page still says so to the join itself.
	refuse('protocol_version', 'first');
	last().opened();
	refuse('protocol_version', 'first');
	assert.deepEqual(page.states.at(-1), 'closed:protocol_version');
});

// A full server, or one with too many sockets from an address, refuses before it reads the hello.
for (const reason of ['slow_down', 'server_full']) {
	for (const long of [false, true]) {
		test(`${long ? 'asking which start it is' : 'a resume'} refused with ${reason} by a server `
			+ 'that restarted is followed by the ticket alone', async (t) => {
			const page = await member(t, {}, {auth: AUTH});
			if (long) awayLong(page);
			else lose(last());
			const asked = nextTry(page);
			if (long) assert.deepEqual(asked, PROBE);
			else assert.equal(asked.resume, 'token');
			refuse(reason);
			assert.equal(page.net.state, 'reconnecting');
			const join = nextTry(page, 10100);
			assert.equal(join.ticket, 'signed.one');
			assert.equal(join.auth, AUTH);
			assert.equal('resume' in join, false);
			last().says(welcomeOf({boot: 'second', ticket: 'signed.two', restored: true}));
			assert.equal(page.net.state, 'open');
			page.net.stop('left');
		});
	}
	test(`a resume refused with ${reason} and no ticket is followed by a join by code`, async (t) => {
		const page = await member(t, {ticket: undefined});
		lose(last());
		nextTry(page);
		refuse(reason);
		const join = nextTry(page, 10100);
		assert.equal('resume' in join || 'ticket' in join, false);
		page.net.stop('left');
	});
}

test('without a ticket a page away long joins afresh, as it always did', async (t) => {
	const page = await member(t, {ticket: undefined});
	lose(last());
	for (let ms = 0; ms < 48000; ms += 4000) {
		if (!last().closed) lose(last());
		page.pass(page.net, 4000);
	}
	lose(last());
	assert.equal('resume' in nextTry(page), false);
	page.net.stop('left');
});

test('the newest ticket is the one sent, and a welcome without one takes the old away', async (t) => {
	const page = await member(t);
	last().says({type: 'ticket', ticket: 'signed.newer'});
	assert.equal(page.net.ticket, 'signed.newer');
	assert.deepEqual(page.messages, [], 'nobody else needs to hear of it');
	lose(last());
	nextTry(page);
	last().says(welcomeOf({resumed: true, ticket: undefined}));
	assert.equal(page.net.ticket, '', 'its count is not on the disk');
	last().says({type: 'ticket', ticket: 'signed.later'});
	assert.equal(page.net.ticket, 'signed.later');
	for (const bad of [5, null, '', 'x'.repeat(1025), 'no dot', undefined]) {
		last().says({type: 'ticket', ticket: bad});
		assert.equal(page.net.ticket, '');
	}
	page.net.stop('left');
});

test('a lost page tries at least every 4 seconds from the tick alone, and drops a try that hangs',
	async (t) => {
		const page = await member(t);
		lose(last());
		const made = [];
		let seen = FakeSocket.made.length;
		const lostAt = page.clock.now;
		// Some tries are refused at once, some hang without opening, some open and say nothing.
		while (page.clock.now - lostAt < LOST - 1000) {
			page.pass(page.net, TICK);
			if (FakeSocket.made.length === seen) continue;
			assert.equal(FakeSocket.made.length, ++seen, 'one at a time');
			made.push(page.clock.now);
			if (seen % 3 === 0) lose(last());
			else if (seen % 3 === 1) last().opened();
		}
		for (let at = 1; at < made.length; at++) {
			assert.ok(made[at] - made[at - 1] <= 4000, `${made[at] - made[at - 1]} ms between tries`);
		}
		assert.ok(made[0] - lostAt <= 300);
		assert.ok(FakeSocket.made.slice(0, -1).every((socket) => socket.readyState === 3));
		assert.equal(page.timers.length, 0, 'no timer of the page\'s own, which a hidden tab slows');
		assert.equal(intervals, 0);
		// Nobody ever answered: the page cannot know that it restarted.
		// The try under way as the time ends is let finish.
		page.pass(page.net, 1000 + 4000);
		assert.deepEqual(page.states.at(-1), 'closed:unreachable');
		assert.equal(last().closed, true);
	});

for (const reason of ['not_back_yet', 'room_not_found', 'server_full', 'slow_down']) {
	test(`${reason} is tried again with the ticket for 2 minutes, and no longer`, async (t) => {
		const page = await member(t);
		const lostAt = page.clock.now;
		lose(last());
		nextTry(page);
		refuse('resume_expired');
		let tries = 0;
		while (page.net.state !== 'closed') {
			if (last().readyState === 0) {
				last().opened();
				assert.equal(last().sent[0].ticket, 'signed.one');
				tries++;
				refuse(reason);
			}
			if (page.net.state !== 'closed') page.pass(page.net, TICK);
			assert.ok(page.clock.now - lostAt <= LOST + TICK);
		}
		assert.ok(page.clock.now - lostAt >= LOST, 'not sooner');
		assert.ok(reason === 'slow_down' ? tries >= 12 && tries <= 14 : tries >= 30, `${tries} tries`);
		assert.deepEqual(page.states.filter((state) => state.startsWith('closed')),
			['closed:not_restored']);
	});
}

test('a ticket the server cannot read is put away, and the page joins by code every 10 seconds',
	async (t) => {
		const page = await member(t, {}, {auth: AUTH});
		lose(last());
		nextTry(page);
		refuse('resume_expired');
		last().opened();
		const first = page.clock.now;
		refuse('bad_ticket');
		const times = [];
		for (const reason of ['not_back_yet', 'slow_down', 'room_not_found']) {
			const join = nextTry(page, 10100);
			times.push(page.clock.now);
			assert.equal('ticket' in join || 'resume' in join, false);
			assert.equal(join.auth, AUTH);
			refuse(reason);
		}
		assert.ok(times.every((at, n) => at - (n ? times[n - 1] : first) >= 10000), String(times));
		assert.equal(page.net.restarting, true);
		// The room is open: in, as someone new.
		nextTry(page, 10100);
		last().says(welcomeOf({id: 1800000000, boot: 'second', ticket: 'signed.two', restored: false}));
		assert.equal(page.net.state, 'open');
		page.net.stop('left');
	});

test('a room that is open and wants another password ends the page at once', async (t) => {
	for (const reason of ['wrong_password', 'password_required', 'try_later', 'room_full']) {
		await t.test(reason, async (t) => {
			const page = await member(t);
			lose(last());
			nextTry(page);
			refuse('resume_expired');
			last().opened();
			refuse(reason);
			assert.deepEqual(page.states.at(-1), `closed:${reason}`);
			assert.equal(page.net.restarting, false);
		});
	}
});

test('a stop the server announced is a restart at once, and a resume to the same one is none',
	async (t) => {
		const page = await member(t);
		last().says({type: 'stopping'});
		assert.equal(page.net.restarting, true);
		assert.deepEqual(page.messages.map((message) => message.type), ['stopping']);
		lose(last());
		assert.equal(page.net.restarting, true);
		nextTry(page);
		last().says(welcomeOf({resumed: true}));
		assert.equal(page.net.restarting, false);
		page.net.stop('left');
	});

test('a computer that sleeps between a refusal and its close never sends the ticket with a resume',
	async (t) => {
		const page = await member(t);
		lose(last());
		assert.equal(nextTry(page).resume, 'token');
		// The refusal is in, and the computer sleeps before the socket closes.
		last().says({type: 'error', reason: 'resume_expired', fatal: true, boot: 'second'});
		page.clock.now += 10000;
		const again = nextTry(page, TICK);
		assert.equal(again.resume, 'token');
		assert.equal('ticket' in again, false, 'which the server takes for a broken join');
		refuse('resume_expired');
		last().opened();
		assert.equal(last().sent[0].ticket, 'signed.one');
		assert.equal('resume' in last().sent[0], false);
		page.net.stop('left');
	});

test('a page hears of the restart while it is still on its way back', async (t) => {
	const page = await member(t);
	lose(last());
	nextTry(page);
	page.states.length = 0;
	refuse('resume_expired');
	assert.deepEqual(page.states, ['reconnecting'], 'so that the notice is drawn');
	assert.equal(page.net.restarting, true);
	page.net.leave();
	assert.equal(page.net.restarting, false);
	const made = FakeSocket.made.length;
	page.pass(page.net, 20000);
	assert.equal(FakeSocket.made.length, made, 'Leave ends it');
});

test('a computer that slept past the 2 minutes tries once more, by its ticket and its code',
	async (t) => {
		const page = await member(t);
		lose(last());
		page.pass(page.net, 1000);
		lose(last());
		page.clock.now += 3600000;
		assert.deepEqual(nextTry(page, TICK), PROBE);
		refuse('protocol_version');
		last().opened();
		assert.equal(last().sent[0].ticket, 'signed.one');
		refuse('room_not_found');
		assert.deepEqual(page.states.at(-1), 'closed:not_restored');
	});

test('a computer that slept finds a server too busy to say, and still gets in by its ticket',
	async (t) => {
		const page = await member(t);
		page.clock.now += 3600000;
		page.net.tick(page.clock.now);
		assert.equal(nextTry(page).resume, 'token', 'it only now lost the server');
		refuse('slow_down');
		const join = nextTry(page, 10100);
		assert.equal(join.ticket, 'signed.one');
		assert.equal('resume' in join, false);
		page.net.stop('left');
	});

// A page reloaded while the server was down: it holds the last page's ticket, and no welcome.
const reloaded = (hello = {}) => {
	const net = new Signaling('ws://room.test/ws');
	const outcome = net.open({name: 'Ana', pub: 'other', room: 'ABCDE', replaces: 'seat',
		ticket: 'signed.one', boot: 'first', ...hello})
		.then((welcome) => welcome.id, (error) => error.message);
	last().opened();
	return {net, outcome};
};

test('a reload joins plainly, then with the ticket where the server restarted', async () => {
	const {net, outcome} = reloaded({auth: AUTH});
	assert.equal('ticket' in last().sent[0], false);
	refuse('not_back_yet');
	last().opened();
	const join = last().sent[0];
	assert.deepEqual([join.ticket, join.replaces, join.auth], ['signed.one', 'seat', AUTH]);
	last().says(welcomeOf({id: 1800000000, boot: 'second', restored: false}));
	assert.equal(await outcome, 1800000000);
	net.stop('left');
});

test('a reload sends its ticket once, and ends with what the server says', async () => {
	for (const [boot, first, second] of [['second', 'not_back_yet', 'not_back_yet'],
		['second', 'not_back_yet', 'password_required'], ['second', 'not_back_yet', 'bad_ticket'],
		['second', 'not_back_yet', 'slow_down'], ['first', 'not_back_yet', ''],
		['', 'not_back_yet', ''], ['second', 'room_not_found', ''],
		['second', 'password_required', ''], ['second', 'slow_down', '']]) {
		const {outcome} = reloaded();
		const made = FakeSocket.made.length;
		refuse(first, boot);
		if (second) {
			last().opened();
			assert.equal(last().sent[0].ticket, 'signed.one');
			refuse(second, boot);
		}
		assert.equal(FakeSocket.made.length, made + (second ? 1 : 0));
		assert.equal(await outcome, second || first);
	}
});
