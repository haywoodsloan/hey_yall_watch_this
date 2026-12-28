// Pointing and drawing on a shared screen, driven as people do it: the mouse, a finger, and the
// keys, on someone else's screen and on your own preview. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeTabWithSound, join, launch, person, sleep, startServer, watches,
} = require('./helpers.cjs');

let server, browser;
const open = [];
// Counts the `mark` messages a page sends.
const counted = () => {
	window.__marksSent = 0;
	const send = WebSocket.prototype.send;
	WebSocket.prototype.send = function (data) {
		if (typeof data === 'string' && data.startsWith('{"type":"mark"')) window.__marksSent++;
		return send.call(this, data);
	};
};
const visit = async (options = {}) => {
	const visitor = await person(browser, options.hash ? `${server.url}#${options.hash}`
		: server.url, options);
	open.push(visitor);
	await visitor.page.evaluate(counted);
	return visitor;
};
const scene = (name, run) => test(name, {timeout: 120000}, async () => {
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

const THEIRS = '.tile:not(.mine)', MINE = '.tile.mine';
// Ana shares, and Ben (and Cy, with `three`) watches.
const room = async ({three = false, ben: options = {}} = {}) => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const others = [];
	for (const [name, extra] of [['Ben', options], ...three ? [['Cy', {}]] : []]) {
		const other = await visit({hash: code, ...extra});
		await join(other.page, name);
		others.push(other.page);
	}
	await ana.page.click('#tool-screen');
	for (const page of others) {
		await watches(page, 'Ana');
		// The buttons for marks show once the sharer's page has said marks are on.
		await page.waitForSelector(`${THEIRS} .tile-bar .mark-draw:not([hidden])`, {state: 'attached'});
	}
	await ana.page.waitForSelector(`${MINE} .tile-bar .mark-draw:not([hidden])`, {state: 'attached'});
	return {ana: ana.page, ben: others[0], cy: others[1], code};
};

// The picture's box as drawn in `tile`, and the screen point at shares of it.
const picture = (page, tile) => page.locator(`${tile} :is(canvas, video)`).boundingBox();
const spot = async (page, tile, u, v) => {
	const box = await picture(page, tile);
	return {x: box.x + box.width * u, y: box.y + box.height * v};
};
const click = async (page, tile, u, v) => {
	const at = await spot(page, tile, u, v);
	await page.mouse.click(at.x, at.y);
};
const drag = async (page, tile, points, {up = true} = {}) => {
	const at = await spot(page, tile, ...points[0]);
	await page.mouse.move(at.x, at.y);
	await page.mouse.down();
	for (const point of points.slice(1)) {
		const to = await spot(page, tile, ...point);
		await page.mouse.move(to.x, to.y, {steps: 5});
		await sleep(70);
	}
	if (up) await page.mouse.up();
};
const draw = (page, tile) => page.click(`${tile} .tile-bar .mark-draw`);
const STROKE = [[.2, .3], [.5, .3], [.5, .5]];

// The points and lines showing in `tile`, their places as shares of the picture.
const marks = (page, tile) => page.evaluate((selector) => {
	const node = document.querySelector(selector);
	const box = node.querySelector('canvas, video').getBoundingClientRect();
	const frame = node.querySelector('.tile-marks').getBoundingClientRect();
	const share = (x, y) => [(x + frame.left - box.left) / box.width,
		(y + frame.top - box.top) / box.height];
	return {
		points: [...node.querySelectorAll('.marks-point')].map((point) =>
			share(parseFloat(point.style.left), parseFloat(point.style.top))),
		lines: [...node.querySelectorAll('.tile-marks g')].map((line) =>
			[...line.lastChild.getAttribute('d').matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)]
				.map((at) => share(Number(at[1]), Number(at[2])))),
		colors: [...node.querySelectorAll('.marks-line')].map((line) => line.style.stroke),
		labels: [...node.querySelectorAll('.marks-label')].filter((label) => !label.hidden)
			.map((label) => label.textContent).sort(),
	};
}, tile);
const has = (page, tile, lines, points = null) => page.waitForFunction(([selector, l, p]) => {
	const node = document.querySelector(selector);
	return !!node && node.querySelectorAll('.tile-marks g').length === l
		&& (p === null || node.querySelectorAll('.marks-point').length === p);
}, [tile, lines, points]);
const near = (a, b, by, words) => assert.ok(Math.abs(a - b) <= by, `${words}: ${a} and ${b}`);
const sent = (page) => page.evaluate(() => window.__marksSent);
const full = (page) => page.evaluate(() => !!document.fullscreenElement);

scene('a click points for everyone, with a name, for 3 seconds', async () => {
	const {ana, ben, cy} = await room({three: true});
	await click(ben, THEIRS, .3, .4);
	await has(ben, THEIRS, 0, 1);
	await has(ana, MINE, 0, 1);
	await has(cy, THEIRS, 0, 1);
	const came = Date.now();
	for (const [page, tile, name] of [[ben, THEIRS, 'You'], [ana, MINE, 'Ben'], [cy, THEIRS, 'Ben']]) {
		const {points, labels} = await marks(page, tile);
		assert.deepEqual(labels, [name]);
		const box = await picture(page, tile);
		near(points[0][0] * box.width, .3 * box.width, 2, 'across');
		near(points[0][1] * box.height, .4 * box.height, 2, 'down');
	}
	// A second click a second later replaces it.
	await sleep(1000);
	await click(ben, THEIRS, .6, .6);
	await cy.waitForFunction(() => document.querySelector('.marks-point')?.style.left
		&& parseFloat(document.querySelector('.marks-point').style.left)
			> document.querySelector('.tile-marks').clientWidth / 2);
	assert.equal((await marks(cy, THEIRS)).points.length, 1);
	await has(cy, THEIRS, 0, 0);
	const lasted = Date.now() - came - 1000;
	assert.ok(lasted > 2500 && lasted < 4500, `${lasted} ms`);
});

scene('marks land on the same picture point at any size and zoom', async () => {
	const {ana, ben} = await room({ben: {viewport: {width: 900, height: 700}}});
	const at = await spot(ben, THEIRS, .5, .5);
	await ben.mouse.move(at.x, at.y);
	for (let notch = 0; notch < 8; notch++) await ben.mouse.wheel(0, -100);
	const box = await picture(ben, THEIRS);
	const view = await ben.locator(`${THEIRS} .tile-view`).boundingBox();
	const x = view.x + view.width * .25, y = view.y + view.height * .7;
	await ben.mouse.click(x, y);
	await has(ana, MINE, 0, 1);
	const [u, v] = (await marks(ana, MINE)).points[0];
	const there = await picture(ana, MINE);
	near(u * there.width, (x - box.x) / box.width * there.width, 2, 'across');
	near(v * there.height, (y - box.y) / box.height * there.height, 2, 'down');
});

scene('a double click and two quick strokes are not points, and only the first is full screen',
	async () => {
		const {ana, ben} = await room();
		for (const [page, tile] of [[ben, THEIRS], [ana, MINE]]) {
			const before = await sent(page);
			const at = await spot(page, tile, .5, .4);
			await page.mouse.dblclick(at.x, at.y, {delay: 40});
			await page.waitForFunction(() => !!document.fullscreenElement);
			await sleep(500);
			assert.equal(await sent(page), before, 'a double click sends nothing');
			await page.evaluate(() => document.exitFullscreen());
			await page.waitForFunction(() => !document.fullscreenElement);
			// Two drags, quick as a double click, with Draw off, then on.
			for (const on of [false, true]) {
				if (on) await draw(page, tile);
				// The second press counts as a double click's, as a person's quick second does.
				for (let stroke = 1; stroke <= 2; stroke++) {
					await page.mouse.move(at.x, at.y);
					await page.mouse.down({clickCount: stroke});
					await page.mouse.move(at.x + 30, at.y + 10, {steps: 2});
					await page.mouse.up({clickCount: stroke});
				}
				await sleep(500);
				assert.equal(await full(page), false, `two strokes, Draw ${on ? 'on' : 'off'}`);
			}
			const drawn = await sent(page);
			await page.mouse.dblclick(at.x, at.y, {delay: 40});
			await page.waitForFunction(() => !!document.fullscreenElement);
			await sleep(500);
			await page.evaluate(() => document.exitFullscreen());
			await page.waitForFunction(() => !document.fullscreenElement);
			assert.equal((await marks(page, tile)).points.length, 0, 'no point, with Draw on');
			assert.ok(await sent(page) <= drawn + 1, 'at most the last of the lines');
		}
		// The strokes drew, and dragging the preview with Draw off left no point.
		await has(ben, THEIRS, 4, 0);
	});

scene('a press that closes a note, or only brings the window forward, points at nothing', async () => {
	const {ben} = await room();
	const before = await sent(ben);
	await ben.evaluate(() => window.dispatchEvent(new window.FocusEvent('focus')));
	await click(ben, THEIRS, .4, .4);
	await sleep(500);
	assert.equal(await sent(ben), before);
	await ben.click('#tool-quality, .top button:not([disabled]) >> nth=0').catch(() => {});
	await ben.keyboard.press('Escape');
	await click(ben, THEIRS, .4, .4);
	await has(ben, THEIRS, 0, 1);
});

scene('with Draw on a drag draws, others see it grow, and it fades 5 s after it ends', async () => {
	const {ana, ben} = await room();
	const at = await spot(ben, THEIRS, .5, .5);
	await ben.mouse.move(at.x, at.y);
	for (let notch = 0; notch < 4; notch++) await ben.mouse.wheel(0, -100);
	const zoomed = await picture(ben, THEIRS);
	await ben.mouse.down();
	await ben.mouse.move(at.x + 60, at.y, {steps: 3});
	await ben.mouse.up();
	near((await picture(ben, THEIRS)).x, zoomed.x + 60, 2, 'Draw off moves the picture');
	assert.equal((await marks(ben, THEIRS)).lines.length, 0);
	await draw(ben, THEIRS);
	const stays = await picture(ben, THEIRS);
	await ben.mouse.move(at.x, at.y);
	await ben.mouse.down();
	await ben.mouse.move(at.x + 80, at.y + 30, {steps: 4});
	await has(ana, MINE, 1);
	assert.deepEqual(await picture(ben, THEIRS), stays, 'Draw on leaves the picture');
	await ben.mouse.up();
	const ended = Date.now();
	await ben.mouse.wheel(0, -100);
	assert.ok((await picture(ben, THEIRS)).width > stays.width, 'the wheel zooms either way');
	await sleep(4500 - (Date.now() - ended));
	assert.equal((await marks(ana, MINE)).lines.length, 1);
	await has(ana, MINE, 0);
	await has(ben, THEIRS, 0);
	assert.ok(Date.now() - ended < 7000);
});

scene('kept lines stay, Clear mine takes only its own, and a line follows the edge', async () => {
	const {ana, ben, cy} = await room({three: true});
	await draw(ben, THEIRS);
	await draw(cy, THEIRS);
	await ben.click(`${THEIRS} .tile-bar .mark-keep`);
	await drag(ben, THEIRS, STROKE);
	await ben.click(`${THEIRS} .tile-bar .mark-keep`);
	await cy.click(`${THEIRS} .tile-bar .mark-keep`);
	await drag(cy, THEIRS, [[.6, .6], [1.3, .6]]);
	await has(ana, MINE, 2);
	const {lines, colors, labels} = await marks(ana, MINE);
	assert.equal(new Set(colors).size, 2, 'two people, two colors');
	assert.deepEqual(labels, ['Ben', 'Cy']);
	near(Math.max(...lines.flat().map(([u]) => u)), 1, .01, 'it follows the edge');
	await drag(ben, THEIRS, [[.1, .8], [.3, .8]]);
	await has(cy, THEIRS, 3);
	// Started outside the tile's picture, after a click with Draw on: nothing.
	await click(ben, THEIRS, .5, .5);
	await sleep(1500);
	const before = await sent(ben);
	const box = await picture(ben, THEIRS);
	const view = await ben.locator(`${THEIRS} .tile-view`).boundingBox();
	await ben.mouse.move(box.x + 100, view.y - 20);
	await ben.mouse.down();
	await ben.mouse.move(box.x + 120, box.y + 80, {steps: 4});
	await ben.mouse.up();
	assert.equal(await sent(ben), before);
	await sleep(6000);
	assert.equal((await marks(cy, THEIRS)).lines.length, 2, 'kept lines, one turned off since');
	await ben.click(`${THEIRS} .tile-bar .mark-clear-mine`);
	for (const [page, tile] of [[ana, MINE], [ben, THEIRS], [cy, THEIRS]]) await has(page, tile, 1);
});

scene('the sharer draws on their preview, clears all, and turns marks off and on', async () => {
	const {ana, ben, code} = await room();
	assert.equal(await ana.locator(`${MINE} .tile-view[tabindex]`).count(), 0);
	await draw(ana, MINE);
	await ana.click(`${MINE} .tile-bar .mark-keep`);
	await drag(ana, MINE, STROKE);
	await has(ben, THEIRS, 1);
	assert.deepEqual((await marks(ben, THEIRS)).labels, ['Ana']);
	await draw(ben, THEIRS);
	await drag(ben, THEIRS, [[.6, .6], [.8, .6]], {up: false});
	await has(ana, MINE, 2);
	// Clear all ends a line being drawn, and nothing more of that drag shows.
	await ana.evaluate(() => document.querySelector('.tile.mine .tile-bar .mark-clear-all').click());
	await has(ben, THEIRS, 0);
	const more = await spot(ben, THEIRS, .9, .9);
	await ben.mouse.move(more.x, more.y, {steps: 4});
	await ben.mouse.up();
	await sleep(1000);
	await has(ana, MINE, 0);
	await has(ben, THEIRS, 0);

	await ana.click(`${MINE} .tile-bar .mark-marks`);
	assert.equal(await ana.getAttribute(`${MINE} .tile-bar .mark-marks`, 'aria-label'), 'Marks: off');
	assert.ok(await ana.locator(`${MINE} .tile-bar .mark-draw`).isHidden());
	await ben.waitForSelector(`${THEIRS} .tile-bar .mark-draw.unavailable`, {state: 'attached'});
	assert.equal(await ben.textContent(`${THEIRS} .tile-live`), 'Ana turned marks off.');
	const before = await sent(ben);
	await click(ben, THEIRS, .5, .5);
	await drag(ben, THEIRS, STROKE);
	await sleep(500);
	assert.equal(await sent(ben), before);
	await ben.hover(`${THEIRS} .tile-bar .mark-draw`);
	assert.equal(await ben.textContent('.tip'), 'Ana turned marks off.');
	// A newcomer sees the same, and the choice holds after a reload.
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await cy.page.waitForSelector(`${THEIRS} .tile-bar .mark-draw.unavailable`, {state: 'attached'});
	assert.equal(await ana.evaluate(() => localStorage.getItem('hywt.marks')), 'off');
	await ana.click('#tool-screen');
	await ana.click('#tool-screen');
	await ana.waitForSelector(`${MINE} .tile-bar .mark-marks:not([hidden])`, {state: 'attached'});
	assert.equal(await ana.getAttribute(`${MINE} .tile-bar .mark-marks`, 'aria-label'), 'Marks: off');
	await ana.click(`${MINE} .tile-bar .mark-marks`);
	await ben.waitForSelector(`${THEIRS} .tile-bar .mark-draw:not(.unavailable)`, {state: 'attached'});
});

scene('a share stopped and started again has no old mark', async () => {
	const {ana, ben} = await room();
	await draw(ben, THEIRS);
	await ben.click(`${THEIRS} .tile-bar .mark-keep`);
	await drag(ben, THEIRS, STROKE);
	await has(ana, MINE, 1);
	await ana.click('#tool-screen');
	await ana.click('#tool-screen');
	await ana.waitForSelector(`${MINE} .tile-bar .mark-draw:not([hidden])`, {state: 'attached'});
	await ben.waitForSelector(`${THEIRS} .tile-bar .mark-draw:not([hidden])`, {state: 'attached'});
	await sleep(1000);
	await has(ana, MINE, 0);
	await has(ben, THEIRS, 0);
});

scene('a drag longer than one line holds shows as one, and goes all at once', async () => {
	const {ana, ben} = await room();
	await draw(ben, THEIRS);
	const at = await spot(ben, THEIRS, .2, .5);
	await ben.mouse.move(at.x, at.y);
	await ben.mouse.down();
	// Until the second line shows: how many points a second a drag takes goes by how fast the
	// machine moves the mouse.
	const began = Date.now();
	let after = 0;
	for (let step = 1; after < 20; step++) {
		assert.ok(Date.now() - began < 28000, 'the drag went on as a second line');
		await ben.mouse.move(at.x + step % 200, at.y + (step % 7) * 4);
		await sleep(30);
		if (after || await ben.locator(`${THEIRS} .tile-marks g`).count() === 2) after++;
	}
	await ben.mouse.up();
	await has(ana, MINE, 2);
	const {lines} = await marks(ana, MINE);
	assert.equal(lines[0].length, 200);
	assert.deepEqual(lines[1][0], lines[0][199], 'the second goes on from the first');
	await sleep(4000);
	await has(ana, MINE, 2);
	await has(ana, MINE, 0);
});

// Fingers, sent as the browser's own touch events.
const fingers = async (page) => {
	const cdp = await page.context().newCDPSession(page);
	return (type, ...points) => cdp.send('Input.dispatchTouchEvent', {type,
		touchPoints: points.map(([x, y, id = 0]) => ({x, y, id}))});
};

scene('by touch, a first tap only shows, one finger draws, and two zoom', async () => {
	const {ana, ben} = await room({ben: {touch: true, viewport: {width: 900, height: 700}}});
	const at = await spot(ben, THEIRS, .5, .4);
	await sleep(3000);
	const before = await sent(ben);
	await ben.touchscreen.tap(at.x, at.y);
	await sleep(500);
	assert.equal(await sent(ben), before, 'the first tap shows the overlays');
	await ben.touchscreen.tap(at.x, at.y);
	await has(ana, MINE, 0, 1);
	await ben.tap(`${THEIRS} .tile-bar .mark-draw`);
	const touch = await fingers(ben);
	await touch('touchStart', [at.x, at.y]);
	for (let step = 1; step <= 8; step++) {
		await touch('touchMove', [at.x + step * 10, at.y]);
		await sleep(60);
	}
	await touch('touchEnd');
	await has(ana, MINE, 1);
	await sleep(6500);
	await has(ana, MINE, 0);
	// A second finger within 300 ms makes a pinch, and leaves no line anywhere.
	const width = (await picture(ben, THEIRS)).width;
	await touch('touchStart', [at.x, at.y, 1]);
	await touch('touchMove', [at.x + 12, at.y, 1]);
	await touch('touchStart', [at.x + 12, at.y, 1], [at.x + 80, at.y, 2]);
	for (let step = 1; step <= 5; step++) {
		await touch('touchMove', [at.x + 12 - step * 12, at.y, 1], [at.x + 80 + step * 12, at.y, 2]);
		await sleep(40);
	}
	await touch('touchEnd');
	assert.ok((await picture(ben, THEIRS)).width > width * 1.5, 'it zoomed');
	await sleep(500);
	assert.equal((await marks(ben, THEIRS)).lines.length, 0);
	assert.equal((await marks(ana, MINE)).lines.length, 0);
});

scene('by keys alone: Draw, the crosshair, a point, a kept line, and clearing it', async () => {
	const {ana, ben} = await room();
	for (const [page, tile, other, theirs] of [[ben, THEIRS, ana, MINE], [ana, MINE, ben, THEIRS]]) {
		if (tile === MINE) {
			await page.focus(`${tile} .tile-bar .mark-draw`);
			await page.keyboard.press('Enter');
			await page.focus(`${tile} .tile-view`);
		} else {
			await page.focus(`${tile} .tile-view`);
			await page.keyboard.press('d');
		}
		assert.ok((await page.getAttribute(`${tile} .tile-view`, 'aria-label')).includes('drawing'));
		await page.waitForSelector('.marks-cross:not([hidden])', {state: 'attached'});
		await page.keyboard.press('Shift+ArrowLeft');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		await has(other, theirs, 0, 1);
		const [u, v] = (await marks(other, theirs)).points[0];
		near(u, .4, .01, 'across');
		near(v, .52, .01, 'down');
		await page.focus(`${tile} .tile-bar .mark-keep`);
		await page.keyboard.press('Enter');
		await page.focus(`${tile} .tile-view`);
		await page.keyboard.press('Space');
		for (let step = 0; step < 4; step++) {
			await page.keyboard.press('Shift+ArrowRight');
			await sleep(80);
		}
		await page.keyboard.press('Space');
		await has(other, theirs, 1);
		await page.focus(`${tile} .tile-bar .mark-clear-mine`);
		await page.keyboard.press('Enter');
		await has(other, theirs, 0);
		// With a modifier, and typed in the chat, the keys are not the picture's.
		await page.focus(`${tile} .tile-view`);
		const before = await sent(page);
		for (const key of ['Control+Enter', 'Alt+d', 'Meta+Space']) await page.keyboard.press(key);
		await page.focus('#chat-input');
		await page.keyboard.type('d ');
		await page.keyboard.press('ArrowLeft');
		await sleep(400);
		assert.equal(await sent(page), before);
		assert.ok(await page.locator(`${tile}.drawing`).count(), 'still drawing');
		await page.focus(`${tile} .tile-view`);
		await page.keyboard.press('d');
		assert.equal(await page.locator(`${tile}.drawing`).count(), 0);
		if (tile === MINE) {
			assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
				'Draw on your screen', 'the focus stop went, to Draw');
		}
	}
});

scene('Draw stays through full screen, and goes off when the screen is hidden', async () => {
	const {ben} = await room();
	await draw(ben, THEIRS);
	await ben.click('#tool-full');
	await ben.waitForFunction(() => !!document.querySelector('.room.immersive .tile.drawing'));
	await ben.evaluate(() => document.getElementById('tool-full').click());
	await ben.waitForSelector('.room:not(.immersive) .tile.drawing');
	await ben.click(`${THEIRS} .tile-bar [aria-label="Hide Ana's screen"]`);
	await ben.click('#stage-hidden');
	await ben.waitForSelector(`${THEIRS} .tile-bar .mark-draw:not([hidden])`, {state: 'attached'});
	assert.equal(await ben.locator('.tile.drawing').count(), 0);
});

// The share's encoders' configurations, read in their workers.
scene('marks change no encoder configuration and nothing in storage', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const configs = [];
	ana.page.on('worker', async (worker) => {
		worker.on('console', (message) => {
			if (message.text().startsWith('config ')) configs.push(message.text());
		});
		await worker.evaluate(() => {
			if (!globalThis.VideoEncoder) return;
			const configure = VideoEncoder.prototype.configure;
			VideoEncoder.prototype.configure = function (config) {
				console.log(`config ${JSON.stringify(config)}`);
				return configure.call(this, config);
			};
		}).catch(() => {});
	});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await ben.page.waitForSelector(`${THEIRS} .tile-bar .mark-draw:not([hidden])`, {state: 'attached'});
	await sleep(3000);
	const before = new Set(configs);
	const stored = () => ben.page.evaluate(() => JSON.stringify(Object.keys(localStorage).sort()));
	const keys = await stored();
	await draw(ben.page, THEIRS);
	await ben.page.click(`${THEIRS} .tile-bar .mark-keep`);
	for (let stroke = 0; stroke < 5; stroke++) await drag(ben.page, THEIRS, STROKE);
	await sleep(2000);
	assert.ok(before.size > 0, 'the configurations were read');
	assert.deepEqual(configs.filter((config) => !before.has(config)), []);
	assert.equal(await stored(), keys);
});

scene('a mouse let go outside the picture leaves no finger to pinch with', async () => {
	const {ana, ben} = await room({ben: {touch: true, viewport: {width: 900, height: 700}}});
	const at = await spot(ben, THEIRS, .3, .5);
	const view = await ben.locator(`${THEIRS} .tile-view`).boundingBox();
	await ben.mouse.move(at.x, at.y);
	await ben.mouse.down();
	await ben.mouse.move(at.x, view.y - 20);
	await ben.mouse.up();
	await ben.click(`${THEIRS} .tile-bar .mark-draw`);
	await ben.waitForSelector(`${THEIRS}.drawing`);
	const touch = await fingers(ben);
	await touch('touchStart', [at.x, at.y]);
	for (let step = 1; step <= 6; step++) await touch('touchMove', [at.x + step * 15, at.y]);
	await touch('touchEnd');
	await has(ana, MINE, 1);
});
