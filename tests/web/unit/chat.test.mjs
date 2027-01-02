// The room's messages, played out between pages that only share a message hub, with the real
// room keys and cards: what the server would pass along, minus the server (chat.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {ASK_MS} from '../../../web/js/cards.js';
import {
	MAX_CHAT_LENGTH, MAX_WAITING_CHARACTERS, MAX_WAITING_CHATS, WAIT_MS, chatLength,
	cleanChat, tagLetters,
} from '../../../web/js/chat.js';
import {MAX_MESSAGES, ChatStore} from '../../../web/js/chat-store.js';
import {passwordKeys, sealChat} from '../../../web/js/crypto/keys.js';
import {STATUSES} from '../../../web/js/status.js';
import {ROOM, hub} from './chat-room.mjs';
import {FakeStorage} from './fake-storage.mjs';

const texts = (page) => page.chat.messages.map((message) => message.gap ? '--' : message.text);
const chats = (room, from) => room.sent.filter((message) => message.type === 'chat'
	&& (from === undefined || message.from === from));

test('a message from someone else is heard once; one\'s own and a replay are not', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana'), ben = await room.join(2, 'Ben');
	const got = [];
	ben.chat.onHeard = (message) => { ben.heard++; got.push(message); };
	ana.chat.send('hi');
	await room.settle();
	assert.deepEqual([ana.heard, ben.heard], [0, 1]);
	assert.deepEqual(got, [ben.chat.messages.at(-1)], 'the message is handed over');
	// A message kept by the page and sent again after a resume is not news.
	await room.away(2);
	ana.chat.send('while you were out');
	await room.settle();
	const replay = chats(room, 1).map((message) => [1, message.box]);
	await room.back(2, replay);
	assert.equal(ben.heard, 1);
});

test('a message appears once for everyone, its sender too, in the server\'s order', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana'), ben = await room.join(2, 'Ben');
	const cy = await room.join(3, 'Cy');
	assert.ok(ana.chat.ready && ben.chat.ready && cy.chat.ready);
	assert.equal(ana.chat.send('hi all'), '');
	// Nothing shows until the server passes it back.
	assert.deepEqual(texts(ana), []);
	await room.settle();
	assert.equal(ben.chat.send('  yo  '), '');
	await room.settle();
	for (const page of [ana, ben, cy]) {
		assert.deepEqual(texts(page), ['hi all', 'yo']);
		assert.equal(page.messages.length, 2, 'onMessage once a message');
		assert.equal(page.chat.messages[0].who, ana.person.id);
		assert.equal(page.chat.nameOf(page.chat.messages[0]), 'Ana');
		assert.match(page.chat.messages[0].id, /^[A-Za-z0-9_-]{16}$/);
		assert.equal(page.chat.messages[0].at, room.clock.now);
	}
	assert.ok(ana.chat.mine(ana.chat.messages[0]) && !ana.chat.mine(ana.chat.messages[1]));
	assert.ok(!ben.chat.mine(ben.chat.messages[0]) && ben.chat.mine(ben.chat.messages[1]));
	assert.deepEqual(ana.chat.waiting, []);
	// Two written at the same moment show in the order the server passed them on, whichever
	// that is, the same on every page.
	ana.chat.send('one');
	ben.chat.send('two');
	await room.settle();
	const order = texts(ana).slice(-2);
	assert.deepEqual([...order].sort(), ['one', 'two']);
	for (const page of [ben, cy]) assert.deepEqual(texts(page).slice(-2), order);
	// What a page cannot send.
	assert.equal(ana.chat.send(' \n\t '), 'empty');
	// One too long is refused whole, never cut, and nothing is sent.
	const sent = room.sent.length;
	assert.equal(ana.chat.send('a'.repeat(MAX_CHAT_LENGTH + 1)), 'long');
	assert.equal(ana.chat.send(`  ${'😀'.repeat(MAX_CHAT_LENGTH + 1)}\n`), 'long');
	assert.deepEqual(ana.chat.waiting, []);
	assert.equal(room.sent.length, sent);
	// At the limit it goes, counted in characters, not UTF-16 units.
	assert.equal(ana.chat.send('😀'.repeat(MAX_CHAT_LENGTH)), '');
	await room.settle();
	assert.equal(texts(ben).at(-1), '😀'.repeat(MAX_CHAT_LENGTH));
	await room.away(1);
	assert.ok(!ana.chat.ready);
	assert.equal(ana.chat.send('later'), 'offline');
});

test('a message sent as the connection drops goes again, and nobody sees it twice', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana'), ben = await room.join(2, 'Ben');
	// One that never reached the server.
	room.rules.lose = (message) => message.type === 'chat';
	ana.chat.send('lost once');
	await room.settle();
	room.rules.lose = () => false;
	assert.deepEqual(texts(ben), []);
	assert.equal(ana.chat.waiting.length, 1);
	await room.away(1);
	await room.back(1);
	assert.deepEqual(texts(ana), ['lost once']);
	assert.deepEqual(texts(ben), ['lost once']);
	// One that reached everyone but its sender, who was gone before its echo: the resume
	// replays it, and the page sends it again too.
	ana.chat.send('echo lost');
	room.rules.hold = (message) => message.type === 'chat';
	await room.settle();
	room.rules.hold = () => false;
	const [box] = chats(room, 1).slice(-1).map((message) => message.box);
	await room.away(1);
	ben.chat.received(1, box);
	await room.settle();
	await room.back(1, [[1, box]]);
	for (const page of [ana, ben]) assert.deepEqual(texts(page), ['lost once', 'echo lost']);
	assert.equal(ana.messages.length, 2);
	assert.equal(ben.messages.length, 2);
	assert.deepEqual(ana.chat.waiting, []);
	// A box passed on twice shows once.
	ben.chat.received(1, box);
	await room.settle();
	assert.equal(ben.chat.messages.length, 2);
});

test('a message waits for a key not here yet, and not for ever', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana');
	// Cy's key box is held back: Ana's message reaches him before he can open it.
	room.rules.hold = (message) => message.type === 'key' && message.to === 3;
	const cy = await room.join(3, 'Cy');
	room.rules.hold = () => false;
	assert.ok(!cy.chat.ready);
	assert.equal(cy.chat.send('me too'), 'offline');
	ana.chat.send('welcome Cy');
	await room.settle();
	assert.deepEqual(texts(cy), []);
	assert.equal(cy.chat.boxes.length, 1);
	room.release();
	await room.settle();
	assert.deepEqual(texts(cy), ['welcome Cy']);
	assert.ok(cy.chat.ready);
	// Again, but the key comes too late.
	room.rules.hold = (message) => message.type === 'key' && message.to === 4;
	const dee = await room.join(4, 'Dee');
	room.rules.hold = () => false;
	ana.chat.send('anyone?');
	await room.settle();
	assert.equal(dee.chat.boxes.length, 1);
	await room.tick(WAIT_MS + 1);
	assert.equal(dee.chat.boxes.length, 0);
	room.release();
	await room.settle();
	assert.ok(dee.chat.ready);
	assert.deepEqual(texts(dee), []);
	// A box from someone not in the roster is not even tried.
	dee.chat.received(42, 'AAAA');
	await room.settle();
	assert.deepEqual(texts(dee), []);
});

test('the boxes waiting for a key have a limit of their own, in count and in characters',
	async () => {
		const room = hub();
		const ann = await room.join(1, 'Ann');
		await room.join(2, 'Bo');
		// Every one names key 0, which no room has.
		const box = (number, length) => `${'A'.repeat(length - 8)}${String(number).padStart(8, '0')}`;
		const numbers = () => ann.chat.boxes.map((each) => Number(each.box.slice(-8)));
		for (let i = 0; i < MAX_WAITING_CHATS + 2; i++) ann.chat.received(2, box(i, 100));
		await room.settle();
		assert.equal(MAX_WAITING_CHATS, 128);
		assert.deepEqual([ann.chat.boxes.length, numbers()[0]], [128, 2]);
		assert.deepEqual(ann.chat.boxes.map((each) => each.seq).slice(0, 2), [3, 4]);

		ann.chat.boxes = [];
		for (let i = 0; i < 40; i++) ann.chat.received(2, box(i, 8192));
		await room.settle();
		assert.equal(MAX_WAITING_CHARACTERS, 262144);
		assert.deepEqual([ann.chat.boxes.length, numbers()[0]], [32, 8]);
	});

test('a box over the text limit is not a message', async () => {
	const room = hub();
	const ann = await room.join(1, 'Ann');
	const bo = await room.join(2, 'Bo');
	const id = bo.keys.current;
	const box = await sealChat(id, bo.keys.secrets.get(id), ROOM, 2,
		{id: 'long', text: 'x', more: 'y'.repeat(7000)});
	assert.ok(box.length > 8192);
	ann.chat.received(2, box);
	await room.settle();
	assert.deepEqual(ann.messages, []);
});

test('a message the server refused comes back to its writer', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana'), ben = await room.join(2, 'Ben');
	room.rules.refuse = () => true;
	ana.chat.send('too fast');
	await room.settle();
	assert.deepEqual(ana.refused, [['chat_too_fast', 'too fast']]);
	assert.deepEqual(ana.chat.waiting, []);
	assert.deepEqual(texts(ben), []);
	assert.deepEqual(texts(ana), []);
});

test('a visit tag draws each of its 62 characters equally often', (t) => {
	// One byte at a time is put first, then three that make 'A' and four that are drawn again: a
	// byte that picks a character finishes the tag in one draw, one that is drawn again takes two.
	const counts = new Map();
	for (let byte = 0; byte < 256; byte += 1) {
		let calls = 0;
		t.mock.method(crypto, 'getRandomValues', (array) => {
			calls += 1;
			array.set(calls === 1 ? [byte, 0, 0, 0, 62, 62, 62, 62] : new Array(array.length).fill(0));
			return array;
		});
		const letters = tagLetters();
		t.mock.restoreAll();
		assert.match(letters, /^[A-Za-z0-9]{4}$/);
		if (calls === 1) counts.set(letters[0], (counts.get(letters[0]) || 0) + 1);
	}
	// Every byte but the 8 whose low six bits are 62 or 63 picks one, 4 bytes for each character.
	assert.equal(counts.size, 62);
	assert.deepEqual(new Set(counts.values()), new Set([4]));
});

test('a member without a card is tagged for this visit, then is the person', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana');
	room.rules.lose = (message) => message.type === 'card' && message.from === 2;
	const ben = await room.join(2, 'Ben');
	room.rules.lose = () => false;
	ben.chat.send('who am I');
	await room.settle();
	const [message] = ana.chat.messages;
	assert.match(message.who, /^~[A-Za-z0-9]{4}\.2$/);
	assert.equal(ana.chat.nameOf(message), 'Ben');
	assert.ok(!ana.chat.mine(message) && ben.chat.mine(ben.chat.messages[0]));
	const version = ana.chat.version;
	// Ana asks again, and Ben's card arrives.
	await room.tick(ASK_MS);
	assert.equal(ana.cards.personOf(2), ben.person.id);
	assert.equal(message.who, ben.person.id);
	assert.ok(ana.chat.version > version);
	const stored = JSON.parse(ana.storage.getItem(`hywt.chat.v1.${ROOM}`));
	assert.equal(stored.messages[0].who, ben.person.id);
	assert.equal(stored.people[ben.person.id], 'Ben');
	ben.chat.send('now I am');
	await room.settle();
	assert.equal(ana.chat.messages[1].who, ben.person.id);
});

test('names follow a rename, a departure, and a return under another name', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana'), ben = await room.join(2, 'Ben');
	ana.chat.send('hello');
	await room.settle();
	const version = ben.chat.version;
	await room.rename(1, 'Ana B');
	assert.ok(ben.chat.version > version);
	for (const page of [ana, ben]) assert.equal(page.chat.nameOf(page.chat.messages[0]), 'Ana B');
	assert.equal(ben.chat.messages[0].name, 'Ana', 'the name it came with stays recorded');
	await room.leave(1);
	assert.equal(ben.chat.nameOf(ben.chat.messages[0]), 'Ana B');
	// Ana comes back as a new member with another name: her card says she is the same person.
	const again = await room.join(3, 'Annie', {person: ana.person});
	assert.equal(ben.chat.nameOf(ben.chat.messages[0]), 'Annie');
	again.chat.send('back');
	await room.settle();
	assert.equal(ben.chat.messages[1].who, ana.person.id);
	assert.equal(ben.chat.nameOf(ben.chat.messages[1]), 'Annie');
	// Gone again, she is remembered by the last name this page knew.
	await room.leave(3);
	assert.equal(ben.chat.nameOf(ben.chat.messages[0]), 'Annie');
	assert.equal(ben.chat.nameOf({gap: true, at: 0}), '');
});

test('a message from someone who has left by the time it arrives is still theirs', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana'), ben = await room.join(2, 'Ben');
	// Ana's last words reach Ben's page after the news that she left, as they do when the server
	// sends a room's last messages again after a resume.
	room.rules.hold = (message) => message.type === 'chat';
	ana.chat.send('got to go, bye');
	await room.settle();
	room.rules.hold = () => false;
	await room.leave(1);
	assert.deepEqual(texts(ben), []);
	room.release();
	await room.settle();
	assert.deepEqual(texts(ben), ['got to go, bye']);
	assert.equal(ben.chat.messages[0].who, ana.person.id);
	assert.equal(ben.chat.nameOf(ben.chat.messages[0]), 'Ana');
	// She comes back under another name, and her last words are hers still.
	await room.join(3, 'Annie', {person: ana.person});
	assert.equal(ben.chat.nameOf(ben.chat.messages[0]), 'Annie');
});

test('the ids of messages long gone from the list are let go with them', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana');
	const sends = 4 * MAX_MESSAGES + 5;
	for (let index = 0; index < sends; index++) ana.chat.send(`message ${index}`);
	await room.settle();
	assert.equal(ana.chat.messages.length, MAX_MESSAGES);
	assert.ok(ana.chat.ids.size <= 4 * MAX_MESSAGES, String(ana.chat.ids.size));
	// One still in the list is never shown twice.
	const boxes = chats(room, 1);
	ana.chat.received(1, boxes[boxes.length - 1].box);
	await room.settle();
	assert.equal(ana.chat.messages.length, MAX_MESSAGES);
	assert.equal(texts(ana).filter((text) => text === `message ${sends - 1}`).length, 1);
});

test('a page coming back to the room shows what it kept, then a line, once', async () => {
	const room = hub();
	const storage = new FakeStorage();
	const ana = await room.join(1, 'Ana', {storage});
	const ben = await room.join(2, 'Ben');
	ben.chat.send('before');
	await room.settle();
	await room.leave(1);
	// A reload: a new page with the same storage and person.
	const back = await room.join(3, 'Ana', {storage, person: ana.person});
	assert.deepEqual(texts(back), ['before', '--']);
	assert.equal(back.messages.length, 0, 'kept messages are not live ones');
	back.chat.begin(ROOM, false);
	assert.deepEqual(texts(back), ['before', '--'], 'the line is added once');
	ben.chat.send('after');
	await room.settle();
	assert.deepEqual(texts(back), ['before', '--', 'after']);
	// A page that creates a room forgets anything kept under its code.
	back.chat.begin(ROOM, true);
	assert.deepEqual(texts(back), []);
	assert.equal(storage.getItem(`hywt.chat.v1.${ROOM}`), null);
});

test('cleaning a message', () => {
	assert.equal(cleanChat('  a\r\nb\u2028c\u2029d  '), 'a\nb\nc\nd');
	// A tab stays a tab: pasted code keeps its indent.
	assert.equal(cleanChat('a\tb'), 'a\tb');
	assert.equal(cleanChat('```\nif x:\n\treturn\n```'), '```\nif x:\n\treturn\n```');
	assert.equal(cleanChat('a\u0000b\u0007c\u001bd\u007fe\u0085f\rg'), 'abcdefg');
	assert.equal(cleanChat('a\n\n\n\n\nb\n\nc'), 'a\n\nb\n\nc');
	assert.equal(cleanChat('a\n\u0001\n\u0002\nb'), 'a\n\nb', 'dropped first, then counted');
	assert.equal(cleanChat('x\u202ay\u202ez\u2066w\u2069v'), 'xyzwv');
	assert.equal(cleanChat('a\ud800b\udc00c'), 'abc', 'lone surrogates');
	assert.equal(cleanChat('😀\u200d🔥'), '😀\u200d🔥', 'emoji keep their joiners');
	assert.equal(cleanChat(' \n \t '), '');
	assert.equal(cleanChat(null), '');
	assert.equal(cleanChat(undefined), '');
	assert.equal(cleanChat('a'.repeat(1200)), 'a'.repeat(MAX_CHAT_LENGTH));
	// Cut between characters: an emoji at the edge stays whole, or goes whole.
	const edge = cleanChat(`${'a'.repeat(MAX_CHAT_LENGTH - 1)}😀😀`);
	assert.equal(edge, `${'a'.repeat(MAX_CHAT_LENGTH - 1)}😀`);
	assert.equal([...cleanChat('😀'.repeat(1200))].length, MAX_CHAT_LENGTH);
	assert.ok(cleanChat('😀'.repeat(1200)).endsWith('😀'));
	const spaced = cleanChat(`${'a'.repeat(MAX_CHAT_LENGTH - 1)} b`);
	assert.equal(spaced, 'a'.repeat(MAX_CHAT_LENGTH - 1), 'and nothing blank is left at the end');
});

test('a message\'s length is its characters once tidied, before any cut', () => {
	assert.equal(chatLength(''), 0);
	assert.equal(chatLength(null), 0);
	assert.equal(chatLength('  hi \n'), 2);
	assert.equal(chatLength('a\r\nb'), 3);
	assert.equal(chatLength('a\n\n\n\nb'), 4);
	assert.equal(chatLength('a\tb'), 3);
	assert.equal(chatLength('😀'.repeat(10)), 10);
	assert.equal(chatLength('a'.repeat(1200)), 1200);
	assert.equal(chatLength(`x\u202ay\u0000`), 2);
});

test('a note arrives as a note, without the sound, and every preset one is as long', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana'), ben = await room.join(2, 'Ben');
	for (const {note} of STATUSES) {
		assert.equal(ana.chat.send(note, {note: true}), '');
		await room.settle();
	}
	assert.deepEqual(texts(ben), STATUSES.map(({note}) => note));
	assert.ok(ben.chat.messages.every((message) => message.note === true));
	assert.ok(ana.chat.messages.every((message) => message.note === true));
	assert.equal(ben.heard, 0);
	assert.equal(new Set(chats(room, 1).map((message) => message.box.length)).size, 1);
	ana.chat.send('set their status: brb', {note: true});
	ana.chat.send('is away');
	await room.settle();
	assert.equal(ben.heard, 1, 'a typed message with a note\'s words is a message');
	assert.ok(!ben.chat.messages.at(-1).note);
	// Kept, and still a note after a reload.
	const kept = new ChatStore(ben.storage, () => room.clock.now).load(ROOM).messages;
	assert.equal(kept[0].note, true);
	assert.ok(!('note' in kept.at(-1)));
});

test('a refused note is dropped, and never takes a message that was typed', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana'), ben = await room.join(2, 'Ben');
	let sends = 0;
	// The second is refused right behind the first's echo, before that echo is opened.
	room.rules.refuse = () => ++sends === 2;
	ana.chat.send('typed');
	ana.chat.send('is away', {note: true});
	await room.settle();
	assert.deepEqual(ana.refused, []);
	assert.deepEqual(ana.chat.waiting, []);
	assert.deepEqual(texts(ben), ['typed']);
	assert.deepEqual(texts(ana), ['typed']);
});

test('with signals off, a note is a message like any other', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana'), ben = await room.join(2, 'Ben');
	ana.chat.send('is away', {note: true});
	await room.settle();
	globalThis.__hywtMediaNoSignals = true;
	try {
		ana.chat.send('is eating', {note: true});
		await room.settle();
	} finally {
		delete globalThis.__hywtMediaNoSignals;
	}
	assert.equal(ben.chat.messages[0].note, true);
	assert.ok(!ben.chat.messages[1].note);
	assert.equal(ben.heard, 1);
});

// A JPEG that says it is `width` by `height`, with nothing to decode.
const jpeg = (width, height) => Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, height >> 8,
	height & 255, width >> 8, width & 255, 1, 1, 17, 0, 0xff, 0xda, 0, 2, 0x12, 0xff, 0xd9);
const picture = (width = 40, height = 30) => ({type: 2, width, height, color: [1, 2, 3],
	file: jpeg(width, height)});

test('a picture arrives for everyone, one that is not as it says is never kept as bytes',
	async () => {
		const room = hub();
		const ann = await room.join(1, 'Ann');
		const bo = await room.join(2, 'Bo');
		assert.equal(ann.chat.sendPicture(picture()), '');
		await room.settle();
		for (const page of [ann, bo]) {
			const [message] = page.chat.messages;
			assert.deepEqual([message.text, message.picture], ['Picture', picture()]);
		}
		assert.deepEqual([ann.heard, bo.heard, ann.chat.waiting], [0, 1, []]);
		ann.chat.sendPicture({...picture(), width: 41});
		await room.settle();
		assert.deepEqual(bo.chat.messages[1].picture, {broken: true});
		assert.ok(!JSON.stringify(bo.storage.items.get('hywt.chat.v1.HYWT22')).includes('255,216'));
	});

test('a picture sent again makes no sound, and bytes already had stay over a new membership',
	async () => {
		const room = hub();
		const ann = await room.join(1, 'Ann');
		const bo = await room.join(2, 'Bo');
		ann.chat.sendPicture(picture());
		await room.settle();
		const [, sent] = [null, room.sent.find((each) => each.type === 'chat')];
		bo.chat.received(1, sent.box, true);
		await room.settle();
		assert.equal(bo.chat.messages.length, 1);
		bo.chat.begin('HYWT22', false);
		assert.deepEqual(bo.chat.messages[0].picture, picture());
		// Loaded from storage in a page that never had them, there are none.
		const reloaded = await room.join(3, 'Bo', {person: bo.person, storage: bo.storage});
		assert.equal(reloaded.chat.messages[0].picture, true);
		const cy = await room.join(4, 'Cy');
		cy.chat.received(1, sent.box, true);
		await room.settle();
		assert.deepEqual([cy.heard, cy.chat.messages[0].again], [0, true]);
	});

test('a refused picture comes back, and is not sent again by itself', async () => {
	const room = hub();
	const ann = await room.join(1, 'Ann');
	const back = [];
	ann.chat.onRefusedPicture = (reason, item) => back.push([reason, item.picture, item.source]);
	room.rules.refuse = (message) => message.type === 'chat';
	ann.chat.sendPicture(picture(), 'the file');
	await room.settle();
	assert.deepEqual(back, [['chat_too_fast', picture(), 'the file']]);
	await room.tick(1000);
	await room.away(1);
	await room.back(1);
	assert.equal(room.sent.filter((each) => each.type === 'chat').length, 1);
});

test('a page from before pictures reads nothing of one', async () => {
	const room = hub();
	const ann = await room.join(1, 'Ann');
	const bo = await room.join(2, 'Bo');
	ann.chat.sendPicture(picture());
	await room.settle();
	const {box} = room.sent.find((each) => each.type === 'chat');
	const cy = await room.join(3, 'Cy');
	globalThis.__hywtMediaNoExtras = true;
	try {
		cy.chat.received(1, box);
		await room.settle();
		assert.deepEqual(cy.chat.messages, []);
		assert.equal(cy.chat.sendPicture(picture()), 'offline');
	} finally {
		delete globalThis.__hywtMediaNoExtras;
	}
	assert.equal(bo.chat.messages.length, 1);
});

const others = (room, page) => [...room.roster.values()].filter((member) => member.id !== page.id);

test('a message passed back only once its sender waits goes again when the password is typed', async () => {
	const room = hub();
	const ana = await room.join(1, 'Ana'), ben = await room.join(2, 'Ben');
	room.rules.hold = (message) => message.type === 'chat';
	assert.equal(ben.chat.send('hi'), '');
	await room.settle();
	room.rules.hold = () => false;
	const {kex} = await passwordKeys('correct horse', ROOM);
	ana.keys.repassword(kex, others(room, ana));
	await room.settle();
	assert.ok(ben.keys.waiting);
	room.release();
	await room.settle();
	assert.deepEqual([texts(ana), texts(ben)], [[], []]);
	assert.ok(await ben.keys.unlock(kex, others(room, ben)));
	await room.settle();
	assert.deepEqual([texts(ana), texts(ben)], [['hi'], ['hi']]);
	assert.equal(ben.chat.waiting.length, 0);
});

test('a message being sealed as the password changes is sealed again under the new list', async (t) => {
	const room = hub();
	const ana = await room.join(1, 'Ana');
	const old = ana.keys.current;
	const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
	let open;
	const gate = new Promise((resolve) => { open = resolve; });
	t.mock.method(crypto.subtle, 'encrypt', async (...args) => {
		await gate;
		return encrypt(...args);
	});
	ana.chat.send('hi');
	await new Promise((resolve) => setTimeout(resolve, 20));
	ana.keys.repassword((await passwordKeys('correct horse', ROOM)).kex, []);
	open();
	await room.settle();
	const ids = chats(room).map((message) => new DataView(Uint8Array.from(
		Buffer.from(message.box, 'base64url')).buffer).getUint32(0, true));
	assert.deepEqual(ids, [ana.keys.current]);
	assert.notEqual(ana.keys.current, old);
	assert.deepEqual(texts(ana), ['hi']);
});

test('what still waits as the password is removed comes back to its writer, never sent without one',
	async () => {
		const room = hub();
		const ana = await room.join(1, 'Ana'), ben = await room.join(2, 'Ben');
		const {kex} = await passwordKeys('correct horse', ROOM);
		ana.keys.repassword(kex, others(room, ana));
		await room.settle();
		assert.ok(await ben.keys.unlock(kex, others(room, ben)));
		await room.settle();
		// Neither reaches the server: the socket drops what it was given.
		room.rules.lose = (message) => message.type === 'chat';
		ana.chat.send('a secret');
		ana.chat.send('and another');
		await room.settle();
		room.rules.lose = () => false;
		const before = chats(room).length;
		ana.keys.repassword(null, others(room, ana));
		await room.settle();
		ana.chat.welcomed();
		await room.settle();
		assert.equal(chats(room).length, before, 'nothing was sealed under no password');
		assert.deepEqual(ana.refused, [['password_removed', 'a secret\nand another']]);
		assert.equal(ana.chat.waiting.length, 0);
		// What is written from now on goes as ever.
		assert.equal(ana.chat.send('in the open'), '');
		await room.settle();
		assert.deepEqual(texts(ana), ['in the open']);
	});
