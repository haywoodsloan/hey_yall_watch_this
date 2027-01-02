// What marks add to the screen: the note to a sharer who is not looking, names, focus, small
// tiles, narrow windows, rest, full screen, pop-outs, and the looks in every theme and with
// forced colors. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeTabWithSound, join, launch, person, sleep, startServer, watches,
} = require('./helpers.cjs');

// With HYWT_SHOTS set to a folder, screenshots of what a person should look at go there.
const SHOTS = process.env.HYWT_SHOTS || '';

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, options.hash ? `${server.url}#${options.hash}`
		: server.url, options);
	open.push(visitor);
	return visitor;
};
const scene = (name, run) => test(name, {timeout: 150000}, async () => {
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
const DRAW = `${THEIRS} .tile-bar .mark-draw`;
const ready = async (page) => {
	await watches(page, 'Ana');
	await page.waitForSelector(`${DRAW}:not([hidden])`, {state: 'attached'});
};
const room = async ({names = ['Ben'], options = {}} = {}) => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const others = [];
	for (const name of names) {
		const other = await visit({hash: code, ...options});
		await join(other.page, name);
		others.push(other.page);
	}
	await ana.page.click('#tool-screen');
	for (const page of others) await ready(page);
	return {ana: ana.page, ben: others[0], cy: others[1], dee: others[2], code};
};
const shot = async (page, name) => {
	if (SHOTS) await page.screenshot({path: path.join(SHOTS, `${name}.png`)});
};
const spot = async (page, tile, u, v) => {
	const box = await page.locator(`${tile} canvas, ${tile} video`).first().boundingBox();
	return {x: box.x + box.width * u, y: box.y + box.height * v};
};
const click = async (page, u, v, tile = THEIRS) => {
	const at = await spot(page, tile, u, v);
	await page.mouse.click(at.x, at.y);
};
const stroke = async (page, points, tile = THEIRS) => {
	const at = await spot(page, tile, ...points[0]);
	await page.mouse.move(at.x, at.y);
	await page.mouse.down();
	for (const point of points.slice(1)) {
		const to = await spot(page, tile, ...point);
		await page.mouse.move(to.x, to.y, {steps: 5});
		await sleep(70);
	}
	await page.mouse.up();
};
const count = (page, selector) => page.locator(selector).count();
const lines = (page, tile, wanted) => page.waitForFunction(([selector, n]) =>
	document.querySelector(selector)?.querySelectorAll('.tile-marks g').length === n, [tile, wanted]);
const points = (page, tile, wanted) => page.waitForFunction(([selector, n]) =>
	document.querySelector(selector)?.querySelectorAll('.marks-point').length === n, [tile, wanted]);
const focused = (page) => page.evaluate(() => document.activeElement === document.body ? 'body'
	: document.activeElement.getAttribute('aria-label') || document.activeElement.id
		|| document.activeElement.className);
const note = (page) => page.evaluate(() => document.getElementById('stage-note').hidden ? ''
	: document.getElementById('stage-note-words').textContent);
const noteSays = (page, words) => page.waitForFunction((wanted) =>
	!document.getElementById('stage-note').hidden
	&& document.getElementById('stage-note-words').textContent === wanted, words);

scene('with See my screen off, a note says who marks it, and Show it brings it up', async () => {
	const {ana, ben, cy, dee} = await room({names: ['Ben', 'Cy', 'Dee']});
	await ana.click('#tool-self');
	await click(ben, .2, .2);
	await noteSays(ana, 'Ben is pointing at your screen');
	assert.equal(await ana.textContent('#stage-note-said'), 'Ben is pointing at your screen');
	await click(cy, .4, .4);
	await noteSays(ana, 'Ben and Cy are pointing at your screen');
	await click(dee, .6, .6);
	await noteSays(ana, 'Ben and 2 others are pointing at your screen');
	await ben.click(DRAW);
	await ben.click(`${THEIRS} .tile-bar .mark-keep`);
	await stroke(ben, [[.2, .5], [.5, .5]]);
	await noteSays(ana, 'Ben and 2 others are drawing on your screen');
	await shot(ana, 'note');
	// A kept line holds it up no longer than the 10 seconds.
	await ana.mouse.move(5, 5);
	await sleep(9000);
	await ana.waitForSelector('#stage-note', {state: 'hidden'});
	await click(cy, .4, .4);
	await noteSays(ana, 'Cy is pointing at your screen');
	await ana.hover('#stage-note');
	await sleep(11000);
	assert.equal(await note(ana), 'Cy is pointing at your screen', 'it stays under the pointer');
	await ana.mouse.move(5, 5);
	await ana.waitForSelector('#stage-note', {state: 'hidden'});
	await click(cy, .4, .4);
	await noteSays(ana, 'Cy is pointing at your screen');
	await ana.focus('#stage-note-show');
	await ana.keyboard.press('Enter');
	await ana.waitForSelector(MINE);
	await lines(ana, MINE, 1);
	assert.equal(await focused(ana), 'Draw on your screen');
	assert.equal(await note(ana), '');
	// The share stops while its button has the focus: See my screen takes it.
	await ana.click('#tool-self');
	await click(cy, .3, .3);
	await ana.waitForSelector('#stage-note:not([hidden])');
	await ana.focus('#stage-note-show');
	await ana.keyboard.press('Shift+Tab');
	await ana.keyboard.press('Tab');
	await ana.evaluate(() => window.__hywtTest.room().stopCapture('screen'));
	await ana.waitForSelector('#stage-note', {state: 'hidden'});
	assert.equal(await focused(ana), 'tool-self');
});

scene('a rename changes the names on show, and a long one is cut short and stays in view',
	async () => {
		const {ana, ben} = await room();
		await click(ben, .98, .5);
		await points(ana, MINE, 1);
		const long = 'Bartholomew Maximilian Featherst';
		await ben.evaluate((name) => window.__hywtTest.room().rename(name), long);
		await ana.waitForFunction((name) =>
			document.querySelector('.tile.mine .marks-label')?.textContent === name, long);
		const [label, frame] = await ana.evaluate(() => [
			document.querySelector('.tile.mine .marks-label').getBoundingClientRect().toJSON(),
			document.querySelector('.tile.mine .tile-frame').getBoundingClientRect().toJSON()]);
		assert.ok(label.width <= 177, `${label.width}`);
		assert.ok(label.left >= frame.left - 1 && label.right <= frame.right + 1);
		assert.ok(await ana.evaluate(() => {
			const node = document.querySelector('.tile.mine .marks-label');
			return node.scrollWidth > node.clientWidth;
		}), 'it ends in an ellipsis');
	});

scene('focus moves on from a button that goes, never to the page', async () => {
	const {ana, ben} = await room();
	await ben.focus(DRAW);
	await ben.keyboard.press('Enter');
	assert.equal(await focused(ben), 'Draw on Ana\'s screen', 'Draw keeps it');
	for (const name of ['mark-keep', 'mark-clear-mine']) {
		if (await count(ben, `${THEIRS}.drawing`) === 0) await ben.keyboard.press('Enter');
		await ben.focus(`${THEIRS} .tile-bar .${name}`);
		await ben.keyboard.press('Enter');
		assert.notEqual(await focused(ben), 'body');
		// Draw goes off under it, from the picture's own key: the button goes.
		await ben.evaluate((selector) => {
			document.querySelector(selector).focus();
			const tile = document.querySelector('.tile:not(.mine) .tile-view');
			tile.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'd'}));
		}, `${THEIRS} .tile-bar .${name}`);
		await ben.waitForFunction(() =>
			document.activeElement.getAttribute('aria-label') === 'Draw on Ana\'s screen');
		await ben.keyboard.press('Enter');
	}
	// Marks off: Draw stays, unavailable, and keeps the focus.
	await ben.focus(DRAW);
	await ana.click(`${MINE} .tile-bar .mark-marks`);
	await ben.waitForSelector(`${DRAW}.unavailable`);
	assert.equal(await focused(ben), 'Draw on Ana\'s screen');
	// On the preview, Clear all goes with marks off: Draw is gone too, so Marks takes it.
	await ana.click(`${MINE} .tile-bar .mark-marks`);
	await ana.waitForSelector(`${MINE} .tile-bar .mark-clear-all:not([hidden])`, {state: 'attached'});
	await ana.focus(`${MINE} .tile-bar .mark-clear-all`);
	await ana.evaluate(() => window.__hywtTest.room().marks.setOn(false));
	await ana.waitForFunction(() =>
		document.activeElement.getAttribute('aria-label') === 'Marks: off');
});

scene('a small tile takes no Draw, a short one keeps one row, and a click still points', async () => {
	const {ana, ben} = await room();
	const size = (page, tile, width, height) => page.evaluate(([selector, w, h]) => {
		const frame = document.querySelector(selector).querySelector('.tile-frame');
		frame.style.width = `${w}px`;
		frame.style.height = `${h}px`;
	}, [tile, width, height]);
	const rows = (page, tile) => page.evaluate((selector) => new Set(
		[...document.querySelectorAll(`${selector} .tile-bar > button`)]
			.filter((node) => node.getClientRects().length)
			.map((node) => Math.round(node.getBoundingClientRect().top))).size, tile);
	await ben.click(DRAW);
	await size(ben, THEIRS, 330, 190);
	await size(ana, MINE, 330, 190);
	await sleep(300);
	assert.equal(await count(ben, `${DRAW}:not([hidden])`), 1);
	assert.equal(await rows(ben, THEIRS), 1);
	assert.equal(await count(ana, `${MINE} .tile-bar .mark-marks:not([hidden])`), 1);
	await ben.hover(`${THEIRS} .tile-frame`);
	await shot(ben, 'short-tile');
	// A notice goes under the wait's words, not over them.
	assert.equal(await ben.evaluate((selector) => {
		const frame = document.querySelector(`${selector} .tile-frame`);
		const notice = frame.querySelector('.tile-notice');
		const wait = frame.querySelector('.tile-wait:not(.tile-notice)');
		const was = [wait.hidden, wait.textContent, notice.textContent];
		wait.hidden = false;
		wait.textContent = 'Reconnecting…';
		notice.textContent = 'Reconnecting. Marks aren\'t sent.';
		const clear = wait.getBoundingClientRect().bottom <= notice.getBoundingClientRect().top;
		[wait.hidden, wait.textContent, notice.textContent] = was;
		return clear;
	}, THEIRS), true);
	await size(ben, THEIRS, 300, 190);
	await size(ana, MINE, 300, 190);
	await ben.waitForSelector(`${DRAW}[hidden]`, {state: 'attached'});
	assert.equal(await count(ben, `${THEIRS}.drawing`), 0, 'Draw went off');
	assert.equal(await count(ana, `${MINE} .tile-bar .mark-marks:not([hidden])`), 1);
	// Ana's page draws its own next frame in its own time.
	await ana.waitForSelector(`${MINE} .tile-bar .mark-clear-all[hidden]`, {state: 'attached'});
	await click(ben, .5, .4);
	await points(ana, MINE, 1);
	// Your own preview, short and just wide enough, keeps every button on one row, inside it.
	await size(ana, MINE, 320, 190);
	await ana.click(`${MINE} .tile-bar .mark-draw`);
	await sleep(300);
	assert.equal(await rows(ana, MINE), 1);
	assert.deepEqual(await ana.evaluate(() => {
		const frame = document.querySelector('.tile.mine .tile-frame').getBoundingClientRect();
		return [...document.querySelectorAll('.tile.mine .tile-bar > button')]
			.filter((node) => node.getClientRects().length).filter((node) => {
				const box = node.getBoundingClientRect();
				return box.left < frame.left - 1 || box.right > frame.right + 1;
			}).map((node) => node.getAttribute('aria-label'));
	}), [], 'none leaves the tile');
	await shot(ana, 'short-preview');
	// Its button for leaving, pressed with the focus on it, hands the focus to See my screen.
	await ana.focus(`${MINE} .tile-bar [aria-label="Stop showing my own screen here"]`);
	await ana.keyboard.press('Enter');
	await ana.waitForSelector(MINE, {state: 'detached'});
	assert.equal(await focused(ana), 'tool-self');
});

scene('with several screens, one popped out, a rejoin turns Draw off and marks work again',
	async () => {
		const {ana, ben, cy} = await room({names: ['Ben', 'Cy']});
		await cy.click('#tool-screen');
		await watches(ben, 'Cy');
		await ben.waitForFunction(() => document.querySelectorAll(
			'.tile:not(.mine) .tile-bar .mark-draw:not([hidden])').length === 2);
		for (const each of await ben.locator(DRAW).all()) await each.click();
		assert.equal(await count(ben, `${THEIRS}.drawing`), 2);
		const [win] = await Promise.all([ben.context().waitForEvent('page'),
			ben.click('[aria-label="Pop out Cy\'s screen"]', {force: true})]);
		await win.waitForSelector('.tile.drawing canvas:not([hidden])');
		// The place is lost, and Ben comes back as a new member.
		const was = await ben.evaluate(() => {
			const {me, net} = window.__hywtTest.room();
			net.resuming = false;
			net.socket.close();
			return me;
		});
		await ben.waitForFunction((old) => window.__hywtTest.room().me !== old, was);
		await win.waitForSelector('.tile:not(.drawing) .tile-bar .mark-draw:not([hidden])',
			{state: 'attached', timeout: 30000});
		await ben.waitForSelector(`${THEIRS}:not(.drawing) .tile-bar .mark-draw:not([hidden])`,
			{state: 'attached', timeout: 30000});
		assert.equal(await count(ben, '.tile.drawing'), 0);
		await click(ben, .5, .5);
		await points(ana, MINE, 1);
		await click(win, .4, .4, '.tile');
		await points(cy, MINE, 1);
		assert.equal(win.isClosed(), false);
		await win.close();
		await ben.waitForFunction(() => document.querySelectorAll('#grid .tile').length === 2);
	});

// Every pair of showing controls, names, badges, and chips that overlap, and any control that
// leaves the window.
const clashes = (page) => page.evaluate(() => {
	const shown = [...document.querySelectorAll('.tile-bar > button, .tile-bar .volume, '
		+ '.tile-corner > button, .tile-name, .tile-badges > *, .chip')].filter((node) => {
		if (!node.getClientRects().length || node.closest('[hidden]')) return false;
		return getComputedStyle(node).opacity !== '0';
	});
	const out = [];
	const words = (node) => node.getAttribute('aria-label') || node.id || node.className;
	for (const [at, node] of shown.entries()) {
		const a = node.getBoundingClientRect();
		if (a.left < -1 || a.right > window.innerWidth + 1 || a.top < -1
			|| a.bottom > window.innerHeight + 1) out.push(`${words(node)} leaves the window`);
		for (const other of shown.slice(at + 1)) {
			if (node.contains(other) || other.contains(node)) continue;
			const b = other.getBoundingClientRect();
			if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1
				&& b.top < a.bottom - 1) out.push(`${words(node)} covers ${words(other)}`);
		}
	}
	return out;
});

scene('nothing is clipped or covered at 360 pixels and on a desktop, in the room and full screen',
	async () => {
		for (const viewport of [{width: 360, height: 740}, {width: 1440, height: 900}]) {
			const {ana, ben} = await room({options: {viewport}});
			await ana.setViewportSize(viewport);
			await ben.click(DRAW);
			await ben.hover(`${THEIRS} .tile-frame`);
			await ben.locator(DRAW).focus();
			await sleep(400);
			assert.deepEqual(await clashes(ben), [], `${viewport.width} in the room`);
			await shot(ben, `room-${viewport.width}`);
			await ana.locator(`${MINE} .tile-bar .mark-draw`).click();
			await ana.locator(`${MINE} .tile-bar .mark-draw`).focus();
			await sleep(400);
			assert.deepEqual(await clashes(ana), [], `${viewport.width} own preview`);
			await shot(ana, `preview-${viewport.width}`);
			// The note, as a stage chip, with tiles moved clear of it.
			await ana.click('#tool-self');
			await click(ben, .5, .5);
			await ana.waitForSelector('#stage-note:not([hidden])');
			assert.deepEqual(await clashes(ana), [], `${viewport.width} with the note`);
			await shot(ana, `note-${viewport.width}`);
			await ben.evaluate(() => document.getElementById('tool-full').click());
			await ben.waitForSelector('.room.immersive');
			await ben.locator(`${THEIRS} .tile-corner .mark-draw`).focus();
			await sleep(600);
			assert.deepEqual(await clashes(ben), [], `${viewport.width} full screen`);
			const [draw, tools] = await ben.evaluate(() => [
				document.querySelector('.tile:not(.mine) .tile-corner .mark-draw').getBoundingClientRect()
					.toJSON(),
				document.getElementById('toolbar').offsetHeight]);
			assert.ok(draw.bottom <= viewport.height - tools - 8, 'above the toolbar\'s place');
			await shot(ben, `full-${viewport.width}`);
			await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		}
	});

scene('at rest the buttons hide and the marks stay, and marks take no click', async () => {
	const {ben} = await room();
	await ben.click(DRAW);
	await ben.click(`${THEIRS} .tile-bar .mark-keep`);
	await stroke(ben, [[.2, .5], [.8, .5]]);
	await ben.mouse.move(2, 2);
	await ben.evaluate(() => document.activeElement.blur());
	await ben.waitForFunction(() =>
		getComputedStyle(document.querySelector('.tile:not(.mine) .tile-bar')).opacity === '0');
	await sleep(400);
	assert.equal(await ben.evaluate(() =>
		getComputedStyle(document.querySelector('.tile:not(.mine) .tile-marks')).opacity), '1');
	assert.ok(await ben.evaluate(() => {
		const mark = document.querySelector('.tile:not(.mine) .marks-line').getBoundingClientRect();
		const hit = document.elementFromPoint(mark.left + mark.width / 2, mark.top + mark.height / 2);
		return !hit.closest('.tile-marks');
	}), 'a press goes through a mark');
});

scene('the bottom strip takes marks between the buttons, which still work', async () => {
	const {ana, ben} = await room();
	await ben.click(DRAW);
	const gap = await ben.evaluate(() => {
		const tile = document.querySelector('.tile:not(.mine)');
		const spacer = tile.querySelector('.tile-bar .spacer').getBoundingClientRect();
		const picture = tile.querySelector('canvas').getBoundingClientRect();
		const bar = tile.querySelector('.tile-bar').getBoundingClientRect();
		return {x: spacer.left + spacer.width / 2, y: (bar.top + bar.bottom) / 2 + 6, picture};
	});
	await ben.mouse.click(gap.x, gap.y);
	await points(ana, MINE, 1);
	await ben.mouse.move(gap.x - 40, gap.y);
	await ben.mouse.down();
	await ben.mouse.move(gap.x + 40, gap.y, {steps: 5});
	await ben.mouse.up();
	await lines(ana, MINE, 1);
	await ben.click(`${THEIRS} .tile-bar .mark-clear-mine`);
	await lines(ana, MINE, 0);
});

const panels = (page) => page.evaluate(() => {
	const root = document.querySelector('.room');
	return ['show-tools', 'show-people'].filter((name) => root.classList.contains(name)).join(' ');
});

scene('in full screen, drawing and dragging along the edges bring no panel', async () => {
	const {ana, ben} = await room();
	await ben.evaluate(() => document.getElementById('tool-full').click());
	await ben.waitForSelector('.room.immersive');
	await ben.mouse.move(400, 300);
	await sleep(600);
	await ben.hover(`${THEIRS} .tile-frame`);
	await ben.click(`${THEIRS} .tile-corner .mark-draw`);
	await ben.click(`${THEIRS} .tile-corner .mark-keep`);
	const box = await ben.locator(`${THEIRS} canvas`).boundingBox();
	const right = box.x + box.width - 3, bottom = box.y + box.height - 3;
	await ben.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await ben.mouse.down();
	await ben.mouse.move(right, box.y + box.height / 2, {steps: 30});
	await ben.mouse.move(right, bottom, {steps: 10});
	await ben.mouse.move(box.x + 100, bottom, {steps: 30});
	await sleep(1000);
	assert.equal(await panels(ben), '', 'while the line is drawn');
	await ben.mouse.up();
	await lines(ana, MINE, 1);
	for (const [x, y] of [[right, box.y + 200], [box.x + 200, bottom]]) {
		await ben.mouse.move(x, y, {steps: 5});
		await sleep(400);
		await ben.mouse.click(x, y);
		await sleep(600);
		assert.equal(await panels(ben), '', 'a click at an edge');
	}
	await points(ana, MINE, 1);
	// Draw off: a drag of a zoomed picture to the edge brings none, a bare move does.
	await ben.keyboard.press('d');
	await ben.locator(`${THEIRS} .tile-view`).focus();
	if (await count(ben, `${THEIRS}.drawing`)) await ben.keyboard.press('d');
	await ben.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await ben.mouse.wheel(0, -300);
	await ben.mouse.down();
	await ben.mouse.move(right, box.y + box.height / 2, {steps: 10});
	await ben.mouse.move(right, bottom, {steps: 10});
	await sleep(800);
	assert.equal(await panels(ben), '', 'while the picture is dragged');
	await ben.mouse.up();
	await ben.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {steps: 5});
	await sleep(800);
	await ben.mouse.move(box.x + box.width / 2, ben.viewportSize().height - 5, {steps: 5});
	await ben.waitForSelector('.room.show-tools');
});

scene('by touch in full screen, turning Draw on puts the panels away', async () => {
	// Tall, so that the tile's corner lies below the people panel.
	const {ben} = await room({options: {touch: true, viewport: {width: 900, height: 1100}}});
	await ben.evaluate(() => document.getElementById('tool-full').click());
	await ben.waitForSelector('.room.immersive');
	const at = await spot(ben, THEIRS, .3, .3);
	await ben.touchscreen.tap(at.x, at.y);
	await ben.waitForSelector('.room.show-tools.show-people');
	const draw = ben.locator(`${THEIRS} .tile-corner .mark-draw`);
	const box = await draw.boundingBox();
	await ben.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
	await ben.waitForSelector(`${THEIRS}.drawing`);
	assert.equal(await panels(ben), '');
	await ben.touchscreen.tap(at.x, at.y);
	await sleep(500);
	assert.equal(await panels(ben), '', 'a tap with Draw on points, and calls none');
});

scene('in a pop-out with the main page hidden, marks come, fade, and are sent', async () => {
	const {ana, ben, cy} = await room({names: ['Ben', 'Cy']});
	const [win] = await Promise.all([ben.context().waitForEvent('page'),
		ben.click('[aria-label="Pop out Ana\'s screen"]', {force: true})]);
	await win.waitForSelector('.tile canvas:not([hidden])');
	// Playwright never hides a page: this one says it is hidden and draws no more frames.
	await ben.evaluate(() => {
		Object.defineProperty(document, 'hidden', {configurable: true, get: () => true});
		Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'hidden'});
		window.requestAnimationFrame = () => 0;
		document.dispatchEvent(new window.Event('visibilitychange'));
	});
	await cy.click(DRAW);
	await stroke(cy, [[.2, .3], [.6, .3]]);
	await lines(win, '.tile', 1);
	await lines(win, '.tile', 0);
	await win.waitForSelector('.tile-bar .mark-draw:not([hidden])', {state: 'attached'});
	await win.click('.tile-bar .mark-draw', {force: true});
	await win.click('.tile-bar .mark-keep', {force: true});
	await stroke(win, [[.2, .6], [.6, .6]], '.tile');
	await lines(ana, MINE, 1);
	await win.hover('.tile-frame');
	await shot(win, 'pop-out');
	await click(win, .5, .5, '.tile');
	await points(ana, MINE, 1);
	// Back on the stage, Draw is still on; hidden and shown again, it is off.
	await win.click('[aria-label="Bring back Ana\'s screen"]', {force: true}).catch(() => {});
	await ben.waitForSelector(`${THEIRS}.drawing`);
});

scene('with reduced motion a point has no animation and a line goes without fading', async () => {
	const {ana, ben} = await room();
	await ana.emulateMedia({reducedMotion: 'reduce'});
	await click(ben, .5, .5);
	await points(ana, MINE, 1);
	assert.ok(await ana.evaluate(() => parseFloat(getComputedStyle(
		document.querySelector('.marks-ring')).animationDuration) < .01));
	await ben.click(DRAW);
	await stroke(ben, [[.2, .3], [.6, .3]]);
	await lines(ana, MINE, 1);
	const faded = await ana.evaluate(() => new Promise((resolve) => {
		let least = 1;
		const look = () => {
			const line = document.querySelector('.tile.mine .tile-marks g');
			if (!line) return resolve(least);
			least = Math.min(least, Number(line.style.opacity || 1));
			setTimeout(look, 30);
		};
		look();
	}));
	assert.equal(faded, 1);
});

scene('in every theme, with more contrast and forced colors, the buttons show their state and ring',
	async () => {
		const {ana, ben} = await room();
		await ben.click(DRAW);
		await ben.click(`${THEIRS} .tile-bar .mark-keep`);
		await stroke(ben, [[.15, .3], [.5, .25], [.7, .5]]);
		await click(ben, .4, .7);
		await lines(ana, MINE, 1);
		const themes = [...new Set(fs.readFileSync(path.resolve(__dirname, '../../../web/css/app.css'),
			'utf8').match(/(?<=^\[data-theme=")[\w-]+/gm))];
		assert.ok(themes.length >= 10, `the themes: ${themes}`);
		const look = async (name) => {
			await ben.mouse.move(2, 2);
			await ben.locator(DRAW).focus();
			await ben.keyboard.press('Shift+Tab');
			await ben.keyboard.press('Tab');
			const seen = await ben.evaluate(() => {
				const of = (node) => {
					const style = getComputedStyle(node);
					return {border: `${style.borderTopWidth} ${style.borderTopColor}`,
						outline: style.outlineStyle, shadow: style.boxShadow};
				};
				const tile = document.querySelector('.tile:not(.mine)');
				return {draw: of(tile.querySelector('.tile-bar .mark-draw')),
					clear: of(tile.querySelector('.tile-bar .mark-clear-mine'))};
			});
			assert.notEqual(seen.draw.border, seen.clear.border, `${name}: pressed looks different`);
			assert.ok(seen.draw.outline !== 'none' || seen.draw.shadow !== 'none', `${name}: a ring`);
		};
		for (const theme of themes) {
			await ben.evaluate((id) => window.hywtTheme.set(id), theme);
			await look(theme);
			await shot(ben, `theme-${theme}`);
		}
		await ben.emulateMedia({contrast: 'more'});
		await look('more contrast');
		await shot(ben, 'contrast-more');
		await ben.emulateMedia({contrast: 'no-preference', forcedColors: 'active'});
		await look('forced colors');
		await shot(ben, 'forced-colors');
		await ana.click('#tool-self');
		await ana.emulateMedia({forcedColors: 'active'});
		await click(ben, .4, .7);
		await ana.waitForSelector('#stage-note:not([hidden])');
		await ana.focus('#stage-note-show');
		await shot(ana, 'forced-colors-note');
	});
