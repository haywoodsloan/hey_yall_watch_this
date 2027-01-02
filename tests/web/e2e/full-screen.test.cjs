// Full screen, driven the way people use it: only the screens, the edges bringing the controls
// and the people panel, the same view where the browser gives no full screen, and a browser that
// cannot share a screen still watching and talking. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	asFirefox, create, join, launch, loudness, person, pictured, room, sleep, startServer, watches,
} = require('./helpers.cjs');

let server, browser;
const open = [];
// Opens a page for one more person; every page is closed when its test ends.
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};
const done = async () => {
	const errors = open.flatMap((visitor) => visitor.errors);
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	assert.deepEqual(errors, [], 'no page threw');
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

// The note a badge opens, once it shows; '' when none is open.
const tipText = (page) => page.evaluate(() => {
	const tip = document.getElementById('tip');
	return tip && !tip.hidden ? tip.textContent : '';
});
// How see-through an element is drawn, 0 to 1, once its fade has settled on `value`.
const fades = (page, selector, value) => page.waitForFunction(([which, wanted]) =>
	Number(getComputedStyle(document.querySelector(which)).opacity) === wanted, [selector, value]);
const classes = (page) => page.evaluate(() => [...document.getElementById('room').classList]);

scene('full screen shows only the screens, and the edges bring the controls and people', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	const page = ben.page;
	assert.equal((await page.textContent('#tool-full-text')).trim(), 'Full screen');
	await page.click('#tool-full');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await page.mouse.move(640, 300);
	assert.deepEqual(await classes(page), ['room', 'immersive']);
	// Only the picture: no top bar, no bar on the tile, and the one screen from edge to edge.
	assert.ok(!(await page.isVisible('.topbar')));
	assert.ok(!(await page.isVisible('.tile-bar')));
	const drawn = await page.evaluate(() => {
		const frame = document.querySelector('.tile-frame').getBoundingClientRect();
		return {left: frame.left, width: frame.width, height: frame.height, wide: window.innerWidth,
			tall: window.innerHeight};
	});
	assert.equal(drawn.left, 0);
	assert.ok(drawn.width === drawn.wide || drawn.height === drawn.tall, 'the picture fills');
	await fades(page, '#toolbar', 0);
	await fades(page, '#people', 0);
	// The bottom edge brings the controls, and they stay while the pointer is on them.
	await page.mouse.move(640, 790);
	await fades(page, '#toolbar', 1);
	assert.deepEqual(await classes(page), ['room', 'immersive', 'show-tools']);
	assert.equal((await page.textContent('#tool-full-text')).trim(), 'Exit full screen');
	const bar = await page.locator('#toolbar').boundingBox();
	assert.ok(bar.x > 8 && bar.x + bar.width < drawn.wide - 8, 'the controls float');
	await page.mouse.move(640, bar.y + 4);
	await sleep(600);
	assert.ok((await classes(page)).includes('show-tools'));
	await page.mouse.move(640, 300);
	await fades(page, '#toolbar', 0);
	// The people come once the pointer is three quarters of the way across their panel's box
	// from its right side, at any height, and not before: the panel is 320 wide, 16 from the
	// edge.
	const reach = drawn.wide - 16 - 320 * 0.75;
	// Below the panel, which is 640 tall (for the chat in it), and above where the controls
	// answer.
	await page.mouse.move(reach - 12, 690);
	await sleep(500);
	assert.deepEqual(await classes(page), ['room', 'immersive']);
	await page.mouse.move(reach + 4, 690);
	await fades(page, '#people', 1);
	const panel = await page.locator('#people').boundingBox();
	assert.ok(panel.y > 8 && panel.x + panel.width < drawn.wide - 8, 'the people float');
	assert.ok(Math.abs(panel.x + panel.width * 0.25 - reach) < 1, 'measured by the panel itself');
	assert.ok(panel.y + panel.height + 24 < 690, 'the pointer is beside the panel, not on it');
	// A pointer left lying there does not keep them over the picture: once it rests they go,
	// and the names with them, until it moves again.
	await page.waitForFunction(() => document.getElementById('room').classList.contains('idle'));
	assert.deepEqual(await classes(page), ['room', 'immersive', 'idle']);
	await fades(page, '#people', 0);
	await page.mouse.move(reach + 6, 692);
	await fades(page, '#people', 1);
	// Resting on them keeps them, and so does the gap between them and the screen's edge.
	await page.mouse.move(drawn.wide - 2, panel.y + 30);
	await sleep(3200);
	assert.deepEqual(await classes(page), ['room', 'immersive', 'show-people']);
	// Their controls work from there.
	await page.locator('.person', {hasText: 'Ana'}).locator('input[type=range]').fill('150');
	assert.equal(await room(page, () =>
		[...window.__hywtTest.room().streams.watchers.values()][0].level), 1.5);
	// Reaching for something on the stage near an edge does not bring that edge's panel
	// over it: the chip for hidden screens sits in the corner the people panel floats into.
	await page.locator('.person', {hasText: 'Ana'}).locator('.person-row .icon-button')
		.first().click();
	await page.waitForSelector('#stage-hidden:not([hidden])');
	await page.mouse.move(640, 300);
	await fades(page, '#people', 0);
	const chip = await page.locator('#stage-hidden').boundingBox();
	assert.ok(chip.x + chip.width > drawn.wide - 64, 'the chip is where the edge would answer');
	await page.mouse.move(chip.x + chip.width - 6, chip.y + chip.height / 2);
	await sleep(500);
	assert.deepEqual(await classes(page), ['room', 'immersive']);
	await page.click('#stage-hidden');
	await page.waitForSelector('.tile');
	await page.mouse.move(640, 300);
	// A pointer at rest takes the name off the picture too.
	await fades(page, '.tile-name', 1);
	await page.waitForFunction(() => document.getElementById('room').classList.contains('idle'));
	await fades(page, '.tile-name', 0);
	await page.mouse.move(650, 310);
	await fades(page, '.tile-name', 1);
	// The keyboard reaches the controls as well: focus inside a panel shows it, and leaving
	// full screen from the keyboard keeps the focus where it was.
	// The tile's own Draw button, in its corner, is a stop on the way.
	await page.keyboard.press('Tab');
	assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
		'Draw on Ana\'s screen');
	await page.keyboard.press('Tab');
	await page.waitForFunction(() => /show-(tools|people)/.test(
		document.getElementById('room').className));
	await page.focus('#tool-full');
	await fades(page, '#toolbar', 1);
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => !document.fullscreenElement);
	assert.equal(await page.evaluate(() => document.activeElement.id), 'tool-full');
	// Coming in by the keyboard, the controls stay out while the focus is on them; coming in
	// by a click, they go, and the click's focus with them.
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await fades(page, '#toolbar', 1);
	assert.equal(await page.evaluate(() => document.activeElement.id), 'tool-full');
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => !document.fullscreenElement);
	await page.click('#tool-full');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await page.mouse.move(640, 300);
	await fades(page, '#toolbar', 0);
	assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BODY');
	// A second screen shares the space, and the button in the controls leaves full screen.
	await page.mouse.move(640, 790);
	await fades(page, '#toolbar', 1);
	await page.click('#tool-screen');
	await page.waitForFunction(() => document.querySelectorAll('.tile').length === 2);
	const tiles = await page.evaluate(() => [...document.querySelectorAll('.tile')].map(
		(tile) => [tile.clientWidth, tile.clientHeight]));
	assert.deepEqual(tiles[0], tiles[1], 'tiles share one size');
	await page.click('#tool-full');
	await page.waitForFunction(() => !document.fullscreenElement);
	assert.deepEqual(await classes(page), ['room']);
	assert.ok(await page.isVisible('.topbar'));
	await fades(page, '#toolbar', 1);
	// The browser's own way out (Esc) ends the mode too, as do two clicks on a picture.
	await page.click('#tool-full');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await page.evaluate(() => document.exitFullscreen());
	await page.waitForFunction(() => !document.getElementById('room').classList.contains('immersive'));
	await page.click('#tool-full');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await page.dblclick('.tile');
	await page.waitForFunction(() => !document.fullscreenElement
		&& !document.getElementById('room').classList.contains('immersive'));
});

scene('with no full screen to give, the same view fills the window and a tap brings the panels', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	// A phone: a touch screen, and a browser without full screen for a page.
	const ben = await visit({hash: code, touch: true,
		init: () => { Object.getPrototypeOf(HTMLElement.prototype).requestFullscreen = undefined; }});
	const page = ben.page;
	await join(page, 'Ben');
	await watches(page, 'Ana');
	await page.tap('#tool-full');
	await page.waitForSelector('.room.immersive');
	assert.equal(await page.evaluate(() => document.fullscreenElement), null);
	assert.ok(!(await page.isVisible('.topbar')));
	const wide = await page.evaluate(() => [document.querySelector('.tile-frame').clientWidth,
		window.innerWidth]);
	assert.equal(wide[0], wide[1], 'the picture fills the window');
	await fades(page, '#toolbar', 0);
	// A tap on the picture brings both panels; the next sends them away.
	await page.tap('.tile-frame');
	await fades(page, '#toolbar', 1);
	await fades(page, '#people', 1);
	await page.tap('.tile-frame');
	await fades(page, '#toolbar', 0);
	await fades(page, '#people', 0);
	// Esc leaves, as it does where the browser's own full screen is behind the view.
	await page.keyboard.press('Escape');
	await page.waitForFunction(() => !document.getElementById('room').classList.contains('immersive'));
	assert.ok(await page.isVisible('.topbar'));
});

scene('the owner is asked about a new owner in full screen too, and stays in it', async () => {
	// No full screen of the browser's own, so Escape reaches the page.
	const ana = await visit({
		init: () => { Object.getPrototypeOf(HTMLElement.prototype).requestFullscreen = undefined; }});
	const page = ana.page, code = await create(page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await page.click('#tool-full');
	await page.waitForSelector('.room.immersive');
	const star = '[aria-label="Make Ben the room owner"]';
	const ask = async () => {
		await page.mouse.move(400, 300);
		await page.mouse.move(1200, 300);
		await fades(page, '#people', 1);
		await page.click(star);
		await page.waitForSelector('#owner-dialog');
	};
	await ask();
	// Escape is the question's, not full screen's.
	await page.keyboard.press('Escape');
	await page.waitForSelector('#owner-dialog', {state: 'hidden'});
	assert.ok(await page.isVisible('.room.immersive'));
	// By the keyboard, whose focus is back on the star, which holds the panel out.
	await page.keyboard.press('Enter');
	await page.waitForSelector('#owner-dialog');
	await page.keyboard.press('Tab');
	await page.keyboard.press('Enter');
	await page.locator('.toast', {hasText: 'Ben is the room owner now.'}).waitFor();
	assert.ok(await page.isVisible('.room.immersive'));
	// The star is gone, and the panel goes with the pointer.
	await page.mouse.move(400, 300);
	await fades(page, '#people', 0);
});

scene('the owner kicks someone in full screen too, and stays in it', async () => {
	const ana = await visit();
	const page = ana.page, code = await create(page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await page.click('#tool-full');
	await page.waitForSelector('.room.immersive');
	await page.mouse.move(400, 300);
	await page.mouse.move(1200, 300);
	await fades(page, '#people', 1);
	await page.focus('[aria-label="Kick Ben from the room"]');
	await page.keyboard.press('Enter');
	await page.waitForSelector('#kick-dialog');
	await page.keyboard.press('Tab');
	await page.keyboard.press('Enter');
	await page.locator('.toast', {hasText: 'You kicked Ben from the room.'}).waitFor();
	assert.ok(await page.isVisible('.room.immersive'));
	// The row that had the focus is gone, and the panel goes with the pointer.
	await page.mouse.move(400, 300);
	await fades(page, '#people', 0);
});

scene('a browser that is not Chromium cannot share a screen, and still watches and talks', async () => {
	const tools = ['#tool-screen', '#tool-quality', '#tool-audio', '#tool-self'];
	const reason = 'Screen sharing is only available on Chrome, Edge, or other Chromium based '
		+ 'browsers.';
	const ana = await visit();
	// Chromium is told nothing, and its controls are its own.
	assert.ok(!(await ana.page.isVisible('#lobby-no-screen')));
	const code = await create(ana.page, 'Ana');
	for (const tool of tools) assert.equal(await ana.page.getAttribute(tool, 'aria-disabled'), null);
	await ana.page.hover('#tool-screen');
	assert.equal(await tipText(ana.page), '');
	await ana.page.click('#tool-screen');
	const fox = await visit({hash: code, init: asFirefox});
	const page = fox.page;
	// The front page says so before joining, and joining still works.
	assert.ok(await page.isVisible('#lobby-no-screen'));
	assert.equal((await page.textContent('#lobby-no-screen')).trim(),
		`${reason} You can still join a room here to watch, listen, and talk.`);
	assert.ok(!(await page.isVisible('#lobby-unsupported')));
	assert.equal(await join(page, 'Fox'), '');
	await watches(page, 'Ana');
	assert.ok(await pictured(page, 'Ana'));
	// Every control for sharing a screen looks switched off, and says why when pointed at.
	for (const tool of tools) {
		assert.equal(await page.getAttribute(tool, 'aria-disabled'), 'true');
		assert.ok(Number(await page.$eval(tool, (node) => getComputedStyle(node).opacity)) < 0.6);
	}
	assert.equal(await tipText(page), '');
	for (const tool of tools) {
		await page.hover(tool, {force: true});
		assert.equal(await tipText(page), reason);
		// The note stands clear of the control it explains, and on the page.
		const [note, box] = [await page.locator('#tip').boundingBox(),
			await page.locator(tool).boundingBox()];
		assert.ok(note.y + note.height <= box.y, `above ${tool}`);
		assert.ok(note.x >= 0 && note.x + note.width <= 1280, `on the page for ${tool}`);
		await page.mouse.move(640, 300);
		assert.equal(await tipText(page), '');
	}
	// The keyboard gets the same note.
	await page.focus('#tool-screen');
	assert.equal(await tipText(page), reason);
	// Clicking one shares nothing; the note stays to say why, as it does after a tap.
	await page.click('#tool-screen', {force: true});
	await page.click('#tool-audio', {force: true});
	await page.click('#tool-self', {force: true});
	await page.click('#tool-quality', {force: true});
	assert.equal(await tipText(page), reason);
	await sleep(300);
	assert.ok(await page.isHidden('#quality-menu'), 'no quality to pick');
	assert.equal(await room(page, () => window.__hywtTest.room().captures.size), 0);
	assert.equal((await page.textContent('#tool-screen-text')).trim(), 'Share screen');
	assert.equal(await page.getAttribute('#tool-self', 'aria-pressed'), 'true');
	// The microphone is theirs like anyone's: no note, and the room hears them.
	assert.equal(await page.getAttribute('#tool-mic', 'aria-disabled'), null);
	assert.ok(await page.isEnabled('#tool-mic'));
	assert.equal(await page.getAttribute('#tool-mic', 'title'), 'Talk to the room');
	await page.mouse.click(640, 300);
	await page.hover('#tool-mic');
	assert.equal(await tipText(page), '');
	await page.click('#tool-mic');
	await page.waitForSelector('#tool-mic[aria-pressed="true"]');
	await watches(ana.page, 'Fox', 'mic');
	assert.ok(await loudness(ana.page) > 0.01, 'the voice is heard');
	await page.click('#tool-mic');
	await page.waitForSelector('#tool-mic[aria-pressed="false"]');
	await ana.page.waitForFunction(() => !document.querySelector('.person-row'));
	// Off, it stays open (mic.test.cjs): closed for good here, the next click opens it again.
	await room(page, () => window.__hywtTest.room().stopCapture('mic'));
	// A browser that opens the microphone and cannot take its sound (Firefox before 148, on a
	// computer whose sound runs at another rate) says so, and shares nothing.
	await page.evaluate(() => {
		AudioContext.prototype.createMediaStreamSource = () => {
			throw new Error('different sample-rate');
		};
	});
	await page.click('#tool-mic');
	await page.waitForSelector('.toast.bad');
	assert.equal((await page.textContent('.toast.bad')).trim(),
		'This browser could not use the microphone. Updating the browser may fix it.');
	assert.equal(await page.getAttribute('#tool-mic', 'aria-pressed'), 'false');
	assert.equal(await room(page, () => window.__hywtTest.room().captures.size), 0);
	// Watching in full screen is not sharing, so that control is theirs to use too.
	assert.equal(await page.getAttribute('#tool-full', 'aria-disabled'), null);
	await page.click('#tool-full');
	await page.waitForSelector('.room.immersive');
});
