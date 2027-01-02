// The "Via Jordan" note on a screen a friend sends directly, where it came through TURN before
// (engine/friend.js). How a screen gets there is friend.test.cjs's; here a test says it has, by
// overriding the watch's `via`. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, join, launch, person, startServer, watches,
} = require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (hash = '') => {
	const visitor = await person(browser, hash ? `${server.url}#${hash}` : server.url);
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

const LONG = 'Anastasia Bartholomew-Castellano', FRIEND = 'Jordan Maximiliano Featherstones';
const TILE = '.tile:not(.mine)', VIA = '.tile-via';

// Ana shares, Ben watches, and Cy is the friend whose name Ben's tile is to say.
const trio = async (names = ['Ana', 'Ben', 'Cy']) => {
	const ana = await visit();
	const code = await create(ana.page, names[0]);
	const ben = await visit(code);
	await join(ben.page, names[1]);
	const cy = await visit(code);
	await join(cy.page, names[2]);
	await ana.page.click('#tool-screen');
	await watches(ben.page, names[0]);
	await ben.page.waitForSelector(`${TILE} canvas:not([hidden])`);
	return {ana: ana.page, ben: ben.page, cy: cy.page};
};
// Has Ben's watch say its screen comes through the member `name`, relayed or lowered besides.
const say = (page, name, {relayed = false, lowered = false} = {}) => page.evaluate(
	([who, both, small]) => {
		const room = window.__hywtTest.room();
		const friend = [...room.members.values()].find((member) => member.name === who);
		const watcher = [...room.streams.watchers.values()].find((each) => each.kind === 'screen');
		const put = (key, value) => Object.defineProperty(watcher, key,
			{configurable: true, get: () => value});
		put('via', friend ? friend.id : 0);
		put('relayed', both);
		put('lowered', small ? {what: 'small', height: 720, cause: 'computer'} : null);
	}, [name, relayed, lowered]);
const shows = (page, words) => page.waitForFunction((wanted) => {
	const node = document.querySelector('.tile:not(.mine) .tile-via')
		|| window.__popout?.document.querySelector('.tile-via');
	return !!node && (wanted ? !node.hidden && node.textContent === wanted : node.hidden);
}, words);
const box = (page, selector) => page.locator(selector).first().boundingBox();

scene('it names the friend at the top right, follows a rename, and never joins Relayed',
	async () => {
		const {ben, cy} = await trio();
		await shows(ben, '');
		await say(ben, 'Cy');
		await shows(ben, 'Via Cy');
		const note = await box(ben, `${TILE} ${VIA}`), frame = await box(ben, `${TILE} .tile-frame`);
		assert.ok(Math.abs(frame.x + frame.width - (note.x + note.width) - 8) < 2, 'at the right');
		assert.ok(note.y - frame.y < 20, 'at the top');
		const node = await ben.$eval(`${TILE} ${VIA}`, (via) => ({tab: via.tabIndex,
			focusable: via.hasAttribute('tabindex'), theme: via.dataset.theme,
			icons: via.querySelectorAll('svg').length}));
		assert.deepEqual(node, {tab: -1, focusable: false, theme: 'dark', icons: 0});
		await cy.evaluate(() => window.__hywtTest.room().rename('Cyrus'));
		await shows(ben, 'Via Cyrus');
		await say(ben, 'Cyrus', {relayed: true});
		await shows(ben, '');
		assert.equal(await ben.isVisible(`${TILE} .tile-relay`), true);
		await say(ben, 'Cyrus', {lowered: true});
		await shows(ben, 'Via Cyrus');
		const small = await box(ben, `${TILE} .lowered-badge`), via = await box(ben, `${TILE} ${VIA}`);
		assert.ok(small.x + small.width <= via.x, '720p is to its left');
		await say(ben, '');
		await shows(ben, '');
	});

scene('at 360 pixels two long names are cut short and keep clear of each other', async () => {
	const {ben} = await trio([LONG, 'Ben', FRIEND]);
	await ben.setViewportSize({width: 360, height: 740});
	for (const more of [{}, {lowered: true}]) {
		await say(ben, FRIEND, more);
		await shows(ben, `Via ${FRIEND}`);
		await ben.waitForFunction((small) => document.querySelector('.tile:not(.mine) .tile-frame')
			.classList.contains('lowered') === small, !!more.lowered);
		const name = await box(ben, `${TILE} .tile-name`), frame = await box(ben, `${TILE} .tile-frame`);
		const badges = await box(ben, `${TILE} .tile-badges`);
		assert.ok(name.x + name.width <= badges.x,
			`the name ends at ${name.x + name.width}, the note starts at ${badges.x}`);
		assert.ok(badges.x >= frame.x && badges.x + badges.width <= frame.x + frame.width);
		assert.ok(await ben.$eval(`${TILE} ${VIA}`, (via) => via.scrollWidth > via.clientWidth
			&& getComputedStyle(via).textOverflow === 'ellipsis'), 'cut with an ellipsis');
		assert.ok(await ben.$eval(`${TILE} .tile-label`, (label) => label.clientWidth > 20),
			'the name still says something');
	}
});

const opacity = (page, value, where = 'document') => page.waitForFunction(([wanted, place]) => {
	const doc = place === 'document' ? document : window.__popout.document;
	return Number(getComputedStyle(doc.querySelector('.tile-badges')).opacity) === wanted;
}, [value, where]);

scene('it fades with the other labels at rest, in the room, full screen, and a pop-out',
	async () => {
		const {ben} = await trio();
		await say(ben, 'Cy');
		await shows(ben, 'Via Cy');
		for (const full of [false, true]) {
			if (full) await ben.click('#tool-full');
			const view = await box(ben, `${TILE} .tile-view`);
			await ben.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
			await opacity(ben, 1);
			await ben.waitForSelector('#room.idle');
			await opacity(ben, 0);
			await ben.mouse.move(view.x + view.width / 2 + 5, view.y + view.height / 2 + 5);
			await opacity(ben, 1);
			await shows(ben, 'Via Cy');
		}
		await ben.evaluate(() => document.fullscreenElement && document.exitFullscreen());
		await ben.waitForSelector('.room.immersive', {state: 'detached'});
		const [popped] = await Promise.all([ben.context().waitForEvent('page'),
			ben.click('[aria-label="Pop out Ana\'s screen"]', {force: true})]);
		await popped.waitForSelector('.tile canvas:not([hidden])');
		await popped.waitForSelector(VIA);
		assert.equal(await popped.textContent(VIA), 'Via Cy');
		const fades = (value) => popped.waitForFunction((wanted) => Number(getComputedStyle(
			document.querySelector('.tile-badges')).opacity) === wanted, value);
		const view = await box(popped, '.tile-view');
		await popped.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
		await fades(1);
		await popped.waitForSelector('.popout.idle');
		await fades(0);
		await popped.mouse.move(view.x + view.width / 2 + 5, view.y + view.height / 2 + 5);
		await fades(1);
	});

// The words' contrast on their backing over a white and over a black picture, the worse of two.
const contrast = (page) => page.$eval(`${TILE} ${VIA}`, (via) => {
	const parse = (color) => {
		const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number);
		return {rgb: [r, g, b], a};
	};
	const light = (rgb) => rgb.map((value) => {
		const part = value / 255;
		return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
	}).reduce((sum, part, at) => sum + part * [0.2126, 0.7152, 0.0722][at], 0);
	const style = getComputedStyle(via), words = parse(style.color), back = parse(style.backgroundColor);
	return Math.min(...[0, 255].map((picture) => {
		const behind = back.rgb.map((value) => value * back.a + picture * (1 - back.a));
		const [low, high] = [light(words.rgb), light(behind)].sort((one, other) => one - other);
		return (high + 0.05) / (low + 0.05);
	}));
});

scene('it reads over any picture in every theme, with more contrast and forced colors', async () => {
	const {ben} = await trio();
	await say(ben, 'Cy');
	await shows(ben, 'Via Cy');
	const refused = [];
	ben.on('console', (message) => {
		if (/Content Security Policy/i.test(message.text())) refused.push(message.text());
	});
	const themes = await ben.evaluate(async () => {
		await import('/js/theme.js').catch(() => {});
		return [...document.querySelectorAll('[name="theme"]')].map((radio) => radio.value);
	});
	assert.equal(themes.length, 11);
	for (const [media, looks] of [[{}, themes], [{contrast: 'more'}, themes],
		[{forcedColors: 'active', contrast: 'no-preference'}, ['dark', 'solarized-light']]]) {
		await ben.emulateMedia({forcedColors: 'none', contrast: 'no-preference', ...media});
		for (const theme of looks) {
			await ben.evaluate((id) => window.hywtTheme.set(id), theme);
			const ratio = await contrast(ben);
			assert.ok(ratio >= 4.5, `${theme} ${JSON.stringify(media)}: ${ratio.toFixed(2)}`);
		}
	}
	assert.notEqual(await ben.$eval(`${TILE} ${VIA}`,
		(via) => getComputedStyle(via).borderTopStyle), 'none', 'an edge with forced colors');
	assert.deepEqual(refused, []);
});
