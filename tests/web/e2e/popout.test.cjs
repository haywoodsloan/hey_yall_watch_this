// A shared screen popped out into a window of its own, driven as people do it: Pop out, Bring
// back, the chips, and every way the window goes. Run with `npm run test:e2e`.
//
// Nothing here reads a popped-out canvas back with getImageData: doing that once a second on a
// canvas that had moved to another window crashed Chrome's renderer.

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

// Ana shares and Ben watches. Returns the visitors and the room's code.
const pair = async (options = {}) => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, ...options});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await ben.page.waitForSelector('.tile:not(.mine) canvas:not([hidden])');
	return {ana: ana.page, ben: ben.page, code};
};
const popButton = (who) => `[aria-label="Pop out ${who}'s screen"]`;
const chip = (who) => `#stage-back [aria-label="Bring back ${who}'s screen"]`;
const popOut = async (page, who = 'Ana') => {
	const [win] = await Promise.all([page.context().waitForEvent('page'),
		page.click(popButton(who), {force: true})]);
	await win.waitForSelector('.tile canvas:not([hidden])');
	await page.waitForSelector(chip(who));
	return win;
};
const closed = async (win) => {
	if (!win.isClosed()) await win.waitForEvent('close');
};
const backOnStage = async (page, count = 1) => {
	await page.waitForFunction((wanted) =>
		document.querySelectorAll('#grid .tile canvas:not([hidden])').length === wanted
		&& !document.querySelector('#stage-back .chip'), count);
};
// Whether the picture in the window changes.
const moves = async (win) => {
	const first = await win.locator('.tile canvas').screenshot();
	for (let turn = 0; turn < 40; turn++) {
		await sleep(150);
		if (!first.equals(await win.locator('.tile canvas').screenshot())) return true;
	}
	return false;
};
const opacity = (page, selector, value) => page.waitForFunction(([which, wanted]) =>
	Number(getComputedStyle(document.querySelector(which)).opacity) === wanted, [selector, value]);
const active = (page) => page.evaluate(() => document.activeElement.getAttribute('aria-label')
	|| document.activeElement.id);

scene('pop out moves the screen to a window of its own, and bring back returns it', async () => {
	const {ben} = await pair();
	await ben.focus(popButton('Ana'));
	const [win] = await Promise.all([ben.context().waitForEvent('page'), ben.keyboard.press('Enter')]);
	await win.waitForSelector('.tile canvas:not([hidden])');
	await ben.waitForSelector(chip('Ana'));
	assert.equal(await win.title(), 'Ana\'s screen · Hey Y\'all Watch This');
	assert.equal(await win.evaluate(() => document.compatMode), 'CSS1Compat');
	assert.ok(await win.evaluate(() => !!document.getElementById('i-return')), 'icons draw');
	assert.equal(await ben.locator('.tile').count(), 0);
	assert.equal(await ben.isVisible('#stage-empty'), false, 'no words on the stage');
	assert.equal(await ben.textContent(chip('Ana')), 'Ana');
	assert.ok(await moves(win), 'the picture moves');
	assert.ok(!(await win.isVisible('[aria-label="Hide Ana\'s screen"]')));
	assert.ok(!(await win.isVisible(popButton('Ana'))));
	assert.ok(await ben.evaluate(() =>
		window.__hywtTest.room().streams.watchers.size === 1), 'no new stream');
	assert.equal(await active(ben), 'Bring back Ana\'s screen', 'focus went to the chip');
	await ben.keyboard.press('Enter');
	await closed(win);
	await backOnStage(ben);
	assert.equal(await active(ben), 'Pop out Ana\'s screen');
	// The window's own button does the same.
	const again = await popOut(ben);
	await again.click('[aria-label="Bring back Ana\'s screen"]', {force: true}).catch(() => {});
	await closed(again);
	await backOnStage(ben);
});

scene('closing or reloading the window brings the screen back', async () => {
	const {ben} = await pair();
	const first = await popOut(ben);
	await first.close();
	await backOnStage(ben);
	const second = await popOut(ben);
	await second.evaluate(() => location.reload()).catch(() => {});
	await closed(second);
	await backOnStage(ben);
});

scene('the window closes with the share, and with leaving the room', async () => {
	const {ana, ben} = await pair();
	const win = await popOut(ben);
	await ana.click('#tool-screen');
	await closed(win);
	await ben.waitForSelector('#stage-back .chip', {state: 'detached'});
	await ana.click('#tool-screen');
	await ben.waitForSelector('#grid .tile canvas:not([hidden])');
	const next = await popOut(ben);
	await ben.click('#room-leave');
	await closed(next);
});

scene('a blocked window leaves the screen where it is, with a word why', async () => {
	const {ben} = await pair();
	await ben.evaluate(() => {
		window.open = () => null;
	});
	await ben.click(popButton('Ana'), {force: true});
	await ben.waitForFunction(() => /blocked the window/.test(document.body.textContent));
	assert.equal(await ben.locator('#grid .tile').count(), 1);
	assert.equal(await ben.locator('#stage-back .chip').count(), 0);
});

scene('a window whose page is slow keeps the tile, one at a time, and so does one that fails',
	async () => {
		const {ben} = await pair({rough: ['errors']});
		let release, asked = 0;
		const held = new Promise((resolve) => {
			release = resolve;
		});
		await ben.context().route('**/popout.html', async (route) => {
			asked++;
			await held;
			await route.continue();
		});
		const opening = ben.context().waitForEvent('page');
		await ben.click(popButton('Ana'), {force: true});
		await ben.click(popButton('Ana'), {force: true});
		await sleep(500);
		assert.equal(await ben.locator('#grid .tile').count(), 1);
		assert.equal(await ben.locator('#stage-back .chip').count(), 0);
		release();
		const win = await opening;
		await ben.waitForSelector(chip('Ana'));
		assert.equal(asked, 1, 'one window');
		await win.close();
		await backOnStage(ben);
		await ben.context().unroute('**/popout.html');
		await ben.context().route('**/popout.html', (route) => route.abort());
		const failing = ben.context().waitForEvent('page');
		await ben.click(popButton('Ana'), {force: true});
		// The browser's error page takes no orders from the page that opened it (the server's
		// Cross-Origin-Opener-Policy cuts the two apart), so the window stays for the person to
		// close. The page lets it go: the tile stays, and Pop out opens another.
		const broken = await failing;
		await broken.waitForURL(/^chrome-error:/);
		await sleep(500);
		assert.equal(await ben.locator('#grid .tile').count(), 1);
		assert.equal(await ben.locator('#stage-back .chip').count(), 0);
		await broken.close();
		await ben.context().unroute('**/popout.html');
		await (await popOut(ben)).close();
		await backOnStage(ben);
	});

scene('chips keep clear of the tiles, rest only over them, and stay under the focus', async () => {
	const {ben, code} = await pair();
	const cal = await visit({hash: code, init: fakeTabWithSound});
	await join(cal.page, 'Cal');
	await cal.page.click('#tool-screen');
	await ben.waitForFunction(() => document.querySelectorAll('.tile canvas:not([hidden])').length === 2);
	const win = await popOut(ben, 'Ana');
	await ben.hover('#grid .tile');
	await opacity(ben, '#grid .tile .tile-bar', 1);
	const meets = () => ben.evaluate(() => {
		const a = document.querySelector('#stage-back .chip').getBoundingClientRect();
		return [...document.querySelectorAll('#grid .tile-bar button, #grid .tile-name')]
			.some((node) => {
				const b = node.getBoundingClientRect();
				return b.width > 0 && a.left < b.right && b.left < a.right
					&& a.top < b.bottom && b.top < a.bottom;
			});
	});
	await sleep(700);
	assert.equal(await meets(), false);
	// Focus on another screen's control stays put while this one comes back.
	await ben.focus(popButton('Cal'));
	await win.close();
	await backOnStage(ben, 2);
	assert.equal(await active(ben), 'Pop out Cal\'s screen');
	const again = await popOut(ben, 'Ana');
	await ben.evaluate(() => document.activeElement.blur());
	await ben.mouse.move(300, 300);
	await opacity(ben, '#stage-back .chip', 0);
	// The pointer on the chip keeps the overlays, and so does the keyboard's focus.
	await ben.mouse.move(5, 5);
	await ben.hover(chip('Ana'));
	await sleep(3200);
	await opacity(ben, '#stage-back .chip', 1);
	await ben.mouse.move(300, 300);
	await ben.focus(chip('Ana'));
	await ben.keyboard.press('Shift');
	await sleep(3200);
	await opacity(ben, '#stage-back .chip', 1);
	// With no tile left on the stage, the chips stay.
	const both = await popOut(ben, 'Cal');
	await ben.evaluate(() => document.activeElement.blur());
	await ben.mouse.move(400, 300);
	await sleep(3200);
	await opacity(ben, '#stage-back .chip', 1);
	await again.close();
	await both.close();
	await backOnStage(ben, 2);
});

scene('the window rests by its own pointer, follows the theme, and keeps its screen on',
	async () => {
		const {ben} = await pair();
		await ben.context().addInitScript(() => {
			window.__locks = {asked: 0, released: 0};
			Object.defineProperty(navigator, 'wakeLock', {configurable: true, value: {
				request: async () => {
					window.__locks.asked++;
					return {released: false, addEventListener() {}, release: async () => {
						window.opener?.postMessage('released', location.origin);
					}};
				},
			}});
		});
		await ben.evaluate(() => {
			window.__released = 0;
			window.addEventListener('message', (event) => {
				if (event.data === 'released') window.__released++;
			});
		});
		const win = await popOut(ben);
		await win.waitForFunction(() => window.__locks && window.__locks.asked > 0);
		await win.mouse.move(200, 100);
		await opacity(win, '.tile-name', 1);
		await win.waitForSelector('body.idle');
		await opacity(win, '.tile-name', 0);
		assert.equal(await win.evaluate(() => getComputedStyle(document.body).cursor), 'none');
		await win.mouse.move(210, 110);
		await opacity(win, '.tile-name', 1);
		await ben.evaluate(() => window.hywtTheme.set('solarized-light'));
		await win.waitForFunction(() => document.documentElement.dataset.theme === 'solarized-light');
		await win.close();
		await backOnStage(ben);
	});

scene('a phone has no pop out', async () => {
	const {ben} = await pair({touch: true});
	assert.equal(await ben.locator(popButton('Ana')).count(), 1);
	await ben.locator('.tile-view').tap();
	assert.equal(await ben.locator(popButton('Ana')).isVisible(), false);
});

scene('a rejoin as a new member plays on in the same window, with the same zoom', async () => {
	const {ben} = await pair();
	const win = await popOut(ben);
	await win.locator('.tile-view').focus();
	await win.keyboard.press('Equal');
	await win.waitForFunction(() => document.querySelector('.tile-zoom').textContent === '125%');
	const me = () => ben.evaluate(() => window.__hywtTest.room().me);
	const was = await me();
	// A place the server no longer knows: the page joins again as someone new.
	await ben.evaluate(() => {
		const {net} = window.__hywtTest.room();
		net.welcome = {...net.welcome, resume: 'A'.repeat(net.welcome.resume.length)};
		net.socket.close();
	});
	await ben.waitForFunction((old) => window.__hywtTest.room().me !== old
		&& window.__hywtTest.room().connection === 'open', was, {timeout: 60000});
	await win.waitForSelector('.tile canvas:not([hidden])');
	assert.equal(win.isClosed(), false);
	assert.equal(await win.textContent('.tile-zoom'), '125%');
	assert.ok(await moves(win), 'the picture moves');
	assert.equal(await ben.locator('#stage-back .chip').count(), 1);
	await win.close();
	await backOnStage(ben);
});

scene('a window on a hidden page keeps its picture and words current', async () => {
	const {ana, ben} = await pair();
	const win = await popOut(ben);
	// Playwright never hides a page: this one says it is hidden and draws no more frames.
	await ben.evaluate(() => {
		Object.defineProperty(document, 'hidden', {configurable: true, get: () => true});
		Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'hidden'});
		window.requestAnimationFrame = () => 0;
		document.dispatchEvent(new window.Event('visibilitychange'));
	});
	await sleep(11000);
	assert.ok(await moves(win), 'the picture moves');
	await ana.evaluate(() => window.__hywtTest.room().rename('Anna'));
	await win.waitForFunction(() => document.title === 'Anna\'s screen · Hey Y\'all Watch This');
	assert.equal(await win.textContent('.tile-label'), 'Anna');
});

scene('hiding the screen closes its window, and leaving gives its wake lock back', async () => {
	const {ben} = await pair();
	await ben.context().addInitScript(() => {
		Object.defineProperty(navigator, 'wakeLock', {configurable: true, value: {
			request: async () => ({released: false, addEventListener() {}, release: async () => {
				window.opener?.postMessage('released', location.origin);
			}}),
		}});
	});
	await ben.evaluate(() => {
		window.__released = 0;
		window.addEventListener('message', (event) => {
			if (event.data === 'released') window.__released++;
		});
	});
	const win = await popOut(ben);
	await ben.locator('.person [aria-label="Hide Ana\'s screen"]').click({force: true});
	await closed(win);
	await ben.waitForSelector('#stage-back .chip', {state: 'detached'});
	await ben.waitForFunction(() => window.__released === 1);
});

// What on the stage lies over what it should keep clear of, in words.
const overlaps = (page) => page.evaluate(() => {
	const boxes = (selector) => [...document.querySelectorAll(selector)]
		.map((node) => [node, node.getBoundingClientRect()]).filter(([, box]) => box.width > 0);
	const meet = (a, b) => a.left < b.right - .5 && b.left < a.right - .5
		&& a.top < b.bottom - .5 && b.top < a.bottom - .5;
	const chips = boxes('#stage .chip');
	const words = boxes('#grid .tile-bar > *, #grid .tile-corner-reset, #grid .tile-name, '
		+ '#grid .tile-badges > *');
	const said = [];
	const name = (node) => node.getAttribute('aria-label') || node.className || node.id;
	chips.forEach(([chip, box], at) => {
		for (const [other, its] of [...chips.slice(at + 1), ...words]) {
			if (meet(box, its)) said.push(`${name(chip)} over ${name(other)}`);
		}
	});
	const inside = document.querySelectorAll('#grid .tile-frame');
	for (const frame of inside) {
		const edge = frame.getBoundingClientRect();
		for (const node of frame.querySelectorAll('.tile-bar button, .tile-badges > *')) {
			const box = node.getBoundingClientRect();
			if (box.width && (box.left < edge.left - .5 || box.right > edge.right + .5)) {
				said.push(`${name(node)} is cut off`);
			}
		}
	}
	return said;
});

scene('chips, Reset zoom, and tile words keep clear at 360 and 1440 wide, in forced colors too',
	async () => {
		const {ben, code} = await pair({viewport: {width: 1440, height: 900}});
		for (const who of ['Cal', 'Dee']) {
			const next = await visit({hash: code, init: fakeTabWithSound});
			await join(next.page, who);
			await next.page.click('#tool-screen');
		}
		await ben.waitForFunction(() =>
			document.querySelectorAll('.tile canvas:not([hidden])').length === 3);
		const win = await popOut(ben, 'Ana');
		await ben.locator('.person [aria-label="Hide Dee\'s screen"]').click({force: true});
		await ben.waitForSelector('#stage-hidden:not([hidden])');
		await ben.locator('#grid .tile-view').focus();
		await ben.keyboard.press('Equal');
		for (const viewport of [{width: 1440, height: 900}, {width: 360, height: 700}]) {
			await ben.setViewportSize(viewport);
			await sleep(800);
			assert.deepEqual(await overlaps(ben), [], `${viewport.width} wide`);
		}
		await ben.setViewportSize({width: 1440, height: 900});
		await ben.click('#tool-full');
		await ben.waitForFunction(() => !!document.fullscreenElement);
		await sleep(800);
		assert.deepEqual(await overlaps(ben), [], 'full screen');
		await ben.evaluate(() => document.exitFullscreen());
		await ben.waitForFunction(() => !document.fullscreenElement);
		// With forced colors, every new thing over a picture keeps an edge, and focus its ring.
		await ben.emulateMedia({forcedColors: 'active'});
		await win.emulateMedia({forcedColors: 'active'});
		const edges = (page, selector) => page.$$eval(selector, (nodes) =>
			nodes.map((node) => parseFloat(getComputedStyle(node).borderTopWidth)));
		for (const selector of ['#grid .tile-zoom', '#grid .tile-reset', '#stage-back .chip',
			'#stage-hidden']) {
			assert.ok((await edges(ben, selector)).every((width) => width >= 1), selector);
		}
		await ben.locator('#grid .tile-view').focus();
		await ben.keyboard.press('Shift');
		assert.equal(await ben.$eval('#grid .tile-view', (node) =>
			getComputedStyle(node, '::after').outlineStyle), 'solid');
		await win.locator('.tile-view').focus();
		await win.keyboard.press('Shift');
		assert.equal(await win.$eval('.tile-view', (node) =>
			getComputedStyle(node, '::after').outlineStyle), 'solid');
		// Both of the ring's colors, or it can't be seen over every picture.
		assert.notEqual(await win.$eval('.tile-view', (node) =>
			getComputedStyle(node, '::after').boxShadow), 'none');
		await win.close();
		await backOnStage(ben, 2).catch(() => {});
	});

scene('a popped-out screen that ends leaves the focus where the person is typing', async () => {
	const {ana, ben} = await pair();
	const win = await popOut(ben);
	await win.locator('.tile-view').focus();
	await ben.focus('#chat-input');
	await ana.click('#tool-screen');
	await closed(win);
	await ben.waitForSelector('#stage-back .chip', {state: 'detached'});
	assert.equal(await active(ben), 'Message the room');
});

scene('a rename relabels the window\'s buttons and the tile\'s', async () => {
	const {ana, ben} = await pair();
	const win = await popOut(ben);
	await ana.evaluate(() => window.__hywtTest.room().rename('Anna'));
	await win.waitForSelector('[aria-label="Bring back Anna\'s screen"]', {state: 'attached'});
	await win.close();
	await backOnStage(ben);
	assert.equal(await ben.locator(popButton('Anna')).count(), 1);
});

scene('a zoomed picture at rest hides the pointer, in full screen and in a window', async () => {
	const {ben} = await pair();
	const cursor = (page) => page.$eval('.tile-view', (node) => getComputedStyle(node).cursor);
	const win = await popOut(ben);
	await win.locator('.tile-view').focus();
	await win.keyboard.press('Equal');
	await win.waitForSelector('body.idle');
	assert.equal(await cursor(win), 'none');
	await win.close();
	await backOnStage(ben);
	await ben.click('#tool-full');
	await ben.waitForFunction(() => !!document.fullscreenElement);
	await ben.waitForSelector('#room.idle');
	assert.equal(await cursor(ben), 'none');
});

scene('at 360 wide nothing in a zoomed tile\'s bar lies over anything else in it', async () => {
	for (const touch of [false, true]) {
		const {ben} = await pair({viewport: {width: 360, height: 700}, touch});
		await ben.locator('.tile-view').focus();
		await ben.keyboard.press('Equal');
		await sleep(700);
		const said = await ben.evaluate(() => {
			const parts = [...document.querySelectorAll('.tile-bar button, .tile-bar input, '
				+ '.tile-bar .volume-value')].map((node) => [node.getAttribute('aria-label')
				|| node.className || node.type, node.getBoundingClientRect()])
				.filter(([, box]) => box.width > 0);
			const frame = document.querySelector('.tile-frame').getBoundingClientRect();
			const wrong = [];
			parts.forEach(([name, a], at) => {
				if (a.left < frame.left - .5 || a.right > frame.right + .5 || a.top < frame.top - .5
					|| a.bottom > frame.bottom + .5) wrong.push(`${name} is cut off`);
				for (const [other, b] of parts.slice(at + 1)) {
					if (a.left < b.right - .5 && b.left < a.right - .5 && a.top < b.bottom - .5
						&& b.top < a.bottom - .5) wrong.push(`${name} over ${other}`);
				}
			});
			return wrong;
		});
		assert.deepEqual(said, [], touch ? 'touch' : 'mouse');
	}
});

// Ben watches the screens of `names`, Ana first.
const several = async (names, options = {}) => {
	const {ana, ben, code} = await pair(options);
	const sharers = {Ana: ana};
	for (const who of names.slice(1)) {
		const next = await visit({hash: code, init: fakeTabWithSound});
		await join(next.page, who);
		await next.page.click('#tool-screen');
		await watches(ben, who);
		sharers[who] = next.page;
	}
	await ben.waitForFunction((count) =>
		document.querySelectorAll('.tile canvas:not([hidden])').length === count, names.length);
	return {ben, sharers};
};
// A place the server no longer knows: the page joins again as someone new.
const rejoin = async (page) => {
	const was = await page.evaluate(() => window.__hywtTest.room().me);
	await page.evaluate(() => {
		const {net} = window.__hywtTest.room();
		net.welcome = {...net.welcome, resume: 'A'.repeat(net.welcome.resume.length)};
		net.socket.close();
	});
	await page.waitForFunction((old) => window.__hywtTest.room().me !== old
		&& window.__hywtTest.room().connection === 'open', was, {timeout: 60000});
};
// Whether every tile on the stage is in the grid at a size, `count` of them.
const onStage = (page, count) => page.waitForFunction((wanted) => {
	const tiles = [...document.querySelectorAll('#grid .tile')];
	return tiles.length === wanted && tiles.every((tile) =>
		tile.getBoundingClientRect().width > 100 && !!tile.style.width);
}, count, {timeout: 10000});

scene('a rejoin as a new member puts the new tiles on the stage, with focus where it was',
	async () => {
		const {ben} = await several(['Ana', 'Cal']);
		await ben.focus(popButton('Cal'));
		await rejoin(ben);
		await onStage(ben, 2);
		assert.equal(await active(ben), 'Pop out Cal\'s screen');
		const win = await popOut(ben, 'Ana');
		await ben.focus(popButton('Cal'));
		await rejoin(ben);
		await onStage(ben, 1);
		assert.equal(await active(ben), 'Pop out Cal\'s screen');
		assert.equal(await ben.locator('#stage-back .chip').count(), 1);
		await win.close();
		await backOnStage(ben, 2);
	});

scene('going into and out of full screen keeps focus on the tile it was on', async () => {
	const {ben} = await pair();
	await ben.focus('.tile-view');
	await ben.keyboard.press('Equal');
	const where = () => ben.evaluate(() => document.activeElement.className);
	const full = async (on) => {
		await ben.evaluate((wanted) => (wanted ? document.getElementById('tool-full').click()
			: document.exitFullscreen()), on);
		await ben.waitForFunction((wanted) => !!document.fullscreenElement === wanted
			&& document.getElementById('room').classList.contains('immersive') === wanted, on);
		await sleep(300);
	};
	// A control of the tile's bar, which full screen takes away.
	await ben.focus('.tile-reset');
	await full(true);
	assert.equal(await where(), 'tile-view');
	// Reset zoom on its own, which leaving full screen takes away.
	await ben.focus('.tile-corner-reset');
	await full(false);
	assert.equal(await where(), 'tile-view');
});

scene('showing hidden screens by key leaves focus on a returned tile\'s Pop out', async () => {
	const {ben} = await pair();
	await ben.locator('.person [aria-label="Hide Ana\'s screen"]').click({force: true});
	await ben.focus('#stage-hidden');
	await ben.keyboard.press('Enter');
	await ben.waitForSelector('#grid .tile');
	assert.equal(await active(ben), 'Pop out Ana\'s screen');
});

scene('a chip that goes with the focus on it passes it to the chip after it', async () => {
	const {ben, sharers} = await several(['Ana', 'Cal', 'Dee']);
	for (const who of ['Ana', 'Cal', 'Dee']) await popOut(ben, who);
	await ben.focus(chip('Cal'));
	await sharers.Cal.click('#tool-screen');
	await ben.waitForSelector(chip('Cal'), {state: 'detached'});
	assert.equal(await active(ben), 'Bring back Dee\'s screen');
});

scene('a rename relabels the tile\'s Hide and volume', async () => {
	const {ana, ben} = await pair();
	await ana.evaluate(() => window.__hywtTest.room().rename('Anna'));
	await ben.waitForSelector(popButton('Anna'), {state: 'attached'});
	for (const label of ['Hide Anna\'s screen', 'Mute Anna\'s screen', 'Volume of Anna\'s screen']) {
		assert.equal(await ben.locator(`.tile [aria-label="${label}"]`).count(), 1, label);
	}
});

scene('the words of a zoom do not follow the tile into a window from the page\'s timer',
	async () => {
		const {ben} = await pair();
		// Room to pop out before the words are said.
		await ben.evaluate(() => {
			const real = window.setTimeout.bind(window);
			window.setTimeout = (run, ms, ...rest) => real(run, ms === 500 ? 4000 : ms, ...rest);
		});
		await ben.focus('.tile-view');
		await ben.keyboard.press('Equal');
		const win = await popOut(ben);
		await sleep(4500);
		assert.equal(await win.textContent('.tile-live'), '');
	});

// What in a tile's words and controls lies over something else in it, or past its frame.
const crowded = (page) => page.evaluate(() => {
	const said = [];
	for (const frame of document.querySelectorAll('#grid .tile-frame')) {
		const edge = frame.getBoundingClientRect();
		const parts = [...frame.querySelectorAll('.tile-name, .tile-badges > *, .tile-bar button, '
			+ '.tile-bar input, .tile-bar .volume-value')].map((node) =>
			[node.getAttribute('aria-label') || node.className, node.getBoundingClientRect()])
			.filter(([, box]) => box.width > 0);
		parts.forEach(([name, a], at) => {
			if (a.left < edge.left - .5 || a.right > edge.right + .5 || a.top < edge.top - .5
				|| a.bottom > edge.bottom + .5) said.push(`${name} is cut off`);
			for (const [other, b] of parts.slice(at + 1)) {
				if (a.left < b.right - .5 && b.left < a.right - .5 && a.top < b.bottom - .5
					&& b.top < a.bottom - .5) said.push(`${name} over ${other}`);
			}
		});
	}
	return said;
});

scene('four screens at 360 wide: no tile\'s bar covers its name or zoom, above a chip too',
	async () => {
		const {ben} = await several(['Ana', 'Cal', 'Dee', 'Eve']);
		await ben.setViewportSize({width: 360, height: 700});
		await sleep(500);
		for (const view of await ben.locator('#grid .tile-view').all()) {
			await view.focus();
			await ben.keyboard.press('Equal');
		}
		await sleep(700);
		assert.deepEqual(await crowded(ben), [], 'four');
		assert.equal(await ben.locator('#grid .tile-bar [aria-label^="Mute"]').first().isVisible(),
			true, 'mute stays');
		const win = await popOut(ben, 'Ana');
		await sleep(700);
		// Shorter windows too, for smaller tiles: other fonts make the toolbar taller. Under about
		// 620 the tiles can be too short to hold a name, a bar, and a chip at all.
		for (const height of [700, 660, 620]) {
			await ben.setViewportSize({width: 360, height});
			await sleep(700);
			assert.deepEqual(await crowded(ben), [], `three above a chip, ${height} tall`);
		}
		await win.close();
	});

scene('a window gone to another site leaves zoom, notes, and the share\'s end working', async () => {
	// Without WebRTC a watch goes through the relay, which puts a badge with a note on the tile.
	const noRtc = () => { delete window.RTCPeerConnection; };
	const {ana, ben} = await pair({init: `(${noRtc})();`, rough: ['errors', 'files']});
	const win = await popOut(ben);
	await win.locator('.tile-view').focus();
	await win.keyboard.press('Equal');
	await win.locator('.relay-badge').hover({force: true});
	await win.waitForSelector('#tip:not([hidden])');
	// The same server by another name is another origin.
	const other = server.url.includes('127.0.0.1') ? server.url.replace('127.0.0.1', 'localhost')
		: server.url.replace('localhost', '127.0.0.1');
	await win.goto(`${other}popout.html`).catch(() => {});
	await backOnStage(ben);
	await ben.locator('#grid .relay-badge').hover({force: true});
	await ben.waitForSelector('#tip:not([hidden])');
	await ben.mouse.move(0, 0);
	await ben.focus('.tile-view');
	await ben.keyboard.press('Equal');
	await ben.waitForFunction(() => document.querySelector('.tile [aria-live]').textContent === '156%');
	await ana.click('#tool-screen');
	await ben.waitForSelector('.tile', {state: 'detached'});
	await ben.waitForSelector('#stage-empty:not([hidden])');
	await win.close();
});

// A shared picture of another shape than the usual 16x9.
const shaped = (width, height) => {
	navigator.mediaDevices.getDisplayMedia = async () => {
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const pen = canvas.getContext('2d');
		let step = 0;
		setInterval(() => {
			pen.fillStyle = `hsl(${step++ % 360} 70% 40%)`;
			pen.fillRect(0, 0, width, height);
		}, 33);
		return canvas.captureStream(30);
	};
};

scene('a short, narrow tile keeps every control inside it, zoomed or not', async () => {
	// Portrait, square, and 4 by 3: from about 85 to 270 pixels wide at these heights.
	for (const [width, height] of [[720, 1280], [900, 900], [1024, 768]]) {
		const ana = await visit({init: `(${shaped})(${width}, ${height});`});
		const code = await create(ana.page, 'Ana');
		const {page: ben} = await visit({hash: code});
		await join(ben, 'Ben');
		await ana.page.click('#tool-screen');
		await watches(ben, 'Ana');
		await ben.waitForSelector('.tile canvas:not([hidden])');
		let seen = 0;
		for (let tall = 390; tall >= 270; tall -= 10) {
			await ben.setViewportSize({width: 1280, height: tall});
			await sleep(150);
			const frame = await ben.locator('.tile-frame').boundingBox();
			// Under 80 wide or 130 tall a tile has no room for its bar and its zoom level both.
			if (frame.height > 200 || frame.width < 80 || frame.height < 130) continue;
			for (const zoomed of [false, true]) {
				await ben.focus('.tile-view');
				await ben.keyboard.press(zoomed ? 'Equal' : 'Digit0');
				await sleep(150);
				const said = (await crowded(ben)).filter((words) => !words.startsWith('tile-name'));
				assert.deepEqual(said, [], `${Math.round(frame.width)}x${Math.round(frame.height)} `
					+ `zoomed ${zoomed}`);
				seen++;
			}
		}
		assert.ok(seen > 0, `a short tile was seen for ${width}x${height}`);
	}
});

scene('leaving a tile\'s full screen into a short tile keeps focus on the tile', async () => {
	const {ben} = await pair({viewport: {width: 1280, height: 300}});
	assert.ok((await ben.locator('.tile-frame').boundingBox()).height <= 200);
	await ben.locator('.tile [aria-label="Only this screen, full screen"]').click({force: true});
	await ben.waitForFunction(() => !!document.fullscreenElement);
	await ben.locator('.tile input[type="range"]').focus();
	await ben.evaluate(() => document.exitFullscreen());
	await ben.waitForFunction(() => !document.fullscreenElement);
	await sleep(700);
	assert.equal(await ben.evaluate(() => document.activeElement.className), 'tile-view');
});

scene('showing hidden screens by key, with no hover, leaves focus on the picture', async () => {
	const {ben} = await pair({touch: true});
	await ben.locator('.person [aria-label="Hide Ana\'s screen"]').click({force: true});
	await ben.focus('#stage-hidden');
	await ben.keyboard.press('Enter');
	await ben.waitForSelector('#grid .tile');
	assert.equal(await ben.evaluate(() => document.activeElement.className), 'tile-view');
});
