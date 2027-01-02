// Focus mode over marks and motion (specs/008-focus-mode/spec.md): what its switches hide on a
// shared screen, and how the page keeps still. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeTabWithSound, join, launch, person, sleep, startServer, watches,
} = require('./helpers.cjs');

let server, browser;
const open = [];
before(async () => {
	server = await startServer();
	browser = await launch();
});
after(() => closeAll(browser, server));

const visit = async (options = {}) => {
	const visitor = await person(browser, options.hash ? `${server.url}#${options.hash}`
		: server.url, options);
	open.push(visitor);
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

const THEIRS = '.tile:not(.mine)', MINE = '.tile.mine';
// Ana shares, and Ben and Cy watch.
const room = async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const others = [];
	for (const name of ['Ben', 'Cy']) {
		const other = await visit({hash: code});
		await join(other.page, name);
		others.push(other.page);
	}
	await ana.page.click('#tool-screen');
	for (const page of others) {
		await watches(page, 'Ana');
		await page.waitForSelector(`${THEIRS} .tile-bar .mark-draw:not([hidden])`, {state: 'attached'});
	}
	await ana.page.waitForSelector(`${MINE} .tile-bar .mark-draw:not([hidden])`, {state: 'attached'});
	return {ana: ana.page, ben: others[0], cy: others[1]};
};
const focusOn = (page, ...names) => page.evaluate(async (on) => {
	const {NAMES, focusMode} = await import('/js/focus.js');
	for (const name of NAMES) focusMode.set(name, on.includes(name));
}, names);

const spot = async (page, tile, u, v) => {
	const box = await page.locator(`${tile} canvas, ${tile} video`).first().boundingBox();
	return {x: box.x + box.width * u, y: box.y + box.height * v};
};
const click = async (page, tile, u, v) => {
	const at = await spot(page, tile, u, v);
	await page.mouse.click(at.x, at.y);
};
// A kept line, drawn in `tile`, with Draw left on.
const stroke = async (page, tile, v) => {
	const button = `${tile} .tile-bar .mark-draw[aria-pressed="false"]`;
	if (await page.locator(button).count()) {
		await page.click(`${tile} .tile-bar .mark-draw`);
		await page.click(`${tile} .tile-bar .mark-keep`);
	}
	const at = await spot(page, tile, .2, v);
	await page.mouse.move(at.x, at.y);
	await page.mouse.down();
	const to = await spot(page, tile, .6, v);
	await page.mouse.move(to.x, to.y, {steps: 5});
	await sleep(70);
	await page.mouse.up();
};
// Waits for `lines` lines and `points` points in `tile` (either may be null: not asked).
const has = (page, tile, lines, points) => page.waitForFunction(([selector, l, p]) => {
	const node = document.querySelector(selector);
	return !!node && (l === null || node.querySelectorAll('.tile-marks g').length === l)
		&& (p === null || node.querySelectorAll('.marks-point').length === p);
}, [tile, lines, points]);
const labels = (page, tile) => page.evaluate((selector) =>
	[...document.querySelector(selector).querySelectorAll('.marks-label')]
		.filter((label) => !label.hidden).map((label) => label.textContent).sort(), tile);
// What shows now, once what was sent has had time to come.
const shows = async (page, tile) => {
	await sleep(400);
	return page.evaluate((selector) => {
		const node = document.querySelector(selector);
		return [node.querySelectorAll('.tile-marks g').length,
			node.querySelectorAll('.marks-point').length];
	}, tile);
};

scene('with ripples quiet another\'s point shows nowhere on your page, and yours does', async () => {
	const {ana, ben, cy} = await room();
	await focusOn(ben, 'ripples');
	await focusOn(ana, 'ripples');
	const look = async (where, tile) => {
		await click(cy, THEIRS, .3, .4);
		await has(cy, THEIRS, null, 1);
		assert.deepEqual(await shows(where, tile), [0, 0], 'no ring');
		assert.deepEqual(await labels(where, tile), [], 'no name');
		await has(cy, THEIRS, null, 0);
	};
	await look(ben, THEIRS);
	await look(ana, MINE);
	await ben.click('#tool-full');
	await ben.waitForSelector('.room.immersive');
	await look(ben, THEIRS);
	await click(ben, THEIRS, .5, .5);
	await has(ben, THEIRS, null, 1);
	assert.deepEqual(await labels(ben, THEIRS), ['You']);
	await has(cy, THEIRS, null, 1);
	assert.deepEqual(await labels(cy, THEIRS), ['Ben'], 'everyone else sees it');
	// The controls go while the pointer rests, so the button is pressed in the page.
	await ben.evaluate(() => document.getElementById('tool-full').click());
	await ben.waitForSelector('.room:not(.immersive)');
	const [win] = await Promise.all([ben.context().waitForEvent('page'),
		ben.click('[aria-label="Pop out Ana\'s screen"]', {force: true})]);
	await win.waitForSelector('.tile canvas:not([hidden])');
	await has(cy, THEIRS, null, 0);
	await look(win, '.tile');
	await click(cy, THEIRS, .3, .4);
	await has(cy, THEIRS, null, 1);
	await focusOn(ben);
	await has(win, '.tile', null, 1);
});

scene('lines are quieted alike, each switch leaving the other kind, and shown again after',
	async () => {
		const {ana, ben, cy} = await room();
		await focusOn(ben, 'drawings');
		await focusOn(ana, 'drawings');
		await stroke(cy, THEIRS, .3);
		await has(cy, THEIRS, 1, null);
		for (const [page, tile] of [[ben, THEIRS], [ana, MINE]]) {
			assert.deepEqual(await shows(page, tile), [0, 0]);
			assert.deepEqual(await labels(page, tile), []);
		}
		// Points still show with drawings quiet, and lines with ripples quiet.
		await click(ana, MINE, .5, .6);
		await has(ben, THEIRS, 0, 1);
		await stroke(ben, THEIRS, .5);
		await has(ben, THEIRS, 1, null);
		await has(cy, THEIRS, 2, null);
		assert.deepEqual(await labels(cy, THEIRS).then((all) => all.filter((each) => each !== 'Ana')),
			['Ben', 'You']);
		await focusOn(ana, 'ripples');
		await has(ana, MINE, 2, null);
		// The kept line drawn while it was quiet shows.
		await focusOn(ben);
		await has(ben, THEIRS, 2, null);
		// Clear all removes what is hidden from someone, too.
		await focusOn(ben, 'drawings');
		await has(ben, THEIRS, 1, null);
		await ana.click(`${MINE} .tile-bar .mark-clear-all`);
		await has(cy, THEIRS, 0, null);
		await focusOn(ben);
		assert.deepEqual(await shows(ben, THEIRS), [0, 0]);
	});

const note = (page) => page.evaluate(() => document.getElementById('stage-note').hidden ? ''
	: document.getElementById('stage-note-words').textContent);
const noteSays = (page, words) => page.waitForFunction((wanted) =>
	!document.getElementById('stage-note').hidden
	&& document.getElementById('stage-note-words').textContent === wanted, words);

scene('the note leaves out what is quieted, and does not show with both', async () => {
	const {ana, ben, cy} = await room();
	await ana.click('#tool-self');
	await stroke(ben, THEIRS, .3);
	await click(cy, THEIRS, .5, .6);
	await noteSays(ana, 'Ben and Cy are drawing on your screen');
	await focusOn(ana, 'drawings');
	await noteSays(ana, 'Cy is pointing at your screen');
	await focusOn(ana, 'ripples');
	await noteSays(ana, 'Ben is drawing on your screen');
	await focusOn(ana, 'ripples', 'drawings', 'notices');
	await ana.waitForSelector('#stage-note', {state: 'hidden'});
	await click(cy, THEIRS, .5, .6);
	await sleep(500);
	assert.equal(await note(ana), '');
	await focusOn(ana, 'notices');
	await noteSays(ana, 'Ben and Cy are drawing on your screen');
});

// Whether `selector`, or its `pseudo`, has a transition or an animation.
const moving = (page, selector, pseudo = null) => page.evaluate(([what, which]) => {
	const style = getComputedStyle(document.querySelector(what), which);
	return style.animationName !== 'none'
		|| style.transitionDuration.split(', ').some((each) => parseFloat(each) > 0);
}, [selector, pseudo]);
// The same of a toast made for the look, which goes at once.
const toastMoves = (page) => page.evaluate(() => {
	const node = document.createElement('div');
	node.className = 'toast';
	document.getElementById('toasts').append(node);
	const moves = getComputedStyle(node).animationName !== 'none';
	node.remove();
	return moves;
});
const ringMoves = async (page, tile, from) => {
	await click(from, THEIRS, .3, .4);
	await has(page, tile, null, 1);
	const moves = await moving(page, `${tile} .marks-ring`);
	await has(page, tile, null, 0);
	return moves;
};
// A line that is not kept, in the middle of its fading: its group's opacity as set.
const fading = async (page, tile, from) => {
	await from.click(`${THEIRS} .tile-bar .mark-draw[aria-pressed="false"]`);
	const at = await spot(from, THEIRS, .2, .7);
	await from.mouse.move(at.x, at.y);
	await from.mouse.down();
	await from.mouse.move(at.x + 60, at.y, {steps: 3});
	await sleep(70);
	await from.mouse.up();
	await from.click(`${THEIRS} .tile-bar .mark-draw[aria-pressed="true"]`);
	await has(page, tile, 1, null);
	// STAY_MS and then FADE_MS (marks-board.js): every value seen until it is gone.
	const seen = await page.evaluate((selector) => new Promise((resolve) => {
		const values = new Set();
		const look = () => {
			const group = document.querySelector(selector).querySelector('.tile-marks g');
			if (!group) return resolve([...values]);
			values.add(group.style.opacity);
			requestAnimationFrame(look);
		};
		look();
	}), tile);
	return seen.some((value) => value !== '');
};
const timedPoll = async (page) => {
	await page.fill('#chat-input', '/poll Snacks?');
	await page.press('#chat-input', 'Enter');
	await page.waitForSelector('#poll-dialog[open]');
	await page.locator('#poll-choices input').nth(0).fill('Yes');
	await page.locator('#poll-choices input').nth(1).fill('No');
	await page.click('.poll-time:has([value="5"]) span');
	await page.click('#poll-post');
	await page.waitForSelector('.chat-poll-count');
};
// The seconds the poll's countdown shows, several times over a few seconds.
const countdown = async (page) => {
	const seen = [];
	for (let turn = 0; turn < 4; turn++) {
		await sleep(700);
		const words = await page.textContent('.chat-poll-count');
		seen.push(Number(/closes in \d+:(\d\d)/.exec(words)[1]));
	}
	return seen;
};
const tens = (seen) => seen.every((second) => second % 10 === 0);

// Everything that moves, on Ben's page and the window Ana's screen is popped out into.
const looks = async (ben, win, cy, still) => {
	const words = still ? 'still' : 'moving';
	assert.equal(await toastMoves(ben), !still, `a toast: ${words}`);
	await ben.click('#room-settings');
	assert.equal(await moving(ben, '#settings-focus-chimes'), !still, `a switch: ${words}`);
	assert.equal(await moving(ben, '#settings-focus-chimes', '::after'), !still, `its knob: ${words}`);
	await ben.click('#settings-done');
	await ben.click('#tool-full');
	await ben.waitForSelector('.room.immersive');
	for (const panel of ['.toolbar', '.people']) {
		assert.equal(await moving(ben, `.room.immersive ${panel}`), !still, `${panel}: ${words}`);
	}
	await ben.evaluate(() => document.getElementById('tool-full').click());
	await ben.waitForSelector('.room:not(.immersive)');
	assert.equal(await ringMoves(win, '.tile', cy), !still, `a ring in the window: ${words}`);
	assert.equal(await fading(win, '.tile', cy), !still, `a line in the window: ${words}`);
};

const popOut = async (page) => {
	const [win] = await Promise.all([page.context().waitForEvent('page'),
		page.click('[aria-label="Pop out Ana\'s screen"]', {force: true})]);
	await win.waitForSelector('.tile canvas:not([hidden])');
	return win;
};
const attribute = (page) => page.evaluate(() => document.documentElement.hasAttribute('data-still'));

scene('with Motion on the room and its pop-out keep still, and move again with it off', async () => {
	const {ben, cy} = await room();
	await timedPoll(cy);
	await ben.waitForSelector('.chat-poll-count');
	const win = await popOut(ben);
	assert.ok(!tens(await countdown(ben)), 'by the second at first');
	await looks(ben, win, cy, false);
	await focusOn(ben, 'motion');
	assert.equal(await attribute(ben), true);
	assert.equal(await attribute(win), true, 'the window follows at once');
	await sleep(100);
	assert.ok(tens(await countdown(ben)), 'in steps of 10');
	await looks(ben, win, cy, true);
	// On the stage too.
	await win.close();
	await ben.waitForSelector(`#grid ${THEIRS} canvas:not([hidden])`);
	assert.equal(await ringMoves(ben, THEIRS, cy), false);
	assert.equal(await fading(ben, THEIRS, cy), false);
	// A window opened while it is on starts still.
	const again = await popOut(ben);
	assert.equal(await attribute(again), true);
	await focusOn(ben);
	assert.equal(await attribute(again), false);
	await again.close();
	await ben.waitForSelector(`#grid ${THEIRS} canvas:not([hidden])`);
	assert.equal(await fading(ben, THEIRS, cy), true);
	assert.ok(!tens(await countdown(ben)));
});

scene('with the computer asking for less motion the page keeps still with the switch off',
	async () => {
		const {ben, cy} = await room();
		await timedPoll(cy);
		await ben.waitForSelector('.chat-poll-count');
		const win = await popOut(ben);
		await ben.emulateMedia({reducedMotion: 'reduce'});
		await win.emulateMedia({reducedMotion: 'reduce'});
		assert.equal(await attribute(ben), false);
		await sleep(100);
		assert.ok(tens(await countdown(ben)));
		await looks(ben, win, cy, true);
		await ben.click('#room-settings');
		assert.equal(await ben.textContent('#settings-focus-motion-note'),
			'Your computer already asks for this.');
	});
