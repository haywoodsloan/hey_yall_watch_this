// The page on a TV, driven with a remote's keys alone: joining by the code, the menu, several
// screens, the voices, People (a screen hidden, someone blocked or reported), the room rules, and what a stick's
// chip plays deciding what the room is sent. The app
// around it is tested on an emulator (tv/android, .github/workflows/tv.yml).

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeMic, launch, person, pickQuality, pictured, sleep, startServer, watches,
	watching,
} = require('./helpers.cjs');

let server, browser;
const open = [];
// A TV's app draws the page as 960 pixels across. `TV` agreed to the room rules on an earlier
// visit, as every TV but a new one has (helpers.cjs), and `NEW_TV` has not.
const TV = {viewport: {width: 960, height: 540}};
const NEW_TV = {...TV, fresh: true};
const visit = async (where = '', options = {}) => {
	const visitor = await person(browser, server.url + where, options);
	open.push(visitor);
	return visitor;
};
const scene = (name, run) => test(name, async () => {
	try {
		await run();
		assert.deepEqual(open.flatMap((visitor) => visitor.errors), [], 'no page threw');
	} finally {
		await closeAll(...open.splice(0));
	}
});
before(async () => {
	server = await startServer();
	browser = await launch();
});
after(() => closeAll(browser, server));

const press = async (page, ...keys) => {
	for (const key of keys) await page.keyboard.press(key);
};
const focused = (page) => page.evaluate(() => document.activeElement.id);
const inRoom = (page) => page.waitForSelector('#room:not([hidden])');
// The names on the screens the TV shows now.
const shown = (page) => page.evaluate(() =>
	[...document.querySelectorAll('#grid .tile-name > span:first-child')].map((node) => node.textContent));
const shows = (page, names) => page.waitForFunction((wanted) => JSON.stringify(wanted)
	=== JSON.stringify([...document.querySelectorAll('#grid .tile-name > span:first-child')]
		.map((node) => node.textContent)), names);

scene('a TV joins by the code, fills itself with the screen, and leaves, all by remote', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const {page} = await visit('?tv', TV);
	await page.waitForSelector('#lobby:not([hidden])');
	assert.equal(await focused(page), 'lobby-code', 'the code is asked for first');
	assert.equal(await page.inputValue('#lobby-name'), 'TV');
	for (const id of ['lobby-create', 'lobby-settings', 'lobby-no-screen']) {
		assert.equal(await page.isVisible(`#${id}`), false, id);
	}
	assert.equal(await page.evaluate(() => window.__hywtBack()), false, 'Back is the app\'s here');
	await page.keyboard.type(code.toLowerCase());
	await press(page, 'ArrowDown', 'ArrowDown');
	assert.equal(await focused(page), 'lobby-join');
	await press(page, 'ArrowUp', 'ArrowDown', 'Enter');
	await inRoom(page);
	assert.equal(await page.isVisible('#toolbar'), false);
	assert.equal(await page.isVisible('#people'), false);
	assert.equal(await page.textContent('#stage-empty-hint'),
		'It shows here as soon as someone in the room shares theirs.');

	await ana.page.click('#tool-screen');
	await watches(page, 'Ana');
	await page.waitForFunction(() => document.querySelector('.tile-frame').clientWidth
		=== window.innerWidth);
	assert.ok(await pictured(page, 'Ana'));
	const watch = await watching(page, 'Ana');
	assert.equal(watch.full, true, 'it asks for the large picture, whatever its page is drawn at');
	assert.equal(await page.evaluate(() => {
		const room = window.__hywtTest.room();
		return [...room.streams.watchers.values()][0].options(false, performance.now()).leaf;
	}), true, 'a TV passes nothing on');

	// OK opens the menu, which says what is playing; Back closes it and does not leave. OK held a
	// moment too long is still one press, and not a second one on the menu's first button.
	await page.keyboard.down('Enter');
	await page.keyboard.down('Enter');
	await page.keyboard.up('Enter');
	assert.ok(await page.isVisible('#tv-menu'));
	assert.equal(await focused(page), 'tv-stay');
	assert.equal(await page.textContent('#tv-room'), `Room ${code}`);
	assert.equal(await page.textContent('#tv-people'), 'With Ana');
	await page.waitForFunction(() => /^\d+p, \d+ fps, H\.264$/.test(
		document.querySelector('.tv-playing').textContent));
	await press(page, 'Escape');
	assert.equal(await page.isVisible('#tv-menu'), false);
	assert.ok(await page.isVisible('#room'));
	// Android's WebView sends a held key again without marking it as a repeat.
	const remote = await page.context().newCDPSession(page);
	const ok = (type) => remote.send('Input.dispatchKeyEvent', {type, key: 'Enter', code: 'Enter',
		windowsVirtualKeyCode: 13, text: type === 'keyDown' ? '\r' : undefined, autoRepeat: false});
	await ok('keyDown');
	// A TV whose settings make a held key wait longer before it comes again.
	await sleep(900);
	await ok('keyDown');
	await ok('keyUp');
	assert.ok(await page.isVisible('#tv-menu'), 'a held OK that is not marked is one press too');
	// Once it's let go, the next press counts at once.
	await ok('keyDown');
	await ok('keyUp');
	assert.equal(await page.isVisible('#tv-menu'), false, 'OK on "Keep watching"');
	assert.ok(await page.evaluate(() => document.getElementById('room').classList.contains('immersive')),
		'Escape did not bring the toolbar back');
	// Once from the menu, and once by Back pressed twice.
	await press(page, 'Enter', 'ArrowDown', 'ArrowDown', 'ArrowDown');
	assert.equal(await focused(page), 'tv-leave');
	await press(page, 'Enter');
	await page.waitForSelector('#lobby:not([hidden])');
	assert.equal(await focused(page), 'lobby-code');
	assert.equal(await page.inputValue('#lobby-code'), code.toLowerCase(), 'ready to go back in');
	await press(page, 'ArrowDown', 'ArrowDown', 'Enter');
	await inRoom(page);
	assert.equal(await page.evaluate(() => window.__hywtBack()), true);
	await page.waitForFunction(() => document.getElementById('toasts').textContent
		.includes('Press Back again to leave the room.'));
	assert.ok(await page.isVisible('#room'));
	assert.equal(await page.evaluate(() => window.__hywtBack()), true);
	await page.waitForSelector('#lobby:not([hidden])');
});

scene('left and right show one screen at a time, and the voices can be turned off', async () => {
	const ana = await visit('', {init: fakeMic}), code = await create(ana.page, 'Ana');
	const ben = await visit(`#${code}`);
	await ben.page.fill('#lobby-name', 'Ben');
	await ben.page.click('#lobby-join');
	await inRoom(ben.page);
	const {page} = await visit(`?tv#${code}`, TV);
	await inRoom(page);
	for (const {page: theirs} of [ana, ben]) {
		await pickQuality(theirs, '720p · 30 fps');
		await theirs.click('#tool-screen');
	}
	await ana.page.click('#tool-mic');
	await Promise.all([watches(page, 'Ana'), watches(page, 'Ben'), watches(page, 'Ana', 'mic')]);
	await shows(page, ['Ana', 'Ben']);
	await press(page, 'ArrowRight');
	await shows(page, ['Ana']);
	await press(page, 'ArrowRight');
	await shows(page, ['Ben']);
	// The one left out gives no picture and no sound, and is back at once.
	const left = () => page.evaluate(() => [...window.__hywtTest.room().streams.remote('screen')]
		.sort((a, b) => a.sharer - b.sharer).map((watcher) => {
			const {level, videoOff} = watcher.options(false, performance.now());
			return [level, videoOff, watcher.live];
		}));
	assert.deepEqual(await left(), [[0, true, true], [1, false, true]]);
	// The screen that fills the TV ends: the other one shows again.
	await ben.page.click('#tool-screen');
	await shows(page, ['Ana']);
	assert.deepEqual(await left(), [[1, false, true]]);
	await ben.page.click('#tool-screen');
	await shows(page, ['Ana', 'Ben']);
	await press(page, 'ArrowLeft');
	await shows(page, ['Ben']);
	await press(page, 'ArrowRight');
	await shows(page, ['Ana', 'Ben']);

	await press(page, 'Enter', 'ArrowDown', 'Enter');
	assert.equal(await page.textContent('#tv-voices-text'), 'Turn voices on');
	await page.waitForFunction(() => [...window.__hywtTest.room().streams.watchers.values()]
		.every((watcher) => !watcher.voice || !watcher.link));
	await page.reload();
	await inRoom(page);
	await watches(page, 'Ana');
	assert.equal((await watching(page, 'Ana', 'mic') || {live: false}).live, false, 'kept over a reload');
	await press(page, 'Enter', 'ArrowDown', 'Enter', 'Escape');
	await watches(page, 'Ana', 'mic');
	assert.deepEqual(await shown(page), ['Ana', 'Ben']);
});

// What a People page says: its title, its text, and its buttons.
const paged = (page) => page.evaluate(() => {
	const text = document.getElementById('tv-panel-text');
	return [document.getElementById('tv-panel-title').textContent, text.hidden ? '' : text.textContent,
		[...document.querySelectorAll('#tv-panel-list button')].map((node) => node.textContent)];
});
// What a page says under that about reaching the authorities, or '' where it says nothing.
const more = (page) => page.evaluate(() => {
	const node = document.getElementById('tv-panel-more');
	return node.hidden ? '' : node.textContent;
});
const HELP = 'If a child is in danger right now, call 911 or your local emergency number. This site '
	+ 'can\'t see what is shared in a room, so report child abuse material to the authorities '
	+ 'yourself. In the US, the National Center for Missing & Exploited Children takes reports of '
	+ 'sexual abuse at report.cybertip.org or 1-800-843-5678. For other abuse, or anywhere else, '
	+ 'tell your local police. Do not save, record, or share what you saw, even to report it: that '
	+ 'can be a crime. Instead, write down the time and the names people used.';
// Whether the menu is inside the part of the screen that every TV shows.
const fits = async (page) => {
	const [box, over] = await page.evaluate(() => {
		const menu = document.getElementById('tv-menu');
		const {left, right, top, bottom} = menu.getBoundingClientRect();
		// The menu stops at the screen's edge and scrolls past it, which a remote can't do to
		// words: all of them have to show at once.
		return [[left / window.innerWidth, right / window.innerWidth, top / window.innerHeight,
			bottom / window.innerHeight], [menu.scrollWidth - menu.clientWidth,
			menu.scrollHeight - menu.clientHeight]];
	});
	assert.ok(box[0] >= 0.05 && box[1] <= 0.95 && box[2] >= 0.05 && box[3] <= 0.95, String(box));
	assert.ok(over[0] <= 0 && over[1] <= 0, `the menu's words run ${over} px past what it shows (${box})`);
};
const toasts = (page) => page.locator('#toasts .toast').allTextContents();
const toasted = (page, text) => page.waitForFunction((words) =>
	[...document.querySelectorAll('#toasts .toast')].some((node) => node.textContent === words), text);
const say = async (page, text) => {
	await page.waitForSelector('#chat-input:not([aria-disabled])');
	await page.fill('#chat-input', text);
	await page.press('#chat-input', 'Enter');
};
// Which of `name`'s streams the page takes now, as [screen, microphone].
const takes = (page, name) => page.evaluate((who) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	return ['screen', 'mic'].map((kind) => {
		const watcher = room.streams.watchers.get(`${member.id}:${kind}`);
		return !!watcher && !watcher.aside;
	});
}, name);

scene('People hides a screen and blocks someone, and a block holds for the person', async () => {
	const ana = await visit('', {init: fakeMic}), code = await create(ana.page, 'Ana');
	const ben = await visit(`#${code}`, {init: fakeMic});
	await ben.page.fill('#lobby-name', 'Ben');
	await ben.page.click('#lobby-join');
	await inRoom(ben.page);
	const {page} = await visit(`?tv#${code}`, TV);
	await inRoom(page);
	for (const {page: theirs} of [ana, ben]) {
		await pickQuality(theirs, '720p · 30 fps');
		await theirs.click('#tool-screen');
	}
	await ben.page.click('#tool-mic');
	await Promise.all([watches(page, 'Ana'), watches(page, 'Ben'), watches(page, 'Ben', 'mic')]);
	await shows(page, ['Ana', 'Ben']);

	// OK opens the menu, and People is two down from Keep watching.
	await press(page, 'Enter', 'ArrowDown', 'ArrowDown');
	assert.equal(await focused(page), 'tv-who');
	await press(page, 'Enter');
	assert.deepEqual(await paged(page), ['People', '', ['Ana', 'Ben', 'Back']]);
	assert.equal(await page.isVisible('#tv-stay'), false, 'the page takes the menu\'s place');
	await press(page, 'ArrowDown', 'Enter');
	assert.deepEqual(await paged(page),
		['Ben', '', ['Hide Ben\'s screen', 'Block Ben', 'Report Ben', 'Back']]);

	// Hidden: the picture goes and the voice stays, and the remote stays on its button.
	const on = () => page.evaluate(() => document.activeElement.textContent);
	await press(page, 'Enter');
	await shows(page, ['Ana']);
	assert.deepEqual(await takes(page, 'Ben'), [false, true]);
	assert.equal(await on(), 'Show Ben\'s screen');
	await press(page, 'Enter');
	await shows(page, ['Ana', 'Ben']);
	assert.equal(await on(), 'Hide Ben\'s screen');

	// Blocked: the screen and the voice go, and only Ben's.
	await press(page, 'ArrowDown', 'Enter');
	await shows(page, ['Ana']);
	assert.deepEqual(await paged(page),
		['Ben', 'Ben is blocked on this TV.', ['Unblock Ben', 'Report Ben', 'Back']]);
	assert.equal(await on(), 'Unblock Ben');
	assert.deepEqual([await takes(page, 'Ben'), await takes(page, 'Ana')],
		[[false, false], [true, false]]);
	// Back goes up a page at a time, and the menu says what became of Ben's screen.
	await press(page, 'Escape');
	assert.deepEqual(await paged(page), ['People', '', ['Ana', 'Ben (blocked)', 'Back']]);
	await press(page, 'Escape');
	assert.equal(await focused(page), 'tv-who');
	assert.deepEqual(await page.$$eval('#tv-screens li', (lines) => lines.map((line) =>
		[...line.children].map((node) => node.textContent)).filter(([who]) => who.startsWith('Ben'))),
	[['Ben\'s screen', 'Blocked']]);
	await press(page, 'Escape');
	assert.equal(await page.isHidden('#tv-menu'), true);
	// Their messages and the notices that name them go too.
	await say(ana.page, 'the first from Ana');
	await toasted(page, 'Ana: the first from Ana');
	await say(ben.page, 'from Ben');
	await ben.page.evaluate(() => window.__hywtTest.room().rename('Benny'));
	await page.waitForFunction(() => window.__hywtTest.room().others()
		.some((member) => member.name === 'Benny'));
	await say(ana.page, 'the second from Ana');
	await toasted(page, 'Ana: the second from Ana');
	assert.deepEqual((await toasts(page)).filter((text) => /Ben/.test(text)), []);

	// The page follows a new name.
	await press(page, 'Enter', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowDown', 'Enter');
	assert.deepEqual(await paged(page),
		['Benny', 'Benny is blocked on this TV.', ['Unblock Benny', 'Report Benny', 'Back']]);
	await press(page, 'Escape', 'Escape', 'Escape');
	assert.equal(await page.isHidden('#tv-menu'), true);

	// The block is the person's, not the place's: after a reload nothing of Benny's ever shows.
	await page.addInitScript(() => {
		window.__tiles = new Set();
		new window.MutationObserver(() => {
			for (const node of document.querySelectorAll('#grid .tile-name > span:first-child')) {
				window.__tiles.add(node.textContent);
			}
		}).observe(document, {childList: true, subtree: true, characterData: true});
	});
	await page.reload();
	await inRoom(page);
	await watches(page, 'Ana');
	await page.waitForFunction(() => {
		const room = window.__hywtTest.room();
		return room.others().every((member) => room.cards.personOf(member.id));
	});
	await shows(page, ['Ana']);
	assert.deepEqual(await takes(page, 'Benny'), [false, false]);
	assert.deepEqual(await page.evaluate(() => [...window.__tiles]), ['Ana']);

	// While a block is kept, someone new shows only once their card has said who they are.
	await page.evaluate(() => {
		const cards = window.__hywtTest.room().cards;
		window.__personOf = cards.personOf;
		cards.personOf = function personOf(id) {
			const member = window.__hywtTest.room().members.get(id);
			return member && member.name === 'Cy' ? '' : window.__personOf.call(this, id);
		};
	});
	const cy = await visit(`#${code}`);
	await cy.page.fill('#lobby-name', 'Cy');
	await cy.page.click('#lobby-join');
	await inRoom(cy.page);
	await pickQuality(cy.page, '720p · 30 fps');
	await cy.page.click('#tool-screen');
	await page.waitForFunction(() => {
		const room = window.__hywtTest.room();
		const member = room.others().find((each) => each.name === 'Cy');
		const watcher = member && room.streams.watchers.get(`${member.id}:screen`);
		return !!watcher && watcher.live;
	});
	await sleep(1500);
	assert.deepEqual([await takes(page, 'Cy'), await shown(page)], [[false, false], ['Ana']]);
	await page.evaluate(() => { window.__hywtTest.room().cards.personOf = window.__personOf; });
	await shows(page, ['Ana', 'Cy']);
	assert.deepEqual(await takes(page, 'Cy'), [true, false]);

	// With every screen left out, the TV says how to show one again.
	await ana.page.click('#tool-screen');
	await shows(page, ['Cy']);
	await press(page, 'Enter', 'ArrowDown', 'ArrowDown', 'Enter');
	assert.deepEqual(await paged(page), ['People', '', ['Ana', 'Benny (blocked)', 'Cy', 'Back']]);
	await press(page, 'ArrowDown', 'ArrowDown', 'Enter', 'Enter', 'Escape', 'Escape', 'Escape');
	assert.equal(await page.isHidden('#tv-menu'), true);
	await shows(page, []);
	assert.deepEqual([await page.textContent('#stage-empty-title'),
		await page.textContent('#stage-empty-hint')],
	['All 2 screens being shared are hidden on this TV', 'Press OK, then People, to show one again.']);
});

scene('a TV reports someone to the room\'s owner, who is told, and nobody stands over the owner', async () => {
	const ana = await visit(), code = await create(ana.page, 'Ana');
	const ben = await visit(`#${code}`);
	await ben.page.fill('#lobby-name', 'Ben');
	await ben.page.click('#lobby-join');
	await inRoom(ben.page);
	const {page} = await visit(`?tv#${code}`, TV);
	await inRoom(page);
	const on = () => page.evaluate(() => document.activeElement.textContent);
	// OK, People, Ben, and Report, which is under Block.
	await press(page, 'Enter', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowDown', 'Enter', 'ArrowDown');
	assert.equal(await on(), 'Report Ben');
	// Report has a page of its own, which says what it does before anything is sent.
	await press(page, 'Enter');
	assert.deepEqual(await paged(page), ['Report Ben', 'This tells Ana, the room\'s owner, that you '
		+ 'reported Ben for breaking the room rules. The owner can remove Ben from the room.',
	['Report rule break', 'Report child abuse material', 'Back']]);
	assert.equal(await more(page), '');
	// Back reports nobody and is one page up, with the arrows finding Report again.
	await press(page, 'Escape');
	assert.deepEqual((await paged(page))[0], 'Ben');
	await sleep(500);
	assert.deepEqual((await toasts(ana.page)).filter((text) => /reported/.test(text)), []);
	await press(page, 'ArrowDown', 'Enter');
	assert.equal(await on(), 'Report rule break');
	// OK: the owner is told, on their computer, and the page says so with Back to leave by.
	await press(page, 'Enter');
	await toasted(ana.page,
		'TV reported Ben for breaking the room rules. You can kick Ben from the room in People.');
	await page.waitForFunction(() => /reached/.test(document.getElementById('tv-panel-text').textContent));
	assert.deepEqual(await paged(page), ['Report Ben', 'Your report of Ben reached Ana, the room\'s '
		+ 'owner. You can also block Ben on this TV.', ['Report child abuse material', 'Back']]);
	// The remote is on Back, not on the next thing to report.
	assert.equal(await on(), 'Back');
	await fits(page);
	// Ben is told nothing.
	assert.deepEqual((await toasts(ben.page)).filter((text) => /report/i.test(text)), []);
	// Nobody stands over the owner: Report on Ana says so, and offers nothing to tell anyone in
	// the room. All it can do is say how to reach the authorities.
	await press(page, 'Enter', 'Escape', 'ArrowUp', 'Enter', 'ArrowDown', 'Enter');
	assert.deepEqual(await paged(page), ['Report Ana', 'Ana owns this room, so there is no one in it to '
		+ 'report them to. You can block Ana on this TV, or leave the room.', ['Back']]);
	assert.equal(await more(page), HELP);
	await fits(page);
	// The owner removes Ben, and the page about him goes.
	await press(page, 'Enter', 'Escape', 'ArrowDown', 'Enter');
	assert.deepEqual((await paged(page))[0], 'Ben');
	await ana.page.click('[aria-label="Kick Ben from the room"]');
	await ana.page.click('#kick-save');
	await page.waitForFunction(() => document.getElementById('tv-panel-title').textContent === 'People');
	assert.deepEqual(await paged(page), ['People', '', ['Ana', 'Back']]);
});

scene('a TV reports child abuse material to the owner too, and is told how to reach the authorities', async () => {
	const ana = await visit(), code = await create(ana.page, 'Ana');
	const ben = await visit(`#${code}`);
	await ben.page.fill('#lobby-name', 'Ben');
	await ben.page.click('#lobby-join');
	await inRoom(ben.page);
	const {page} = await visit(`?tv#${code}`, TV);
	await inRoom(page);
	const on = () => page.evaluate(() => document.activeElement.textContent);
	// OK, People, Ben, Report, and the button under the one that reports him for the rules.
	await press(page, 'Enter', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowDown', 'Enter', 'ArrowDown', 'Enter',
		'ArrowDown');
	assert.equal(await on(), 'Report child abuse material');
	// It has a page of its own: what the owner is told, and how to reach the authorities, as
	// words, since a TV's app opens nothing. Nothing is sent yet.
	await press(page, 'Enter');
	assert.deepEqual(await paged(page), ['Report Ben', 'This tells Ana, the room\'s owner, that you '
		+ 'reported Ben for child abuse material. The owner can remove Ben from the room.',
	['Report child abuse material', 'Back']]);
	assert.equal(await more(page), HELP);
	assert.equal(await page.locator('#tv-panel a').count(), 0);
	await fits(page);
	await sleep(500);
	assert.deepEqual((await toasts(ana.page)).filter((text) => /reported/.test(text)), []);
	// OK: the owner is told why, and how to reach the authorities too. The button says what
	// is reported, as the one that led here did.
	assert.equal(await on(), 'Report child abuse material');
	await press(page, 'Enter');
	await toasted(ana.page, 'TV reported Ben for child abuse material. You can kick Ben from the '
		+ `room in People. ${HELP}`);
	await page.waitForFunction(() => /reached/.test(document.getElementById('tv-panel-text').textContent));
	assert.deepEqual(await paged(page), ['Report Ben', 'Your report of Ben for child abuse material '
		+ 'reached Ana, the room\'s owner. To stop seeing it, block Ben on this TV or leave the room.',
	['Back']]);
	await fits(page);
	assert.equal(await more(page), HELP);
	assert.equal(await ana.page.getAttribute('.person-tags .reported', 'title'),
		'Reported by TV for child abuse material');
	// Back is a page up each time: the page for the rules, which the owner now knows the worst
	// of, and then Ben's own.
	await press(page, 'Escape');
	assert.deepEqual(await paged(page), ['Report Ben', 'Your report of Ben reached Ana, the room\'s '
		+ 'owner. You can also block Ben on this TV.', ['Report child abuse material', 'Back']]);
	await press(page, 'Escape');
	assert.deepEqual((await paged(page))[0], 'Ben');
	assert.deepEqual((await toasts(ben.page)).filter((text) => /report/i.test(text)), []);
});

scene('a TV shows every word about a report at once, under the longest names', async () => {
	// The longest names, of the widest letters: the room's owner in one word, which has to break
	// somewhere, and the person reported in four, which fill the most lines.
	const wide = 'W'.repeat(32), long = 'MMMMMMM MMMMMMM MMMMMMM MMMMMMMM';
	const ana = await visit(), code = await create(ana.page, wide);
	const ben = await visit(`#${code}`);
	await ben.page.fill('#lobby-name', long);
	await ben.page.click('#lobby-join');
	await inRoom(ben.page);
	const {page} = await visit(`?tv#${code}`, TV);
	await inRoom(page);
	const title = () => page.textContent('#tv-panel-title');
	// OK, People, the person, and Report: what a report does, with nothing hidden.
	await press(page, 'Enter', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowDown', 'Enter', 'ArrowDown', 'Enter');
	assert.equal(await title(), `Report ${long}`);
	await fits(page);
	// The page for child abuse material has the most to read, before and after.
	await press(page, 'ArrowDown', 'Enter');
	assert.equal(await more(page), HELP);
	await fits(page);
	await press(page, 'Enter');
	await page.waitForFunction(() => /To stop seeing it/.test(document.getElementById('tv-panel-text').textContent));
	await fits(page);
	// A notice then keeps clear of the page, which is wider than the menu.
	const clear = () => page.evaluate(() => {
		const menu = document.getElementById('tv-menu').getBoundingClientRect();
		const notices = document.getElementById('toasts').getBoundingClientRect();
		return [Math.round(menu.width), notices.left >= menu.right];
	});
	const [reporting, apart] = await clear();
	assert.equal(apart, true, 'the notices are beside the page');
	// The owner's one page too. Its help is the same, and the menu is its own width again after.
	await press(page, 'Escape', 'Escape', 'Escape', 'ArrowUp', 'Enter', 'ArrowDown', 'Enter');
	assert.equal(await title(), `Report ${wide}`);
	assert.equal(await more(page), HELP);
	await fits(page);
	assert.deepEqual(await clear(), [reporting, true]);
	await press(page, 'Escape');
	assert.equal(await title(), wide);
	const [plain, beside] = await clear();
	assert.ok(plain < reporting && beside, `a page about no report is the menu's own width (${plain})`);
	await fits(page);
});

scene('a TV that owns a room of TVs has nobody to report anyone to', async () => {
	const ana = await visit(), code = await create(ana.page, 'Ana');
	const first = await visit(`?tv#${code}`, TV);
	await inRoom(first.page);
	const second = await visit(`?tv#${code}`, TV);
	await inRoom(second.page);
	await ana.page.click('#room-leave');
	await first.page.waitForFunction(() => window.__hywtTest.room().isOwner);
	// The owner's People has Block alone, and the other TV is told why it can't report the owner.
	await press(first.page, 'Enter', 'ArrowDown', 'ArrowDown', 'Enter', 'Enter');
	assert.deepEqual((await paged(first.page))[2], ['Block TV', 'Back']);
	await press(second.page, 'Enter', 'ArrowDown', 'ArrowDown', 'Enter', 'Enter', 'ArrowDown', 'Enter');
	assert.deepEqual((await paged(second.page)).slice(1), ['TV owns this room, so there is no one in it '
		+ 'to report them to. You can block TV on this TV, or leave the room.', ['Back']]);
});

scene('a new TV agrees to the room rules before its first room, and can read them again', async () => {
	const ana = await visit();
	assert.equal(await ana.page.isVisible('#lobby-rules'), false, 'a TV\'s alone');
	const code = await create(ana.page, 'Ana');
	// The link would join at once: the rules come first, in the front page's place.
	const {page} = await visit(`?tv#${code}`, NEW_TV);
	await page.waitForSelector('#tv-rules:not([hidden])');
	assert.equal(await focused(page), 'tv-rules-agree');
	// The rules' first line says the age, and the button agrees to them.
	assert.deepEqual([await page.textContent('#tv-rules h2'),
		await page.textContent('#tv-rules .rules-words p'), await page.textContent('#tv-rules-agree'),
		await page.textContent('#lobby-rules')],
	['Rules', 'You must be 18 or older to join a room.', 'Agree', 'Rules']);
	assert.deepEqual([await page.isVisible('#lobby-form'), await page.isVisible('#tv-rules-agreed')],
		[false, false]);
	// All of it inside the part of the screen that every TV shows.
	const fits = async () => {
		const ends = await page.evaluate(() => document.querySelector('#lobby .card')
			.getBoundingClientRect().bottom / window.innerHeight);
		assert.ok(ends <= 0.95, `the rules end at ${Math.round(ends * 100)}% of the screen`);
	};
	await fits();
	// Back: no room, and the form again with the remote on Join.
	await press(page, 'Escape');
	assert.deepEqual([await page.isVisible('#tv-rules'), await page.isVisible('#lobby-form'),
		await focused(page)], [false, true, 'lobby-join']);
	await sleep(500);
	assert.equal(await ana.page.evaluate(() => window.__hywtTest.room().others().length), 0);
	assert.equal(await page.evaluate(() => window.__hywtBack()), false, 'Back is the app\'s again');
	// Join asks again. The arrows find both buttons, and Back is one of them.
	await press(page, 'Enter');
	await page.waitForSelector('#tv-rules:not([hidden])');
	await press(page, 'ArrowRight');
	assert.equal(await focused(page), 'tv-rules-back');
	await press(page, 'Enter');
	assert.deepEqual([await page.isVisible('#tv-rules'), await focused(page)], [false, 'lobby-join']);
	await press(page, 'Enter');
	await page.waitForSelector('#tv-rules:not([hidden])');
	await press(page, 'ArrowRight', 'ArrowLeft');
	assert.equal(await focused(page), 'tv-rules-agree');
	await press(page, 'Enter');
	await inRoom(page);

	// The TV remembers: the next room asks nothing, and Rules shows them without the ask.
	await press(page, 'Enter', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter');
	await page.waitForSelector('#lobby:not([hidden])');
	await press(page, 'ArrowDown', 'ArrowDown', 'ArrowRight');
	assert.equal(await focused(page), 'lobby-rules');
	await press(page, 'Enter');
	assert.deepEqual([await page.isVisible('#tv-rules'), await page.isVisible('#tv-rules-agree'),
		await page.isVisible('#tv-rules-agreed'), await focused(page)],
	[true, false, true, 'tv-rules-back']);
	// A line longer than when they were asked.
	await fits();
	await press(page, 'Escape');
	assert.deepEqual([await page.isVisible('#tv-rules'), await focused(page)], [false, 'lobby-rules']);
	await press(page, 'ArrowLeft', 'Enter');
	await inRoom(page);
	await page.reload();
	await inRoom(page);
});

scene('a computer and a TV show the same room rules, each with its own way to act on them', async () => {
	const words = (page) => page.evaluate(() => [...document.querySelectorAll(
		'#rules-words > p, #rules-words li')].map((node) => node.textContent.trim()));
	const {page} = await visit();
	await page.waitForSelector('#lobby:not([hidden])');
	// A computer asks in a dialog (rules.test.cjs): the front page's button is a TV's alone.
	assert.deepEqual([await page.isVisible('#lobby-rules'), await page.isVisible('#rules-dialog')],
		[false, false]);
	await page.click('#lobby-rules-link');
	await page.waitForSelector('#rules-dialog[open]');
	const read = await words(page);
	assert.equal(read.length, 9, 'the age, what a room is for, and seven rules');
	assert.equal(read[0], 'You must be 18 or older to join a room.');
	assert.ok(await page.isVisible('#rules-dialog li'));
	assert.match(await page.textContent('#rules-dialog'),
		/hide their screen, mute them, or report them to the room's owner in People/);
	assert.doesNotMatch(await page.textContent('#rules-dialog'), /press OK/);
	await page.click('#rules-done');
	assert.equal(await page.isVisible('#rules-dialog'), false);
	// In a room they are behind Settings, which stays open under them.
	await create(page, 'Ana');
	await page.click('#room-settings');
	await page.click('#settings-rules');
	await page.waitForSelector('#rules-dialog[open]');
	assert.ok(await page.isVisible('#rules-dialog li'));
	await page.keyboard.press('Escape');
	assert.deepEqual([await page.isVisible('#rules-dialog'), await page.isVisible('#settings-dialog')],
		[false, true]);

	// A TV reads the same words in its front page's place, with its own way to act on them.
	const {page: tv} = await visit('?tv', TV);
	await tv.waitForSelector('#lobby:not([hidden])');
	assert.equal(await tv.isVisible('#lobby-rules-link'), false, 'a mouse\'s alone');
	await press(tv, 'ArrowDown', 'ArrowDown', 'ArrowRight', 'Enter');
	await tv.waitForSelector('#tv-rules:not([hidden])');
	assert.deepEqual(await words(tv), read);
	assert.ok(await tv.isVisible('#tv-rules li'));
	assert.match(await tv.textContent('#tv-rules'), /press OK in the room, then People, to hide their screen, block them, or report them to the room's owner/);
});

// The app's bridge alone: the boxes take typing only from OK on them.
const inApp = () => {
	window.HywtTV = {plays: () => true, awake: () => {}};
};

scene('the front page keeps the remote its place, and everything it asks and says fits the screen', async () => {
	const ana = await visit(), code = await create(ana.page, 'Ana');
	await ana.page.evaluate(() => window.__hywtTest.room().setPassword('lakehouse'));
	const {page} = await visit('?tv', {...TV, init: inApp});
	await page.waitForSelector('#lobby:not([hidden])');
	const type = async (text) => {
		await press(page, 'Enter');
		await page.keyboard.press('Control+A');
		await page.keyboard.type(text);
	};
	const told = () => page.waitForSelector('#lobby-error:not([hidden])').then(() => page.textContent('#lobby-error'));
	// No code: a remote pastes nothing, so the words don't ask it to.
	await press(page, 'ArrowDown', 'ArrowDown', 'Enter');
	assert.equal(await told(), 'Enter the room code.');
	assert.equal(await focused(page), 'lobby-code');
	// A code no room has: the remote is on the code again, to change it.
	await type('QRS789');
	await press(page, 'ArrowDown', 'ArrowDown', 'Enter');
	assert.equal(await told(), 'No room has that code. Check it with whoever invited you.');
	assert.equal(await focused(page), 'lobby-code', 'a join that failed leaves the remote somewhere');
	// A room with a password, and a wrong one: the remote is on the password.
	await type(code);
	await press(page, 'ArrowDown', 'ArrowDown', 'Enter');
	await page.waitForSelector('#lobby-password-field:not([hidden])');
	assert.equal(await focused(page), 'lobby-password');
	await type('lakehous');
	await press(page, 'ArrowDown', 'ArrowDown', 'Enter');
	assert.equal(await told(), 'That password is not right.');
	assert.equal(await focused(page), 'lobby-password');
	// The most the page ever shows there, with its longest words: all of it inside the part of
	// the screen that every TV shows.
	const longest = await page.evaluate(async () => {
		const {ERROR_TEXT} = await import('/js/net/protocol.js');
		const [words] = Object.values(ERROR_TEXT).sort((a, b) => b.length - a.length);
		document.getElementById('lobby-error').textContent = words;
		return words;
	});
	const low = await page.evaluate(() => Object.fromEntries(['#lobby-join', '#lobby .fine']
		.map((which) => [which, document.querySelector(which).getBoundingClientRect().bottom
			/ window.innerHeight])));
	for (const [which, at] of Object.entries(low)) {
		assert.ok(at <= 0.95, `${which} ends at ${Math.round(at * 100)}% of the screen, saying "${longest}"`);
	}
	await type('lakehouse');
	await press(page, 'ArrowDown', 'ArrowDown', 'Enter');
	await inRoom(page);
});

// The app on a TV whose WebView is too old for the page: one that can show Google Play's page for
// the WebView, one on a TV where it can't, and one from before the app could.
const tooOld = (bridge) => `delete window.VideoDecoder; window.__opened = 0;
	window.HywtTV = {plays: () => true, awake: () => {}, ${bridge}};`;
const SHOWS = 'updates: () => true, update: () => { window.__opened += 1; }';
const CANNOT = 'updates: () => false, update: () => { window.__opened += 1; }';

scene('a TV that cannot play streams is shown the way to its WebView in Google Play, where the app has one', async () => {
	const notice = (page) => page.textContent('#lobby-unsupported');
	const {page} = await visit('?tv', {...TV, init: tooOld(SHOWS)});
	await page.waitForSelector('#lobby:not([hidden])');
	// The way there is where Join room was, with the remote on it.
	assert.equal(await notice(page),
		'This TV cannot play streams yet. Update Android System WebView, then open this app again.');
	assert.deepEqual([await page.isVisible('#lobby-update'), await page.isVisible('#lobby-join'),
		await page.textContent('#lobby-update'), await focused(page)],
	[true, false, 'Open Google Play', 'lobby-update']);
	const low = await page.evaluate(() => Object.fromEntries(['#lobby-update', '#lobby .fine']
		.map((which) => [which, document.querySelector(which).getBoundingClientRect().bottom
			/ window.innerHeight])));
	for (const [which, at] of Object.entries(low)) {
		assert.ok(at <= 0.95, `${which} ends at ${Math.round(at * 100)}% of the screen`);
	}
	// The arrows leave it and find it again, and OK opens the page.
	await press(page, 'ArrowRight');
	assert.equal(await focused(page), 'lobby-rules');
	await press(page, 'ArrowLeft');
	assert.equal(await focused(page), 'lobby-update');
	await press(page, 'ArrowUp', 'ArrowDown');
	assert.equal(await focused(page), 'lobby-update');
	assert.equal(await page.evaluate(() => window.__opened), 0);
	await press(page, 'Enter');
	assert.equal(await page.evaluate(() => window.__opened), 1);

	// Where the app can't show it, or is from before it could, the words say where to look.
	for (const bridge of [CANNOT, 'none: 0']) {
		const {page: other} = await visit('?tv', {...TV, init: tooOld(bridge)});
		await other.waitForSelector('#lobby:not([hidden])');
		assert.equal(await notice(other), 'This TV cannot play streams yet. Update Android System '
			+ 'WebView in the TV\'s app store, then open this app again.', bridge);
		assert.deepEqual([await other.isVisible('#lobby-update'), await other.isVisible('#lobby-join'),
			await other.isDisabled('#lobby-join')], [false, true, true], bridge);
		assert.equal(await other.evaluate(() => window.__opened), 0, bridge);
	}
	// A TV that plays has no such button, and neither has a computer.
	for (const [where, options] of [['?tv', {...TV, init: `window.HywtTV = {plays: () => true, `
		+ `awake: () => {}, ${SHOWS}};`}], ['', {}]]) {
		const {page: able} = await visit(where, options);
		await able.waitForSelector('#lobby:not([hidden])');
		assert.deepEqual([await able.isVisible('#lobby-update'), await able.isVisible('#lobby-join'),
			await able.isVisible('#lobby-unsupported')], [false, true, false], where);
	}
});

// The app, on a chip with H.264 and HEVC up to 1080p60.
const onStick = () => {
	window.__said = [];
	window.HywtTV = {
		plays: (type, width, height) => type !== 'video/av01' && height <= 1080,
		awake: (on) => { window.__said.push(on); },
	};
};

scene('a stick that plays no AV1 and nothing over 1080p gets the most it plays', async () => {
	const ana = await visit(), code = await create(ana.page, 'Ana');
	await pickQuality(ana.page, '1440p · 60 fps');
	await ana.page.click('#tool-screen');
	const rung = () => ana.page.evaluate(() => window.__hywtTest.room().streams.shares.get('screen').rung);
	const note = () => ana.page.textContent('.tile.mine .tile-bar .tile-badge');
	await ana.page.waitForFunction(() => {
		const share = window.__hywtTest.room().streams.shares.get('screen');
		return !!share && share.rung === 0;
	});
	const stick = await visit(`?tv#${code}`, {...TV, init: onStick});
	await inRoom(stick.page);
	await watches(stick.page, 'Ana');
	const entry = await ana.page.evaluate(() => window.__hywtTest.room().others()[0]);
	assert.deepEqual([entry.no_av1, entry.no_1440], [true, true]);
	assert.equal(await rung(), 2, '1080p60: smaller, and as smooth');
	await ana.page.waitForFunction(() => document.querySelector('.tile.mine .tile-bar .tile-badge')
		.textContent.includes('1080p for TV'));
	assert.match(await note(), /^1 person watching · 1080p for TV/);
	const said = () => stick.page.evaluate(() => window.__said);
	assert.deepEqual(await said(), [true], 'the TV stays awake');
	// Only while it shows a screen: with none, a TV may go to its screen saver.
	await ana.page.click('#tool-screen');
	await stick.page.waitForFunction(() => window.__said.length === 2);
	await ana.page.click('#tool-screen');
	await stick.page.waitForFunction(() => window.__said.length === 3);
	assert.deepEqual(await said(), [true, false, true]);
	await press(stick.page, 'Escape', 'Escape');
	await stick.page.waitForSelector('#lobby:not([hidden])');
	assert.deepEqual(await said(), [true, false, true, false]);
	// A box takes typing from OK on it, which brings the TV's keyboard up rather than sending the
	// form, until the arrows leave it.
	const typing = () => stick.page.evaluate(() => !document.activeElement.readOnly);
	assert.equal(await typing(), false);
	await press(stick.page, 'Enter');
	assert.equal(await typing(), true);
	assert.equal(await stick.page.isVisible('#lobby-error'), false);
	await press(stick.page, 'ArrowDown', 'ArrowUp');
	assert.equal(await typing(), false);
	await ana.page.waitForFunction(() => window.__hywtTest.room().streams.shares.get('screen').rung === 0);
	assert.doesNotMatch(await note(), /1080p for/);
});

// A screen of 2560x1440 that changes three times a second, which this machine encodes, converts,
// and decodes in software.
const slowScreen = () => {
	navigator.mediaDevices.getDisplayMedia = async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 2560;
		canvas.height = 1440;
		const pen = canvas.getContext('2d');
		let step = 0;
		setInterval(() => {
			pen.fillStyle = `hsl(${step++ * 20 % 360} 60% 40%)`;
			pen.fillRect(0, 0, 2560, 1440);
			pen.fillStyle = '#fff';
			pen.fillRect(step * 60 % 2400, 600, 160, 240);
		}, 333);
		return new MediaStream([canvas.captureStream(5).getVideoTracks()[0]]);
	};
};
// What a viewer's page shows of the one screen, and what the sharer's sends.
const sees = (page) => page.evaluate(() => {
	const [watcher] = window.__hywtTest.room().streams.watchers.values();
	const canvas = document.querySelector('#grid .tile canvas');
	return {height: canvas && canvas.height, frames: watcher.stats.frames, path: watcher.path,
		peer: watcher.peer, converted: watcher.stats.quality.converted};
});
const tall = (page, height, timeout = 30000) => page.waitForFunction((wanted) => {
	const canvas = document.querySelector('#grid .tile canvas');
	return !!canvas && canvas.height === wanted;
}, height, {timeout});

scene('a viewer makes a 1440p screen smaller for the stick alone, and without one the whole room\'s '
	+ 'is', async () => {
	const ana = await visit('', {init: `(${slowScreen})();`}), code = await create(ana.page, 'Ana');
	await pickQuality(ana.page, '1440p · 30 fps');
	await ana.page.click('#tool-screen');
	const friend = async (name, init) => {
		const {page, ...rest} = await visit(`#${code}`, {init, viewport: {width: 2560, height: 1440}});
		await page.fill('#lobby-name', name);
		await page.click('#lobby-join');
		await inRoom(page);
		await watches(page, 'Ana');
		await tall(page, 1440);
		return {page, ...rest};
	};
	const ben = await friend('Ben', 'window.__hywtMediaConvert = true;');
	const cat = await friend('Cat');
	const rungs = await ana.page.evaluateHandle(() => {
		const seen = [], share = window.__hywtTest.room().streams.shares.get('screen');
		setInterval(() => { if (seen.at(-1) !== share.rung) seen.push(share.rung); }, 50);
		return seen;
	});
	const {page} = await visit(`?tv#${code}`, {...TV, init: onStick});
	await inRoom(page);
	await watches(page, 'Ana');
	await tall(page, 1080);
	const first = await sees(page);
	assert.deepEqual([first.path, first.converted], ['forwarded', true]);
	assert.equal(first.peer, await ben.page.evaluate(() => window.__hywtTest.room().me));
	await page.waitForFunction((then) => [...window.__hywtTest.room().streams.watchers.values()][0]
		.stats.frames > then + 5, first.frames);
	// Nobody else notices: the share stays as it is, and nothing is said of a TV.
	assert.deepEqual([(await sees(ben.page)).height, (await sees(cat.page)).height], [1440, 1440]);
	assert.deepEqual(await rungs.jsonValue(), [1]);
	assert.doesNotMatch(await ana.page.textContent('.tile.mine .tile-bar .tile-badge'), /1080p for/);
	await press(page, 'Enter');
	await page.waitForFunction(() => /^1080p, \d+ fps, H\.264$/.test(
		document.querySelector('.tv-playing').textContent));
	await press(page, 'Escape');
	// The one that converts leaves: the room's picture is 1080p while the stick is there.
	await ben.close();
	open.splice(open.findIndex((one) => one.page === ben.page), 1);
	await tall(cat.page, 1080);
	await ana.page.waitForFunction(() => document.querySelector('.tile.mine .tile-bar .tile-badge')
		.textContent.includes('1080p for TV'));
	const before = (await sees(page)).frames;
	await page.waitForFunction((then) => [...window.__hywtTest.room().streams.watchers.values()][0]
		.stats.frames > then + 5, before);
	const last = await sees(page);
	assert.deepEqual([last.height, last.converted], [1080, false]);
});

scene('a TV that is left with the room hands it to someone who can run it', async () => {
	const ana = await visit(), code = await create(ana.page, 'Ana');
	const {page} = await visit(`?tv#${code}`, TV);
	await inRoom(page);
	const owns = (whose) => whose.evaluate(() => {
		const room = window.__hywtTest.room();
		return !!room && room.isOwner;
	});
	assert.equal(await ana.page.evaluate(() => window.__hywtTest.room().others()[0].tv), true);
	assert.deepEqual([await owns(ana.page), await owns(page)], [true, false]);
	// Ana's page goes, and the TV has been there longest. She is back as someone new.
	await ana.page.reload();
	await inRoom(ana.page);
	await ana.page.waitForFunction(() => document.getElementById('toasts').textContent
		.includes('TV made you the room owner.'));
	assert.deepEqual([await owns(ana.page), await owns(page)], [true, false]);
});

scene('a TV types the room\'s new password with its remote', async () => {
	const ana = await visit(), code = await create(ana.page, 'Ana');
	const {page} = await visit(`?tv#${code}`, TV);
	await inRoom(page);
	await page.waitForFunction(() => window.__hywtTest.room().chat.ready);
	await ana.page.click('#room-lock');
	await ana.page.fill('#password-input', 'correct horse');
	await ana.page.click('#password-save');
	await page.waitForSelector('#question-field:not([hidden])');
	// The arrows reach the field, and OK makes it take typing, as the lobby's do.
	await press(page, 'ArrowDown');
	assert.equal(await focused(page), 'question-input');
	await press(page, 'Enter');
	await page.keyboard.type('correct horse');
	await press(page, 'Enter');
	await page.waitForSelector('#question-field', {state: 'hidden'});
	assert.ok(await page.evaluate(() => document.getElementById('tv-menu').hidden));
});
