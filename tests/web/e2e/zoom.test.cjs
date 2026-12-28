// Zooming into a shared screen, driven as people do it: the wheel, a drag, the keys, and Reset
// zoom, on the stage and in full screen. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeTabWithSound, join, launch, person, sleep, startServer, watches, watching,
} = require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, options.hash ? `${server.url}#${options.hash}`
		: server.url, options);
	open.push(visitor);
	return visitor;
};
const scene = (name, run) => test(name, async () => {
	try {
		await run();
		assert.deepEqual(open.flatMap((visitor) => visitor.errors), [], 'no page threw');
	} finally {
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	}
});

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(() => closeAll(browser, server));

// Ana shares and Ben watches; returns both pages.
const pair = async (options = {}) => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, ...options});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await ben.page.waitForSelector('.tile:not(.mine) canvas:not([hidden])');
	return {ana: ana.page, ben: ben.page};
};
const VIEW = '.tile:not(.mine) .tile-view';
const box = (page, selector) => page.locator(selector).boundingBox();
// The picture's box as drawn, the frame's, and the zoom as a number.
const shown = (page) => page.evaluate(() => {
	const tile = document.querySelector('.tile:not(.mine)');
	const of = (node) => {
		const rect = node.getBoundingClientRect();
		return {x: rect.left, y: rect.top, width: rect.width, height: rect.height};
	};
	const picture = of(tile.querySelector('canvas')), frame = of(tile.querySelector('.tile-view'));
	return {picture, frame, level: picture.width / frame.width};
});
const near = (a, b, by, words) => assert.ok(Math.abs(a - b) <= by, `${words}: ${a} and ${b}`);
const levelText = (page) => page.evaluate(() => {
	const level = document.querySelector('.tile:not(.mine) .tile-zoom');
	return level.hidden ? '' : level.textContent;
});
const wheel = async (page, x, y, delta) => {
	await page.mouse.move(x, y);
	await page.mouse.wheel(0, delta);
};

scene('the wheel zooms toward the pointer, and a drag keeps the picture in the frame', async () => {
	const {ben} = await pair();
	const {frame} = await shown(ben);
	assert.equal(await levelText(ben), '');
	assert.ok(!(await ben.isVisible('.tile-reset')));
	const at = {x: frame.x + frame.width * .7, y: frame.y + frame.height * .3};
	for (let notch = 0; notch < 4; notch++) await wheel(ben, at.x, at.y, -100);
	const zoomed = await shown(ben);
	near(zoomed.level, 1.2 ** 4, .02, 'level');
	near(zoomed.picture.x + zoomed.picture.width * .7, at.x, 2, 'across');
	near(zoomed.picture.y + zoomed.picture.height * .3, at.y, 2, 'down');
	assert.equal(await levelText(ben), '207%');
	assert.ok(await ben.isVisible('.tile-reset'));
	await ben.waitForFunction(() => document.querySelector('.tile [aria-live]').textContent === '207%');
	// Far past every edge, the picture still covers its frame.
	for (const [dx, dy] of [[2000, 2000], [-2000, -2000]]) {
		await ben.mouse.move(at.x, at.y);
		await ben.mouse.down();
		await ben.mouse.move(at.x + dx, at.y + dy, {steps: 4});
		await ben.mouse.up();
		const {picture} = await shown(ben);
		assert.ok(picture.x <= frame.x + .5 && picture.y <= frame.y + .5);
		assert.ok(picture.x + picture.width >= frame.x + frame.width - .5);
		assert.ok(picture.y + picture.height >= frame.y + frame.height - .5);
	}
	assert.equal(await ben.evaluate(() => !!document.fullscreenElement), false);
	// Reset zoom goes back, and what had the focus on it passes to the picture.
	await ben.focus('.tile-reset');
	await ben.keyboard.press('Enter');
	assert.equal((await shown(ben)).level, 1);
	assert.equal(await ben.evaluate(() => document.activeElement.className), 'tile-view');
	assert.equal(await ben.evaluate(() => document.querySelector('.tile canvas').style.transform), '');
});

scene('the keys work only on a focused picture, and Ctrl+scroll is the page\'s to use', async () => {
	const {ben} = await pair();
	await ben.click('#chat-input');
	await ben.keyboard.type('+-0');
	assert.equal(await levelText(ben), '');
	await ben.focus(VIEW);
	assert.equal(await ben.getAttribute(VIEW, 'role'), 'application');
	// "D to draw" comes once the sharer's page has said it takes marks.
	await ben.waitForSelector(`${VIEW}[aria-label$="D to draw"]`);
	assert.equal(await ben.getAttribute(VIEW, 'aria-label'),
		'Ana\'s screen, zoom with plus and minus, D to draw');
	await ben.keyboard.press('Control+Equal');
	assert.equal(await levelText(ben), '');
	await ben.keyboard.press('Equal');
	assert.equal(await levelText(ben), '125%');
	await ben.keyboard.press('Shift+Equal');
	assert.equal(await levelText(ben), '156%');
	const before = (await shown(ben)).picture;
	await ben.keyboard.press('ArrowRight');
	const after = await shown(ben);
	near(before.x - after.picture.x, after.frame.width * .1, 1, 'a tenth of what is in view');
	await ben.keyboard.press('Minus');
	assert.equal(await levelText(ben), '125%');
	await ben.keyboard.press('Digit0');
	assert.equal(await levelText(ben), '');
	await ben.evaluate(() => window.addEventListener('wheel', (event) => {
		window.__wheeled = event.defaultPrevented;
	}));
	const {frame} = after;
	await ben.mouse.move(frame.x + 50, frame.y + 50);
	await ben.keyboard.down('Control');
	await ben.mouse.wheel(0, -10);
	await ben.keyboard.up('Control');
	await ben.waitForFunction(() => window.__wheeled === true);
	assert.equal(await levelText(ben), '111%');
});

scene('a small tile asks for the full picture once zoomed past it', async () => {
	const {ben} = await pair({viewport: {width: 1000, height: 600}});
	await ben.waitForFunction(() => window.__hywtTest.room().streams.watchers.size > 0);
	assert.equal((await watching(ben, 'Ana')).full, false);
	await ben.focus(VIEW);
	for (let press = 0; press < 6; press++) await ben.keyboard.press('Equal');
	await ben.waitForFunction(() =>
		[...window.__hywtTest.room().streams.watchers.values()][0].full);
	await ben.keyboard.press('Digit0');
	await ben.waitForFunction(() =>
		![...window.__hywtTest.room().streams.watchers.values()][0].full);
});

scene('a drag is no click in full screen, and a double click still fills one tile', async () => {
	const {ana, ben} = await pair();
	assert.equal(await ana.locator('.tile.mine .tile-view[tabindex]').count(), 0,
		'no focus stop on your own preview while Draw is off');
	await ben.click('#tool-full');
	await ben.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await ben.mouse.move(640, 300);
	await wheel(ben, 640, 300, -300);
	await ben.mouse.down();
	await ben.mouse.move(700, 340, {steps: 4});
	await ben.mouse.up();
	await sleep(500);
	const classes = () => ben.evaluate(() => [...document.getElementById('room').classList]
		.filter((name) => name !== 'idle'));
	assert.deepEqual(await classes(), ['room', 'immersive'], 'no panel came');
	assert.equal(await ben.evaluate(() => !!document.fullscreenElement), true);
	// Reset zoom shows alone, above where the toolbar comes.
	const reset = await box(ben, '.tile-corner-reset');
	assert.ok(reset.y + reset.height <= 800 - 96, `${reset.y + reset.height}`);
	await ben.mouse.move(640, 790);
	await ben.waitForSelector('#room.show-tools');
	assert.deepEqual(await box(ben, '.tile-corner-reset'), reset, 'it does not move with the toolbar');
	await ben.click('.tile-corner-reset');
	assert.equal((await shown(ben)).level, 1);
	await ben.click('#tool-full');
	await ben.waitForFunction(() => !document.fullscreenElement);
	const {frame} = await shown(ben);
	await ben.mouse.dblclick(frame.x + 100, frame.y + 100);
	await ben.waitForFunction(() => document.fullscreenElement
		&& document.fullscreenElement.classList.contains('tile'));
	await wheel(ben, 640, 300, -200);
	assert.equal(await levelText(ben), '144%');
	assert.equal(await ben.evaluate(() => !!document.fullscreenElement), true);
});

scene('zoom is forgotten when the screen is hidden', async () => {
	const {ben} = await pair();
	await ben.focus(VIEW);
	await ben.keyboard.press('Equal');
	await ben.click('.tile:not(.mine) .tile-bar [aria-label="Hide Ana\'s screen"]', {force: true});
	await ben.waitForSelector('.tile', {state: 'detached'});
	await ben.click('#stage-hidden');
	await ben.waitForSelector(VIEW);
	assert.equal(await levelText(ben), '');
});

scene('a press that leaves the picture before it is a drag pans nothing afterwards', async () => {
	const {ben} = await pair();
	await ben.focus(VIEW);
	await ben.keyboard.press('Equal');
	await ben.keyboard.press('Equal');
	const {frame} = await shown(ben);
	const y = frame.y + frame.height / 2;
	// Down just inside the edge, out in one move of less than a drag, and let go outside.
	await ben.mouse.move(frame.x + 1, y);
	await ben.mouse.down();
	await ben.mouse.move(frame.x - 2, y);
	await ben.mouse.up();
	const was = (await shown(ben)).picture;
	await ben.mouse.move(frame.x + 200, y + 80, {steps: 5});
	assert.deepEqual((await shown(ben)).picture, was);
	assert.equal(await ben.evaluate(() => !!document.querySelector('.tile.dragging')), false);
});

scene('two fingers pinching are a drag, which keeps the overlays', async () => {
	const {ben} = await pair({touch: true});
	const {frame} = await shown(ben);
	const x = frame.x + frame.width / 2, y = frame.y + frame.height / 2;
	const finger = await ben.context().newCDPSession(ben);
	const touch = (type, apart) => finger.send('Input.dispatchTouchEvent', {type,
		touchPoints: type === 'touchEnd' ? [] : [{x: x - apart, y, id: 1}, {x: x + apart, y, id: 2}]});
	const dragging = () => ben.evaluate(() => !!document.querySelector('.tile.dragging'));
	await touch('touchStart', 30);
	await touch('touchMove', 80);
	await ben.waitForFunction(() => !document.querySelector('.tile .tile-zoom').hidden);
	assert.equal(await dragging(), true);
	await touch('touchEnd');
	await ben.waitForFunction(() => !document.querySelector('.tile.dragging'));
});
