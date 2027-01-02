// The page on a TV, driven with a remote's keys alone: joining by the code, the menu, several
// screens, the voices, and what a stick's chip plays deciding what the room is sent. The app
// around it is tested on an emulator (tv/android, .github/workflows/tv.yml).

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeMic, launch, person, pickQuality, pictured, sleep, startServer, watches,
	watching,
} = require('./helpers.cjs');

let server, browser;
const open = [];
// A TV's app draws the page as 960 pixels across.
const TV = {viewport: {width: 960, height: 540}};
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
	await press(page, 'Enter', 'ArrowDown', 'ArrowDown');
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
