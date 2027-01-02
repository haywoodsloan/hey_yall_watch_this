// What a Room does about a password: pausing while its person hasn't typed it, what it sends
// the server by itself, and what welcomes may not change (room.js). The rooms share a pretend
// server; the engine runs with no links, and the captures are stood in for.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {OPEN_KEX, newIdentity, passwordKeys, sealBox, toBase64} from
	'../../../web/js/crypto/keys.js';
import {FakeStorage} from './fake-storage.mjs';

const CODE = 'HYWT22';
let clock = 100000;
performance.now = () => clock;
globalThis.location = {protocol: 'http:', host: 'test', origin: 'http://test', pathname: '/',
	search: '', hash: ''};
globalThis.document = {hidden: false, visibilityState: 'visible', querySelector: () => null,
	documentElement: {toggleAttribute() {}},
	createElement: () => ({width: 0, height: 0, getContext: () => null}),
	addEventListener() {}, removeEventListener() {}};
globalThis.window = {addEventListener() {}, removeEventListener() {}};
globalThis.localStorage = new FakeStorage();
globalThis.sessionStorage = new FakeStorage();

const {Room} = await import('../../../web/js/room.js');

// A capture as a Room holds one.
const capture = () => ({stopped: false, gauge: null, stop() { this.stopped = true; }});

// The server, as far as a Room knows it.
const server = () => {
	const members = new Map(), pages = new Map(), sent = [];
	let next = 1, chosen = 0, auth = null;
	const owner = () => {
		const here = [...members.values()].filter((member) => !member.away)
			.map((member) => member.id);
		return here.includes(chosen) ? chosen : Math.min(...here);
	};
	const roomMessage = () => ({type: 'room', owner: owner(), locked: !!auth});
	const deliver = (id, message) => {
		const page = pages.get(id);
		if (page && page.up) page.room.receive(structuredClone(message));
	};
	const broadcast = (message, except = 0) => {
		for (const id of members.keys()) if (id !== except) deliver(id, message);
	};
	const welcome = (id, resumed) => ({type: 'welcome', room: CODE, id, resumed, owner: owner(),
		locked: !!auth, members: [...members.values()].map((member) => ({...member})), streams: [],
		ice: [], set_owner: true, kick: true});
	const handle = (from, message) => {
		if (message.type === 'set_password') {
			if (from !== owner()) return;
			auth = message.auth;
			broadcast(roomMessage());
		} else if (message.type === 'set_owner') {
			if (from !== owner()) return;
			if (world.refuse) {
				world.refuse = false;
				// As from a server: after the send has returned.
				return void setTimeout(() => deliver(from, {type: 'error', reason: 'owner_too_often'}));
			}
			chosen = message.to;
			broadcast({...roomMessage(), given: true});
		} else if (message.type === 'key' || message.type === 'card') {
			deliver(message.to, {type: message.type, from, box: message.box});
		} else if (message.type === 'key_request') {
			deliver(owner(), {type: 'key_request', from});
		} else if (message.type === 'chat') {
			broadcast({type: 'chat', from, box: message.box});
		}
	};
	const settle = async () => {
		for (let round = 0; round < 12; round++) {
			for (const {room} of pages.values()) {
				if (room.keys) await room.keys.chain;
				if (room.cards) await room.cards.queue.idle();
			}
			await new Promise((resolve) => setTimeout(resolve, 1));
		}
	};
	const world = {
		sent, pages, members, settle, owner,
		// Set to lose a message on its way, as one sent just before a socket drops is.
		lose: () => false,
		refuse: false,
		get auth() { return auth; },
		set auth(value) { auth = value; },
		from: (id, type) => sent.filter((message) => message.from === id && message.type === type),
		async join(name, {password, tv = false} = {}) {
			const room = new Room();
			const id = next++;
			const page = {id, room, up: true};
			room.net = {
				get connected() { return page.up; },
				async open(hello) {
					this.hello = hello;
					if (auth && hello.auth !== auth) throw new Error('wrong_password');
					members.set(id, {id, name, pub: hello.pub, away: false, tv});
					pages.set(id, page);
					this.welcome = welcome(id, false);
					return structuredClone(this.welcome);
				},
				send(message) {
					if (!page.up) return false;
					const copy = {from: id, ...structuredClone(message)};
					sent.push(copy);
					if (!world.lose(copy)) handle(id, message);
					return true;
				},
				tick() {}, leave() {},
			};
			globalThis.localStorage = new FakeStorage();
			await room.join({name, room: CODE, password});
			broadcast({type: 'member_joined', member: {...members.get(id)}}, id);
			await settle();
			return page;
		},
		async leave(page) {
			page.up = false;
			members.delete(page.id);
			pages.delete(page.id);
			broadcast({type: 'member_left', id: page.id});
			broadcast(roomMessage());
			await settle();
		},
		// A page's socket drops, and its place is held.
		async drop(page) {
			const was = owner();
			page.up = false;
			page.room.netState('reconnecting', '');
			members.get(page.id).away = true;
			broadcast({type: 'member_away', id: page.id, away: true});
			if (owner() !== was) broadcast(roomMessage());
			await settle();
		},
		// It takes its place back.
		resume(page) {
			const was = owner();
			page.up = true;
			members.get(page.id).away = false;
			broadcast({type: 'member_away', id: page.id, away: false}, page.id);
			page.room.receive(welcome(page.id, true));
			page.room.netState('open', '');
			if (owner() !== was) broadcast(roomMessage(), page.id);
		},
		async tick(ms) {
			clock += ms;
			for (const page of pages.values()) if (page.up) page.room.tick(clock);
			await settle();
		},
		// Time passing, a second at a time.
		async pass(seconds) {
			for (let second = 0; second < seconds; second++) await world.tick(1000);
		},
	};
	return world;
};
const secret = (page) => page.room.keys.ready
	&& toBase64(page.room.keys.secrets.get(page.room.keys.current));
const setPassword = async (world, page, words) => {
	assert.ok(await page.room.setPassword(words));
	await world.settle();
};
const type = async (world, page, words) => {
	const done = await page.room.typePassword(words);
	await world.settle();
	return done;
};
const waits = (page) => !!page.room.keys.waiting;

test('a page that waits shares nothing, and shares again once the password is typed', async () => {
	const world = server();
	const ana = await world.join('Ana'), ben = await world.join('Ben');
	const mic = capture();
	ben.room.captures.set('mic', mic);
	ben.room.shareCapture('mic', mic);
	await setPassword(world, ana, 'correct horse');
	assert.ok(waits(ben));
	assert.equal(ben.room.streams.shares.size, 0);
	assert.ok(!mic.stopped && ben.room.captures.get('mic') === mic, 'the microphone stays open');
	ben.room.shareCapture('mic', mic);
	assert.equal(ben.room.streams.shares.size, 0);
	assert.ok(!ana.room.cards.unproven(ben.id, clock));
	assert.ok(ana.room.cards.unproven(ben.id, clock + 3000));
	assert.equal(await type(world, ben, 'wrong'), false);
	assert.ok(waits(ben));
	// Spaces a paste brought along don't count.
	assert.equal(await type(world, ben, ' correct horse '), true);
	assert.equal(secret(ben), secret(ana));
	assert.ok(ben.room.streams.shares.has('mic'));
	assert.equal(ben.room.net.hello.auth, world.auth);
	assert.ok(ana.room.cards.proven(ben.id));
	assert.equal(world.from(ben.id, 'set_password').length, 0);
});

test('a waiting page asks for no stream', async () => {
	const world = server();
	const ana = await world.join('Ana'), ben = await world.join('Ben');
	await setPassword(world, ana, 'correct horse');
	ben.room.receive({type: 'stream', sharer: ana.id, kind: 'screen', on: true});
	await world.pass(8);
	assert.equal(world.from(ben.id, 'media_ticket').length, 0);
	await type(world, ben, 'correct horse');
	await world.pass(2);
	assert.ok(world.from(ben.id, 'media_ticket').length);
});

test('the password goes to the server only once nothing is sealed under what came before', async () => {
	const world = server();
	const ana = await world.join('Ana');
	const before = secret(ana);
	let held;
	world.lose = (message) => {
		if (message.type === 'set_password') held = secret(ana);
		return false;
	};
	await setPassword(world, ana, 'correct horse');
	assert.notEqual(held, before);
	// Nothing changes where the server can't be told.
	ana.up = false;
	const now = secret(ana);
	assert.equal(await ana.room.setPassword('another'), false);
	assert.equal(secret(ana), now);
});

test('a microphone opened as the wait began is closed again', async () => {
	const world = server();
	const ana = await world.join('Ana'), ben = await world.join('Ben');
	const mic = capture();
	ben.room.openMic = async () => {
		await setPassword(world, ana, 'correct horse');
		return mic;
	};
	assert.equal(await ben.room.startMic(), null);
	assert.ok(mic.stopped);
	assert.ok(!ben.room.captures.has('mic') && !ben.room.mic);
});

for (const waiting of [false, true]) {
	test(`no later welcome changes the key of a page ${
		waiting ? 'that is waiting' : 'with a password'}`, async () => {
		const world = server();
		const ana = await world.join('Ana');
		await setPassword(world, ana, 'correct horse');
		const ben = await world.join('Ben', {password: 'correct horse'});
		if (waiting) await setPassword(world, ana, 'battery staple');
		assert.equal(waits(ben), waiting);
		const {kex} = ben.room.keys, identity = await newIdentity();
		const me = {id: ben.id, name: 'Ben', pub: ben.room.identity.pub};
		const ghost = {id: 1, name: 'Ana', pub: identity.pub};
		for (const welcome of [
			{members: [ghost, me]}, {members: []}, {members: [ghost, me]},
			{members: [ghost, {...me, id: 9}], id: 9}, {members: [ghost, me], room: 'ABCDE'},
		]) {
			ben.room.receive({type: 'welcome', room: CODE, id: ben.id, owner: 1, locked: false,
				streams: [], resumed: false, ...welcome});
			const box = await sealBox(identity, ben.room.identity.pub, ben.room.code, 1,
				ben.room.me, {kex: OPEN_KEX},
				{epoch: 99, current: 77, keys: [[77, toBase64(new Uint8Array(32))]]});
			ben.room.receive({type: 'key', from: 1, box});
			await world.settle();
			assert.deepEqual(ben.room.keys.kex, kex);
			assert.ok(!ben.room.keys.secrets.has(77));
			if (waiting) assert.ok(waits(ben));
		}
	});
}

test('a waiting owner who types the password tells the server to ask for it', async () => {
	const world = server();
	const ana = await world.join('Ana'), ben = await world.join('Ben');
	await setPassword(world, ana, 'correct horse');
	await world.leave(ana);
	assert.equal(world.owner(), ben.id);
	assert.ok(waits(ben));
	assert.ok(await type(world, ben, 'correct horse'));
	assert.equal(world.from(ben.id, 'set_password').length, 1);
	const {auth} = await passwordKeys('correct horse', CODE);
	assert.equal(world.auth, auth);
});

const lost = (world, page) => (message) => message.from === page.id;
// Two passwords the server knows, and a room where Ana owns, with Ben there.
const authOf = async (words) => (words ? (await passwordKeys(words, CODE)).auth : null);
const pair = async (words = '') => {
	const world = server();
	const ana = await world.join('Ana');
	if (words) await setPassword(world, ana, words);
	const ben = await world.join('Ben', {password: words || undefined});
	return {world, ana, ben};
};
// Ana comes back, and every step a returning owner takes has its time.
const back = async (world, page) => {
	world.resume(page);
	await world.settle();
	await world.pass(9);
};

for (const [what, before, after] of [['set', '', 'two'], ['change', 'one', 'two'],
	['removal', 'one', '']]) {
	test(`an owner's ${what} lost with the socket goes out again`, async () => {
		const {world, ana, ben} = await pair(before);
		world.lose = lost(world, ana);
		await setPassword(world, ana, after);
		assert.equal(world.auth, await authOf(before));
		await world.drop(ana);
		assert.equal(world.owner(), ben.id);
		world.lose = () => false;
		await back(world, ana);
		assert.ok(!waits(ana), 'she is asked for nothing');
		assert.equal(world.auth, await authOf(after));
		// Ben has her boxes: they make him wait, and the new password lets him in.
		assert.ok(waits(ben));
		assert.equal(ben.room.keys.waiting.removed, !after);
		if (after) {
			assert.ok(await type(world, ben, after));
			assert.equal(secret(ben), secret(ana));
		}
	});
}

test('key boxes lost with the socket go out again, though the server had the password', async () => {
	const {world, ana, ben} = await pair('one');
	world.lose = (message) => message.from === ana.id && message.type === 'key';
	await setPassword(world, ana, 'two');
	await world.drop(ana);
	world.lose = () => false;
	await back(world, ana);
	assert.ok(!waits(ana));
	assert.equal(world.auth, await authOf('two'));
	assert.ok(waits(ben));
	assert.ok(await type(world, ben, 'two'));
});

for (const [what, theirs] of [['changed', 'three'], ['removed', '']]) {
	test(`an owner whose stand-in ${what} the password waits, and sends nothing`, async () => {
		const {world, ana, ben} = await pair('one');
		await world.drop(ana);
		await setPassword(world, ben, theirs);
		const sent = world.sent.length;
		await back(world, ana);
		assert.ok(waits(ana));
		assert.equal(world.auth, await authOf(theirs));
		assert.deepEqual(world.sent.slice(sent).filter((message) => message.from === ana.id
			&& ['set_password', 'key', 'set_owner'].includes(message.type)), []);
	});
}

test('an owner who lost a change of her own types the stand-in\'s password', async () => {
	const {world, ana, ben} = await pair('one');
	world.lose = lost(world, ana);
	await setPassword(world, ana, 'two');
	await world.drop(ana);
	world.lose = () => false;
	await setPassword(world, ben, 'three');
	assert.ok(ana.room.keys.epoch >= ben.room.keys.epoch);
	const sent = world.sent.length;
	await back(world, ana);
	assert.ok(waits(ana));
	assert.ok(!world.sent.slice(sent).some((message) => message.type === 'set_password'));
	assert.equal(world.auth, await authOf('three'));
	assert.ok(await type(world, ana, 'three'));
	assert.equal(secret(ana), secret(ben));
	assert.equal(secret(ben), secret(ana));
});

test('a stand-in who changed it and left leaves the change with whoever typed it', async () => {
	const {world, ana, ben} = await pair('one');
	const cy = await world.join('Cy', {password: 'one'});
	await world.drop(ana);
	await setPassword(world, ben, 'three');
	assert.ok(await type(world, cy, 'three'));
	await world.leave(ben);
	await back(world, ana);
	assert.ok(waits(ana));
	assert.ok(await type(world, ana, 'three'));
	assert.ok(!waits(ana) && !waits(cy));
	await world.pass(3);
	assert.equal(secret(ana), secret(cy));
});

test('a stand-in\'s box that comes two seconds late still keeps the old password out', async () => {
	const {world, ana, ben} = await pair('one');
	await world.drop(ana);
	await setPassword(world, ben, 'two');
	// Ben's box for her is on its way for two seconds.
	const held = [];
	const {send} = ben.room.net;
	ben.room.net.send = (message) => {
		if (message.type === 'key' && message.to === ana.id) {
			held.push(message);
			return true;
		}
		return send(message);
	};
	world.resume(ana);
	await world.settle();
	await world.pass(2);
	assert.ok(held.length);
	ben.room.net.send = send;
	for (const message of held) send(message);
	await world.settle();
	await world.pass(8);
	assert.ok(waits(ana));
	assert.equal(world.from(ana.id, 'set_password').length, 1, 'only the one from before');
	assert.equal(world.auth, await authOf('two'));
	// Whoever still has the old one is let in by no one.
	await assert.rejects(world.join('Cy', {password: 'one'}), /wrong_password/);
});

test('someone who joins while a stand-in is behind gets in when the owner is back', async () => {
	const {world, ana, ben} = await pair('one');
	world.lose = (message) => message.from === ana.id && message.type === 'key';
	await setPassword(world, ana, 'two');
	await world.drop(ana);
	world.lose = () => false;
	assert.ok(!waits(ben), 'Ben never heard');
	const cy = await world.join('Cy', {password: 'two'});
	assert.ok(waits(cy));
	await back(world, ana);
	assert.ok(!waits(cy));
	assert.equal(secret(cy), secret(ana));
	assert.ok(waits(ben));
});

test('an owner restores an earlier password over a stand-in\'s', async () => {
	const {world, ana, ben} = await pair('one');
	const cy = await world.join('Cy', {password: 'one'});
	await world.drop(ana);
	await setPassword(world, ben, 'two');
	await back(world, ana);
	assert.ok(waits(ana) && waits(cy));
	await setPassword(world, ana, 'one');
	await world.pass(2);
	assert.ok(!waits(cy), 'Cy, who still waits with it, gets in by himself');
	assert.equal(secret(cy), secret(ana));
	assert.ok(waits(ben));
	assert.ok(await type(world, ben, 'one'));
});

test('a page away as the password changes is asked as soon as it is back', async () => {
	const {world, ana, ben} = await pair('one');
	await world.drop(ben);
	await setPassword(world, ana, 'two');
	assert.ok(!waits(ben));
	world.resume(ben);
	await world.settle();
	assert.ok(waits(ben));
	assert.equal(world.from(ben.id, 'key_request').length, 1);
	// And again after the next change, waiting as he is.
	await world.drop(ben);
	await setPassword(world, ana, 'three');
	world.resume(ben);
	await world.settle();
	assert.equal(world.from(ben.id, 'key_request').length, 2);
	await world.pass(6);
	assert.equal(world.from(ben.id, 'key_request').length, 2);
	assert.equal(await type(world, ben, 'two'), false);
	assert.ok(await type(world, ben, 'three'));
	assert.equal(secret(ben), secret(ana));
});

test('a page resumed under a new owner takes that owner\'s box', async () => {
	const {world, ana, ben} = await pair('one');
	const cy = await world.join('Cy', {password: 'one'});
	await world.drop(cy);
	await world.leave(ana);
	assert.equal(world.owner(), ben.id);
	world.resume(cy);
	await world.settle();
	assert.equal(cy.room.keys.owner, ben.id);
	assert.equal(secret(cy), secret(ben));
	assert.ok(!waits(cy));
});

test('a page that becomes owner while away, having missed a change, waits', async () => {
	const {world, ana, ben} = await pair('one');
	const cy = await world.join('Cy', {password: 'one'});
	await world.drop(ben);
	await setPassword(world, ana, 'two');
	assert.ok(await type(world, cy, 'two'));
	await world.drop(ana);
	assert.equal(world.owner(), cy.id);
	const sent = world.sent.length;
	await back(world, ben);
	assert.equal(world.owner(), ben.id);
	assert.ok(waits(ben));
	assert.ok(!world.sent.slice(sent).some((message) => message.from === ben.id
		&& message.type === 'set_password'));
	assert.equal(world.auth, await authOf('two'));
});

test('a returning owner told of a password she never had waits', async () => {
	const {world, ana, ben} = await pair();
	await world.drop(ana);
	// Ben's boxes to her are lost, as a server could lose them.
	world.lose = (message) => message.from === ben.id && message.type === 'key';
	await setPassword(world, ben, 'two');
	await back(world, ana);
	assert.ok(waits(ana));
	assert.equal(world.from(ana.id, 'set_password').length, 0);
});

test('an answer that does not fit is asked for again, no more than every 5 seconds', async () => {
	const {world, ana} = await pair();
	// The server keeps saying the room is open.
	world.lose = (message) => message.type === 'set_password';
	await setPassword(world, ana, 'one');
	ana.room.receive({type: 'room', owner: ana.id, locked: false});
	await world.pass(3);
	assert.equal(world.from(ana.id, 'set_password').length, 1);
	await world.pass(3);
	assert.equal(world.from(ana.id, 'set_password').length, 2);
	world.lose = () => false;
	ana.room.receive({type: 'room', owner: ana.id, locked: false});
	await world.pass(6);
	assert.equal(world.auth, await authOf('one'));
	const sent = world.from(ana.id, 'set_password').length;
	await world.pass(12);
	assert.equal(world.from(ana.id, 'set_password').length, sent);
});

// Ana sets a password and leaves, and Ben, who hasn't typed it, is the owner.
const idle = async (words = 'one') => {
	const {world, ana, ben} = await pair();
	await setPassword(world, ana, words);
	await world.leave(ana);
	assert.equal(world.owner(), ben.id);
	assert.ok(waits(ben));
	const notices = [];
	ben.room.onNotice = (text) => notices.push(text);
	return {world, ben, notices};
};
const noticing = (page) => {
	const said = [];
	page.room.onNotice = (text) => said.push(text);
	return said;
};

test('a waiting owner hands the room to whoever joins next, who starts it over', async () => {
	const {world, ben, notices} = await idle();
	const cy = await world.join('Cy', {password: 'one'});
	const said = noticing(cy);
	await world.pass(3);
	assert.equal(world.from(ben.id, 'set_owner').length, 1);
	assert.equal(world.owner(), cy.id);
	assert.ok(cy.room.keys.ready && !waits(cy));
	assert.ok(said.includes('You\'re the room owner now.'), said.join('|'));
	assert.ok(notices.includes('Cy is the room owner now.'), notices.join('|'));
	const dee = await world.join('Dee', {password: 'one'});
	await world.pass(1);
	assert.equal(secret(dee), secret(cy));
});

test('a TV is passed over, and after a refusal the next ask tries again', async () => {
	const {world, ben} = await idle();
	await world.join('Telly', {password: 'one', tv: true});
	await world.pass(5);
	assert.equal(world.from(ben.id, 'set_owner').length, 0);
	world.refuse = true;
	const cy = await world.join('Cy', {password: 'one'});
	await world.pass(6);
	assert.equal(world.from(ben.id, 'set_owner').length, 2);
	assert.equal(world.owner(), cy.id);
});

test('after a removal the new link\'s joiner takes the room on, and an old link waits', async () => {
	const {world, ana, ben} = await pair('one');
	const eve = await world.join('Eve', {password: 'one'});
	await setPassword(world, ana, '');
	await world.leave(ana);
	await world.leave(eve);
	assert.ok(waits(ben));
	const cy = await world.join('Cy');
	await world.pass(9);
	assert.equal(world.owner(), cy.id);
	assert.equal(world.from(cy.id, 'set_password').length, 0);
	const dee = await world.join('Dee', {password: 'one'});
	await world.pass(1);
	assert.ok(waits(dee) && dee.room.keys.waiting.removed);
});

test('a joiner by an old link who takes the room on gives the server their password', async () => {
	const {world, ana, ben} = await pair('one');
	await setPassword(world, ana, '');
	await world.leave(ana);
	assert.ok(waits(ben));
	const cy = await world.join('Cy', {password: 'one'});
	await world.pass(4);
	assert.equal(world.owner(), cy.id);
	assert.equal(world.auth, null, 'not inside the new owner\'s window');
	await world.pass(6);
	assert.equal(world.auth, await authOf('one'));
	assert.equal(world.from(cy.id, 'set_password').length, 1);
});

test('someone in the room who still has the earlier secrets takes the new owner\'s', async () => {
	const {world, ana, ben} = await pair();
	const eve = await world.join('Eve');
	await setPassword(world, ana, 'one');
	assert.ok(await type(world, eve, 'one'));
	await world.leave(ana);
	assert.equal(world.owner(), ben.id);
	const cy = await world.join('Cy', {password: 'one'});
	await world.pass(3);
	assert.equal(world.owner(), cy.id);
	assert.ok(waits(ben) && !waits(eve));
	assert.equal(secret(eve), secret(cy));
});

test('a hand-over by someone who typed it says who did it', async () => {
	const {world, ana, ben} = await pair('one');
	const said = noticing(ben);
	await world.pass(2);
	assert.ok(await ana.room.setOwner(ben.id));
	await world.settle();
	assert.ok(said.includes('Ana made you the room owner. You can set its password now.'),
		said.join('|'));
	await world.pass(8);
	assert.equal(world.from(ben.id, 'set_password').length, 0);
});

test('the invite link says so while its page has a password, or waits for one', async () => {
	const {world, ana, ben} = await pair();
	assert.equal(ana.room.link, `http://test/#${CODE}`);
	await setPassword(world, ana, 'one');
	assert.equal(ana.room.link, `http://test/#-${CODE}`);
	assert.equal(ben.room.link, `http://test/#-${CODE}`, 'waiting');
	await setPassword(world, ana, '');
	assert.equal(ana.room.link, `http://test/#${CODE}`);
	assert.equal(ben.room.link, `http://test/#-${CODE}`);
});
