// The room's key exchange, played out between pages that only share a message hub: what the
// server would pass along, minus the server.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {OPEN_KEX, newIdentity, passwordKeys, toBase64} from '../../../web/js/crypto/keys.js';
import {RoomKeys} from '../../../web/js/room-keys.js';

const ROOM = 'HYWT22';

// A room of pages. `owner()` is the one the last owner chose while present, else the lowest id
// present, as the server names it.
const hub = () => {
	const pages = new Map();
	const sent = [];
	const present = () => [...pages.values()].filter((page) => !page.gone);
	let chosen = 0;
	const owner = () => (present().some((page) => page.id === chosen) ? chosen
		: Math.min(...present().map((page) => page.id)));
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
					if (to && !to.gone) {
						to.keys.received({id, pub: page.pub}, message.box, others(to));
					}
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
		// The server takes the owner's word that `id` owns the room now, and tells everyone.
		// `meanwhile` is what the old owner does before it hears so.
		async hand(id, meanwhile = async () => {}) {
			const old = pages.get(owner());
			chosen = id;
			const tell = (each) => each.keys.roster(owner(), others(each), [], false);
			for (const each of present()) if (each !== old) tell(each);
			await meanwhile(old);
			tell(old);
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

test('an owner hands the room on, and the new owner carries it on', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	const before = current(ana), {version} = cy.keys;
	await room.hand(3);
	// Nothing anyone shares has to change its key for it.
	for (const page of [ana, ben, cy]) assert.equal(current(page), before);
	assert.equal(ben.keys.version, version);
	assert.equal(cy.keys.version, version);
	// Cy lets the next person in, and changes the keys when someone leaves.
	const sent = room.sent.length;
	const dee = await room.join(4);
	assert.equal(current(dee), current(cy));
	await room.leave(2);
	assert.notEqual(current(cy), before);
	assert.equal(current(ana), current(cy));
	assert.equal(current(dee), current(cy));
	assert.ok(room.sent.slice(sent).every((message) => message.type !== 'key'
		|| message.from === 3), 'only the new owner hands out keys');
	// And sets the password, which the old owner's page then holds too.
	const {kex} = await passwordKeys('new password', ROOM);
	cy.keys.repassword(kex, room.others(cy));
	await room.settle();
	assert.deepEqual(ana.keys.kex, kex);
	assert.equal(current(await room.join(5, kex)), current(ana));
	// It can come back the same way.
	await room.hand(1);
	await room.leave(3);
	assert.equal(current(dee), current(ana));
});

test('keys the old owner changed as it handed the room on reach everyone', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	const dee = await room.join(4);
	const before = current(ana);
	// Someone left just before: Ana hears of it, and changes the keys, only after everyone else
	// has heard that Ben owns the room. Cy and Dee no longer take keys from Ana.
	await room.hand(2, async (old) => {
		old.keys.roster(1, room.others(old), [], true);
		await room.settle();
	});
	assert.notEqual(current(ana), before);
	for (const page of [ben, cy, dee]) assert.equal(current(page), current(ana));
	// Ben passes on whatever newer keys he takes, from anyone, and nothing he does not take.
	const sent = room.sent.length;
	cy.keys.owner = 3;
	await cy.keys.give({id: 2, pub: ben.pub});
	await room.settle();
	assert.equal(room.sent.slice(sent).filter((message) => message.from === 2).length, 0);
	cy.keys.rotate();
	await cy.keys.give({id: 2, pub: ben.pub});
	await room.settle();
	for (const page of [ana, ben, dee]) assert.equal(current(page), current(cy));
});

test('a box counts by who owned the room when it came', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	// Ana changes the keys and hands the room on: her box for Cy is not open yet when Cy hears.
	ana.keys.rotate();
	let opened;
	const busy = new Promise((resolve) => { opened = resolve; });
	for (const page of [ben, cy]) page.keys.queue(() => busy);
	for (const page of [ben, cy]) await ana.keys.give({id: page.id, pub: page.pub});
	const handed = room.hand(2);
	opened();
	await handed;
	assert.equal(current(cy), current(ana));
	assert.equal(current(ben), current(ana));
});

test('a member still without keys asks a new owner at once', async () => {
	const room = hub();
	await room.join(1);
	const ben = await room.join(2), cy = await room.join(3);
	cy.keys.begin(ROOM, 3, 1, null);
	const now = performance.now();
	cy.keys.tick(now);
	assert.ok(!cy.keys.ready, 'it waits for the owner\'s box first');
	await room.hand(2);
	cy.keys.tick(now);
	await room.settle();
	assert.equal(current(cy), current(ben));
});

test('a member takes keys only from the owner, and an owner only newer ones', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	const before = current(cy), owners = current(ana);
	// Ben, not the owner, makes a secret of his own and sends it around.
	ben.keys.owner = 2;
	ben.keys.rotate();
	await ben.keys.give({id: 3, pub: cy.pub});
	await room.settle();
	assert.equal(current(cy), before, 'a member ignores a box that is not the owner\'s');
	// An owner does take a newer epoch from a member: that is how a stand-in hands back. It
	// passes it on, and an older or equal one it ignores.
	await ben.keys.give({id: 1, pub: ana.pub});
	await room.settle();
	assert.equal(current(ana), current(ben));
	assert.equal(current(cy), current(ben));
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

test('a page says since when it has had the key it seals with', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const since = async (page) => {
		await derived(page, 'screen', 1);
		return page.keys.keysFor('screen', 1).since;
	};
	const [first, given] = [await since(ana), await since(ben)];
	await new Promise((resolve) => setTimeout(resolve, 5));
	// Someone joining changes no key: the same one sent again is no newer.
	const cy = await room.join(3);
	assert.equal(await since(ana), first);
	assert.equal(await since(ben), given);
	const left = performance.now();
	await room.leave(cy.id);
	assert.ok(await since(ana) >= left && await since(ben) >= left);
});

// What a page hears of the owner's answers: each is {page, isNew}.
const listen = (page, into) => {
	page.keys.onAnswer = (isNew) => into.push({id: page.id, isNew});
};

test('asking the owner tells a page whether the answer brought a key it lacked', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const heard = [];
	listen(ben, heard);
	listen(ana, heard);
	const sent = room.sent.length;
	ben.keys.ask();
	await room.settle();
	assert.equal(room.sent[sent].type, 'key_request');
	assert.deepEqual(heard, [{id: 2, isNew: false}]);
	// The owner asks nobody, and makes no new key.
	const before = current(ana), quiet = room.sent.length;
	ana.keys.ask();
	await room.settle();
	assert.equal(room.sent.length, quiet);
	assert.equal(current(ana), before);
});

test('an answer with what a page holds already changes nothing', async () => {
	const room = hub();
	await room.join(1);
	const ben = await room.join(2);
	await derived(ben, 'screen', 1);
	const {version} = ben.keys;
	let changes = 0;
	ben.keys.onChange = () => changes++;
	const heard = [];
	listen(ben, heard);
	ben.keys.ask();
	await room.settle();
	assert.deepEqual(heard, [{id: 2, isNew: false}]);
	assert.equal(ben.keys.version, version);
	assert.equal(changes, 0);
	assert.ok(ben.keys.keysFor('screen', 1), 'the derived keys are still there');
});

test('a member away while the keys changed gets the new ones by asking', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	const stale = current(cy);
	// Cy's connection drops, and someone else leaves: the owner's word to Cy is lost.
	await room.away(3);
	await room.leave(2);
	assert.notEqual(current(ana), stale);
	cy.gone = false;
	assert.equal(current(cy), stale);
	const heard = [];
	listen(cy, heard);
	cy.keys.ask();
	await room.settle();
	assert.equal(current(cy), current(ana));
	assert.deepEqual(heard, [{id: 3, isNew: true}]);
	assert.equal(ben.gone, true);
});

test('asked again after the owner changed, the new owner answers', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	const heard = [];
	listen(cy, heard);
	// The request to the old owner is lost: its socket is dead and nobody has noticed.
	ana.gone = true;
	cy.keys.ask();
	await room.settle();
	assert.deepEqual(heard, []);
	await room.away(1);
	assert.equal(room.owner(), 2);
	cy.keys.ask();
	await room.settle();
	assert.equal(heard.length, 1);
	assert.equal(current(cy), current(ben));
});

test('a resumed owner hears its stand-in hand over what changed', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	await room.join(3);
	await room.away(1);
	await room.leave(3);
	const heard = [];
	listen(ana, heard);
	await room.back(1);
	assert.equal(current(ana), current(ben));
	assert.ok(heard.length && heard.every((each) => each.id === 1));
	assert.equal(heard[0].isNew, true);
});

// A page whose server restarted keeps its place, and its password's key, while others change both.
const removed = async (room, by, leaves) => {
	by.keys.repassword(null, room.others(by));
	await room.settle();
	// More than the secrets kept: none that the one away holds is left.
	for (const id of leaves) {
		await room.join(id);
		await room.leave(id);
	}
};

test('an owner back after the password was removed, and the keys changed since, is let in by one '
	+ 'who knew it', async () => {
	const room = hub();
	const {kex} = await passwordKeys('several words', ROOM);
	const ana = await room.join(1, kex), ben = await room.join(2, kex);
	await room.away(1);
	await removed(room, ben, [10, 11, 12]);
	assert.ok(![...ben.keys.secrets.keys()].some((id) => ana.keys.secrets.has(id)));
	ana.keys.doubted();
	await room.back(1);
	assert.equal(current(ana), current(ben));
	assert.deepEqual(ana.keys.kex, OPEN_KEX, 'a member\'s word, sealed under the password it knew');
	assert.equal(ana.keys.doubt, false);
	assert.equal(current(await room.join(4)), current(ana));
});

test('a member back after the password was removed gets the keys by asking', async () => {
	const room = hub();
	const {kex} = await passwordKeys('several words', ROOM);
	const ana = await room.join(1, kex), ben = await room.join(2, kex);
	await room.away(2);
	await removed(room, ana, [10, 11, 12]);
	ben.gone = false;
	ben.keys.doubted();
	// It asks until it is told, though it holds keys.
	const now = performance.now() + 10000;
	ben.keys.tick(now);
	await room.settle();
	assert.equal(current(ben), current(ana));
	assert.equal(ben.keys.doubt, false);
	const sent = room.sent.length;
	ben.keys.tick(now + 10000);
	assert.equal(room.sent.length, sent);
});

test('a box that only opens without a password never reaches a page that knows one', async () => {
	const room = hub();
	const {kex} = await passwordKeys('several words', ROOM);
	const ana = await room.join(1, kex);
	const held = current(ana);
	ana.gone = true;
	// Someone who never knew the password, or a server in the middle, owns the room by now.
	const eve = await room.join(2);
	eve.keys.rotate();
	ana.keys.doubted();
	await room.back(1);
	assert.equal(current(ana), held);
	assert.deepEqual(ana.keys.kex, kex);
	assert.equal(ana.keys.doubt, true);
});

test('a password that was replaced, and not removed, opens no box any more', async () => {
	const room = hub();
	const {kex} = await passwordKeys('several words', ROOM);
	const {kex: next} = await passwordKeys('other words', ROOM);
	const ana = await room.join(1, kex);
	ana.keys.repassword(next, []);
	await room.settle();
	const eve = await room.join(2, kex);
	assert.ok(!eve.keys.ready);
	// Removed since: then anyone may come in, with the first password or the second.
	ana.keys.repassword(null, room.others(ana));
	await room.settle();
	eve.keys.tick(performance.now() + 10000);
	await room.settle();
	assert.equal(current(eve), current(ana));
	assert.equal(current(await room.join(3, next)), current(ana));
});

test('an owner in doubt hands out no keys, whatever happens, until someone who knew the password '
	+ 'says it is gone', async () => {
	const room = hub();
	const {kex} = await passwordKeys('several words', ROOM);
	const ana = await room.join(1, kex), ben = await room.join(2, kex);
	const cy = await room.join(3, kex);
	await room.away(1);
	await removed(room, ben, [10, 11, 12]);
	const held = current(ana), {epoch} = ana.keys, sent = room.sent.length;
	const boxes = () => room.sent.slice(sent)
		.filter((message) => message.from === 1 && message.type === 'key').length;
	ana.gone = false;
	ana.keys.doubted();
	const others = room.others(ana);
	ana.keys.roster(1, others, others, true);
	ana.keys.requested(others[0]);
	ana.keys.repair(performance.now() + 10000, others);
	ana.keys.repassword(kex, others);
	ana.keys.roster(2, others, [], false);
	ana.keys.roster(1, others, [], false);
	await room.settle();
	assert.equal(boxes(), 0);
	assert.equal(current(ana), held, 'nor makes any');
	assert.equal(ana.keys.epoch, epoch, 'so that a hand-over is still newer');
	assert.equal(ana.keys.doubt, true);
	// The stand-in's word, however late.
	await ben.keys.give({id: 1, pub: ana.pub});
	await room.settle();
	assert.equal(ana.keys.doubt, false);
	assert.ok(boxes() > 0);
	assert.equal(current(ana), current(ben));
	assert.equal(current(cy), current(ben));
});

test('keys made before the doubt are not sent in it', async () => {
	const room = hub();
	const {kex} = await passwordKeys('several words', ROOM);
	const ana = await room.join(1, kex);
	await room.join(2, kex);
	const held = current(ana), sent = room.sent.length;
	// Someone left, and the welcome comes before the page got to it.
	ana.keys.roster(1, room.others(ana), [], true);
	ana.keys.doubted();
	await room.settle();
	assert.equal(room.sent.length, sent);
	assert.equal(current(ana), held);
});

test('another password in a box ends no doubt: the server says there is none', async () => {
	const room = hub();
	const {kex} = await passwordKeys('several words', ROOM);
	const {kex: next} = await passwordKeys('other words', ROOM);
	const ana = await room.join(1, kex), ben = await room.join(2, kex);
	ana.keys.doubted();
	ben.keys.rekex(next);
	ben.keys.rotate();
	await ben.keys.give({id: 1, pub: ana.pub}, {id: ana.keys.current,
		secret: ana.keys.secrets.get(ana.keys.current)});
	await room.settle();
	assert.deepEqual(ana.keys.kex, next);
	assert.equal(ana.keys.doubt, true);
	ana.keys.confirmed();
	assert.equal(ana.keys.doubt, false);
});
