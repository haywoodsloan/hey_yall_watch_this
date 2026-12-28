// Status commands and the chat notes a status posts (status.js, status-note.js): typed in the
// chat's box or picked from the list, seen by everyone. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {closeAll, create, join, launch, person, sleep, startServer} = require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};
const run = (body) => async () => {
	try {
		await body();
	} finally {
		const errors = open.flatMap((visitor) => visitor.errors);
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		assert.deepEqual(errors, [], 'no page threw');
	}
};

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(() => closeAll(browser, server));

// Ana creates a room and Ben joins it.
const pair = async (options = {}) => {
	const ana = await visit(options);
	const code = await create(ana.page, 'Ana');
	const ben = await visit({...options, hash: code});
	assert.equal(await join(ben.page, 'Ben'), '');
	await ready(ana.page);
	await ready(ben.page);
	return {ana: ana.page, ben: ben.page, code};
};
const ready = (page) => page.waitForSelector('#chat-input:not([aria-disabled])');
const sees = (page, who, label) => page.waitForFunction(([name, wanted]) => {
	const row = [...document.querySelectorAll('.person')].find((each) =>
		each.querySelector('.person-name').textContent.startsWith(name));
	const node = row && row.querySelector('.person-status');
	return (node && !node.hidden ? node.getAttribute('aria-label') : '') === wanted;
}, [who, label]);
const notes = (page) => page.locator('#chat-list .chat-note').allTextContents();
const texts = (page) => page.locator('#chat-list .chat-text').allTextContents();
const noted = (page, count) => page.waitForFunction((wanted) =>
	document.querySelectorAll('#chat-list .chat-note').length >= wanted, count);
const box = (page) => page.$eval('#chat-input', (node) => node.value);
const type = async (page, text) => {
	await page.click('#chat-input');
	await page.keyboard.type(text);
};
const command = async (page, text) => {
	await type(page, text);
	await page.keyboard.press('Enter');
};

test('each command sets its status on one Enter, and posts its note after 3 seconds', run(async () => {
	const {ana, ben} = await pair();
	await type(ben, '/ea');
	await ben.waitForSelector('#chat-commands:not([hidden])');
	assert.equal(await ben.textContent('.chat-command-note'), 'Set your status to Eating');
	await ben.keyboard.press('Enter');
	assert.equal(await box(ben), '/eating ', 'the first Enter of a part writes it');
	await ben.keyboard.press('Enter');
	assert.equal(await box(ben), '');
	const all = [['/eating', 'Eating', 'is eating'], ['/away', 'Away', 'is away'],
		['/bathroom', 'Bathroom', 'is in the bathroom'], ['/busy', 'Busy', 'is busy'],
		['/noisy', 'Noisy room', 'is in a noisy room'], ['/status Back at 3', 'Back at 3',
			'set their status: Back at 3'], ['/here', '', 'is back']];
	let count = 0;
	for (const [typed, label, note] of all) {
		// The first is set already. A command in full runs on one Enter, list open or not.
		if (count) {
			await command(ben, typed);
			assert.equal(await box(ben), '', typed);
		}
		await sees(ana, 'Ben', label && `Ben: ${label}`);
		await noted(ana, ++count);
		await noted(ben, count);
		assert.equal((await notes(ana)).at(-1), note);
		assert.equal((await notes(ben)).at(-1), note);
	}
	assert.deepEqual(await texts(ana), all.map(([, , note]) => note), 'no command was sent');
	assert.equal(await ana.$eval('.chat-note', (node) => getComputedStyle(node).fontStyle), 'italic');
	assert.equal(await ana.locator('.chat-note ~ .chat-speak, .chat-note a').count(), 0);
	assert.equal(await ana.locator('#chat-list .chat-name').first().textContent(), 'Ben');
}));

test('a refused /status stays in the box, and other slashes go as messages', run(async () => {
	const {ana, ben} = await pair();
	const error = () => ben.textContent('#chat-error:not([hidden])');
	for (const [typed, why] of [['/status', 'Type a message after /status.'],
		['/status \u200b\u200b', 'Type a message after /status.'],
		[`/status ${'a'.repeat(33)}`, 'A status holds 32 characters.']]) {
		await ben.$eval('#chat-input', (node, text) => {
			node.value = text;
		}, typed);
		await ben.press('#chat-input', 'Enter');
		assert.equal(await error(), why);
		assert.equal(await box(ben), typed);
	}
	await ben.$eval('#chat-input', (node) => {
		node.value = '';
	});
	await command(ben, '/away for lunch');
	await command(ben, '/tts /away');
	// A line break after /status, which Shift+Enter types.
	await type(ben, '/status Back');
	await ben.keyboard.press('Shift+Enter');
	await ben.keyboard.type('at 3');
	await ben.keyboard.press('Enter');
	await sees(ana, 'Ben', 'Ben: Back at 3');
	await noted(ana, 1);
	assert.deepEqual(await notes(ana), ['set their status: Back at 3']);
	assert.deepEqual((await texts(ana)).filter((text) => text.includes('away')),
		['/away for lunch', '/away']);
}));

test('a pick posts a note unless the setting is off, and a quick run posts only its end', run(async () => {
	const {ana, ben} = await pair();
	const pick = (code) => ben.selectOption('.person-status-pick', code);
	for (const code of ['away', 'bath', 'eat', 'busy', 'noisy']) await pick(code);
	await noted(ana, 1);
	assert.deepEqual(await notes(ana), ['is in a noisy room']);
	await pick('away');
	await pick('noisy');
	await sleep(3600);
	assert.deepEqual(await notes(ana), ['is in a noisy room'], 'back where it began');
	// Off, a pick posts nothing and cancels a note waiting; a typed command still posts.
	await command(ben, '/eating');
	await ben.click('#room-settings');
	const toggle = ben.locator('#settings-status-notes');
	assert.equal(await toggle.getAttribute('aria-checked'), 'true');
	await toggle.click();
	await ben.click('#settings-done');
	await pick('busy');
	await sleep(3600);
	assert.equal((await notes(ana)).length, 1);
	await command(ben, '/away');
	await noted(ana, 2);
	// The setting survives a reload, and a reload posts no note.
	await ben.reload();
	await ben.waitForSelector('#room:not([hidden])');
	await ready(ben);
	await sees(ana, 'Ben', 'Ben: Away');
	await ben.click('#room-settings');
	assert.equal(await ben.locator('#settings-status-notes').getAttribute('aria-checked'), 'false');
	await ben.click('#settings-done');
	await sleep(3600);
	assert.equal((await notes(ana)).length, 2);
}));

test('a hidden page posts its note without a page timer', run(async () => {
	const {ana, ben} = await pair({rough: ['freeze']});
	await ben.evaluate(() => {
		Object.defineProperty(document, 'hidden', {get: () => true});
		Object.defineProperty(document, 'visibilityState', {get: () => 'hidden'});
		window.setTimeout = () => 0;
	});
	await command(ben, '/busy');
	await noted(ana, 1);
}));

test('a note is quiet: no count, toast, or button, and a list scrolled up stays put', run(async () => {
	const {ana, ben} = await pair();
	const many = async (from, count) => {
		for (let i = from; i < from + count; i++) {
			await ben.evaluate((text) => window.__hywtTest.room().chat.send(text), `line ${i}`);
			await sleep(60);
		}
		await ana.waitForFunction((text) => document.querySelector('#chat-list').textContent
			.includes(text), `line ${from + count - 1}`);
	};
	await many(0, 30);
	const scroll = () => ana.$eval('#chat-list', (list) => list.scrollTop);
	await ana.$eval('#chat-list', (list) => {
		list.scrollTop = 100;
	});
	await sleep(100);
	const before = await scroll();
	await command(ben, '/eating');
	await noted(ana, 1);
	await command(ana, '/busy');
	await noted(ana, 2);
	assert.equal(await scroll(), before, 'neither note moved it, its own either');
	assert.equal(await ana.isVisible('#chat-new'), false);
	assert.equal(await ana.locator('.toast', {hasText: 'is eating'}).count(), 0);
	// The panel away: no unread count for a note.
	await ana.click('#room-people-toggle');
	await command(ben, '/away');
	await noted(ana, 3);
	assert.equal(await ana.isVisible('#room-chat-unread'), false);
	await ana.click('#room-people-toggle');
	// At the newest message, the list follows a note.
	await ana.$eval('#chat-list', (list) => {
		list.scrollTop = list.scrollHeight;
	});
	await sleep(100);
	await command(ben, '/here');
	await noted(ana, 4);
	await ana.waitForFunction(() => {
		const list = document.getElementById('chat-list');
		return list.scrollHeight - list.scrollTop - list.clientHeight <= 16;
	});
	// Still a note after a reload.
	await ana.reload();
	await ana.waitForSelector('#room:not([hidden])');
	await ana.waitForSelector('#chat-list .chat-note');
	assert.equal((await notes(ana)).length, 4);
}));

test('a note moves nothing in a full list, and shows a status as it was typed', run(async () => {
	const {ana, ben} = await pair();
	// The list holds 200, so each note now takes the oldest message out from above.
	for (let i = 0; i < 200; i++) {
		await ben.evaluate((text) => window.__hywtTest.room().chat.send(text), `line ${i}`);
		await sleep(30);
	}
	await ana.waitForFunction(() => document.querySelector('#chat-list').textContent
		.includes('line 199'));
	await ana.$eval('#chat-list', (list) => {
		list.scrollTop = list.scrollHeight / 2;
	});
	await sleep(100);
	// Where a message in view stands in the list, which a status of one's own, on a line of its
	// own under People, moves down as a whole.
	const place = () => ana.$eval('#chat-list', (list) => {
		const node = [...list.querySelectorAll('.chat-text')]
			.find((each) => each.textContent === 'line 110');
		return Math.round(node.getBoundingClientRect().top - list.getBoundingClientRect().top);
	});
	const before = await place();
	await command(ben, '/status **bold** https://example.com');
	await noted(ana, 1);
	assert.ok(Math.abs(await place() - before) <= 2, `moved from ${before} to ${await place()}`);
	assert.equal(await ana.isVisible('#chat-new'), false);
	assert.deepEqual(await notes(ana), ['set their status: **bold** https://example.com']);
	assert.equal(await ana.locator('.chat-note a, .chat-note strong').count(), 0);
}));

test('a refused note does not come back to the box', run(async () => {
	const {ben} = await pair();
	await ben.evaluate(() => {
		const room = window.__hywtTest.room();
		room.chat.send('is away', {note: true});
		room.chat.refused('chat_too_fast');
	});
	await sleep(300);
	assert.equal(await box(ben), '');
	assert.equal(await ben.isVisible('#chat-error'), false);
}));
