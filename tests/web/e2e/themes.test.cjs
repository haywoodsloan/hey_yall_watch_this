// Color themes (specs/011-color-themes/spec.md): the picker, what each theme colors, what is
// remembered and followed, and the parts that keep their own colors, driven through the page.

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {after, before, test} = require('node:test');
const {
	closeAll, create, join, launch, person, rgb, sleep, startServer, watches,
} = require('./helpers.cjs');

// The spec's two palette tables: id -> {name: hex}.
const PALETTES = (() => {
	const spec = readFileSync(path.join(__dirname, '../../../specs/011-color-themes/spec.md'), 'utf8');
	const themes = {};
	let columns = null;
	for (const line of spec.split(/\r?\n/)) {
		const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
		if (cells[0] === 'Theme' && (cells[1] === 'bg' || cells[1] === 'accent')) columns = cells;
		else if (!cells.length) columns = null;
		else if (columns && !cells[0].startsWith('---')) {
			const id = cells[0].toLowerCase().replace(/ /g, '-');
			themes[id] ||= {};
			columns.slice(1).forEach((name, index) => {
				themes[id][name] = cells[index + 1].replace(/`/g, '');
			});
		}
	}
	return themes;
})();
const IDS = Object.keys(PALETTES);
const hex = (color) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
// Dark's note-bg, which backs a sign, and Dark's text.
const BACKING = [38, 36, 32];
const DARK = PALETTES.dark;
const CLEAR = 'rgba(0, 0, 0, 0)';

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
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		const errors = open.flatMap((visitor) => visitor.errors);
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		assert.deepEqual(errors, [], 'no page threw');
	}
});

const choice = (id) => `.theme-choice[data-theme="${id}"]`;
const themeOf = (page) => page.evaluate(() => document.documentElement.dataset.theme);
const checked = (page) => page.evaluate(() => document.querySelector('[name="theme"]:checked').value);
const isOpen = (page) => page.evaluate(() => document.getElementById('settings-dialog').open);
// Applies a theme as another tab or the picker would.
const choose = (page, id) => page.evaluate((theme) => window.hywtTheme.set(theme), id);
const inRoom = async (name = 'Ana', options = {}) => {
	const visitor = await visit(options);
	await create(visitor.page, name);
	return visitor;
};
// A computed style of the first element `selector` names, or of its `pseudo`.
const style = (page, selector, props, pseudo = null) => page.evaluate(([what, names, which]) => {
	const computed = getComputedStyle(document.querySelector(what), which);
	return Object.fromEntries(names.map((name) => [name, computed.getPropertyValue(name)]));
}, [selector, props, pseudo]);
const fill = async (page, selector) =>
	(await style(page, selector, ['background-color']))['background-color'];

scene('Appearance is in Settings between You and Sound, with the themes in their groups', async () => {
	const {page} = await visit();
	const look = async () => {
		assert.deepEqual(await page.locator('.settings-title').allTextContents(),
			['You', 'Appearance', 'Sound', 'Focus', 'Streaming']);
		assert.deepEqual(await page.locator('.theme-picker legend').allTextContents(),
			['Calm', 'Editor', 'Colorful']);
		assert.equal(await page.locator('.theme-picker').getByRole('radio').count(), 11);
		assert.deepEqual(await page.locator('[name="theme"]').evaluateAll((radios) =>
			radios.map((radio) => radio.value)), IDS);
		assert.equal(await page.getByRole('group', {name: 'Calm'}).getByRole('radio',
			{name: 'Soft dark', exact: true}).count(), 1);
	};
	await page.click('#lobby-settings');
	await look();
	await page.click('#settings-done');
	await create(page, 'Ana');
	await page.click('#room-settings');
	await look();
});

scene('with nothing stored the page is Dark, also on a computer set to light', async () => {
	const {page} = await visit();
	await page.emulateMedia({colorScheme: 'light'});
	await page.reload();
	await page.click('#lobby-settings');
	assert.equal(await checked(page), 'dark');
	assert.equal(await themeOf(page), 'dark');
	assert.deepEqual(rgb(await fill(page, 'body')), hex(DARK.bg));
});

scene('each theme sets its palette at once, its arrows and scheme, and breaks no policy', async () => {
	const {page} = await inRoom('Ana', {init: `window.__violations = [];
		document.addEventListener('securitypolicyviolation',
			(event) => window.__violations.push(event.violatedDirective));`});
	await page.click('#room-settings');
	// A button whose colors ease, so a change that eased would read an in-between color.
	for (const id of [...IDS.slice(1), 'dark']) {
		const seen = await page.evaluate((theme) => {
			document.querySelector(`[name="theme"][value="${theme}"]`).click();
			const read = (node, name) => getComputedStyle(node).getPropertyValue(name);
			const root = document.documentElement;
			const names = ['bg', 'surface', 'raised', 'hover', 'border', 'text', 'muted', 'accent',
				'accent-strong', 'accent-ink', 'on', 'danger', 'danger-bg', 'edge'];
			return {
				palette: Object.fromEntries(names.map((name) => [name, read(root, `--${name}`).trim()])),
				button: [read(document.getElementById('settings-done'), 'background-color'),
					read(document.getElementById('tool-full'), 'background-color'),
					read(document.getElementById('tool-full'), 'color')],
				arrow: read(document.getElementById('settings-mic'), 'background-image'),
				scheme: read(root, 'color-scheme'),
				bar: document.querySelector('meta[name="theme-color"]').content,
				meta: document.querySelector('meta[name="color-scheme"]').content,
			};
		}, id);
		const {'control-border': edge, ...rest} = PALETTES[id];
		assert.deepEqual(seen.palette, {...rest, edge}, id);
		assert.deepEqual(seen.button.map(rgb), [hex(rest.accent), hex(rest.raised), hex(rest.text)], id);
		assert.ok(seen.arrow.includes(`%23${rest.muted.slice(1)}`), `${id}: ${seen.arrow}`);
		const scheme = id === 'solarized-light' ? 'light' : 'dark';
		assert.deepEqual([seen.scheme, seen.meta, seen.bar], [scheme, scheme, rest.bg], id);
	}
	assert.deepEqual(await page.evaluate(() => window.__violations), []);
});

scene('the chosen theme is marked, arrows move once however long held, and Enter stays', async () => {
	const {page} = await visit();
	await page.click('#lobby-settings');
	const marked = () => page.locator('.theme-choice').evaluateAll((labels) => labels.filter(
		(label) => getComputedStyle(label.querySelector('.icon')).visibility === 'visible')
		.map((label) => label.dataset.theme));
	assert.deepEqual(await marked(), ['dark']);
	// The last control under You.
	await page.focus('#settings-status-notes');
	await page.keyboard.press('Tab');
	assert.equal(await page.evaluate(() => document.activeElement.value), 'dark', 'the chosen one');
	const ring = await style(page, choice('dark'), ['outline-style', 'outline-width']);
	assert.deepEqual(ring, {'outline-style': 'solid', 'outline-width': '2px'});
	// The second keydown of a held key is a repeat.
	await page.keyboard.down('ArrowRight');
	await page.keyboard.down('ArrowRight');
	await page.keyboard.up('ArrowRight');
	assert.equal(await checked(page), 'soft-dark');
	assert.equal(await themeOf(page), 'soft-dark');
	assert.deepEqual(await marked(), ['soft-dark']);
	await page.keyboard.press('Enter');
	assert.ok(await isOpen(page));
	const at = () => page.evaluate(() => [...document.querySelectorAll(
		'button, input, select')].indexOf(document.activeElement));
	const first = await at();
	await page.keyboard.down('Tab');
	const second = await at();
	await page.keyboard.down('Tab');
	await page.keyboard.up('Tab');
	const third = await at();
	assert.ok(second > first && third > second, 'a held Tab still moves');
	await page.click('#settings-done');
	assert.equal(await themeOf(page), 'soft-dark', 'closing keeps it');
});

scene('after a reload the theme is in place before any module runs', async () => {
	const {page} = await visit();
	await choose(page, 'solarized-light');
	let held;
	await page.route('**/js/main.js', (route) => { held = route; });
	await page.reload({waitUntil: 'commit'});
	await page.waitForFunction(() => document.body && document.styleSheets.length > 0);
	assert.deepEqual(rgb(await fill(page, 'body')), hex(PALETTES['solarized-light'].bg));
	assert.ok(held, 'main.js was still held back');
	await held.continue();
});

scene('with storage refused the page loads, and a choice applies', async () => {
	const {page} = await visit({init: `Object.defineProperty(window, 'localStorage', {get() {
		throw new DOMException('refused', 'SecurityError');
	}});`});
	assert.equal(await themeOf(page), 'dark');
	await page.click('#lobby-settings');
	await page.click(choice('forest'));
	assert.deepEqual(rgb(await fill(page, 'body')), hex(PALETTES.forest.bg));
});

scene('another tab follows a choice, and saving a setting keeps it', async () => {
	const ana = await visit();
	const other = await ana.context.newPage();
	other.on('pageerror', (error) => ana.errors.push(String(error)));
	await other.goto(server.url);
	await other.click('#lobby-settings');
	await ana.page.click('#lobby-settings');
	await ana.page.click(choice('ocean'));
	await other.waitForFunction(() => document.documentElement.dataset.theme === 'ocean');
	assert.equal(await checked(other), 'ocean', 'its picker too');
	await other.click('#settings-sounds');
	await ana.page.click('#settings-chat-sound');
	for (const page of [ana.page, other]) {
		assert.equal(await themeOf(page), 'ocean');
		assert.equal(await page.evaluate(() => localStorage.getItem('hywt.theme')), 'ocean');
	}
});

scene('choosing a theme sends nothing, and nobody else sees it', async () => {
	const ana = await visit();
	const sent = [];
	ana.page.on('websocket', (socket) => socket.on('framesent', (frame) =>
		sent.push({at: Date.now(), payload: String(frame.payload)})));
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	assert.equal(await join(ben.page, 'Ben'), '');
	await ana.page.click('#room-settings');
	// Cards and keys are tried again a few seconds around a join.
	const ping = (frame) => frame.payload === '{"type":"ping"}';
	const start = Date.now();
	const last = () => Math.max(start, ...sent.filter((frame) => !ping(frame)).map((frame) => frame.at));
	while (Date.now() - last() < 7000) {
		assert.ok(Date.now() - start < 40000, 'the room never went quiet');
		await sleep(250);
	}
	const before = sent.length;
	const requests = [];
	ana.page.on('request', (request) => requests.push(request.url()));
	await ana.page.click(choice('sunset'));
	await sleep(1500);
	assert.deepEqual(sent.slice(before).filter((frame) => !ping(frame)), []);
	assert.deepEqual(requests.filter((url) => !url.startsWith('data:')), []);
	assert.equal(await themeOf(ben.page), 'dark');
});

// Ana shares a screen and Ben watches it, with a status of Ana's and both hands down.
const sharing = async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	assert.equal(await join(ben.page, 'Ben'), '');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await ana.page.selectOption('.person-status-pick', 'away');
	await ben.page.waitForSelector('.tile-status:not([hidden])');
	return {Ana: ana.page, Ben: ben.page};
};
// Each sign's backing and color.
const signs = (page, selector) => page.locator(selector).evaluateAll((marks) => marks.map((mark) => {
	const computed = getComputedStyle(mark);
	return [computed.backgroundColor, computed.color, computed.forcedColorAdjust];
}));
const backed = async (page, selector, where) => {
	const found = await signs(page, selector);
	assert.ok(found.length, `${where}: ${selector} is there`);
	for (const [background] of found) {
		assert.notEqual(background, CLEAR, where);
		assert.deepEqual(rgb(background), BACKING, where);
	}
};
const bare = async (page, selector, where) => {
	const found = await signs(page, selector);
	assert.ok(found.length, `${where}: ${selector} is there`);
	for (const [background] of found) assert.equal(background, CLEAR, where);
};
const box = (page, selector) => page.locator(selector).evaluate((node) => {
	const {x, y, width, height} = node.getBoundingClientRect();
	return [x, y, width, height].map(Math.round);
});

scene('in Solarized Light, what is over a picture stays dark, and signs are backed', async () => {
	const {Ana, Ben} = await sharing();
	// The sharer's own preview never waits, so it draws no pill.
	await Ana.waitForSelector('.tile.mine');
	assert.equal((await style(Ana, '.tile.mine .tile-wait', ['display'])).display, 'none');
	await choose(Ben, 'solarized-light');
	const white = 'rgb(255, 255, 255)', shade = 'rgba(0, 0, 0, 0.62)';
	// The waiting words show only while a picture is away, so they are shown here by hand, and
	// measured before the next redraw hides them.
	const tile = await Ben.evaluate(() => {
		const read = (selector) => {
			const node = document.querySelector(selector);
			node.hidden = false;
			const range = document.createRange();
			range.selectNodeContents(node);
			const computed = getComputedStyle(node);
			return {color: computed.color, background: computed.backgroundColor,
				width: node.getBoundingClientRect().width,
				words: range.getBoundingClientRect().width + parseFloat(computed.paddingLeft)
					+ parseFloat(computed.paddingRight)};
		};
		document.querySelector('.tile-wait').textContent = 'Reconnecting\u2026';
		return {name: read('.tile-name'), wait: read('.tile-wait'), bar: read('.tile-bar'),
			relay: read('.tile-relay')};
	});
	for (const part of [tile.name, tile.wait]) {
		assert.deepEqual([part.color, part.background], [white, shade]);
		assert.ok(part.width <= part.words + 1, `${part.width} for ${part.words}`);
	}
	assert.equal(tile.bar.color, white);
	assert.equal(tile.relay.background, 'rgb(198, 40, 40)');

	await backed(Ben, '.tile-status .sign-mark', 'on a tile');
	await backed(Ben, '.person-status:not([hidden]) .sign-mark', 'in a row');
	await backed(Ben, '#tool-hand .sign-mark', 'on the button, hand down');
	await Ben.click('#tool-hand');
	await Ben.waitForSelector('#room-hands:not([hidden])');
	await backed(Ben, '.person-raised:not([hidden]) .sign-mark', 'the hand in a row');
	await backed(Ben, '#room-hands', 'the count');
	assert.equal((await style(Ben, '#room-hands', ['color'])).color, `rgb(${hex(DARK.text).join(', ')})`);
	await bare(Ben, '#tool-hand .sign-mark', 'beside Lower hand');
	await Ana.locator('#chat-input').fill('/status out to lunch');
	await Ana.press('#chat-input', 'Enter');
	await Ben.waitForSelector('.person > .status-sign.custom');
	await bare(Ben, '.person > .status-sign.custom .sign-mark', 'beside its own words');
	await backed(Ben, '.tile-status.custom .sign-mark', 'a balloon on a tile');

	// Forced colors: every sign is backed, in Dark's text; the exempt keep the system's.
	await Ben.emulateMedia({forcedColors: 'active'});
	for (const selector of ['.tile-status .sign-mark', '.person-raised:not([hidden]) .sign-mark',
		'#room-hands .sign-mark']) {
		await backed(Ben, selector, `forced: ${selector}`);
		for (const [, color, adjust] of await signs(Ben, selector)) {
			assert.deepEqual([rgb(color), adjust], [hex(DARK.text), 'none'], selector);
		}
	}
	for (const selector of ['.person > .status-sign.custom .sign-mark', '#tool-hand .sign-mark']) {
		for (const [, , adjust] of await signs(Ben, selector)) assert.equal(adjust, 'auto', selector);
	}
	await Ben.emulateMedia({forcedColors: 'none'});

	// At 360 pixels the button shows the sign alone: it fills the button, which keeps its size.
	await Ben.setViewportSize({width: 360, height: 700});
	const up = await box(Ben, '#tool-hand');
	await backed(Ben, '#tool-hand .sign-mark', 'the narrow button, hand up');
	assert.deepEqual(await box(Ben, '#tool-hand .sign-mark'), up, 'it fills the button');
	await Ben.click('#tool-hand');
	await backed(Ben, '#tool-hand .sign-mark', 'the narrow button, hand down');
	assert.deepEqual((await box(Ben, '#tool-hand')).slice(2), up.slice(2));
	// With forced colors, the sign covers none of the raised button's edge, and nothing grows.
	await Ben.emulateMedia({forcedColors: 'active'});
	const down = (await box(Ben, '#tool-hand')).slice(2);
	await Ben.click('#tool-hand');
	await Ben.mouse.move(0, 0);
	await Ben.evaluate(() => document.activeElement.blur());
	assert.deepEqual((await box(Ben, '#tool-hand')).slice(2), down);
	const [button, mark] = [await box(Ben, '#tool-hand'), await box(Ben, '#tool-hand .sign-mark')];
	assert.ok(mark[0] >= button[0] + 2 && mark[2] <= button[2] - 4, `${mark} inside ${button}`);
	const edge = await style(Ben, '#tool-hand', ['outline-style', 'outline-width', 'outline-offset']);
	assert.deepEqual(edge, {'outline-style': 'solid', 'outline-width': '2px', 'outline-offset': '-2px'});
	await Ben.emulateMedia({forcedColors: 'none'});

	// In another theme, a tile still backs its sign, and a row does not.
	await Ben.setViewportSize({width: 1280, height: 800});
	await choose(Ben, 'ocean');
	await backed(Ben, '.tile-status .sign-mark', 'on a tile in Ocean');
	await bare(Ben, '.person-raised:not([hidden]) .sign-mark', 'in a row in Ocean');
});

scene('full screen stays black, with light words on the empty stage', async () => {
	const {page} = await inRoom();
	await choose(page, 'solarized-light');
	await page.click('#tool-full');
	await page.waitForSelector('.room.immersive');
	assert.equal(await fill(page, '.room.immersive'), 'rgb(0, 0, 0)');
	const words = async (selector) => rgb((await style(page, selector, ['color'])).color);
	assert.deepEqual(await words('#stage-empty-title'), hex(DARK.text));
	assert.deepEqual(await words('#stage-empty-hint'), hex(DARK.muted));
});

scene('more contrast turns muted text to text, keeps two borders, and widens the ring', async () => {
	const {Ben} = await sharing();
	await Ben.emulateMedia({contrast: 'more'});
	await choose(Ben, 'monokai');
	await Ben.click('#room-settings');
	const text = hex(PALETTES.monokai.text), edge = hex(PALETTES.monokai['control-border']);
	assert.deepEqual(rgb((await style(Ben, '.switch-note', ['color'])).color), text);
	const colors = async (selector) => rgb((await style(Ben, selector,
		['border-top-color']))['border-top-color']);
	assert.deepEqual(await colors('#settings-dialog'), edge);
	assert.deepEqual(await colors('#settings-mic'), text);
	await Ben.keyboard.press('Tab');
	await Ben.focus('#settings-name');
	assert.equal((await style(Ben, '#settings-name', ['outline-width']))['outline-width'], '3px');
	// A tile's bar keeps Dark's colors, strengthened too.
	const bar = await style(Ben, '.tile-bar', ['--muted', '--text', '--border', '--control-border',
		'--ring', 'background-image']);
	assert.equal(bar['--muted'], bar['--text']);
	assert.equal(bar['--text'].trim(), DARK.text);
	assert.notEqual(bar['--border'], bar['--control-border']);
	assert.equal(bar['--ring'].trim(), '3px');
	assert.ok(bar['background-image'].includes('0.85'), bar['background-image']);
});

// How many colors an element's picture holds.
const colorsIn = async (page, selector) => {
	const shot = (await page.locator(selector).screenshot()).toString('base64');
	return page.evaluate(async (data) => {
		const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));
		const picture = await createImageBitmap(new Blob([bytes], {type: 'image/png'}));
		const canvas = Object.assign(document.createElement('canvas'),
			{width: picture.width, height: picture.height});
		const paint = canvas.getContext('2d');
		paint.drawImage(picture, 0, 0);
		const pixels = new Uint32Array(paint.getImageData(0, 0, picture.width, picture.height)
			.data.buffer);
		return new Set(pixels).size;
	}, shot);
};

// What a system color computes to now.
const system = (page, name) => page.evaluate((color) => {
	const probe = document.body.appendChild(document.createElement('i'));
	probe.style.forcedColorAdjust = 'none';
	probe.style.color = color;
	const found = getComputedStyle(probe).color;
	probe.remove();
	return found;
}, name);

scene('with forced colors, switches, sliders, and pressed and chosen states show', async () => {
	const {page} = await inRoom();
	const size = async () => (await box(page, '#tool-audio')).slice(2);
	const unforced = await size();
	await page.emulateMedia({forcedColors: 'active'});
	assert.deepEqual(await size(), unforced, 'a pressed button keeps its size');
	const ringed = async (selector) => Object.values(await style(page, selector,
		['outline-style', 'outline-width', 'outline-offset', 'outline-color', 'border-top-color']));
	const highlight = await system(page, 'Highlight');
	// The buttons ease their colors.
	await sleep(300);
	assert.deepEqual(await ringed('#tool-audio'), ['solid', '2px', '-2px', highlight, highlight]);
	assert.equal((await ringed('#tool-full'))[0], 'none');
	// A pressed button that is switched off, as where a browser cannot share, has no ring.
	const off = (on) => page.evaluate((value) =>
		document.getElementById('tool-audio').classList.toggle('unavailable', value), on);
	await off(true);
	assert.equal((await ringed('#tool-audio'))[0], 'none');
	await off(false);
	const edge = async (selector) => Object.values(await style(page, selector,
		['border-top-width', 'border-top-color']));
	// Arrowing through the chat's commands marks a row and moves none.
	await page.fill('#chat-input', '/');
	await page.waitForSelector('.chat-command[aria-selected="true"]');
	const rows = () => page.locator('.chat-command').evaluateAll((nodes) => nodes.map((node) => {
		const {y, height} = node.getBoundingClientRect();
		return [Math.round(y), Math.round(height)];
	}));
	const first = await rows();
	await page.press('#chat-input', 'ArrowDown');
	assert.deepEqual(await rows(), first);
	assert.deepEqual((await ringed('.chat-command[aria-selected="true"]')).slice(0, 4),
		['solid', '2px', '-2px', highlight]);
	assert.equal((await ringed('.chat-command[aria-selected="false"]'))[0], 'none');
	await page.fill('#chat-input', '');
	await page.click('#room-settings');
	// The system's colors may be a light set or a dark one.
	for (const colorScheme of ['light', 'dark']) {
		await page.emulateMedia({forcedColors: 'active', colorScheme});
		// The knobs ease their colors.
		await sleep(300);
		const [text, chosen] = [await system(page, 'CanvasText'), await system(page, 'Highlight')];
		for (const [id, on, want] of [['#settings-sounds', 'true', chosen],
			['#settings-saver', 'false', text]]) {
			assert.equal(await page.getAttribute(id, 'aria-checked'), on, id);
			const knob = await style(page, id, ['background-color'], '::after');
			assert.equal(knob['background-color'], want, `${colorScheme} ${id}`);
		}
		assert.deepEqual(await edge(choice('dark')), ['2px', chosen], colorScheme);
		assert.notDeepEqual(await edge(choice('forest')), ['2px', chosen], colorScheme);
		// An icon with a color of its own would keep the theme's.
		for (const icon of ['.place-icon.gpu', '.place-icon.cpu', '.quality-arrow',
			'.quality-item > .icon']) {
			assert.equal((await style(page, icon, ['color'])).color, text, `${colorScheme} ${icon}`);
		}
	}
	assert.equal((await edge('#settings-tts-volume'))[0], '1px');
	await page.locator('#settings-tts-volume').scrollIntoViewIfNeeded();
	assert.ok(await colorsIn(page, '#settings-tts-volume') > 1, 'the slider shows');
});

scene('at 200% zoom Settings scrolls up and down only, and cuts no name', async () => {
	const {page} = await inRoom('Ana', {viewport: {width: 640, height: 360}});
	await page.click('#room-settings');
	const sideways = () => page.evaluate(() => [document.body,
		document.getElementById('settings-dialog'), ...document.querySelectorAll('.theme-choice')]
		.filter((node) => node.scrollWidth > node.clientWidth + 1)
		.map((node) => node.id || node.textContent || node.tagName));
	assert.deepEqual(await sideways(), []);
	for (const selector of [...IDS.map(choice), '#settings-done']) {
		const node = page.locator(selector);
		await node.scrollIntoViewIfNeeded();
		const seen = await node.boundingBox();
		assert.ok(seen.x >= 0 && seen.y >= 0 && seen.x + seen.width <= 640
			&& seen.y + seen.height <= 360, selector);
	}
	assert.deepEqual(await sideways(), []);
});

scene('fields, lists, and the chat box show an accent ring, and picture controls two tones', async () => {
	const {Ben} = await sharing();
	const accent = hex(DARK.accent);
	const ring = (selector) => Ben.evaluate((what) => {
		const node = document.querySelector(what);
		node.hidden = false;
		node.focus({focusVisible: true});
		const ringed = node.id === 'chat-input' ? node.closest('.chat-box') : node;
		const computed = getComputedStyle(ringed);
		return {style: computed.outlineStyle, width: computed.outlineWidth,
			offset: computed.outlineOffset, color: computed.outlineColor,
			shadow: computed.boxShadow, border: computed.borderTopColor};
	}, selector);
	const accented = async (selector) => {
		const seen = await ring(selector);
		assert.deepEqual([seen.style, seen.width, rgb(seen.color)], ['solid', '2px', accent], selector);
		return seen;
	};
	await accented('#chat-input');
	await Ben.click('#room-topic-add');
	assert.deepEqual(rgb((await accented('#topic-input')).border), accent, 'its border too');
	await Ben.click('#topic-cancel');
	const twoTone = async (selector) => {
		const seen = await ring(selector);
		assert.deepEqual([seen.style, seen.width, seen.offset, seen.color],
			['solid', '2px', '0px', 'rgb(255, 255, 255)'], selector);
		assert.equal(seen.shadow, 'rgb(0, 0, 0) 0px 0px 0px 4px', selector);
	};
	for (const selector of ['.tile-badges .relay-badge', '#stage-hidden', '#stage-sound']) {
		await twoTone(selector);
	}
	await Ben.click('#room-settings');
	await accented('#settings-name');
	await accented('#settings-mic');
});
