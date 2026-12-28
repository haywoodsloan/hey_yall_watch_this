// Marks between several pages, on a server and a clock of their own, with real keys and boxes.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {newIdentity, randomBytes, sealChat, sealMark} from '../../../web/js/crypto/keys.js';
import {Marks, decodePoints, encodePoints} from '../../../web/js/marks.js';
import {RoomKeys} from '../../../web/js/room-keys.js';
import {FakeStorage} from './fake-storage.mjs';

const ROOM = 'HYWT22';

// A room of pages and the server between them.
const hub = () => {
	const pages = new Map();
	const sent = [];
	const streams = new Set();
	const clock = {now: 1000};
	// Return true to have the server refuse a `mark` message instead of passing it on.
	let refuses = () => false;
	const all = () => [...pages.values()].filter((page) => !page.left);
	const present = () => all().filter((page) => !page.away);
	const owner = () => Math.min(...(present().length ? present() : all()).map((page) => page.id));
	const roster = () => all().map((page) => ({id: page.id, pub: page.pub, away: page.away}));
	const settle = async () => {
		for (let round = 0; round < 8; round++) {
			await Promise.all([...pages.values()].map((page) => Promise.all([page.keys.chain,
				page.marks.queue.idle(), page.marks.sealing.idle()])));
			await new Promise((resolve) => globalThis.setImmediate(resolve));
		}
	};
	const others = (page) => present().filter((each) => each !== page)
		.map(({id, pub}) => ({id, pub}));
	const keysFollow = (joined = [], left = false) => {
		for (const page of present()) {
			page.keys.roster(owner(), others(page), joined.filter((each) => each.id !== page.id),
				left);
		}
	};
	const deliver = (page, from, box) => page.marks.received(from, box);
	const welcome = (page, resumed) => ({id: page.id, members: roster(), marks: true, resumed,
		streams: [...streams].map((sharer) => ({sharer, kind: 'screen'}))});
	const room = {
		pages, sent, clock, settle, owner, deliver,
		refuse(filter) {
			refuses = filter;
		},
		send(page, message) {
			if (!page.connected) return false;
			sent.push({from: page.id, ...message});
			if (message.type === 'mark') {
				if (refuses(page, message)) {
					page.marks.refused();
					return true;
				}
				for (const other of present()) {
					if (other !== page && (message.to === undefined || message.to === other.id)) {
						deliver(other, page.id, message.box);
					}
				}
			} else if (message.type === 'key') {
				const to = pages.get(message.to);
				if (to && !to.away) {
					to.keys.received({id: page.id, pub: page.pub}, message.box, others(to));
				}
			} else if (message.type === 'key_request') {
				pages.get(owner()).keys.requested({id: page.id, pub: page.pub});
			}
			return true;
		},
		async join(id, {storage = new FakeStorage()} = {}) {
			const identity = await newIdentity();
			const page = {id, pub: identity.pub, away: false, left: false, connected: true};
			page.keys = new RoomKeys(identity, (message) => room.send(page, message));
			page.marks = new Marks({keys: page.keys, storage, clock: () => clock.now,
				get me() { return page.id; },
				code: ROOM,
				get owner() { return owner(); },
				get connected() { return page.connected; },
				send: (message) => room.send(page, message),
				member: (who) => roster().find((each) => each.id === who),
				members: () => roster()});
			page.keys.onAnswer = (isNew) => page.marks.keyAnswered(isNew);
			page.keys.onChange = () => page.marks.keysChanged();
			pages.set(id, page);
			page.keys.begin(ROOM, id, owner(), null);
			page.marks.welcomed(welcome(page, false), false);
			for (const each of present()) {
				if (each !== page) each.marks.joined({id});
			}
			keysFollow([{id, pub: page.pub}]);
			await settle();
			return page;
		},
		async leave(id) {
			const page = pages.get(id);
			page.left = true;
			page.connected = false;
			streams.delete(id);
			for (const each of present()) {
				each.marks.stream(id, 'screen', false);
				each.marks.left(id);
			}
			keysFollow([], true);
			await settle();
		},
		// A page's connection drops and its place is held.
		async away(id) {
			const page = pages.get(id);
			page.away = true;
			page.connected = false;
			for (const each of present()) each.marks.away(id, true);
			keysFollow();
			await settle();
		},
		async back(id) {
			const page = pages.get(id);
			page.away = false;
			page.connected = true;
			page.marks.welcomed(welcome(page, true), true);
			for (const each of present()) if (each !== page) each.marks.away(id, false);
			keysFollow();
			await settle();
		},
		async share(id) {
			const page = pages.get(id);
			streams.add(id);
			page.marks.screenStarted();
			for (const each of present()) each.marks.stream(id, 'screen', true);
			await settle();
		},
		async stop(id) {
			streams.delete(id);
			pages.get(id).marks.screenStopped();
			for (const each of present()) each.marks.stream(id, 'screen', false);
			await settle();
		},
		async run(ms) {
			for (let at = 0; at < ms; at += 100) {
				clock.now += 100;
				for (const page of present()) page.marks.tick();
				await settle();
			}
		},
	};
	return room;
};

// What `page` draws on `sharer`'s screen: points and lines as `sender:number`.
const shows = (page, sharer) => {
	const view = page.marks.view(sharer);
	return view && {points: view.points.map((each) => each.from),
		lines: view.lines.map((each) => `${each.from}:${each.m}`)};
};
const draw = async (room, page, sharer, {keep = false, points = [[10, 10], [500, 500]]} = {}) => {
	page.marks.keep = keep;
	const line = page.marks.startLine(sharer, ...points[0]);
	assert.ok(line, 'the screen takes a line');
	for (const point of points.slice(1)) {
		room.clock.now += 60;
		line.add(...point);
	}
	line.end();
	await room.run(500);
};

const three = async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	await room.share(1);
	await room.run(1000);
	return {room, ana, ben, cy};
};

test('points are numbers of 16 bits, packed', () => {
	const points = [[0, 65535], [256, 1]];
	assert.deepEqual(decodePoints(encodePoints(points)), points);
	assert.equal(decodePoints('AAA'), null);
	assert.equal(decodePoints(encodePoints(Array.from({length: 201}, () => [1, 1]))), null);
});

test('a point and a line reach everyone, the sharer included', async () => {
	const {room, ana, ben, cy} = await three();
	assert.ok(ben.marks.takes(1), 'the sharer said marks are on');
	assert.equal(ben.marks.point(1, 100, 200), true);
	await draw(room, cy, 1);
	for (const page of [ana, ben, cy]) {
		assert.deepEqual(shows(page, 1), {points: [2], lines: ['3:1']}, `page ${page.id}`);
	}
	assert.equal(ana.marks.view(1).points[0].c, ben.marks.view(1).points[0].c);
	assert.notEqual(ana.marks.view(1).points[0].c, ana.marks.view(1).lines[0].c);
	// Nothing in the clear says where, or in what color.
	for (const message of room.sent.filter((each) => each.type === 'mark')) {
		assert.deepEqual(Object.keys(message).filter((key) => key !== 'to').sort(),
			['box', 'from', 'type']);
	}
});

test('a line of 200 points at the largest values fits one box', async () => {
	const {room, ben} = await three();
	ben.marks.m = 2 ** 30;
	const line = ben.marks.startLine(1, 65535, 65535);
	for (let n = 1; n < 200; n++) {
		room.clock.now += 50;
		line.add(65535 - n % 2, 65535);
	}
	line.end();
	await room.run(3000);
	const longest = Math.max(...room.sent.filter((each) => each.type === 'mark')
		.map((each) => each.box.length));
	assert.ok(longest > 1400 && longest <= 2048, `${longest}`);
});

test('a drag past 200 points goes on as another line, and ends as one', async () => {
	const {room, ana, ben} = await three();
	const line = ben.marks.startLine(1, 0, 0);
	for (let n = 1; n < 260; n++) {
		room.clock.now += 50;
		line.add(n, n);
		if (n % 20 === 0) await room.run(100);
	}
	line.end();
	await room.run(1000);
	const lines = ana.marks.view(1).lines;
	assert.equal(lines.length, 2);
	assert.equal(lines[0].points.length, 200);
	assert.deepEqual(lines[1].points[0], lines[0].points[199]);
	await room.run(6000);
	assert.deepEqual(shows(ana, 1).lines, []);
});

test('a replayed box, a chat box, and a box as another member draw nothing', async () => {
	const {room, ana, ben, cy} = await three();
	await draw(room, ben, 1, {keep: true});
	const mine = room.sent.filter((each) => each.type === 'mark' && each.from === 2);
	cy.marks.board.clear(1, 2, 100);
	cy.marks.board.screens.get(1).people.clear();
	for (const each of mine) room.deliver(cy, 2, each.box);
	await room.settle();
	assert.deepEqual(shows(cy, 1).lines, [], 'replayed');
	// The same box as another member's does not open.
	const key = ben.keys.current, secret = ben.keys.secrets.get(key);
	const box = await sealMark(key, secret, ROOM, 2, {n: 1000, top: 3, k: 'point', s: 1, c: 1,
		m: 50, clears: ana.marks.clears, u: 1, v: 1});
	room.deliver(cy, 3, box);
	const chat = await sealChat(key, secret, ROOM, 2, {n: 1001, top: 3, k: 'point', s: 1, c: 1,
		m: 51, clears: ana.marks.clears, u: 1, v: 1});
	room.deliver(cy, 2, chat);
	await room.settle();
	assert.deepEqual(shows(cy, 1).points, []);
	room.deliver(cy, 2, box);
	await room.settle();
	assert.deepEqual(shows(cy, 1).points, [2], 'the box itself is good');
});

test('only the sharer says anything about its screen, and only a person clears their marks', async () => {
	const {room, ana, ben, cy} = await three();
	await draw(room, ben, 1, {keep: true});
	const key = cy.keys.current, secret = cy.keys.secrets.get(key);
	const forge = async (payload) => {
		room.deliver(ana, 3, await sealMark(key, secret, ROOM, 3, {n: 900 + payload.i, top: 3,
			...payload}));
		await room.settle();
	};
	await forge({i: 0, k: 'screen', on: false, clears: 99});
	await forge({i: 1, k: 'clear', s: 1, upto: 100});
	assert.deepEqual(shows(ana, 1).lines, ['2:1']);
	assert.ok(ana.marks.takes(1));
});

test('a newcomer gets kept lines, and no faded one; boxes from before it draw nothing', async () => {
	const {room, ana, ben} = await three();
	await draw(room, ben, 1, {keep: true});
	await draw(room, ben, 1);
	await room.run(6000);
	const before = room.sent.filter((each) => each.type === 'mark');
	const dee = await room.join(4);
	for (const each of before) room.deliver(dee, each.from, each.box);
	await room.settle();
	assert.equal(shows(dee, 1), null, 'nothing from before it joined');
	await room.run(3000);
	assert.deepEqual(shows(dee, 1), {points: [], lines: ['2:1']});
	assert.equal(ana.marks.takes(1), true);
});

test('a member away catches up, and so does everyone on what it did as it dropped', async () => {
	const {room, ana, ben, cy} = await three();
	await draw(room, ben, 1, {keep: true});
	// Ben clears his own as the connection goes: the box is lost.
	ben.connected = false;
	ben.marks.clearMine(1);
	await room.away(2);
	await draw(room, cy, 1, {keep: true});
	await draw(room, ana, 1, {keep: true});
	ana.marks.clearMine(1);
	await room.run(500);
	await room.back(2);
	await room.run(4000);
	for (const page of [ana, ben, cy]) {
		assert.deepEqual(shows(page, 1).lines, ['3:1'], `page ${page.id}`);
	}
});

test('a member who leaves takes their marks, one of theirs still opening or held too', async () => {
	const {room, ana, ben, cy} = await three();
	await draw(room, ben, 1, {keep: true});
	ben.marks.point(1, 1, 1);
	// Cy holds no key for what Ben sends next.
	const secrets = cy.keys.secrets;
	cy.keys.secrets = new Map();
	await draw(room, ben, 1, {keep: true});
	assert.ok(cy.marks.held.length);
	await room.leave(2);
	cy.keys.secrets = secrets;
	cy.marks.keysChanged();
	await room.settle();
	for (const page of [ana, cy]) assert.deepEqual(shows(page, 1), {points: [], lines: []});
});

test('a box that never opens holds its sender\'s others up for 15 s, and no one else\'s', async () => {
	const {room, ana, ben, cy} = await three();
	const bogus = await sealMark(12345, randomBytes(32), ROOM, 2, {n: 1, top: 3, k: 'ask'});
	room.deliver(ana, 2, bogus);
	await room.settle();
	await draw(room, ben, 1, {keep: true});
	await draw(room, cy, 1, {keep: true});
	assert.deepEqual(shows(ana, 1).lines, ['3:1']);
	await room.run(20000);
	assert.deepEqual(shows(ana, 1).lines, ['2:1', '3:1']);
});

test('the sharer clears everyone\'s marks, and turns them off and on', async () => {
	const storage = new FakeStorage();
	const room = hub();
	const ana = await room.join(1, {storage}), ben = await room.join(2);
	await room.share(1);
	await room.run(1000);
	await draw(room, ben, 1, {keep: true});
	ana.marks.clearAll();
	await room.run(500);
	assert.deepEqual(shows(ana, 1).lines, []);
	assert.deepEqual(shows(ben, 1).lines, []);
	ana.marks.setOn(false);
	await room.run(500);
	assert.equal(ben.marks.takes(1), false);
	assert.equal(ben.marks.turnedOff(1), true);
	assert.equal(ben.marks.point(1, 1, 1), false);
	assert.equal(storage.getItem('hywt.marks'), 'off');
	// The choice holds for the next share.
	await room.stop(1);
	await room.share(1);
	await room.run(500);
	assert.equal(ben.marks.takes(1), false);
	ana.marks.setOn(true);
	await room.run(500);
	assert.equal(ben.marks.takes(1), true);
});

test('stopping and sharing again leaves no old mark', async () => {
	const {room, ana, ben} = await three();
	await draw(room, ben, 1, {keep: true});
	await room.stop(1);
	await room.share(1);
	await room.run(1000);
	assert.deepEqual(shows(ana, 1).lines, []);
	assert.deepEqual(shows(ben, 1).lines, []);
	assert.equal(ben.marks.takes(1), true);
});

test('keys that changed while a member was away reach it, and its lines reach a newcomer', async () => {
	const {room, ben, cy} = await three();
	await draw(room, cy, 1, {keep: true});
	await room.away(3);
	await room.leave(2);
	const dee = await room.join(4);
	await room.run(1000);
	await room.back(3);
	await room.run(5000);
	assert.equal(cy.keys.current, dee.keys.current);
	assert.deepEqual(shows(dee, 1).lines, ['3:1']);
	assert.ok(ben.left);
});

test('a sharer away while keys changed still reaches everyone with Clear all', async () => {
	const {room, ana, ben, cy} = await three();
	// Ben shares and watches nothing: only the key check mends his keys.
	await room.stop(1);
	await room.share(2);
	await room.run(1000);
	await draw(room, cy, 2, {keep: true});
	await room.away(2);
	const dee = await room.join(4);
	await room.leave(1);
	await room.leave(4);
	await room.back(2);
	await room.run(5000);
	assert.ok(dee.left && ana.left);
	assert.deepEqual(shows(ben, 2).lines, ['3:1']);
	ben.marks.clearAll();
	await room.run(1000);
	assert.deepEqual(shows(cy, 2).lines, []);
});

test('an ask or an answer refused once still ends with the asker showing every kept line', async () => {
	const {room, ben} = await three();
	await draw(room, ben, 1, {keep: true});
	const refused = new Set();
	room.refuse((page, message) => {
		if (!message.to && page.id !== 4) return false;
		if (refused.has(page.id)) return false;
		refused.add(page.id);
		return true;
	});
	const dee = await room.join(4);
	await room.run(20000);
	assert.ok(refused.size >= 2, 'an ask and an answer were refused');
	assert.deepEqual(shows(dee, 1).lines, ['2:1']);
});

test('a page whose server says nothing of marks sends none', async () => {
	const room = hub();
	const ana = await room.join(1);
	ana.marks.welcomed({id: 1, members: [{id: 1}], streams: []}, false);
	await room.share(1);
	await room.run(10000);
	assert.equal(ana.marks.takes(1), false);
	assert.equal(room.sent.filter((each) => each.type === 'mark').length, 0);
});

test('a line whose every point was sent before it ends still ends for the others', async () => {
	const {room, ana, ben} = await three();
	ben.marks.keep = true;
	const line = ben.marks.startLine(1, 0, 0);
	for (let n = 1; n < 200; n++) {
		room.clock.now += 50;
		line.add(n, n);
		if (n % 20 === 0) await room.run(100);
	}
	await room.run(15000);
	const theirs = () => [...ana.marks.board.screens.get(1).people.get(2).lines.values()];
	assert.equal(theirs()[0].points.length, 200, 'all sent');
	line.end();
	await room.run(1000);
	assert.equal(theirs()[0].end, 'done');
});

test('a state box makes no screen for someone who is not in the room', async () => {
	const {room, ana, ben} = await three();
	const key = ben.keys.current, secret = ben.keys.secrets.get(key);
	const box = await sealMark(key, secret, ROOM, 2, {n: 1000, top: 3, k: 'state', c: 1,
		screens: [[99, 1, 0], [3, 1, 0]]});
	room.deliver(ana, 2, box);
	await room.settle();
	assert.equal(ana.marks.board.screens.has(99), false);
	assert.equal(ana.marks.board.screens.has(3), true, 'a member\'s is heard');
});

test('keys that are not here yet are not called too many marks', async () => {
	const {ben} = await three();
	Object.defineProperty(ben.keys, 'ready', {get: () => false});
	assert.notEqual(ben.marks.why(), 'fast');
	assert.equal(ben.marks.point(1, 1, 1), false);
});

test('lines sent again to a newcomer do not hold back the one being drawn', async () => {
	const {room, ana, ben} = await three();
	for (let n = 0; n < 60; n++) await draw(room, ben, 1, {keep: true});
	await room.run(2000);
	const dee = await room.join(4);
	await room.run(3000);
	assert.ok(dee.marks.view(1).lines.length < 40, 'the newcomer is still being told');
	ben.marks.keep = false;
	const line = ben.marks.startLine(1, 1, 1);
	room.clock.now += 60;
	line.add(900, 900);
	line.end();
	await room.run(1500);
	assert.ok(shows(ana, 1).lines.includes(`2:${ben.marks.m}`), 'sent at once');
	await room.run(40000);
	assert.equal(dee.marks.view(1).lines.length, 60);
});

test('marks turned off leave no one said to be writing', async () => {
	const {room, ana, ben} = await three();
	ben.marks.point(1, 5, 5);
	await draw(room, ben, 1);
	assert.equal(ana.marks.writers(60000).length, 1);
	ana.marks.setOn(false);
	await room.run(500);
	assert.deepEqual(ana.marks.writers(60000), []);
});
