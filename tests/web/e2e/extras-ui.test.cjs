// How polls and pictures look and read everywhere: by keyboard with their names, at small, full,
// and wide sizes, with forced colors, more contrast, and less motion, and what the live regions
// say, with a dialog open too.

const assert = require('node:assert/strict');
// Named for the functions that run in the page.
/* global ClipboardEvent, DataTransfer, File, MutationObserver */
const {after, before, test} = require('node:test');
const {create, join, launch, person, sleep, startServer} = require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	visitor.csp = [];
	visitor.page.on('console', (message) => {
		if (message.text().includes('Content Security Policy')) visitor.csp.push(message.text());
	});
	open.push(visitor);
	return visitor;
};
const done = async () => {
	const errors = open.flatMap((visitor) => visitor.errors);
	const csp = open.flatMap((visitor) => visitor.csp);
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	assert.deepEqual(errors, [], 'no page threw');
	assert.deepEqual(csp, [], 'no Content-Security-Policy error');
};
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		await done();
	}
});

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

const ready = (page) => page.waitForSelector('#chat-input:not([aria-disabled])');
const pair = async (options = {}) => {
	const ana = await visit(options);
	const code = await create(ana.page, 'Ana');
	await ready(ana.page);
	const ben = await visit({hash: code, ...options});
	assert.equal(await join(ben.page, 'Ben'), '');
	await ready(ben.page);
	return {ana, ben};
};
const paste = (page) => page.evaluate(async () => {
	const canvas = document.createElement('canvas');
	canvas.width = 900;
	canvas.height = 500;
	canvas.getContext('2d').fillRect(0, 0, 450, 500);
	const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
	const data = new DataTransfer();
	data.items.add(new File([blob], 'shot', {type: 'image/png'}));
	const input = document.getElementById('chat-input');
	input.focus();
	input.dispatchEvent(new ClipboardEvent('paste',
		{clipboardData: data, bubbles: true, cancelable: true}));
});
const inTray = (page) => page.waitForSelector('#chat-tray-canvas:not([hidden])');
// The longest question and choices, some of one word.
const LONG = {question: 'Q'.repeat(200),
	choices: ['W'.repeat(60), ...Array.from({length: 9}, (_, i) => `${i} ${'word '.repeat(11)}`)],
	others: true};
const post = (page, spec = {}) => page.evaluate((each) => window.__hywtTest.room().chat
	.postPoll({question: 'What next?', choices: ['Loops', 'Functions'], others: false, ...each}),
spec);
const said = (page) => page.$$eval('#chat-said p', (nodes) => nodes.map((node) =>
	node.textContent));
const focused = (page) => page.evaluate(() => {
	const node = document.activeElement;
	return node === document.body ? 'body'
		: node.getAttribute('aria-label') || node.id || node.textContent;
});
// Every node under `selector` that draws past its own width or out of the window.
const clipped = (page, selector) => page.$$eval(`${selector}, ${selector} *`, (nodes) => nodes
	.filter((node) => node.offsetParent && !node.closest('.visually-hidden')
		&& !node.matches('input'))
	.filter((node) => {
		const box = node.getBoundingClientRect();
		return (node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 0)
			|| box.right > window.innerWidth + 1 || box.left < -1;
	}).map((node) => `${node.tagName}.${node.className}`));

scene('the form, a poll, the tray, and a picture work by keyboard, with their names', async () => {
	const {ana} = await pair();
	const page = ana.page;
	await page.fill('#chat-input', '/poll');
	await page.press('#chat-input', 'Enter');
	await page.waitForSelector('#poll-dialog[open]');
	assert.equal(await page.getByRole('dialog', {name: 'New poll'}).count(), 1);
	assert.equal(await page.getByRole('textbox', {name: 'Question'}).count(), 1);
	assert.equal(await page.getByRole('textbox', {name: 'Choice 1'}).count(), 1);
	assert.equal(await page.getByRole('switch', {name: 'Let others add choices'}).count(), 1);
	assert.equal(await page.getByRole('radiogroup', {name: 'Timer'}).count(), 1);
	for (const name of ['Off', '1 min', '5 min', 'Custom']) {
		assert.equal(await page.getByRole('radio', {name}).count(), 1, name);
	}
	await page.keyboard.type('What next?');
	await page.keyboard.press('Tab');
	await page.keyboard.type('Loops');
	await page.keyboard.press('Tab');
	await page.keyboard.type('Functions');
	// Past the third box, the switch, and the timer, whose arrows pick.
	await page.keyboard.press('Tab');
	await page.keyboard.press('Tab');
	assert.equal(await focused(page), 'poll-others');
	await page.keyboard.press('Space');
	await page.keyboard.press('Tab');
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	assert.equal(await page.getByRole('spinbutton').count()
		+ await page.getByRole('textbox', {name: 'Minutes'}).count(), 1);
	await page.keyboard.press('Tab');
	await page.keyboard.type('3');
	await page.keyboard.press('Tab');
	await page.keyboard.press('Tab');
	assert.equal(await focused(page), 'poll-post');
	await page.keyboard.press('Enter');
	await page.waitForSelector('.chat-poll');
	await page.waitForSelector('#poll-dialog:not([open])', {state: 'attached'});
	assert.equal(await focused(page), 'Message the room');
	assert.equal(await page.getByRole('button', {name: 'Close poll: What next?'}).count(), 1);
	await page.getByRole('button', {name: 'Loops, 0 votes'}).focus();
	await page.keyboard.press('Space');
	await page.getByRole('button', {name: 'Loops, 1 vote'}).waitFor();
	assert.equal(await focused(page), 'Loops, 1 vote');
	await page.focus('#chat-input');
	await paste(page);
	await inTray(page);
	assert.equal(await page.getByRole('img', {name: 'The picture to send'}).count(), 1);
	await page.getByRole('button', {name: 'Remove the picture'}).focus();
	await page.keyboard.press('Enter');
	assert.equal(await focused(page), 'Message the room');
	await paste(page);
	await inTray(page);
	await page.keyboard.press('Enter');
	await page.getByRole('button', {name: 'Picture · click to show, from Ana'}).focus();
	await page.keyboard.press('Enter');
	assert.equal(await focused(page), 'Hide Ana\'s picture');
	await page.getByRole('img', {name: 'Picture from Ana'}).waitFor();
	await page.keyboard.press('Space');
	assert.equal(await focused(page), 'Picture · click to show, from Ana');
});

scene('a focused choice keeps the focus and is aria-disabled while chat cannot send', async () => {
	const {ana} = await pair();
	const page = ana.page;
	await post(page);
	await page.waitForSelector('.chat-choice');
	await page.focus('.chat-choice >> nth=0');
	await page.evaluate(() => {
		const room = window.__hywtTest.room();
		Object.defineProperty(room.chat, 'ready', {get: () => false});
		room.chat.changed();
	});
	await page.waitForFunction(() => document.querySelector('.chat-choice')
		.getAttribute('aria-disabled') === 'true');
	assert.equal(await focused(page), 'Loops, 0 votes');
	assert.equal(await page.$eval('.chat-choice', (node) => node.disabled), false);
});

scene('nothing is clipped or scrolls sideways at 360 pixels, wide, or in full screen', async () => {
	const {ana} = await pair();
	const page = ana.page;
	await post(page, LONG);
	await paste(page);
	await inTray(page);
	await page.keyboard.press('Enter');
	await page.waitForSelector('.chat-cover');
	await page.click('.chat-cover');
	await page.waitForFunction(() => document.querySelector('.chat-canvas')?.width > 0);
	await paste(page);
	await inTray(page);
	const check = async (label) => {
		await sleep(200);
		assert.deepEqual(await clipped(page, '#chat-list'), [], `${label}: list`);
		assert.deepEqual(await clipped(page, '#chat-tray'), [], `${label}: tray`);
	};
	await page.setViewportSize({width: 1440, height: 900});
	await check('wide');
	await page.setViewportSize({width: 360, height: 700});
	await sleep(300);
	if (await page.isHidden('#chat-list')) await page.click('#room-people-toggle');
	assert.ok(await page.isVisible('.chat-poll'));
	await check('360');
	// The form with the longest question and choices.
	await page.fill('#chat-input', '/poll');
	await page.press('#chat-input', 'Enter');
	await page.waitForSelector('#poll-dialog[open]');
	await page.fill('#poll-question', LONG.question);
	for (const [index, choice] of LONG.choices.entries()) {
		await page.fill(`#poll-choices input >> nth=${index}`, choice);
	}
	await page.click('.poll-time:has-text("Custom")');
	assert.ok(await page.isVisible('#poll-dialog'));
	assert.deepEqual(await clipped(page, '#poll-dialog'), []);
	await page.keyboard.press('Escape');
	await page.setViewportSize({width: 1440, height: 900});
	await page.click('#tool-full');
	await page.waitForSelector('.room.immersive');
	await page.mouse.move(1435, 450);
	await check('full screen');
});

scene('with forced colors and more contrast, one\'s own choice differs and controls have edges',
	async () => {
		const {ana} = await pair();
		const page = ana.page;
		await post(page, {others: true});
		await paste(page);
		await inTray(page);
		await page.keyboard.press('Enter');
		await page.waitForSelector('.chat-cover');
		await page.locator('.chat-choice', {hasText: 'Loops'}).click();
		await page.getByRole('button', {name: 'Loops, 1 vote'}).waitFor();
		await page.focus('#chat-input');
		const edges = () => page.$$eval(
			'.chat-choice, .chat-poll-add, .chat-cover, .chat-poll-close, .chat-picture-hide.on',
			(nodes) => nodes.filter((node) => !node.matches('.link')).map((node) => {
				const look = getComputedStyle(node);
				return [node.className, parseFloat(look.borderTopWidth), look.borderTopStyle,
					look.borderTopColor];
			}));
		await page.emulateMedia({forcedColors: 'active'});
		const forced = await edges();
		assert.ok(forced.every(([, width, style]) => width >= 1 && style !== 'none'),
			JSON.stringify(forced));
		const mine = forced.find(([name]) => name.includes('mine'));
		const other = forced.find(([name]) => name === 'chat-choice');
		assert.ok(mine[1] > other[1] && mine[3] !== other[3], JSON.stringify([mine, other]));
		assert.equal(await page.$eval('.chat-choice .icon.shown', (node) => node.closest(
			'.chat-choice').getAttribute('aria-pressed')), 'true');
		assert.equal(await page.$eval('.chat-choice-bar', (node) =>
			getComputedStyle(node).outlineStyle), 'solid');
		await page.emulateMedia({forcedColors: 'none', contrast: 'more'});
		assert.equal(await page.$eval('.chat-choice-bar', (node) =>
			getComputedStyle(node).outlineStyle), 'solid');
	});

scene('with reduced motion the time left changes every ten seconds, and no bar moves', async () => {
	const {ana} = await pair();
	const page = ana.page;
	await page.emulateMedia({reducedMotion: 'reduce'});
	await post(page, {ms: 60000});
	await page.waitForSelector('.chat-poll');
	const seen = new Set();
	for (let i = 0; i < 25; i++) {
		seen.add(await page.textContent('.chat-poll-count'));
		await sleep(100);
	}
	for (const words of seen) assert.match(words, /closes in (1:00|0:50)$/);
	assert.equal(await page.$eval('.chat-choice-bar', (node) =>
		getComputedStyle(node).transitionDuration), '0s');
});

scene('a poll says no more than once each, with a dialog open too, and not after a reload',
	async () => {
		const {ana, ben} = await pair();
		await post(ana.page);
		await ben.page.waitForSelector('.chat-poll');
		assert.deepEqual(await said(ben.page),
			['Ana\'s poll: What next? 2 choices: Loops, Functions']);
		// With the chat in view and a dialog that has no toasts, the words wait for it to close.
		await ben.page.click('#room-settings');
		await ben.page.waitForSelector('#settings-dialog[open]');
		await ana.page.click('.chat-poll-close');
		await post(ana.page, {question: 'Lunch?'});
		await ben.page.waitForFunction(() => document.querySelectorAll('.chat-poll').length === 2);
		await ben.page.waitForFunction(() => document.querySelector('.chat-poll-count')
			.textContent.startsWith('Closed'));
		await sleep(300);
		assert.equal((await said(ben.page)).length, 1, 'held while the dialog is open');
		await ben.page.click('#settings-done');
		await ben.page.waitForFunction(() => document.querySelectorAll('#chat-said p').length === 3);
		assert.deepEqual((await said(ben.page)).slice(1), ['Poll closed: What next? No votes.',
			'Ana\'s poll: Lunch? 2 choices: Loops, Functions']);
		// Counts changing say nothing.
		await ben.page.locator('.chat-choice', {hasText: 'Functions'}).last().click();
		await sleep(500);
		assert.equal((await said(ben.page)).length, 3);
		await ben.page.reload();
		await ready(ben.page);
		await sleep(1500);
		assert.deepEqual(await said(ben.page), []);
	});

scene('getting a picture ready is said once, to its sender alone', async () => {
	const {ana, ben} = await pair();
	await paste(ana.page);
	await inTray(ana.page);
	assert.deepEqual(await said(ana.page), ['Getting the picture ready…']);
	assert.deepEqual(await said(ben.page), []);
});

scene('after a long dialog every held line is said, a few at a time', async () => {
	const {ana} = await pair();
	const page = ana.page;
	await page.click('#room-settings');
	await page.waitForSelector('#settings-dialog[open]');
	for (let i = 0; i < 8; i++) await post(page, {question: `Number ${i}?`});
	await page.waitForFunction(() => document.querySelectorAll('.chat-poll').length === 8);
	// A line taken out in the same turn as it went in is never read.
	await page.evaluate(() => {
		window.__lines = [];
		new MutationObserver((records) => {
			for (const record of records) {
				for (const node of record.addedNodes) {
					window.__lines.push([node.textContent, node.isConnected]);
				}
			}
		}).observe(document.getElementById('chat-said'), {childList: true});
	});
	await page.click('#settings-done');
	await page.waitForFunction(() => window.__lines.length === 8);
	const lines = await page.evaluate(() => window.__lines);
	assert.ok(lines.every(([, there]) => there), JSON.stringify(lines));
	assert.deepEqual(lines.map(([words]) => words.match(/Number \d/)[0]),
		Array.from({length: 8}, (_, i) => `Number ${i}`));
});
