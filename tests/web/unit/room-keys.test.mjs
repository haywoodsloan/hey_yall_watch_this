// The room's key exchange, played out between pages that only share a message hub: what the
// server would pass along, minus the server.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	LATER, OPEN_KEX, fromBase64, fromBase64Url, newIdentity, openBox, openChat, passwordKeys,
	sealBox, sealChat, toBase64,
} from '../../../web/js/crypto/keys.js';
import {RoomKeys} from '../../../web/js/room-keys.js';

const ROOM = 'HYWT22';

// Every box a page of this file sent, with what its receiver opens it with.
const boxes = [];
const same = (a, b) => toBase64(a) === toBase64(b);

// A server in the middle of a room: each page is told that every other page's public key is the
// server's own. It tries every key it has learned on each box, and passes the box on re-sealed.
const middle = async () => {
	const identity = await newIdentity();
	const kexes = [OPEN_KEX], secrets = new Map();
	return {
		identity, kexes, secrets,
		holds: (kex) => kexes.some((each) => same(each, kex)),
		// The box from page `from` for page `to` ({id, pub}, the real ones) as `to` gets it.
		async relay(from, to, text) {
			const bytes = fromBase64Url(text);
			const id = new DataView(bytes.buffer).getUint32(1, true);
			for (const kex of [...kexes]) {
				const payload = await openBox(identity, from.pub, ROOM, from.id, to.id, kex, secrets,
					text);
				if (!payload) continue;
				if (payload.kex) kexes.push(fromBase64(payload.kex));
				for (const [key, raw] of payload.keys) secrets.set(key, fromBase64(raw));
				return sealBox(identity, to.pub, ROOM, from.id, to.id,
					bytes[0] ? {id, secret: secrets.get(id)} : {kex}, payload);
			}
			return text;
		},
	};
};

// A room of pages. `owner()` is the one the last owner chose while present, else the lowest id
// present, as the server names it.
const hub = (server = null) => {
	const pages = new Map();
	const sent = [];
	// What the server is still passing on.
	let relaying = Promise.resolve();
	// The public key the others are told is `page`'s.
	const seen = (page) => (server ? server.identity.pub : page.pub);
	const present = () => [...pages.values()].filter((page) => !page.gone);
	let chosen = 0;
	const owner = () => (present().some((page) => page.id === chosen) ? chosen
		: Math.min(...present().map((page) => page.id)));
	const settle = async () => {
		for (let round = 0; round < 6; round++) {
			await relaying;
			await Promise.all([...pages.values()].map((page) => page.keys.chain));
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	};
	const others = (page) => present().filter((each) => each !== page)
		.map((each) => ({id: each.id, pub: seen(each), tv: each.tv}));
	return {
		pages, sent, owner, settle,
		// A page joins with `kex` (from the password it typed, if any).
		async join(id, kex, {tv = false} = {}) {
			const identity = await newIdentity();
			const page = {id, pub: identity.pub, identity, tv, gone: false, keys: null};
			page.keys = new RoomKeys(identity, (message) => {
				sent.push({from: id, ...message});
				if (message.type === 'key') {
					const to = pages.get(message.to);
					if (!to || to.gone) return;
					boxes.push({from: id, to: message.to, text: message.box, kex: page.keys.kex,
						identity: server ? server.identity : to.identity, pub: seen(page)});
					const deliver = (box) => to.keys.received({id, pub: seen(page)}, box, others(to));
					if (!server) return void deliver(message.box);
					relaying = relaying.then(async () =>
						deliver(await server.relay(page, to, message.box)));
				} else if (message.type === 'key_request') {
					const to = pages.get(owner());
					if (to) to.keys.requested({id, pub: seen(page), tv});
				}
			});
			pages.set(id, page);
			page.keys.begin(ROOM, id, owner(), kex);
			page.keys.roster(owner(), others(page), others(page), false);
			for (const each of present()) {
				if (each !== page) each.keys.roster(owner(), others(each), [{id, pub: seen(page)}], false);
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
	assert.ok(!eve.keys.ready && eve.keys.waiting);
	eve.keys.requestedAt = -Infinity;
	eve.keys.tick(performance.now());
	await room.settle();
	assert.ok(!room.sent.some((message) => message.from === 3),
		'it waits for a password, and asks for nothing');
	const open = await room.join(4);
	assert.ok(!open.keys.ready && open.keys.waiting, 'nor does no password at all');
});

test('changing the password rekeys the room and sends its key to nobody', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const before = current(ana);
	const {kex} = await passwordKeys('new password', ROOM);
	ana.keys.repassword(kex, room.others(ana));
	await room.settle();
	assert.notEqual(current(ana), before);
	assert.ok(![...ben.keys.secrets.keys()].includes(ana.keys.current));
	assert.deepEqual(ben.keys.kex, OPEN_KEX);
	assert.ok(ben.keys.waiting && !ben.keys.ready, 'Ben waits for it to be typed');
	const cy = await room.join(3, kex);
	assert.equal(current(cy), current(ana));
	// Removing the password opens the exchange again, for whoever joins after.
	ana.keys.repassword(null, room.others(ana));
	await room.settle();
	assert.deepEqual(ana.keys.kex, OPEN_KEX);
	assert.deepEqual(cy.keys.kex, kex);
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
	assert.deepEqual(ana.keys.kex, OPEN_KEX);
	assert.ok(ana.keys.waiting);
	const eli = await room.join(5, kex);
	assert.equal(current(eli), current(cy));
	// It can go to someone who joined with the password, and be carried on the same way.
	await room.hand(5);
	await room.leave(3);
	assert.equal(current(await room.join(6, kex)), current(eli));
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
	// Ben passes on only what comes from the owner before.
	const sent = room.sent.length;
	cy.keys.owner = 3;
	cy.keys.rotate();
	await cy.keys.give({id: 2, pub: ben.pub});
	await room.settle();
	assert.equal(room.sent.slice(sent).filter((message) => message.from === 2).length, 0);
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

// A server in the middle of an open room, where Ana and Ben are.
const tapped = async () => {
	const server = await middle(), room = hub(server);
	const ana = await room.join(1), ben = await room.join(2);
	assert.ok(server.secrets.has(ana.keys.current), 'it reads the open room');
	return {server, room, ana, ben};
};
const password = async (words, room, page) => {
	const kex = words && (await passwordKeys(words, ROOM)).kex;
	page.keys.repassword(kex, room.others(page));
	await room.settle();
	return kex;
};
// Whether the server can read what `page` writes now.
const reads = async (server, page) => {
	const box = await sealChat(page.keys.current, page.keys.secrets.get(page.keys.current), ROOM,
		page.id, {id: 'x', text: 'secret'});
	return await openChat(server.secrets, ROOM, page.id, box) !== LATER;
};

test('a server in the middle of an open room is shut out by a password', async () => {
	const {server, room, ana} = await tapped();
	const kex = await password('correct horse', room, ana);
	assert.ok(!server.holds(kex), 'it never gets the password\'s key');
	assert.ok(!server.secrets.has(ana.keys.current), 'nor the new secret');
	assert.ok(!await reads(server, ana));
});

test('the server cannot read whoever joins later, nor a second password', async () => {
	const {server, room, ana} = await tapped();
	const first = await password('correct horse', room, ana);
	const cy = await room.join(3, first);
	assert.ok(!cy.keys.ready, 'through the server, Cy gets nothing');
	assert.ok(!server.holds(first));
	const second = await password('battery staple', room, ana);
	assert.ok(!server.holds(second));
	assert.ok(!await reads(server, ana));
});

test('a member the server invents learns nothing once a password is set', async () => {
	const room = hub();
	const ana = await room.join(1);
	await room.join(2);
	const invented = await newIdentity(), got = [];
	const ghost = {id: 9, pub: invented.pub};
	const send = ana.keys.send;
	ana.keys.send = (message) => {
		if (message.to === ghost.id) got.push(message.box);
		else send(message);
	};
	ana.keys.roster(1, [...room.others(ana), ghost], [ghost], false);
	await room.settle();
	const held = await openBox(invented, ana.pub, ROOM, 1, 9, OPEN_KEX, new Map(), got[0]);
	const kex = (await passwordKeys('correct horse', ROOM)).kex;
	ana.keys.repassword(kex, [...room.others(ana), ghost]);
	await room.settle();
	const secrets = new Map(held.keys.map(([id, raw]) => [id, fromBase64(raw)]));
	for (const box of got.slice(1)) {
		assert.equal(await openBox(invented, ana.pub, ROOM, 1, 9, OPEN_KEX, secrets, box), null);
	}
});

// The payloads of the boxes sent from `since` on.
const payloads = async (since) => Promise.all(boxes.slice(since).map((box) =>
	openBox(box.identity, box.pub, ROOM, box.from, box.to, box.kex, new Map(), box.text)));

test('a set, change, or removal starts a new list of secrets', async () => {
	const room = hub();
	const ana = await room.join(1);
	await room.join(2);
	await room.join(3);
	await room.leave(3);
	const held = new Map();
	for (const words of ['one', 'two', null]) {
		for (const [id, secret] of ana.keys.secrets) held.set(id, secret);
		const since = boxes.length;
		const kex = words && (await passwordKeys(words, ROOM)).kex;
		ana.keys.repassword(kex, room.others(ana));
		assert.ok([...ana.keys.secrets.keys()].every((id) => !held.has(id)),
			'nothing is sealed under an old secret from that moment');
		await room.settle();
		for (const payload of await payloads(since)) {
			assert.ok(payload.keys.every(([id]) => !held.has(id)));
		}
		if (words) continue;
		const later = await room.join(4);
		assert.equal(current(later), current(ana));
		for (const id of held.keys()) assert.ok(!later.keys.secrets.has(id));
	}
});

test('saving the same password again sends no new secret', async () => {
	const room = hub();
	const ana = await room.join(1);
	const kex = await password('correct horse', room, ana);
	await room.join(2, kex);
	const before = current(ana), sent = room.sent.length;
	ana.keys.repassword(new Uint8Array(kex), room.others(ana));
	await room.settle();
	assert.equal(current(ana), before);
	assert.equal(room.sent.length, sent);
});

// Holds every decrypt until the returned function is called.
const holdDecrypts = (t) => {
	const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
	let open;
	const gate = new Promise((resolve) => { open = resolve; });
	t.mock.method(crypto.subtle, 'decrypt', async (...args) => {
		await gate;
		return decrypt(...args);
	});
	return open;
};

for (const [what, from, to] of [['set', null, 'one'], ['change', 'one', 'two'],
	['removal', 'one', null]]) {
	test(`a box being opened across a ${what} takes no effect`, async (t) => {
		const room = hub();
		const ana = await room.join(1);
		const kexOf = async (words) => words && (await passwordKeys(words, ROOM)).kex;
		const first = await kexOf(from);
		ana.keys.repassword(first, []);
		await room.settle();
		const ben = await room.join(2, first);
		// Ben stands in and changes the keys; Ana is still opening his box as she sets hers.
		ben.keys.owner = 2;
		ben.keys.rotate();
		const since = boxes.length;
		await ben.keys.give({id: 1, pub: ana.pub});
		assert.equal(boxes.length, since + 1);
		const open = holdDecrypts(t);
		ana.keys.received({id: 2, pub: ben.pub}, boxes[since].text, room.others(ana));
		await new Promise((resolve) => setTimeout(resolve, 20));
		ana.keys.repassword(await kexOf(to), room.others(ana));
		const made = ana.keys.current;
		open();
		await room.settle();
		assert.equal(ana.keys.current, made);
		assert.equal(ana.keys.secrets.size, 1);
	});
}

test('no box a page of these tests sent holds the password\'s key', async () => {
	assert.ok(boxes.length > 20);
	for (const box of boxes) {
		assert.equal(fromBase64Url(box.text)[0], 0, 'every box is a join box');
		const payload = await openBox(box.identity, box.pub, ROOM, box.from, box.to, box.kex,
			new Map(), box.text);
		if (payload) assert.ok(!('kex' in payload));
	}
});

// A box as page `from` would seal it for page `to`, with whatever the test puts in it.
const handMade = (from, to, fields, kex = from.keys.kex) => {
	const payload = from.keys.payload();
	return sealBox(from.identity, to.pub, ROOM, from.id, to.id, {kex},
		{...payload, ...fields});
};
const other = () => [[77, toBase64(new Uint8Array(32).fill(7))]];
const give = async (room, from, to, text) => {
	to.keys.received({id: from.id, pub: from.pub}, text, room.others(to));
	await room.settle();
};
const newEra = () => toBase64(crypto.getRandomValues(new Uint8Array(16)));

test('an older epoch from a sender is refused, and so is an epoch that is no count', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const old = await handMade(ana, ben, {});
	ana.keys.rotate();
	await ana.keys.give({id: 2, pub: ben.pub});
	await room.settle();
	const held = current(ben);
	await give(room, ana, ben, old);
	assert.equal(current(ben), held);
	for (const epoch of [0, -1, 1.5, 2 ** 53, '9', undefined]) {
		await give(room, ana, ben,
			await handMade(ana, ben, {epoch, current: 77, keys: other()}));
		assert.equal(current(ben), held, `epoch ${epoch}`);
	}
	// A page's own epoch never goes down.
	ben.keys.epoch = 40;
	await give(room, ana, ben, await handMade(ana, ben, {epoch: 30, current: 77, keys: other()}));
	assert.equal(ben.keys.current, 77);
	assert.equal(ben.keys.epoch, 40);
});

test('an owner who started over is followed, and so is the owner from before', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	for (let turn = 0; turn < 4; turn++) {
		ana.keys.rotate();
		await ana.keys.give({id: 3, pub: cy.pub});
	}
	await room.settle();
	// Ben has no secrets as the room becomes his, so his epochs start from nothing.
	ben.keys.secrets = new Map();
	ben.keys.current = 0;
	ben.keys.epoch = 0;
	// Nor has Ana any left to hand back.
	await room.hand(2, async (old) => {
		old.keys.secrets = new Map();
		old.keys.current = 0;
	});
	assert.equal(current(cy), current(ben));
	assert.ok(ben.keys.epoch < cy.keys.epoch);
	await room.hand(1);
	await room.leave(2);
	assert.equal(current(cy), current(ana));
});

test('only a page alone starts an era, and every box carries it', async () => {
	const room = hub();
	const ana = await room.join(1);
	assert.equal(fromBase64(ana.keys.era).length, 16);
	const ben = await room.join(2);
	assert.equal(ben.keys.era, ana.keys.era);
	// A page that starts the room over with others there, never told an era, has none to send.
	const late = hub();
	const cy = await late.join(1);
	cy.keys.secrets = new Map();
	cy.keys.current = 0;
	cy.keys.era = '';
	await late.join(2);
	assert.equal(cy.keys.era, '');
	assert.ok(!('era' in cy.keys.payload()));
});

test('a box of an era the page left is ignored, and its owner is told so', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const first = ana.keys.era, kex = await password('one', room, ana);
	assert.notEqual(ana.keys.era, first);
	const cy = await room.join(3, kex);
	const left = cy.keys.era;
	await password('two', room, ana);
	await password('one', room, ana);
	// Cy took the newest; a box of the era before is no news, whoever's epoch it says.
	await give(room, ana, cy, await handMade(ana, cy, {}, kex));
	const held = current(cy), sent = room.sent.length;
	const stale = await handMade(ana, cy, {era: left, epoch: 99, current: 77, keys: other()}, kex);
	await give(room, ana, cy, stale);
	await give(room, ana, cy, stale);
	assert.equal(current(cy), held);
	const answers = room.sent.slice(sent).filter((message) => message.from === 3);
	assert.deepEqual(answers.map((message) => [message.type, message.to]), [['key', 1]],
		'once in 5 seconds');
	assert.ok(ben);
});

test('joining again keeps the key, the eras, and the epochs of the first time', async () => {
	const room = hub();
	const ana = await room.join(1);
	const kex = await password('one', room, ana);
	const ben = await room.join(2, kex);
	const old = await handMade(ana, ben, {});
	ana.keys.rotate();
	await ana.keys.give({id: 2, pub: ben.pub});
	await room.settle();
	const {era, epoch} = ben.keys, cut = ben.keys.cut;
	ben.keys.begin(ROOM, 2, 1, (await passwordKeys('another', ROOM)).kex);
	assert.deepEqual(ben.keys.kex, kex);
	assert.equal(ben.keys.era, era);
	assert.equal(ben.keys.epoch, epoch);
	assert.equal(ben.keys.secrets.size, 0);
	assert.ok(ben.keys.cut > cut);
	await give(room, ana, ben, old);
	assert.ok(!ben.keys.ready, 'a replayed box from before');
});

test('a rekey box from an older owner leads to one request and changes nothing', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const held = current(ben), sent = room.sent.length;
	const [id, secret] = [...ben.keys.secrets][0];
	await give(room, ana, ben, await sealBox(ana.identity, ben.pub, ROOM, 1, 2, {id, secret},
		{epoch: 99, current: 77, keys: other()}));
	assert.deepEqual(room.sent.slice(sent).filter((message) => message.from === 2)
		.map((message) => message.type), ['key_request']);
	// The join box that answers it holds what Ana has, so nothing changes.
	assert.equal(current(ben), held);
});

const typed = async (room, page, words) => {
	const {kex} = await passwordKeys(words, ROOM);
	const done = await page.keys.unlock(kex, room.others(page));
	await room.settle();
	return done;
};
const waits = (page) => !!page.keys.waiting && !page.keys.ready && page.keys.secrets.size === 0;

test('a server in the middle keeps the right password out; an honest one lets it in', async () => {
	const tampered = await tapped();
	await password('correct horse', tampered.room, tampered.ana);
	assert.ok(waits(tampered.ben));
	assert.ok(!await typed(tampered.room, tampered.ben, 'correct horse'));
	assert.ok(waits(tampered.ben));

	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	await password('correct horse', room, ana);
	assert.ok(waits(ben));
	assert.ok(!await typed(room, ben, 'wrong'));
	assert.ok(await typed(room, ben, 'correct horse'));
	assert.equal(current(ben), current(ana));
	assert.ok(!ben.keys.waiting);
	assert.equal(ben.keys.era, ana.keys.era);
});

for (const earlier of [false, true]) {
	test(`nothing replayed ends a wait${earlier ? ', nor one with an earlier password' : ''}`,
		async () => {
			const room = hub();
			const ana = await room.join(1);
			const first = earlier ? await password('one', room, ana) : OPEN_KEX;
			const ben = await room.join(2, earlier ? first : undefined);
			const old = await handMade(ana, ben, {}, first);
			await password('two', room, ana);
			assert.ok(waits(ben));
			const server = await newIdentity(), sent = room.sent.length;
			const own = await sealBox(server, ben.pub, ROOM, 1, 2, {kex: OPEN_KEX},
				{epoch: 99, current: 77, keys: other(), era: newEra()});
			const replay = async () => {
				ben.keys.received({id: 1, pub: server.pub}, own, room.others(ben));
				await give(room, ana, ben, old);
			};
			await replay();
			ben.keys.begin(ROOM, 2, 1, null);
			ben.keys.roster(1, room.others(ben), room.others(ben), false);
			await replay();
			assert.ok(waits(ben));
			ben.keys.tick(performance.now() + 60000);
			ben.keys.repair(performance.now() + 60000, room.others(ben));
			ben.keys.requested({id: 9, pub: server.pub});
			await room.settle();
			assert.equal(room.sent.length, sent);
			assert.equal(ben.keys.keysFor('screen', 1), null);
		});
}

// Nothing Cy is sent below may take the password off, or be what a box with none holds.
const held = (page, kex) => assert.ok(toBase64(page.keys.kex) === toBase64(kex)
	&& !page.keys.secrets.has(77));

test('nothing opens a page that has a password, and joining with the new link does', async () => {
	const room = hub();
	const ana = await room.join(1);
	const kex = await password('one', room, ana);
	const ben = await room.join(2, kex), cy = await room.join(3, kex);
	// The owner's real removal.
	ana.keys.repassword(null, room.others(ana));
	await room.settle();
	held(ben, kex);
	assert.ok(waits(ben) && ben.keys.waiting.removed);
	// A box of the server's own, and then Cy, named the owner.
	const server = await newIdentity();
	cy.keys.received({id: 1, pub: server.pub}, await sealBox(server, cy.pub, ROOM, 1, 3,
		{kex: OPEN_KEX}, {epoch: 99, current: 77, keys: other()}), room.others(cy));
	await room.settle();
	held(cy, kex);
	await password('one', room, ana);
	await room.hand(3);
	held(cy, kex);
	held(ben, kex);
	await room.leave(2);
	const again = await room.join(4);
	assert.ok(waits(again), 'the new owner has no secrets to give, and an open page none to take');
});

test('a removed password is said while the newest box opens with none', async () => {
	const room = hub();
	const ana = await room.join(1);
	const kex = await password('one', room, ana);
	const ben = await room.join(2, kex);
	ana.keys.repassword(null, room.others(ana));
	await room.settle();
	assert.equal(ben.keys.waiting.removed, true);
	await password('two', room, ana);
	await ana.keys.give({id: 2, pub: ben.pub});
	await room.settle();
	assert.equal(ben.keys.waiting.removed, false);
	// A page that never typed one keeps such a box, and takes nothing from it.
	const plain = hub();
	const cy = await plain.join(1), dee = await plain.join(2);
	await password('one', plain, cy);
	cy.keys.repassword(null, plain.others(cy));
	await plain.settle();
	assert.ok(waits(dee) && dee.keys.waiting.removed);
});

test('the password typed while a stand-in was behind lets in once the owner is back', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	await room.away(1);
	// Ana's page has the new password already; Ben, who stands in, never heard.
	const kex = (await passwordKeys('two', ROOM)).kex;
	const cy = await room.join(3, kex);
	assert.ok(waits(cy));
	ana.keys.repassword(kex, []);
	await room.settle();
	await room.back(1);
	ana.keys.resend(room.others(ana));
	await room.settle();
	assert.equal(current(cy), current(ana));
	assert.ok(!cy.keys.waiting);
	assert.ok(ben);
});

test('a waiting owner says so with new keys of nobody\'s, and may set a new password', async () => {
	const room = hub();
	const ana = await room.join(1);
	const ben = await room.join(2), cy = await room.join(3);
	await password('one', room, ana);
	await room.leave(1);
	assert.equal(room.owner(), 2);
	assert.ok(waits(ben) && waits(cy), 'a waiting page never starts the room over');
	assert.ok(await typed(room, ben, 'one'));
	assert.ok(ben.keys.ready && waits(cy));
	const before = [...ana.keys.secrets.keys()];
	assert.ok(!before.includes(ben.keys.current), 'someone left meanwhile: a new secret');
	await password('one', room, ben);
	assert.ok(await typed(room, cy, 'one'));
	const dee = await room.join(4);
	await password('three', room, ben);
	await room.leave(2);
	assert.ok(waits(cy) && waits(dee));
	await password('four', room, cy);
	assert.ok(cy.keys.ready && !cy.keys.waiting);
});

test('the lights of a page that waits: when it began, and what a new list stops', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const said = [], cuts = [];
	ben.keys.onWaiting = (on) => said.push(on);
	ben.keys.onCut = () => cuts.push(ben.keys.cut);
	await password('one', room, ana);
	assert.deepEqual(said, [true]);
	assert.equal(cuts.length, 1);
	await password('two', room, ana);
	assert.equal(cuts.length, 1, 'a later box cuts nothing more');
	await typed(room, ben, 'two');
	assert.deepEqual(said, [true, false]);
});

test('after a set, change, or removal the keys a stream takes are of the new list', async () => {
	const room = hub();
	const ana = await room.join(1);
	await room.join(2);
	const first = await derived(ana, 'screen', 1);
	await password('one', room, ana);
	const second = await derived(ana, 'screen', 1);
	assert.ok(second.cut > first.cut);
	assert.equal(second.list.length, 1);
	await room.join(3);
	await room.leave(2);
	const third = await derived(ana, 'screen', 1);
	assert.equal(third.cut, second.cut, 'someone leaving is no new list');
});

for (const removal of [false, true]) {
	test(`a stream of someone without proof never starts the room over${
		removal ? ', after a removal too' : ''}`, async () => {
		const room = hub();
		const ana = await room.join(1), ben = await room.join(2);
		await password('one', room, ana);
		if (removal) await password(null, room, ana);
		assert.ok(waits(ben));
		const held = current(ana), now = performance.now();
		for (let second = 1; second <= 30; second++) {
			ana.keys.repair(now + second * 1000, room.others(ana), true);
		}
		await room.settle();
		assert.equal(current(ana), held);
		ana.keys.repair(now + 31000, room.others(ana), false);
		await room.settle();
		assert.notEqual(current(ana), held);
	});
}

test('a page says it removed the password until one is set again', async () => {
	const room = hub();
	const ana = await room.join(1);
	assert.ok(!ana.keys.removed);
	await password('one', room, ana);
	await password(null, room, ana);
	assert.ok(ana.keys.removed);
	await password('two', room, ana);
	assert.ok(!ana.keys.removed);
});

for (const [when, after, waiting] of [['inside', 5900, true], ['past', 6100, false]]) {
	test(`a member's box that a new owner cannot open, ${when} its first 6 seconds`, async (t) => {
		const room = hub();
		const ana = await room.join(1), ben = await room.join(2);
		let clock = 500000;
		t.mock.method(performance, 'now', () => clock);
		await room.hand(2);
		assert.equal(room.owner(), 2);
		clock += after;
		await give(room, ana, ben, await handMade(ana, ben, {epoch: 99, era: newEra()},
			(await passwordKeys('unknown', ROOM)).kex));
		assert.equal(!!ben.keys.waiting, waiting);
	});
}

const heirs = (page) => {
	const named = [];
	page.keys.onHeir = (member) => named.push(member.id);
	return named;
};

test('who owned the room is read as a box arrives, not once it is open', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const named = heirs(ben);
	const box = await handMade(ana, ben, {epoch: 99, era: newEra()},
		(await passwordKeys('one', ROOM)).kex);
	// The box, and right behind it the news that the room is Ben's.
	ben.keys.received({id: 1, pub: ana.pub}, box, room.others(ben));
	ben.keys.roster(2, room.others(ben).filter((each) => each.id !== 1), [], true);
	await room.settle();
	assert.ok(ben.keys.waiting);
	assert.equal(ben.keys.waiting.owned, false);
	ben.keys.requested({id: 2 + 1, pub: ana.pub});
	assert.deepEqual(named, [3]);
});

test('a waiting owner names whoever joined after it began to wait, and no TV', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	await password('one', room, ana);
	const named = heirs(ben);
	await room.leave(1);
	ben.keys.requested({id: cy.id, pub: cy.pub});
	ben.keys.requested({id: 4, pub: cy.pub, tv: true});
	assert.deepEqual(named, [], 'nor someone who was there before');
	ben.keys.requested({id: 4, pub: cy.pub});
	assert.deepEqual(named, [4]);
});

test('a page that owned the room as its wait began names nobody', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	await room.hand(2);
	const named = heirs(ben);
	await give(room, ana, ben, await handMade(ana, ben, {epoch: 99, era: newEra()},
		(await passwordKeys('unknown', ROOM)).kex));
	assert.ok(ben.keys.waiting && ben.keys.waiting.owned);
	ben.keys.requested({id: 5, pub: ana.pub});
	assert.deepEqual(named, []);
});

test('a server that invents who asks gets nothing from a waiting owner', async () => {
	const {server, room, ana, ben} = await tapped();
	const kex = await password('correct horse', room, ana);
	const named = heirs(ben);
	await room.leave(1);
	const sent = room.sent.length;
	ben.keys.requested({id: 9, pub: server.identity.pub});
	await room.settle();
	assert.deepEqual(named, [9]);
	assert.equal(room.sent.length, sent);
	assert.ok(!server.holds(kex) && !ben.keys.secrets.size);
});

test('an owner refuses an epoch from someone else that would use the count up', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const held = current(ana), epoch = ana.keys.epoch;
	for (const huge of [2 ** 52 + 1, Number.MAX_SAFE_INTEGER]) {
		await give(room, ben, ana, await handMade(ben, ana, {epoch: huge, current: 77, keys: other()}));
		assert.equal(current(ana), held);
		assert.equal(ana.keys.epoch, epoch);
	}
	// Nor as a password is typed, by an owner that waits for one.
	const kex = await password('one', room, ana);
	await give(room, ben, ana, await handMade(ben, ana,
		{epoch: Number.MAX_SAFE_INTEGER, current: 77, keys: other()}, kex));
	ana.keys.hold({from: 2, pub: ben.pub, to: 1, room: ROOM,
		text: await handMade(ben, ana,
			{epoch: Number.MAX_SAFE_INTEGER, current: 77, keys: other()}, kex)}, false, true);
	assert.ok(!await ana.keys.unlock(kex, room.others(ana)));
	assert.ok(ana.keys.waiting);
});

test('an ex-owner who used the epochs up leaves the room able to change its password', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	for (const to of [ben, cy]) {
		await give(room, ana, to, await handMade(ana, to,
			{epoch: Number.MAX_SAFE_INTEGER, current: 77, keys: other()}));
	}
	await room.hand(3);
	const kex = await password('one', room, cy);
	assert.ok(ana.keys.waiting);
	assert.ok(await ana.keys.unlock(kex, room.others(ana)));
	await room.settle();
	assert.equal(current(ana), current(cy));
	// And an owner still takes back what a stand-in changed while it was away.
	assert.ok(await ben.keys.unlock(kex, room.others(ben)));
	await room.settle();
	// Ana's own later boxes count for less than what she sent, so she is gone by then.
	await room.leave(1);
	await room.away(3);
	await room.join(4, kex);
	await room.leave(4);
	const changed = current(ben);
	await room.back(3);
	assert.equal(current(cy), changed);
	assert.equal(current(ben), changed);
});

// Whatever counts an ex-owner's epoch leaves apart, a stand-in's changes still reach the owner.
test('a stand-in\'s changes are taken back after an ex-owner sent any epoch at all', async () => {
	for (const sent of [2 ** 32 + 100, 2 ** 51, 2 ** 52, Number.MAX_SAFE_INTEGER]) {
		const room = hub();
		const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
		for (const to of [ben, cy]) {
			await give(room, ana, to, await handMade(ana, to,
				{epoch: sent, current: 77, keys: other()}));
		}
		await room.hand(3);
		const kex = await password('one', room, cy);
		for (const page of [ana, ben]) {
			assert.ok(await page.keys.unlock(kex, room.others(page)), `${sent}`);
		}
		await room.settle();
		await room.leave(1);
		await room.away(3);
		await room.join(4, kex);
		await room.leave(4);
		const changed = current(ben);
		await room.back(3);
		assert.equal(current(cy), changed, `${sent}`);
	}
});

// Cy's count is far ahead of whoever joins later, and the joiner stands in for him.
test('a later joiner\'s changes are taken back, however far apart the counts are', async () => {
	for (const sent of [2 ** 32 - 1, 2 ** 32, 2 ** 51, 2 ** 52]) {
		const room = hub();
		const ana = await room.join(1);
		await room.join(2);
		const cy = await room.join(3);
		await give(room, ana, cy, await handMade(ana, cy, {epoch: sent, current: 77, keys: other()}));
		await room.hand(3);
		await room.leave(1);
		await room.leave(2);
		const dee = await room.join(4);
		await room.away(3);
		await room.join(5);
		await room.leave(5);
		const changed = current(dee);
		await room.back(3);
		assert.equal(current(cy), changed, `${sent}`);
	}
});

test('a stand-in is followed after two large epochs that only the owner was sent', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2), cy = await room.join(3);
	for (const epoch of [2 ** 32, 2 ** 33]) {
		await give(room, ana, cy, await handMade(ana, cy, {epoch, current: 77, keys: other()}));
	}
	await room.hand(3);
	await room.leave(1);
	await room.away(3);
	await room.join(4);
	await room.leave(4);
	const changed = current(ben);
	await room.back(3);
	assert.equal(current(cy), changed);
});

test('no number of boxes takes a page\'s count near the most an owner takes', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	for (const epoch of [2 ** 51 - 1, 2 ** 51 + 2 ** 32, Number.MAX_SAFE_INTEGER]) {
		await give(room, ana, ben, await handMade(ana, ben, {epoch, current: 77, keys: other()}));
	}
	assert.equal(ben.keys.epoch, 2 ** 51);
});

// A box says which of the owner's epochs its sender last took.
test('a member\'s box that saw an earlier epoch of the owner\'s is refused', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const seen = ana.keys.epoch;
	ana.keys.rotate();
	const held = current(ana);
	await give(room, ben, ana, await handMade(ben, ana, {epoch: 1, seen, current: 77, keys: other()}));
	assert.equal(current(ana), held);
	// Nor one from a page from before boxes said so.
	await give(room, ben, ana, await handMade(ben, ana, {epoch: 1, current: 77, keys: other()}));
	assert.equal(current(ana), held);
	await give(room, ben, ana, await handMade(ben, ana,
		{epoch: 1, seen: ana.keys.epoch, current: 77, keys: other()}));
	assert.notEqual(current(ana), held);
});

test('a box an owner took is not taken again once the owner has changed the keys', async () => {
	const room = hub();
	const ana = await room.join(1), ben = await room.join(2);
	const box = await handMade(ben, ana, {epoch: 2 ** 51 + 100, current: 77, keys: other()});
	await give(room, ben, ana, box);
	ana.keys.rotate();
	const held = current(ana);
	await give(room, ben, ana, box);
	assert.equal(current(ana), held);
});
