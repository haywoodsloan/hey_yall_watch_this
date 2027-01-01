// Focus mode (specs/008-focus-mode/spec.md): the section in Settings, and what its switches
// quiet in a room. Marks and motion are in focus-marks.test.cjs. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {closeAll, create, launch, person, startServer} = require('./helpers.cjs');

const KEY = 'hywt.focus';
const NAMES = ['chimes', 'notices', 'ripples', 'drawings', 'reading', 'motion'];
const LABELS = ['Join and chat chimes', 'Pop-up notices', 'Pointing ripples',
	'Drawings on screens', 'Reading messages aloud', 'Motion'];
const INTRO = 'settings-focus-intro';
const QUIETING = 'Focus is quieting this.';
const THEMES = ['dark', 'soft-dark', 'monokai', 'dracula', 'one-dark', 'solarized-dark',
	'solarized-light', 'synthwave', 'forest', 'ocean', 'sunset'];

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

const toggle = (name) => `#settings-focus-${name}`;
const states = (page) => Promise.all(NAMES.map((name) =>
	page.getAttribute(toggle(name), 'aria-checked')));
const OFF = NAMES.map(() => 'false'), ON = NAMES.map(() => 'true');
const allOn = async (page) => {
	for (const name of NAMES) await page.click(toggle(name));
};
const inRoom = (page) => page.waitForSelector('#room:not([hidden])');

scene('Settings has a Focus section between Sound and Streaming, in the lobby and a room', async () => {
	const {page} = await visit();
	const look = async () => {
		assert.deepEqual(await page.locator('.settings-title').allTextContents(),
			['You', 'Appearance', 'Sound', 'Focus', 'Streaming']);
		const section = page.getByRole('group', {name: 'Focus'});
		assert.deepEqual(await section.locator('.switch-label').allTextContents(), LABELS);
		for (const name of LABELS) {
			assert.equal(await section.getByRole('switch', {name, exact: true}).count(), 1, name);
		}
		assert.deepEqual(await section.locator('.settings-note').allTextContents(),
			['Switch on what to quiet, only for you',
				'Your name in chat and problems still get through']);
		assert.equal(await section.getByRole('button', {name: 'All off'}).count(), 1);
		assert.deepEqual(await states(page), OFF, 'each starts off');
		for (const name of NAMES) {
			assert.equal(await page.getAttribute(toggle(name), 'aria-describedby'), INTRO, name);
		}
	};
	await page.click('#lobby-settings');
	await look();
	await page.click('#settings-done');
	await create(page, 'Ana');
	await page.click('#room-settings');
	await look();
	await page.click('#settings-done');
	assert.equal(await page.locator('#room [id*="focus"], .toolbar [title*="Focus"]').count(), 0);
});

scene('a switch holds after a reload and another room, and another tab follows', async () => {
	const ana = await visit();
	const {page, context} = ana;
	await create(page, 'Ana');
	const twin = await context.newPage();
	await twin.goto(server.url);
	await twin.click('#lobby-settings');
	await page.click('#room-settings');
	await page.click(toggle('drawings'));
	const kept = ['false', 'false', 'false', 'true', 'false', 'false'];
	assert.deepEqual(await states(page), kept);
	await twin.waitForSelector(`${toggle('drawings')}[aria-checked="true"]`);
	assert.deepEqual(await states(twin), kept);
	await twin.close();
	await page.click('#settings-done');
	await page.reload();
	await inRoom(page);
	await page.click('#room-settings');
	assert.deepEqual(await states(page), kept);
	await page.click('#settings-done');
	await page.click('#room-leave');
	await create(page, 'Ana');
	await page.click('#room-settings');
	assert.deepEqual(await states(page), kept);
	await page.click('#settings-done');
	await page.evaluate((key) => localStorage.setItem(key, '{"chimes":'), KEY);
	await page.reload();
	await inRoom(page);
	await page.click('#room-settings');
	assert.deepEqual(await states(page), OFF, 'garbled reads as all off');
});

scene('All off turns all six off and nothing else, keeps the focus, and says so', async () => {
	const {page} = await visit();
	await page.click('#lobby-settings');
	await page.click('#settings-chat-sound');
	await page.click('#settings-sounds');
	await allOn(page);
	assert.deepEqual(await states(page), ON);
	const others = () => page.evaluate(() => [localStorage.getItem('hywt.settings.v1'),
		[...document.querySelectorAll('#settings-section-sound [role="switch"]')]
			.map((each) => each.getAttribute('aria-checked'))]);
	const before = await others();
	assert.equal(await page.textContent('#settings-focus-said'), '');
	await page.focus('#settings-focus-off');
	await page.keyboard.press('Enter');
	assert.deepEqual(await states(page), OFF);
	assert.deepEqual(await others(), before);
	assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-focus-off');
	assert.equal(await page.textContent('#settings-focus-said'), 'All Focus switches are off.');
	assert.equal(await page.getAttribute('#settings-focus-said', 'role'), 'status');
	assert.ok(await page.evaluate(() => document.getElementById('settings-dialog').open));
	// Said again the next time.
	await page.click(toggle('motion'));
	assert.equal(await page.textContent('#settings-focus-said'), '');
	await page.click('#settings-focus-off');
	await page.click('#settings-done');
	await page.click('#lobby-settings');
	assert.equal(await page.textContent('#settings-focus-said'), '');
});

scene('a switch Focus overrides keeps its value and says so, as does Motion\'s note', async () => {
	const {page} = await visit();
	await page.click('#lobby-settings');
	const covered = {chimes: ['settings-sounds', 'settings-chat-sound'],
		reading: ['settings-tts-play']};
	const look = (id) => page.evaluate((each) => {
		const button = document.getElementById(each), line = document.getElementById(`${each}-quiet`);
		return {on: button.getAttribute('aria-checked'), line: line.checkVisibility()
			? line.textContent : '', named: button.getAttribute('aria-describedby').split(' ')};
	}, id);
	for (const [name, ids] of Object.entries(covered)) {
		for (const id of ids) {
			const before = await look(id);
			assert.equal(before.line, '');
			await page.click(toggle(name));
			assert.deepEqual(await look(id), {on: before.on, line: QUIETING,
				named: [...before.named, `${id}-quiet`]});
			// It still works as a switch.
			await page.click(`#${id}`);
			assert.notEqual((await look(id)).on, before.on);
			await page.click(`#${id}`);
			await page.click(toggle(name));
			assert.deepEqual(await look(id), before);
		}
	}
	const note = () => page.evaluate(() => {
		const line = document.getElementById('settings-focus-motion-note');
		return [line.checkVisibility() ? line.textContent : '',
			document.getElementById('settings-focus-motion').getAttribute('aria-describedby')];
	});
	assert.deepEqual(await note(), ['', INTRO]);
	await page.emulateMedia({reducedMotion: 'reduce'});
	await page.waitForSelector('#settings-focus-motion-note:not([hidden])');
	assert.deepEqual(await note(), ['Your computer already asks for this.',
		`${INTRO} settings-focus-motion-note`]);
	await page.emulateMedia({reducedMotion: 'no-preference'});
	await page.waitForSelector('#settings-focus-motion-note', {state: 'hidden'});
	assert.deepEqual(await note(), ['', INTRO]);
});

scene('every control works by keyboard and shows a focus ring in every theme and mode', async () => {
	const {page} = await visit();
	await page.click('#lobby-settings');
	await page.focus(toggle('chimes'));
	const ids = [...NAMES.map((name) => `settings-focus-${name}`), 'settings-focus-off'];
	const at = () => page.evaluate(() => {
		const node = document.activeElement, style = getComputedStyle(node);
		return {id: node.id, ring: [style.outlineStyle, parseFloat(style.outlineWidth) >= 2]};
	});
	// Space turns each on, and Tab moves to the next.
	for (const id of ids.slice(0, -1)) {
		assert.equal((await at()).id, id);
		await page.keyboard.press('Space');
		assert.equal(await page.getAttribute(`#${id}`, 'aria-checked'), 'true');
		await page.keyboard.press('Tab');
	}
	assert.equal((await at()).id, 'settings-focus-off');
	await page.keyboard.press('Space');
	assert.deepEqual(await states(page), OFF);
	const ringed = async (words) => {
		await page.focus(toggle('chimes'));
		// A key first, so the focus that follows counts as the keyboard's.
		await page.keyboard.press('Shift+Tab');
		await page.keyboard.press('Tab');
		for (const id of ids) {
			assert.deepEqual(await at(), {id, ring: ['solid', true]}, `${words}: ${id}`);
			if (id !== ids.at(-1)) await page.keyboard.press('Tab');
		}
	};
	for (const theme of THEMES) {
		await page.evaluate((each) => window.hywtTheme.set(each), theme);
		await ringed(theme);
		await page.emulateMedia({contrast: 'more'});
		await ringed(`${theme}, more contrast`);
		await page.emulateMedia({contrast: 'no-preference'});
	}
	await page.emulateMedia({forcedColors: 'active'});
	await ringed('forced colors');
});

scene('at 360 pixels wide nothing in the section is clipped', async () => {
	const {page} = await visit();
	await page.click('#lobby-settings');
	await page.setViewportSize({width: 360, height: 700});
	await allOn(page);
	const outside = await page.evaluate(() => {
		const section = document.getElementById('settings-section-focus');
		const dialog = document.getElementById('settings-dialog').getBoundingClientRect();
		const wrong = [...section.querySelectorAll('h3, p:not(.visually-hidden), button, label, span')]
			.filter((node) => node.checkVisibility()).filter((node) => {
				const box = node.getBoundingClientRect();
				return box.left < dialog.left || box.right > dialog.right
					|| node.scrollWidth > Math.ceil(box.width) + 1;
			}).map((node) => node.outerHTML);
		const form = document.getElementById('settings-dialog');
		if (form.scrollWidth > form.clientWidth) wrong.push('the dialog scrolls sideways');
		return wrong;
	});
	assert.deepEqual(outside, []);
});
