// Overlays at rest: a still pointer leaves only the pictures, in the room and in full screen,
// with a mouse, a keyboard, and a finger. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeTabWithSound, join, launch, person, sleep, startServer, watches,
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

// Ana shares and Ben watches; `own` has Ben share too and see his own screen.
const pair = async (options = {}) => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeTabWithSound, ...options});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await ben.page.waitForSelector('.tile:not(.mine) canvas:not([hidden])');
	return {ana: ana.page, ben: ben.page};
};
const TILE = '.tile:not(.mine)';
// Without WebRTC a watch goes through the relay, which puts its badge on the tile.
const noRtc = () => { delete window.RTCPeerConnection; };
// How see-through each of `selectors` is, settled on `value`.
const fades = (page, selectors, value) => page.waitForFunction(([all, wanted]) =>
	all.every((which) => Number(getComputedStyle(document.querySelector(which)).opacity) === wanted),
[selectors, value]);
const idle = (page) => page.waitForSelector('#room.idle');
const OVERLAYS = [`${TILE} .tile-name`, `${TILE} .tile-badges`, `${TILE} .tile-bar`];
const centre = async (page, selector) => {
	const box = await page.locator(selector).boundingBox();
	return {x: box.x + box.width / 2, y: box.y + box.height / 2};
};

scene('a still pointer leaves only the pictures, your own too, and movement brings all back',
	async () => {
		const {ben} = await pair();
		await ben.click('#tool-self');
		if (await ben.getAttribute('#tool-self', 'aria-pressed') !== 'true') await ben.click('#tool-self');
		await ben.click('#tool-screen');
		await ben.waitForSelector('.tile.mine');
		assert.equal(await ben.locator('.tile.mine .tile-view[tabindex]').count(), 0,
			'no focus stop while Draw is off');
		const at = await centre(ben, `${TILE} .tile-view`);
		await ben.mouse.move(at.x, at.y);
		await fades(ben, OVERLAYS, 1);
		await idle(ben);
		await fades(ben, [...OVERLAYS, '.tile.mine .tile-name', '.tile.mine .tile-bar'], 0);
		await ben.mouse.move(at.x + 5, at.y + 5);
		await fades(ben, [...OVERLAYS, '.tile.mine .tile-name'], 1);
		// The pointer on an overlay keeps them.
		const mute = await centre(ben, `${TILE} .volume .icon-button`);
		await ben.mouse.move(mute.x, mute.y);
		await sleep(3200);
		await fades(ben, OVERLAYS, 1);
		// Focus left by a click does not keep them; the keyboard's does.
		await ben.mouse.down();
		await ben.mouse.up();
		await ben.mouse.move(at.x, at.y);
		await idle(ben);
		await fades(ben, OVERLAYS, 0);
		await ben.focus(`${TILE} .tile-view`);
		await ben.keyboard.press('Tab');
		await ben.keyboard.press('Shift+Tab');
		await sleep(3200);
		await fades(ben, OVERLAYS, 1);
		await ben.evaluate(() => document.activeElement.blur());
		await idle(ben);
		await fades(ben, OVERLAYS, 0);
	});

scene('a note keeps them, a zoom key shows them for a moment, and chips rest only over tiles',
	async () => {
		const {ben} = await pair({init: `(${fakeTabWithSound})();(${noRtc})();`});
		// A badge's note pinned open keeps them, wherever the pointer goes.
		await ben.click(`${TILE} .relay-badge`);
		await ben.mouse.move(5, 300);
		await sleep(3200);
		// The bar shows only under the pointer or with the keyboard in the tile, as before.
		await fades(ben, [`${TILE} .tile-name`, `${TILE} .tile-badges`], 1);
		await ben.mouse.click(5, 300);
		await idle(ben);
		// A zoom key shows the tile's overlays for 2.5 seconds, though the window rests.
		await ben.evaluate(() => {
			const view = document.querySelector('.tile:not(.mine) .tile-view');
			view.dispatchEvent(new window.KeyboardEvent('keydown', {key: '+', bubbles: true}));
		});
		await fades(ben, [`${TILE} .tile-name`, `${TILE} .tile-zoom`], 1);
		assert.ok(await ben.evaluate(() => document.getElementById('room').classList.contains('idle')));
		await fades(ben, OVERLAYS, 0);
		// The chip for a hidden screen rests while a tile is on the stage, and stays without one.
		await ben.click('#tool-self', {force: true});
		if (await ben.getAttribute('#tool-self', 'aria-pressed') !== 'true') await ben.click('#tool-self');
		await ben.click('#tool-screen');
		await ben.waitForSelector('.tile.mine');
		await ben.click(`${TILE} [aria-label="Hide Ana's screen"]`, {force: true});
		await ben.waitForSelector('#stage-hidden:not([hidden])');
		await ben.mouse.move(300, 300);
		await idle(ben);
		await fades(ben, ['#stage-hidden'], 0);
		await ben.click('#tool-screen');
		await ben.waitForSelector('.tile', {state: 'detached'});
		await idle(ben);
		await fades(ben, ['#stage-hidden'], 1);
	});

scene('on a touch screen, a first tap on hidden controls only shows them', async () => {
	const {ben} = await pair({touch: true, init: `(${fakeTabWithSound})();(${noRtc})();`});
	const volume = () => ben.evaluate(() =>
		[...window.__hywtTest.room().streams.watchers.values()][0].level);
	const slider = `${TILE} .tile-bar input[type="range"]`;
	await idle(ben);
	await fades(ben, [`${TILE} .tile-bar`, `${TILE} .tile-badges`], 0);
	const box = await ben.locator(slider).boundingBox();
	await ben.touchscreen.tap(box.x + box.width * .9, box.y + box.height / 2);
	await fades(ben, OVERLAYS, 1);
	assert.equal(await volume(), 1, 'the slider did not move');
	await ben.touchscreen.tap(box.x + box.width * .9, box.y + box.height / 2);
	await ben.waitForFunction(() =>
		[...window.__hywtTest.room().streams.watchers.values()][0].level > 1);
	// The bar goes again, 2.5 seconds after the last tap.
	await fades(ben, [`${TILE} .tile-bar`], 0);
	// A badge out of sight opens no note, and in full screen its tap calls no panel.
	await ben.locator('#tool-full').tap();
	await ben.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await idle(ben);
	await fades(ben, [`${TILE} .tile-badges`], 0);
	const badge = await ben.locator(`${TILE} .relay-badge`).boundingBox();
	await ben.touchscreen.tap(badge.x + badge.width / 2, badge.y + badge.height / 2);
	await fades(ben, [`${TILE} .tile-badges`], 1);
	await sleep(500);
	const shown = () => ben.evaluate(() => ({
		panels: [...document.getElementById('room').classList].filter((name) => /^show-/.test(name)),
		note: !!document.querySelector('[aria-expanded="true"].relay-badge'),
	}));
	assert.deepEqual(await shown(), {panels: [], note: false});
	// A tap on the picture still calls the panels, as before.
	const picture = await centre(ben, `${TILE} .tile-view`);
	await ben.touchscreen.tap(picture.x, picture.y);
	await ben.waitForSelector('#room.show-tools.show-people');
});

scene('a finger dragging the volume keeps the bar for as long as it drags', async () => {
	const {ben} = await pair({touch: true});
	const picture = await centre(ben, `${TILE} .tile-view`);
	await ben.touchscreen.tap(picture.x, picture.y);
	await fades(ben, [`${TILE} .tile-bar`], 1);
	const box = await ben.locator(`${TILE} .tile-bar input[type="range"]`).boundingBox();
	const finger = await ben.context().newCDPSession(ben);
	const touch = (type, x) => finger.send('Input.dispatchTouchEvent',
		{type, touchPoints: type === 'touchEnd' ? [] : [{x, y: box.y + box.height / 2}]});
	await touch('touchStart', box.x + box.width * .3);
	await touch('touchMove', box.x + box.width * .6);
	await sleep(3200);
	await fades(ben, [`${TILE} .tile-bar`], 1);
	await touch('touchEnd');
	await fades(ben, [`${TILE} .tile-bar`], 0);
});
