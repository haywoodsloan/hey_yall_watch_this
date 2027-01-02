// A room that comes back after its server restarted, played out between real pages (room.js, with
// its signaling, keys, cards, and chat) and a stand-in for the server, which names owners, numbers
// people, and takes tickets as rooms.py does. Nobody here has WebRTC, so no stream ever starts:
// what is checked is who holds which secret, and what each person sees.

import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {setImmediate} from 'node:timers';

import {FakeStorage} from './fake-storage.mjs';

const element = () => ({style: {}, classList: {add() {}, remove() {}, toggle() {}},
	addEventListener() {}, append() {}, setAttribute() {}, toggleAttribute() {},
	getAttribute: () => null, getContext: () => ({})});
globalThis.document = {querySelector: () => null, createElement: element, addEventListener() {},
	documentElement: element(), body: element(), hidden: false, visibilityState: 'visible'};
globalThis.location = {protocol: 'http:', host: 'room.test', origin: 'http://room.test',
	pathname: '/', search: '', hash: ''};
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
for (const name of ['localStorage', 'sessionStorage']) {
	Object.defineProperty(globalThis, name, {value: new FakeStorage(), configurable: true});
}
const {Room} = await import('../../../web/js/room.js');
const {toBase64} = await import('../../../web/js/crypto/keys.js');

const CODE = 'HYWT22', RECOVERY_MS = 120000, HANDOVER_MS = 1000;
const AUTH_LENGTH = 43;
let clock, server;
performance.now = () => clock;

class Server {
	constructor(before = null) {
		this.boot = `Boot${before ? before.start + 1 : 1}`;
		this.start = before ? before.start + 1 : 1;
		this.down = false;
		// The tickets it takes: those of the server before it with the last change count.
		this.before = before;
		this.endsAt = before ? clock + RECOVERY_MS : 0;
		this.members = new Map();
		this.chosen = 0;
		this.auth = '';
		this.count = 0;
		this.nextId = 1;
		this.streams = new Set();
		this.open = !before;
		this.tickets = new Map();
		// What goes wrong: messages to keep back, and the answer to every join.
		this.hold = () => false;
		this.held = [];
		this.refuseAll = '';
		this.passed = [];
	}

	owner() {
		const ids = [...this.members.keys()];
		return ids.includes(this.chosen) ? this.chosen : Math.min(...ids);
	}

	ticket(id) {
		const text = `t${this.start}-${id}-${this.count}.x`;
		this.tickets.set(text, {id, pub: this.members.get(id).pub, count: this.count});
		return text;
	}

	send(id, message) {
		const member = this.members.get(id);
		if (!member) return;
		if (this.hold(id, message)) this.held.push([id, message]);
		else member.socket.inbox.push(message);
	}

	release() {
		this.hold = () => false;
		for (const [id, message] of this.held.splice(0)) this.send(id, message);
	}

	all(message, skip = 0) {
		for (const id of this.members.keys()) if (id !== skip) this.send(id, message);
	}

	changed() {
		this.count++;
		return () => {
			for (const id of this.members.keys()) {
				this.send(id, {type: 'ticket', ticket: this.ticket(id)});
			}
		};
	}

	refuse(socket, reason) {
		socket.inbox.push({type: 'error', reason, fatal: true, boot: this.boot}, null);
	}

	hello(socket, message) {
		const recovering = clock < this.endsAt;
		if (message.v === 0) return this.refuse(socket, 'protocol_version');
		if (this.refuseAll) return this.refuse(socket, this.refuseAll);
		if (message.resume) return this.refuse(socket, 'resume_expired');
		const ticket = message.ticket && recovering && this.before.tickets.get(message.ticket);
		let id = 0;
		if (ticket && ticket.count === this.before.count && !this.members.has(ticket.id)) {
			if (!this.open) {
				this.open = true;
				this.auth = this.before.auth;
				this.chosen = this.before.chosen;
				this.count = this.before.count;
				this.nextId = 1800000000;
			}
			assert.equal(ticket.pub, message.pub);
			id = ticket.id;
		}
		if (!this.open) return this.refuse(socket, recovering ? 'not_back_yet' : 'room_not_found');
		if (!id && this.auth && message.auth !== this.auth) {
			return this.refuse(socket, message.auth ? 'wrong_password' : 'password_required');
		}
		this.admit(socket, message, id);
	}

	admit(socket, message, id) {
		const was = this.members.size ? this.owner() : 0, restored = id > 0;
		id = id || this.nextId++;
		const member = {id, name: message.name, pub: message.pub};
		socket.member = id;
		this.members.set(id, {...member, socket});
		this.all({type: 'member_joined', member, ...(restored ? {back: true} : {})}, id);
		this.send(id, {type: 'welcome', id, room: CODE, resume: 'r'.repeat(22), resumed: false,
			restored, owner: this.owner(), locked: !!this.auth, replaces: true, set_owner: true,
			kick: true, marks: true, pictures: true, boot: this.boot, ticket: this.ticket(id),
			recovery: Math.max(0, this.endsAt - clock), ice: [], max_members: 16,
			members: [...this.members.values()].map(({id: each, name, pub}) => ({id: each, name, pub})),
			streams: [...this.streams].map((sharer) => ({sharer, kind: 'screen'}))});
		if (was && was !== this.owner()) this.all(this.room(), id);
	}

	room() {
		return {type: 'room', owner: this.owner(), locked: !!this.auth};
	}

	remove(id, more = {}) {
		const was = this.owner();
		this.members.delete(id);
		const tell = this.changed();
		this.all({type: 'member_left', id, ...more});
		if (was !== this.owner()) this.all(this.room());
		tell();
	}

	share(id, on = true) {
		if (on) this.streams.add(id);
		else this.streams.delete(id);
		this.all({type: 'stream', sharer: id, kind: 'screen', on});
	}

	receive(socket, message) {
		const from = socket.member;
		if (message.type === 'create') return this.admit(socket, message, 0);
		if (message.type === 'join') return this.hello(socket, message);
		if (message.type === 'ping') return void socket.inbox.push({type: 'pong'});
		if (!this.members.has(from)) return;
		this.passed.push({from, ...message});
		if (['key', 'card'].includes(message.type)) {
			this.send(message.to, {type: message.type, from, box: message.box});
		} else if (message.type === 'key_request') {
			if (this.owner() !== from) this.send(this.owner(), {type: 'key_request', from});
		} else if (message.type === 'chat') {
			this.all({type: 'chat', from, box: message.box});
		} else if (message.type === 'set_password') {
			this.auth = message.auth || '';
			const tell = this.changed();
			this.all(this.room());
			tell();
		} else if (message.type === 'set_owner') {
			this.chosen = message.to;
			const tell = this.changed();
			this.all({...this.room(), given: true});
			tell();
		}
	}
}

globalThis.WebSocket = class {
	constructor() {
		this.server = server;
		this.readyState = 0;
		this.inbox = [];
		this.member = 0;
		sockets.add(this);
	}

	send(text) {
		if (!this.server.down) this.server.receive(this, JSON.parse(text));
	}

	close() {
		this.readyState = 3;
		sockets.delete(this);
	}

	// One step of the network: opening, or one message, or the end.
	step() {
		if (this.server.down) {
			this.close();
			this.onclose();
		} else if (this.readyState === 0) {
			this.readyState = 1;
			this.onopen();
		} else if (this.inbox.length) {
			const message = this.inbox.shift();
			if (message) return this.onmessage({data: JSON.stringify(message)});
			this.close();
			this.onclose();
		}
	}
};
const sockets = new Set();
let pages;
const turn = () => new Promise((resolve) => setImmediate(resolve));
// Until every message has arrived, and what it set going is sealed, sent, and opened.
const settle = async () => {
	for (let quiet = 0; quiet < 4;) {
		const busy = [...sockets].filter((socket) => socket.readyState === 0 || socket.inbox.length
			|| socket.server.down);
		for (const socket of busy) socket.step();
		await Promise.all(pages.flatMap((page) => (page.keys
			? [page.keys.chain, page.cards.queue.idle()] : [])));
		await turn();
		quiet = busy.length ? 0 : quiet + 1;
	}
};
const pass = async (ms, who = pages) => {
	for (const end = clock + ms; clock < end;) {
		clock += 50;
		for (const page of who) page.tick(clock);
		await settle();
	}
};
const enter = async (name, {code = CODE, password} = {}) => {
	// A browser of their own.
	globalThis.localStorage.items.clear();
	globalThis.sessionStorage.items.clear();
	const page = new Room();
	Object.assign(page, {notices: [], chimes_: [], closed: ''});
	page.onNotice = (text) => page.notices.push(text);
	page.onChime = (sound) => page.chimes_.push(sound);
	page.onClosed = (why) => { page.closed = why; };
	page.store.storage = new FakeStorage();
	pages.push(page);
	const joining = page.join({name, room: code, password});
	let done = false;
	const ended = joining.finally(() => { done = true; });
	while (!done) await settle();
	await ended;
	await settle();
	return page;
};
const crash = () => { server.down = true; };
const start = () => { server = new Server(server); };
// `page` is the one who comes back now; the others have not tried again yet.
const comeBack = async (page) => {
	for (let ms = 0; page.connection !== 'open' && ms < 9000; ms += 50) await pass(50, [page]);
	assert.equal(page.connection, 'open');
};
const secret = (page) => toBase64(page.keys.secrets.get(page.keys.current));
const agree = (...all) => {
	for (const page of all) assert.equal(secret(page), secret(all[0]));
	return secret(all[0]);
};
const requests = () => server.passed.filter((message) => message.type === 'key_request').length;
const three = async (options) => {
	const ann = await enter('Ann', {code: ''});
	if (options && options.password) {
		await ann.setPassword(options.password);
		await settle();
	}
	const all = [ann, await enter('Bo', options), await enter('Cy', options)];
	await pass(2000);
	for (const page of all) Object.assign(page, {notices: [], chimes_: []});
	return all;
};
// The server dies, everyone notices, and a new one starts.
const restart = async () => {
	crash();
	await settle();
	start();
};

beforeEach(() => {
	clock = 1000;
	server = new Server();
	pages = [];
	sockets.clear();
});

test('the owner returns last, after a stand-in and a newcomer: all hold one new secret', async () => {
	const [ann, bo] = await three({password: 'several words'});
	const old = agree(...pages);
	const auth = server.auth;
	assert.equal(auth.length, AUTH_LENGTH);
	await restart();
	await comeBack(bo);
	assert.equal(bo.me, 2);
	assert.equal(bo.isOwner, true, 'stands in');
	assert.equal(secret(bo), old, 'until whoever owned the room could hand over');
	await pass(HANDOVER_MS + 50, [bo]);
	const standIn = secret(bo);
	assert.notEqual(standIn, old);
	const eve = await enter('Eve', {password: 'several words'});
	assert.equal(eve.me, 1800000000);
	assert.equal(agree(bo, eve), standIn);
	// What the stand-in hands over takes a while to come.
	server.hold = (to, message) => message.type === 'key' && to === 1;
	await comeBack(ann);
	assert.equal(ann.isOwner, true);
	assert.equal(bo.isOwner, false);
	await pass(HANDOVER_MS / 2, [ann, bo, eve]);
	server.release();
	await pass(HANDOVER_MS, [ann, bo, eve]);
	const last = agree(ann, bo, eve);
	assert.ok([...ann.keys.secrets.values()].some((held) => toBase64(held) === standIn),
		'and opens what was sealed before it was back');
	assert.ok(![old, standIn].includes(last), 'the owner makes one more');
	assert.ok(ann.keys.secrets.size <= 3);
	assert.equal(server.auth, auth, 'and nobody typed the password again');
});

test('a second old member back before the owner holds the stand-in\'s secret, then the owner\'s',
	async () => {
		const [ann, bo, cy] = await three();
		const old = secret(ann);
		await restart();
		await comeBack(bo);
		await pass(HANDOVER_MS + 50, [bo]);
		const standIn = secret(bo);
		await comeBack(cy);
		assert.equal(requests(), 0, 'it asks once it knows the new owner, and no sooner');
		await pass(HANDOVER_MS + 50, [bo, cy]);
		assert.equal(requests(), 1);
		assert.equal(agree(bo, cy), standIn);
		await comeBack(ann);
		await pass(HANDOVER_MS + 50);
		assert.ok(![old, standIn].includes(agree(ann, bo, cy)));
	});

test('the owner returns just after a member asked the stand-in, whose answer no longer counts',
	async () => {
		const [ann, bo, cy] = await three();
		await restart();
		await comeBack(bo);
		await pass(HANDOVER_MS + 50, [bo]);
		await comeBack(cy);
		// The stand-in's answer is slow, and the owner is faster.
		server.hold = (to, message) => message.type === 'key' && to === cy.me && message.from === bo.me;
		await pass(HANDOVER_MS + 50, [bo, cy]);
		assert.notEqual(secret(cy), secret(bo), 'not answered yet');
		await comeBack(ann);
		server.release();
		await settle();
		await pass(HANDOVER_MS + 50);
		agree(ann, bo, cy);
	});

test('the owner kicked someone just before, and only it has the secret from then', async () => {
	const [ann, bo, cy] = await three();
	const kicked = await enter('Dee');
	await pass(500);
	const known = secret(kicked);
	// The others hear of the kick, and the server dies before it passes the new keys on.
	server.hold = (to, message) => message.type === 'key';
	kicked.net.stop('kicked');
	server.remove(kicked.me, {kicked: true, by: 1});
	await settle();
	assert.notEqual(secret(ann), secret(bo));
	await restart();
	await comeBack(bo);
	await pass(HANDOVER_MS + 50, [bo]);
	assert.notEqual(secret(bo), known);
	await comeBack(cy);
	await comeBack(ann);
	await pass(2 * HANDOVER_MS, [ann, bo, cy]);
	assert.notEqual(agree(ann, bo, cy), known);
	assert.ok(![...kicked.keys.secrets.values()].some((held) => toBase64(held) === secret(ann)));
});

test('the chosen owner returns last of all, in every order', async () => {
	for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
		clock = 1000;
		server = new Server();
		pages = [];
		const all = await three();
		await all[0].setOwner(3);
		await settle();
		const old = agree(...all);
		await restart();
		const here = [];
		for (const at of order) {
			here.push(all[at]);
			await comeBack(all[at]);
			// Some within the hand-over of the one before, some after it.
			await pass(at ? 300 : HANDOVER_MS + 200, here);
		}
		await pass(2 * HANDOVER_MS);
		assert.ok(all.every((page) => page.owner === 3), String(order));
		assert.notEqual(agree(...all), old, String(order));
	}
});

test('what each person sees stays, and nobody is told of anyone leaving or coming back', async () => {
	const [ann, bo, cy] = await three();
	cy.raiseHand();
	ann.saveTopic('Movie night');
	bo.setStatus('brb');
	ann.chat.send('Before');
	server.share(cy.me);
	server.share(bo.me);
	await pass(1000);
	const watcher = ann.streams.watcher(cy.me, 'screen');
	Object.assign(watcher, {level: 0.3, muted: true, videoOff: true});
	const messages = ann.chat.messages, kex = toBase64(ann.keys.kex), {hand} = cy.cards;
	assert.deepEqual(messages.map((message) => message.text), ['Before']);
	const handAt = ann.queue();
	for (const page of pages) Object.assign(page, {notices: [], chimes_: []});
	await restart();
	await comeBack(ann);
	assert.deepEqual([...ann.members.keys()], [1], 'only who is back is listed');
	assert.deepEqual([...ann.awaited.keys()].sort(), [2, 3]);
	// Typed at once, before anyone else is there.
	ann.chat.send('Anyone?');
	await pass(5000, [ann]);
	await comeBack(cy);
	await comeBack(bo);
	server.share(cy.me);
	server.share(bo.me);
	await pass(3000);
	assert.deepEqual([...ann.members.keys()].sort(), [1, 2, 3]);
	assert.equal(ann.awaited.size + ann.awaitedScreens.size, 0);
	for (const page of pages) {
		assert.deepEqual(page.notices, [], page.nameOf(page.me));
		assert.deepEqual(page.chimes_, [], page.nameOf(page.me));
		assert.equal(page.topic.text, 'Movie night');
		assert.ok(page.chat.messages.every((message) => !message.gap));
	}
	assert.equal(ann.streams.watcher(cy.me, 'screen'), watcher);
	assert.deepEqual([watcher.level, watcher.muted, watcher.videoOff], [0.3, true, true]);
	assert.equal(toBase64(ann.keys.kex), kex);
	assert.equal(cy.cards.hand, hand);
	assert.deepEqual(ann.queue().map(({id, n}) => [id, n]), handAt.map(({id, n}) => [id, n]));
	assert.equal(ann.statusOf(bo.me), bo.cards.status);
	bo.chat.send('After');
	await pass(500);
	assert.deepEqual(ann.chat.messages.map((message) => message.text), ['Before', 'Anyone?', 'After']);
	assert.deepEqual(cy.chat.messages.map((message) => message.text).slice(-1), ['After']);
	// Someone new is news, and so is a screen that stops and starts again later.
	await enter('Eve');
	assert.deepEqual(ann.notices, ['Eve joined.']);
	assert.deepEqual(ann.chimes_, ['join']);
	server.share(bo.me, false);
	await pass(11000);
	server.share(bo.me);
	await settle();
	assert.deepEqual(ann.chimes_, ['join', 'screen']);
});

test('a poll is caught up on with each person as they come back', async () => {
	const [ann, bo, cy] = await three();
	const poll = cy.chat.postPoll({question: 'Which?', choices: ['This', 'That'], others: false,
		closes: 0});
	await pass(500);
	assert.ok(ann.chat.pollOf(poll));
	await restart();
	await comeBack(ann);
	await comeBack(bo);
	assert.equal(bo.chat.vote(poll, 'This'), bo.sync.held(poll, Date.now()) ? 'no' : '');
	await comeBack(cy);
	// Its writer, who knows whether it closed, is asked too.
	assert.equal(ann.sync.windows.has(cy.me), true);
	await pass(4000);
	assert.equal(ann.sync.held(poll, Date.now()), false);
});

test('those who do not come back are let go of without a word when the time ends', async () => {
	const [ann, bo, cy] = await three();
	server.share(cy.me);
	await settle();
	await restart();
	await comeBack(ann);
	await pass(1000, [ann]);
	// The server restarts again: who was awaited still is.
	server.down = true;
	await settle();
	const {before} = server;
	server = new Server(server);
	// A ticket from before both restarts is good: the count is as it was.
	for (const [text, ticket] of before.tickets) server.before.tickets.set(text, ticket);
	await comeBack(ann);
	assert.deepEqual([...ann.awaited.keys()].sort(), [2, 3]);
	await comeBack(bo);
	assert.deepEqual([...ann.awaited.keys()], [3]);
	const left = ann.recoverUntil - clock;
	assert.ok(left > 100000 && left <= RECOVERY_MS);
	assert.ok(ann.streams.watchers.has('3:screen'));
	clock += left - 100;
	for (const page of [ann, bo]) page.net.heardAt = clock;
	await pass(50, [ann, bo]);
	assert.equal(ann.awaited.size, 1);
	ann.notices = [];
	await pass(100, [ann, bo]);
	assert.equal(ann.awaited.size + ann.awaitedScreens.size, 0);
	assert.equal(ann.streams.watchers.has('3:screen'), false);
	assert.deepEqual(ann.notices, []);
	agree(ann, bo);
});

test('what this page shares is shared again, with a microphone that was off left off', async () => {
	const [ann] = await three();
	const stopped = [];
	const capture = {gauge: null, stop: () => stopped.push('screen')};
	const off = {gauge: null, stop: () => stopped.push('mic')};
	ann.captures.set('screen', capture);
	ann.heldMic = off;
	ann.shareCapture('screen', capture);
	const share = ann.streams.shares.get('screen');
	// There is no encoder here: the share stands still.
	share.update = () => {};
	await restart();
	await pass(50, [ann]);
	assert.deepEqual(stopped, [], 'captures run on while the server is down');
	await comeBack(ann);
	assert.notEqual(ann.streams.shares.get('screen'), share);
	assert.equal(ann.streams.shares.get('screen').item, capture);
	assert.deepEqual([...ann.streams.shares.keys()], ['screen']);
	assert.equal(ann.heldMic, off);
	assert.deepEqual(stopped, []);
});

test('`restarting` is true from the server\'s word, or its new start, until the room is back',
	async () => {
		const [ann, bo] = await three();
		let drawn = 0;
		ann.onChange = () => { drawn++; };
		assert.equal(ann.restarting, false);
		server.all({type: 'stopping'});
		await settle();
		assert.equal(ann.restarting, true);
		assert.ok(drawn > 0);
		assert.deepEqual(ann.notices, []);
		await restart();
		assert.equal(ann.restarting, true);
		await comeBack(ann);
		assert.equal(ann.restarting, false);
		// One that heard nothing knows by the refusal, which the page draws too.
		const net = bo.net;
		net.stopping = false;
		assert.equal(bo.restarting, false);
		server.refuseAll = 'not_back_yet';
		const seen = [];
		bo.onChange = () => seen.push(bo.restarting);
		await pass(6000, [ann, bo]);
		assert.equal(bo.restarting, true);
		assert.equal(seen.at(-1), true);
		server.refuseAll = '';
		await comeBack(bo);
		assert.equal(bo.restarting, false);
	});

// What the room keeps in this browser once it ended with each reason.
const keptAfter = async (answer) => {
	const [ann] = await three();
	ann.chat.send('Secret plans');
	await pass(500);
	assert.equal(ann.store.load(CODE).messages.length, 1);
	crash();
	await settle();
	const lostAt = clock;
	if (answer) {
		start();
		server.refuseAll = answer;
	}
	while (!ann.closed && clock < lostAt + 130000) await pass(50, [ann]);
	return {ann, after: clock - lostAt, kept: ann.store.load(CODE).messages.length};
};

test('a room that did not come back takes its chat with it, and a server never heard keeps it',
	async () => {
		const gone = await keptAfter('not_back_yet');
		assert.equal(gone.ann.closed, 'not_restored');
		assert.equal(gone.kept, 0);
		assert.ok(gone.after >= 120000 && gone.after <= 124000);
		server = new Server();
		pages = [];
		const silent = await keptAfter('');
		assert.equal(silent.ann.closed, 'unreachable');
		assert.equal(silent.kept, 1);
		server = new Server();
		pages = [];
		const shut = await keptAfter('wrong_password');
		assert.equal(shut.ann.closed, 'wrong_password');
		assert.ok(shut.after < 4000);
		assert.equal(shut.kept, 1);
	});

test('a server that wants a newer page finds the place and the ticket kept for the reload',
	async () => {
		const [ann] = await three();
		const boot = 'B'.repeat(22);
		ann.net.boot = boot;
		const {ticket} = ann.net;
		await restart();
		server.refuseAll = 'protocol_version';
		await pass(3000, [ann]);
		assert.equal(ann.closed, 'protocol_version');
		const kept = JSON.parse(sessionStorage.getItem('hywt.seat'));
		assert.deepEqual([kept.room, kept.token, kept.ticket, kept.boot],
			[CODE, 'r'.repeat(22), ticket, boot]);
		// Leaving on purpose keeps nothing.
		sessionStorage.removeItem('hywt.seat');
		ann.leave(true);
		assert.equal(sessionStorage.getItem('hywt.seat'), null);
	});

test('a page whose ticket is outdated joins as someone new once the room is open', async () => {
	const [ann, bo] = await three();
	bo.chat.send('Before');
	await pass(500);
	// A change whose tickets never reached Bo.
	server.hold = (to, message) => message.type === 'ticket' && to === bo.me;
	server.changed()();
	await settle();
	await restart();
	await pass(4000, [bo]);
	assert.equal(bo.connection, 'reconnecting');
	assert.equal(bo.restarting, true);
	await comeBack(ann);
	await comeBack(bo);
	assert.equal(bo.me, 1800000000);
	assert.equal(bo.awaited.size, 0);
	assert.ok(bo.chat.messages.some((message) => message.gap));
	await pass(2000, [ann, bo]);
	agree(ann, bo);
});

// Bo stands in, removes the password, and changes the keys past any that the others hold.
const unlocked = async (bo) => {
	await comeBack(bo);
	await pass(HANDOVER_MS + 50, [bo]);
	assert.equal(await bo.setPassword(null), true);
	await settle();
	for (let n = 0; n < 3; n++) {
		const passer = await enter('Passer');
		passer.leave();
		server.remove(passer.me);
		await settle();
	}
	assert.equal(server.auth, '');
};

test('whoever returns after a stand-in removed the password gets the room\'s keys from it',
	async () => {
		for (const order of [[0, 2], [2, 0]]) {
			server = new Server();
			pages = [];
			const all = await three({password: 'several words'}), bo = all[1];
			await restart();
			await unlocked(bo);
			for (const at of order) {
				await comeBack(all[at]);
				await pass(3000, [bo, all[at]]);
				agree(bo, all[at]);
			}
			await pass(15000, all);
			agree(...all);
			assert.deepEqual(all.map((page) => page.closed), ['', '', '']);
			assert.equal(all[0].isOwner, true);
			const eve = await enter('Eve');
			assert.equal(secret(eve), secret(bo), 'with no password');
		}
	});

test('a page that nobody can tell the password is gone ends with words, and keeps its key',
	async () => {
		for (const back of [0, 2]) {
			server = new Server();
			pages = [];
			const all = await three({password: 'several words'}), bo = all[1], page = all[back];
			await restart();
			await unlocked(bo);
			// Only someone who never knew the password is left.
			const eve = await enter('Eve');
			bo.leave();
			server.remove(bo.me);
			await settle();
			const {kex} = page.keys;
			await comeBack(page);
			assert.equal(page.locked, false, 'says the server');
			await pass(8000, [page, eve]);
			assert.equal(page.closed, '', 'it may take a moment');
			assert.equal(await page.setPassword('new words'), false);
			await pass(4000, [page, eve]);
			assert.equal(page.closed, 'password_gone');
			assert.equal(page.keys.kex, kex);
			assert.ok(page.chat.messages);
			assert.equal(eve.closed, '');
			assert.ok(eve.keys.ready);
		}
	});

const keysFrom = (page) => server.passed.filter((message) => message.type === 'key'
	&& message.from === page.me).length;

test('an owner back after a stand-in removed the password waits for its keys, however late',
	async () => {
		for (const late of [3000, 9000]) {
			server = new Server();
			pages = [];
			const all = await three({password: 'several words'}), [ann, bo, cy] = all;
			await restart();
			await unlocked(bo);
			await comeBack(cy);
			await pass(3000, [bo, cy]);
			const held = agree(bo, cy);
			server.hold = (to, message) => message.type === 'key' && to === 1;
			await comeBack(ann);
			assert.equal(ann.isOwner, true);
			await pass(late - 500, all);
			// Someone new comes meanwhile, and waits with her.
			const eve = await enter('Eve');
			await pass(500);
			assert.equal(keysFrom(ann), 0, 'she hands out no keys of the old password');
			assert.equal(agree(bo, cy), held);
			assert.equal(bo.keys.open && cy.keys.open, true);
			assert.equal(eve.keys.ready, false);
			server.release();
			await settle();
			await pass(3000);
			const now = agree(ann, bo, cy, eve);
			assert.notEqual(now, held, 'and makes the new one the restart calls for');
			assert.ok(pages.filter((page) => !page.closed).every((page) => page.keys.open));
			assert.deepEqual(all.map((page) => page.closed), ['', '', '']);
			agree(bo, await enter('Fay'));
		}
	});

test('an owner whose stand-in\'s keys never come leaves with words, and the room goes on', async () => {
	const all = await three({password: 'several words'}), [ann, bo, cy] = all;
	await restart();
	await unlocked(bo);
	await comeBack(cy);
	await pass(3000, [bo, cy]);
	const held = agree(bo, cy);
	server.hold = (to, message) => message.type === 'key' && to === 1;
	await comeBack(ann);
	const eve = await enter('Eve');
	await pass(11500, [...all, eve]);
	assert.equal(ann.closed, 'password_gone');
	assert.equal(keysFrom(ann), 0);
	assert.equal(agree(bo, cy), held);
	server.held = [];
	server.release();
	server.remove(ann.me);
	await settle();
	await pass(3000, [bo, cy, eve]);
	agree(bo, cy, eve);
	assert.deepEqual([bo.closed, cy.closed, eve.closed], ['', '', '']);
});

test('where everyone who knew the password is in doubt, nobody hands out keys, and each leaves',
	async () => {
		const all = await three({password: 'several words'}), [ann, bo, cy] = all;
		await restart();
		await unlocked(bo);
		const eve = await enter('Eve');
		bo.leave();
		server.remove(bo.me);
		await settle();
		await comeBack(ann);
		await pass(4000, [ann, eve]);
		await comeBack(cy);
		await pass(7000, [ann, cy, eve]);
		assert.equal(ann.closed, 'password_gone');
		assert.equal(cy.closed, '');
		// Cy, in doubt as well, owns the room now.
		server.remove(ann.me);
		await settle();
		assert.equal(cy.isOwner, true);
		await pass(1500, [cy, eve]);
		assert.equal(keysFrom(ann) + keysFrom(cy), 0);
		await pass(4000, [cy, eve]);
		assert.equal(cy.closed, 'password_gone');
		server.remove(cy.me);
		await settle();
		assert.equal(eve.isOwner, true);
		agree(eve, await enter('Fay'));
	});

test('a page that did not own the room before, and does now, takes the stand-in\'s keys too',
	async () => {
		const [ann, bo, cy] = await three({password: 'several words'});
		await ann.setOwner(bo.me);
		await settle();
		assert.equal(bo.isOwner, true);
		// Bo never comes back: Cy stands in, then Ann owns the room.
		await restart();
		await unlocked(cy);
		await comeBack(ann);
		assert.equal(ann.isOwner, true);
		await pass(3000, [ann, cy]);
		agree(ann, cy);
		assert.equal(ann.keys.doubt, false);
		await pass(12000, [ann, cy]);
		assert.equal(ann.closed, '');
	});

test('a password set again ends the doubt, by the room\'s word or by a welcome', async () => {
	for (const again of ['room', 'welcome']) {
		server = new Server();
		pages = [];
		const [, bo, cy] = await three({password: 'several words'});
		await restart();
		await unlocked(bo);
		server.hold = (to, message) => message.type === 'key' && to === cy.me;
		await comeBack(cy);
		await pass(2000, [bo, cy]);
		assert.equal(cy.keys.doubt, true);
		server.held = [];
		if (again === 'room') server.release();
		assert.equal(await bo.setPassword('several words'), true);
		await settle();
		if (again === 'welcome') {
			// Nothing but the next welcome says so.
			cy.keys.doubted();
			server.held = [];
			server.release();
			cy.welcomed({...cy.net.welcome, resumed: true, restored: false, locked: true,
				members: [...server.members.values()].map(({id, name, pub}) => ({id, name, pub})),
				owner: bo.me}, null);
		}
		assert.equal(cy.locked, true);
		assert.equal(cy.keys.doubt, false);
		await pass(15000, [bo, cy]);
		assert.equal(cy.closed, '');
		agree(bo, cy);
		agree(bo, await enter('Eve', {password: 'several words'}));
	}
});
