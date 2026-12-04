// The room's key exchange, played out between pages that only share a message hub: what the
// server would pass along, minus the server.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {OPEN_KEX, newIdentity, passwordKeys, toBase64} from '../../../web/js/crypto/keys.js';
import {RoomKeys} from '../../../web/js/room-keys.js';

const ROOM = 'HYWT22';

// A room of pages. `owner()` is the lowest id present, as the server names it.
const hub = () => {
	const pages = new Map();
	const sent = [];
	const present = () => [...pages.values()].filter((page) => !page.gone);
	const owner = () => Math.min(...present().map((page) => page.id));
	const settle = async () => {
		for (let round = 0; round < 6; round++) {
			await Promise.all([...pages.values()].map((page) => page.keys.chain));
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	};
	const others = (page) => present().filter((each) => each !== page)
		.map(({id, pub}) => ({id, pub}));
	return {
		pages, sent, owner, settle,
		// A page joins with `kex` (from the password it typed, if any).
		async join(id, kex) {
			const identity = await newIdentity();
			const page = {id, pub: identity.pub, gone: false, keys: null};
			page.keys = new RoomKeys(identity, (message) => {
				sent.push({from: id, ...message});
				if (message.type === 'key') {
					const to = pages.get(message.to);
					if (to && !to.gone) to.keys.received({id, pub: page.pub}, message.box);
				} else if (message.type === 'key_request') {
					const to = pages.get(owner());
					if (to) to.keys.requested({id, pub: page.pub});
				}
			});
			pages.set(id, page);
			page.keys.begin(ROOM, id, owner(), kex);
			page.keys.roster(owner(), others(page), others(page), false);
			for (const each of present()) {
				if (each !== page) each.keys.roster(owner(), others(each), [{id, pub: page.pub}], false);
			}
			await settle();
			return page;
		},
		// A page leaves for good.
		async leave(id) {
			pages.get(id).gone = true;
			for (const each of present()) each.keys.roster(owner(), others(each), [], true);
			await settle();
		},
		// A page's connection drops and its place is held: the room carries on without it.
		async away(id) {
			pages.get(id).gone = true;
			for (const each of present()) each.keys.roster(owner(), others(each), [], false);
			await settle();
		},
		async back(id) {
			const page = pages.get(id);
			page.gone = false;
			for (const each of present()) each.keys.roster(owner(), others(each), [], false);
			await settle();
		},
		others,
	};
};
const current = (page) => toBase64(page.keys.secrets.get(page.keys.current));
// The derived keys for a stream, once the page has them.
const derived = async (page, kind, sharer) => {
	for (let tries = 0; tries < 50; tries++) {
		const keys = page.keys.keysFor(kind, sharer);
		if (keys) return keys;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	return null;
};

test('the first person makes the secret and everyone who joins is handed it', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	assert.ok(ana.keys.ready && ben.keys.ready && cy.keys.ready);
	assert.equal(current(ben), current(ana));
	assert.equal(current(cy), current(ana));
	assert.equal(ben.keys.epoch, ana.keys.epoch);
	// Everyone derives the same key for a stream, and another key for another stream.
	const [mine, theirs, other] = await Promise.all([derived(ana, 'screen', 1),
		derived(cy, 'screen', 1), derived(cy, 'mic', 1)]);
	assert.deepEqual(theirs.list, mine.list);
	assert.equal(theirs.current, mine.current);
	assert.notDeepEqual(other.list, mine.list);
	// Only the owner hands out keys: nobody sent a box but Ana.
	assert.ok(room.sent.filter((message) => message.type === 'key')
		.every((message) => message.from === 1));
});

test('a new secret replaces the old when someone leaves, and the old still opens', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	const before = current(ana), epoch = ana.keys.epoch, held = cy.keys.current;
	await room.leave(3);
	assert.notEqual(current(ana), before);
	assert.equal(current(ben), current(ana));
	assert.equal(ana.keys.epoch, epoch + 1);
	// What was sealed a moment ago still opens for those who stay.
	assert.ok(ben.keys.secrets.has(held));
	// Whoever left was sent nothing more.
	assert.equal(cy.keys.current, held);
	// Only the newest few secrets are kept.
	for (const id of [4, 5, 6, 7]) {
		await room.join(id);
		await room.leave(id);
	}
	assert.equal(ana.keys.secrets.size, 3);
	assert.ok(!ben.keys.secrets.has(held));
	assert.equal(current(ben), current(ana));
});

test('a password guards the hand-over: the wrong one cannot open the keys', async () => {
	const room = hub();
	const {kex} = await passwordKeys('correct horse', ROOM);
	const ana = await room.join(1);
	ana.keys.repassword(kex, []);
	await room.settle();
	const ben = await room.join(2, kex);
	assert.equal(current(ben), current(ana));
	// A page that got past the server without the password (or a server in the middle) holds
	// the wrong kex: the box does not open, however often it asks.
	const eve = await room.join(3, (await passwordKeys('guess', ROOM)).kex);
	assert.ok(!eve.keys.ready);
	eve.keys.requestedAt = -Infinity;
	eve.keys.tick(performance.now());
	await room.settle();
	assert.ok(room.sent.some((message) => message.from === 3 && message.type === 'key_request'));
	assert.ok(!eve.keys.ready);
	const open = await room.join(4);
	assert.ok(!open.keys.ready, 'nor does no password at all');
});

test('changing the password rekeys everyone here and reaches them without it', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const before = current(ana);
	const {kex} = await passwordKeys('new password', ROOM);
	ana.keys.repassword(kex, room.others(ana));
	await room.settle();
	assert.notEqual(current(ana), before);
	assert.equal(current(ben), current(ana));
	// Ben never typed the new password, but now holds its kex for boxes to come.
	assert.deepEqual(ben.keys.kex, kex);
	const cy = await room.join(3, kex);
	assert.equal(current(cy), current(ana));
	// Removing the password opens the exchange again.
	ana.keys.repassword(null, room.others(ana));
	await room.settle();
	assert.deepEqual(cy.keys.kex, OPEN_KEX);
	assert.equal(current(await room.join(4)), current(ana));
});

test('when the owner leaves, the next owner carries the room on', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	const before = current(ana);
	await room.leave(1);
	assert.equal(room.owner(), 2);
	assert.notEqual(current(ben), before, 'the one who left cannot open what follows');
	assert.equal(current(cy), current(ben));
	const dee = await room.join(4);
	assert.equal(current(dee), current(ben));
	assert.equal(ana.keys.current && current(ana), before);
});

test('an owner whose connection dropped takes back what changed while it was away', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	await room.away(1);
	assert.equal(room.owner(), 2);
	// Ben stands in: Cy leaves, and Ben changes the secret.
	await room.leave(3);
	assert.notEqual(current(ben), current(ana));
	assert.ok(ben.keys.epoch > ana.keys.epoch);
	await room.back(1);
	assert.equal(room.owner(), 1);
	assert.equal(current(ana), current(ben));
	assert.equal(ana.keys.epoch, ben.keys.epoch);
	// And Ana hands out keys again.
	const dee = await room.join(4);
	assert.equal(current(dee), current(ana));
	assert.ok(cy.keys.current && current(cy) !== current(ana));
});

test('a member takes keys only from the owner, and an owner only newer ones', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	const before = current(cy), owners = current(ana);
	// Ben, not the owner, makes a secret of his own and sends it around.
	ben.keys.owner = 2;
	ben.keys.rotate();
	await ben.keys.give({id: 3, pub: cy.pub});
	await ben.keys.give({id: 1, pub: ana.pub});
	await room.settle();
	assert.equal(current(cy), before, 'a member ignores a box that is not the owner\'s');
	// An owner does take a newer epoch from a member: that is how a stand-in hands back. An
	// older or equal one it ignores.
	assert.equal(current(ana), current(ben));
	const stale = await room.join(5);
	stale.keys.owner = 5;
	stale.keys.epoch = 0;
	const held = current(ana);
	await stale.keys.give({id: 1, pub: ana.pub});
	await room.settle();
	assert.equal(current(ana), held);
	assert.notEqual(held, owners);
});

test('a stream that will not open is repaired: members ask again, the owner starts over', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	// Ben's secrets go wrong somehow.
	ben.keys.secrets = new Map([[9, new Uint8Array(32)]]);
	ben.keys.current = 9;
	const asked = room.sent.length;
	ben.keys.repair(performance.now(), room.others(ben));
	await room.settle();
	assert.equal(room.sent[asked].type, 'key_request');
	assert.equal(current(ben), current(ana));
	// Asking again at once does nothing: repairs are spaced out.
	const quiet = room.sent.length;
	ben.keys.repair(performance.now(), room.others(ben));
	assert.equal(room.sent.length, quiet);
	// The owner has nobody to ask, so it makes a new secret for everyone.
	const before = current(ana);
	ana.keys.repair(performance.now(), room.others(ana));
	await room.settle();
	assert.notEqual(current(ana), before);
	assert.equal(current(ben), current(ana));
});
