// The raised hand and the speaker queue (hand.js, ui/hand-queue.js). Run with
// `npm run test:e2e`.

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {sleep} = require('./helpers.cjs');
const {queue, queueIs, ready, rooms, saveTopic, toasted, topicIs} = require('./signals-room.cjs');

const {visit, run, room} = rooms();
const raise = (page) => page.click('#tool-hand');
const words = (page) => page.getAttribute('#tool-hand', 'aria-label');
const lowers = (page) => page.locator('.hand-lower:not([hidden])').evaluateAll((nodes) =>
	nodes.map((node) => node.getAttribute('aria-label')));
const focused = (page) => page.evaluate(() => {
	const node = document.activeElement;
	return node ? node.getAttribute('aria-label') || node.id : '';
});
const badge = (page) => page.evaluate(() => {
	const node = document.getElementById('room-hands');
	return node.hidden ? '' : node.textContent;
});
const signs = (page) => page.locator('.person').evaluateAll((rows) => rows
	.filter((row) => !row.querySelector('.person-raised').hidden)
	.map((row) => row.querySelector('.person-name').textContent));
const join = async (code, name) => {
	const {page} = await visit({hash: code});
	await page.fill('#lobby-name', name);
	await page.click('#lobby-join');
	await ready(page);
	return page;
};

test('hands queue in the order raised for everyone, and the owner may lower them', run(async () => {
	// Ana's clock is an hour off.
	const {Ana, Ben, Cy, code} = await room(['Ana', 'Ben', 'Cy'], {each: {Ana: {init: () => {
		const real = Date.now;
		Date.now = () => real() + 3600000;
	}}}});
	assert.equal(await badge(Ana), '');
	assert.equal(await Ana.isVisible('#hands'), false);
	assert.equal(await words(Ben), 'Raise hand');
	await raise(Ben);
	assert.equal(await words(Ben), 'Lower hand');
	await toasted(Ana, '\u270b Ben raised a hand \u00b7 only the owner sees this');
	for (const page of [Ana, Cy]) await queueIs(page, ['Ben']);
	assert.equal(await Cy.locator('.toast', {hasText: 'raised a hand'}).count(), 0);
	await sleep(2000);
	await raise(Cy);
	await sleep(2000);
	await raise(Ana);
	for (const page of [Ana, Ben, Cy]) {
		const mine = page === Ana ? ['Ben', 'Cy', 'You'] : page === Ben ? ['You', 'Cy', 'Ana']
			: ['Ben', 'You', 'Ana'];
		await queueIs(page, mine);
		assert.equal(await badge(page), '\u270b 3');
		assert.equal((await signs(page)).length, 3);
	}
	assert.equal(await Ana.locator('#chat-list .chat-text').count(), 0, 'no note');
	assert.deepEqual(await lowers(Ben), ['Lower your hand']);
	assert.deepEqual(await lowers(Ana), ["Lower Ben's hand", "Lower Cy's hand", 'Lower your hand']);
	assert.equal(await Ana.isVisible('#hands-owner'), true);
	assert.equal(await Ben.isVisible('#hands-owner'), false);
	const Dee = await join(code, 'Dee');
	await queueIs(Dee, ['Ben', 'Cy', 'Ana']);
	// Status and hand change apart.
	await Ben.selectOption('.person-status-pick', 'eat');
	await queueIs(Ana, ['Ben', 'Cy', 'You']);
	await raise(Cy);
	for (const page of [Ana, Dee]) await page.waitForFunction(() =>
		document.querySelectorAll('#hands-list li').length === 2);
	await Ana.waitForSelector('.person-status:not([hidden])');
	// The panel hidden, the button still counts.
	await Ana.click('#room-people-toggle');
	assert.equal(await badge(Ana), '\u270b 2');
	assert.match(await Ana.getAttribute('#room-people-toggle', 'aria-label'), /2 hands raised/);
	await Ana.click('#room-people-toggle');
	await Ana.click('[aria-label="Lower Ben\'s hand"]');
	await toasted(Ben, 'Ana lowered your hand.');
	assert.equal(await words(Ben), 'Raise hand');
	for (const page of [Ben, Cy, Dee]) await queueIs(page, ['Ana']);
	// A lower from anyone else changes nothing.
	await Cy.evaluate(() => {
		const room = window.__hywtTest.room();
		const owner = [...room.members.values()].find((member) => member.name === 'Ana');
		room.cards.lowerHand(owner.id);
	});
	await sleep(1500);
	await queueIs(Ben, ['Ana']);
	await Ana.click('#tool-hand');
	for (const page of [Ben, Cy, Dee]) await queueIs(page, []);
	assert.equal(await badge(Ben), '');
	assert.equal(await Ben.isVisible('#hands'), false);
}));

test('a held key lowers one hand, and the focus moves on', run(async () => {
	const {Ana, Ben, Cy} = await room(['Ana', 'Ben', 'Cy']);
	await raise(Ben);
	await sleep(700);
	await raise(Cy);
	await sleep(700);
	await raise(Ana);
	await queueIs(Ana, ['Ben', 'Cy', 'You']);
	await Ana.focus('[aria-label="Lower Ben\'s hand"]');
	// The key is still held when the focus has moved to the next Lower.
	await Ana.keyboard.down('Enter');
	await queueIs(Ana, ['Cy', 'You']);
	assert.equal(await focused(Ana), "Lower Cy's hand");
	await Ana.keyboard.down('Enter');
	await Ana.keyboard.up('Enter');
	await sleep(700);
	assert.deepEqual(await queue(Ana), ['Cy', 'You'], 'only one');
	// A focused Lower that goes away passes the focus on, and the last to Raise hand.
	await Cy.click('#tool-hand');
	await queueIs(Ana, ['You']);
	assert.equal(await focused(Ana), 'Lower your hand');
	await Ana.keyboard.press('Enter');
	await queueIs(Ana, []);
	assert.equal(await focused(Ana), 'Raise hand');
	// A held Enter on Raise hand raises once.
	await Ana.keyboard.down('Enter');
	await Ana.keyboard.down('Enter');
	await Ana.keyboard.up('Enter');
	assert.equal(await words(Ana), 'Lower hand');
	// Hidden while the owner's own connection is down: only theirs is left.
	await raise(Ben);
	await queueIs(Ana, ['You', 'Ben']);
	await Ana.focus('[aria-label="Lower Ben\'s hand"]');
	await Ana.evaluate(() => {
		const {net} = window.__hywtTest.room();
		window.__url = net.url;
		net.url = 'ws://127.0.0.1:9/ws';
		net.socket.close();
	});
	await Ana.waitForFunction(() => window.__hywtTest.room().connection === 'reconnecting');
	await Ana.waitForFunction(() =>
		document.querySelectorAll('.hand-lower:not([hidden])').length === 1);
	assert.equal(await focused(Ana), 'Lower hand');
	await Ana.evaluate(() => {
		window.__hywtTest.room().net.url = window.__url;
	});
	await Ana.waitForFunction(() => window.__hywtTest.room().connection === 'open');
}));

test('in full screen the toolbar shows as the focus reaches Raise hand, and a short window keeps the chat', run(async () => {
	const names = ['Ana', 'Ben', 'Cy', 'Dee', 'Eve'];
	const pages = await room(names, {each: {Ana: {viewport: {width: 1000, height: 420}}}});
	for (const name of names.slice(1)) await raise(pages[name]);
	const {Ana} = pages;
	await queueIs(Ana, names.slice(1));
	const chat = await Ana.locator('#chat-list').boundingBox();
	assert.ok(chat.height > 40 && chat.y + chat.height <= 420, `the chat: ${JSON.stringify(chat)}`);
	assert.ok(await Ana.$eval('#hands-list', (list) => list.scrollHeight > list.clientHeight));
	await raise(Ana);
	await Ana.click('#tool-full');
	await Ana.waitForSelector('.room.immersive');
	// By the pointer, which is when a focused button does not hold its panel out by itself:
	// the toolbar still shows as the focus reaches it.
	await Ana.mouse.move(990, 200);
	await Ana.waitForSelector('.room.immersive.show-people');
	await Ana.click('[aria-label="Lower your hand"]');
	await Ana.waitForSelector('.room.immersive.show-tools');
	assert.equal(await focused(Ana), 'Raise hand');
}));

test('a hand stays through a drop and a rejoin, and goes when its person does', run(async () => {
	const {Ana, Ben, Cy, code} = await room(['Ana', 'Ben', 'Cy']);
	await raise(Ben);
	await sleep(1000);
	await raise(Cy);
	await queueIs(Ana, ['Ben', 'Cy']);
	await saveTopic(Ben, 'Kept with the hand');
	const Dee = await join(code, 'Dee');
	await topicIs(Dee, 'Kept with the hand');
	for (const page of [Ana, Dee]) await queueIs(page, ['Ben', 'Cy']);
	// Dropped and resumed: the same place.
	await Ben.evaluate(() => window.__hywtTest.room().net.socket.close());
	await Ben.waitForFunction(() => window.__hywtTest.room().connection === 'open');
	await sleep(1000);
	await queueIs(Ana, ['Ben', 'Cy']);
	await queueIs(Ben, ['You', 'Cy']);
	// A lost place: rejoined, with the hand at its age.
	await Ben.evaluate(() => {
		const {net} = window.__hywtTest.room();
		net.welcome = {...net.welcome, resume: 'A'.repeat(net.welcome.resume.length)};
		net.socket.close();
	});
	// The server holds the old place a while yet, with its hand: then only the new one is left,
	// still first.
	await Ana.waitForFunction(() => [...window.__hywtTest.room().members.values()]
		.filter((member) => member.name.startsWith('Ben')).length === 2);
	await Ana.waitForFunction(() => [...window.__hywtTest.room().members.values()]
		.filter((member) => member.name.startsWith('Ben')).length === 1, null, {timeout: 60000});
	await Ana.waitForFunction(() => {
		const names = [...document.querySelectorAll('#hands-list .hand-name')]
			.map((node) => node.textContent);
		return names.length === 2 && names[0].startsWith('Ben') && names[1] === 'Cy';
	});
	assert.equal(await words(Ben), 'Lower hand');
	// A reload puts it down.
	await Ben.reload();
	await Ben.waitForSelector('#room:not([hidden])');
	await queueIs(Ana, ['Cy']);
	// Kicked, and left.
	await raise(Dee);
	await queueIs(Ana, ['Cy', 'Dee']);
	await Ana.click('[aria-label="Kick Dee from the room"]');
	await Ana.click('#kick-save');
	await queueIs(Ana, ['Cy']);
	await Cy.click('#room-leave');
	await queueIs(Ana, []);
	// The owner's toasts: a second raise too soon says nothing.
	await ready(Ben);
	await raise(Ben);
	await toasted(Ana, 'Ben raised a hand');
	await raise(Ben);
	await raise(Ben);
	await sleep(1000);
	assert.equal(await Ana.locator('.toast', {hasText: 'Ben raised a hand'}).count(), 1);
}));
