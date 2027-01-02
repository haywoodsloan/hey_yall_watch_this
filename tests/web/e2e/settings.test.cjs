// The Settings dialog and joining straight from an invite link, driven through the page the
// way people use them: the buttons, the fields, the switches and the lists, with Chromium's
// fake microphones and speakers (three of each: a default and two more).

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {chromium} = require('playwright');
const {
	create, firefoxSpeakers, join, launch, loudness, person, room, sleep, startServer, watches,
} = require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};
const done = async () => {
	const errors = open.flatMap((visitor) => visitor.errors);
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	assert.deepEqual(errors, [], 'no page threw');
};
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		await done();
	}
});

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

// A browser that remembers `stored` (settings.js's values) from an earlier visit. Only the
// first load is given it: a reload keeps what the page itself remembered since.
const remembering = (stored) => `if (!localStorage.getItem('hywt.settings.v1')) {
	localStorage.setItem('hywt.settings.v1', ${JSON.stringify(JSON.stringify(stored))});
}`;
const remembered = (page, key) => page.evaluate(async (name) =>
	(await import('/js/settings.js')).settings.get(name), key);
const isOpen = (page) => page.evaluate(() => document.getElementById('settings-dialog').open);
const focused = (page) => page.evaluate(() => document.activeElement && document.activeElement.id);
const inRoom = (page) => page.waitForSelector('#room:not([hidden])');
// Waits for a toast that says `text`, in the page or in the open dialog.
const toasted = (page, text) => page.waitForFunction((words) =>
	[...document.querySelectorAll('.toast')].some((node) => node.textContent === words), text);
// Waits until `read` (run in the page, and may be async) gives true. Playwright's own wait
// takes a promise for a true answer, so an async check needs this.
const until = async (page, read, arg) => {
	for (const end = Date.now() + 20000; Date.now() < end; await sleep(50)) {
		if (await page.evaluate(read, arg)) return;
	}
	assert.fail('it did not happen in time');
};
const names = (page) => page.locator('.person-name').allTextContents();
const options = (page, id) => page.locator(`#${id} option`).allTextContents();

scene('Settings opens from the lobby and the room, and closes every way', async () => {
	const ana = await visit();
	const {page} = ana;
	await page.click('#lobby-settings');
	assert.ok(await isOpen(page));
	assert.deepEqual(await page.locator('.settings-title').allTextContents(),
		['You', 'Appearance', 'Sound', 'Focus', 'Streaming']);
	assert.deepEqual(await page.locator('#settings-dialog .switch-label').allTextContents(),
		['Always ask for my name before joining', 'Post a chat note when I pick a status',
			'Only send my voice', 'Spread voices left and right', 'Quieter screen sound while someone talks',
			'Join and stream sounds', 'Chat message sound', 'Play /tts messages', 'Even out loudness',
			'Gentler sound', 'Clearer speech', 'Voice gate', 'Extra noise cancelling', 'Join and chat chimes',
			'Pop-up notices', 'Pointing ripples', 'Drawings on screens', 'Reading messages aloud', 'Motion',
			'Bandwidth saver', 'Stronger compression']);
	// Each sound's switch says what it does in one line.
	assert.equal(await page.textContent('#settings-chat-sound-note'),
		'Play a soft sound when someone else sends a message.');
	assert.equal(await page.textContent('#settings-tts-play-note'),
		'Read a message that starts with /tts aloud when it arrives.');
	// With no name remembered, the note says so.
	assert.equal(await page.textContent('#settings-ask-name-note'),
		'When off, an invite link takes you straight into the room under the last name you used.');
	// Outside a room a name only goes to what is remembered, and the lobby's field.
	await page.fill('#settings-name', '  Ana ');
	assert.equal(await page.textContent('#settings-ask-name-note'),
		'When off, an invite link takes you straight into the room as Ana.', 'it follows the field');
	await page.press('#settings-name', 'Enter');
	assert.ok(await isOpen(page), 'Enter applies it and keeps the dialog open');
	assert.equal(await page.inputValue('#settings-name'), 'Ana');
	assert.equal(await remembered(page, 'name'), 'Ana');
	assert.equal(await page.inputValue('#lobby-name'), 'Ana');
	await page.keyboard.press('Escape');
	assert.ok(!(await isOpen(page)));
	assert.equal(await focused(page), 'lobby-settings', 'the focus goes back where it was');
	// In the room: Done, the close button and a click on the dimmed page around it.
	await page.click('#lobby-create');
	await inRoom(page);
	assert.equal(await page.getAttribute('#room-settings', 'title'),
		'Your name, microphone, and speakers');
	for (const close of [() => page.click('#settings-done'), () => page.click('#settings-close'),
		() => page.mouse.click(20, 400), () => page.keyboard.press('Escape')]) {
		await page.click('#room-settings');
		assert.ok(await isOpen(page));
		assert.equal(await page.inputValue('#settings-name'), 'Ana');
		await close();
		assert.ok(!(await isOpen(page)));
		assert.equal(await focused(page), 'room-settings');
	}
	// A click inside it leaves it open.
	await page.click('#room-settings');
	await page.click('#settings-title');
	assert.ok(await isOpen(page));
	// Leaving the room closes it along with the room.
	await page.evaluate(() => window.__hywtTest.room().leave());
	await page.waitForSelector('#lobby:not([hidden])');
	assert.ok(!(await isOpen(page)));
});

scene('a name changed in Settings reaches the room and the next visit, and an empty one is refused', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	assert.equal(await join(ben.page, 'Ben'), '');
	const {page} = ben;
	await page.click('#room-settings');
	await page.fill('#settings-name', '   ');
	await page.press('#settings-name', 'Enter');
	assert.equal(await page.inputValue('#settings-name'), 'Ben', 'the field goes back');
	await page.fill('#settings-name', 'Benjamin');
	// Leaving the field applies it.
	await page.click('#settings-mic');
	await ana.page.waitForFunction(() => [...document.querySelectorAll('.person-name')]
		.some((node) => node.textContent === 'Benjamin'));
	await toasted(ana.page, 'Ben is now Benjamin.');
	await page.waitForFunction(() => [...document.querySelectorAll('.person-name')]
		.some((node) => node.textContent.startsWith('Benjamin')));
	assert.equal(await page.textContent('#settings-ask-name-note'),
		'When off, an invite link takes you straight into the room as Benjamin.');
	// While the server cannot be told, the name stays typed and the dialog says why.
	await room(page, () => {
		const net = window.__hywtTest.room().net;
		net.realSend = net.send;
		net.send = () => false;
	});
	await page.fill('#settings-name', 'Bo');
	await page.click('#settings-done');
	assert.ok(await isOpen(page));
	assert.equal(await page.textContent('#settings-name-error'),
		'The server could not be reached. Try again in a moment.');
	assert.equal(await page.inputValue('#settings-name'), 'Bo');
	await room(page, () => {
		const net = window.__hywtTest.room().net;
		net.send = net.realSend;
	});
	await page.fill('#settings-name', 'Benjamin');
	await page.click('#settings-done');
	assert.ok(!(await isOpen(page)));
	assert.equal(await remembered(page, 'name'), 'Benjamin');
	assert.deepEqual((await names(ana.page)).sort(), ['Ana', 'Benjamin']);
	// Another visit's lobby has it.
	const again = await visit({storage: await ben.context.storageState()});
	assert.equal(await again.page.inputValue('#lobby-name'), 'Benjamin');
});

scene('a name the server does not take stays typed, with why, until one is taken', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	assert.equal(await join(ben.page, 'Ben'), '');
	const {page} = ben;
	const REFUSED = 'The server did not take that name. Try another.';
	// The page only sends names the server takes, so each is spoiled on its way out.
	const spoil = (on) => page.evaluate((spoiling) => {
		const net = window.__hywtTest.room().net;
		net.realSend = net.realSend || net.send;
		net.send = !spoiling ? net.realSend : (message) => net.realSend(message.type === 'rename'
			? {...message, name: ` ${message.name}`} : message);
	}, on);
	await spoil(true);
	await page.click('#room-settings');
	await page.fill('#settings-name', 'Benjamin');
	await page.press('#settings-name', 'Enter');
	await page.waitForFunction((text) =>
		document.getElementById('settings-name-error').textContent === text, REFUSED);
	assert.ok(await page.isVisible('#settings-name-error'));
	assert.equal(await page.inputValue('#settings-name'), 'Benjamin');
	assert.equal(await remembered(page, 'name'), 'Ben');
	assert.deepEqual((await names(ana.page)).sort(), ['Ana', 'Ben']);
	// Asked again once the server will take it: the line goes and the name is theirs.
	await spoil(false);
	await page.press('#settings-name', 'Enter');
	await toasted(ana.page, 'Ben is now Benjamin.');
	await page.waitForFunction(() => document.getElementById('settings-name-error').hidden);
	await until(page, async () =>
		(await import('/js/settings.js')).settings.get('name') === 'Benjamin');
	// With Settings already closed, a toast says it instead.
	await spoil(true);
	await page.fill('#settings-name', 'Benny');
	await page.click('#settings-done');
	assert.ok(!(await isOpen(page)));
	await toasted(page, REFUSED);
	assert.equal(await remembered(page, 'name'), 'Benjamin');
	// Settings opens on the name they still have.
	await page.click('#room-settings');
	assert.equal(await page.inputValue('#settings-name'), 'Benjamin');
	assert.deepEqual((await names(ana.page)).sort(), ['Ana', 'Benjamin']);
});

scene('an invite link with a remembered name joins straight away, unless asked not to', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: remembering({name: 'Ben'})});
	const {page} = ben;
	await inRoom(page);
	await toasted(page, 'Joined as Ben (can be changed in Settings).');
	await ana.page.waitForFunction(() => document.querySelectorAll('.person').length === 2);
	// Leaving goes to the lobby and stays there.
	await page.click('#room-leave');
	await page.waitForSelector('#lobby:not([hidden])');
	await sleep(1000);
	assert.ok(await page.isVisible('#lobby-form'));
	assert.ok(await page.isHidden('#lobby-joining'));
	assert.equal(await page.evaluate(() => location.hash), '');
	// A link opened in the lobby with another name typed waits for Join, and goes in under it.
	await page.fill('#lobby-name', 'Benedict');
	await page.evaluate((which) => { location.hash = which; }, code);
	await page.waitForFunction((label) =>
		document.getElementById('lobby-join').textContent === label, `Join room ${code}`);
	await sleep(500);
	assert.ok(await page.isVisible('#lobby-form'));
	assert.equal(await page.inputValue('#lobby-name'), 'Benedict');
	await page.click('#lobby-join');
	await inRoom(page);
	assert.equal(await remembered(page, 'name'), 'Benedict');
	await page.click('#room-leave');
	await page.waitForSelector('#lobby:not([hidden])');
	// A link opened in the lobby with the remembered name in the form joins straight away.
	await page.fill('#lobby-name', 'Ben');
	await page.click('#lobby-settings');
	await page.fill('#settings-name', 'Ben');
	await page.click('#settings-done');
	await page.evaluate((which) => { location.hash = which; }, code);
	await inRoom(page);
	await toasted(page, 'Joined as Ben (can be changed in Settings).');
	// With "Always ask" on, the same link shows the lobby with the name filled in.
	await page.click('#room-settings');
	assert.equal(await page.getAttribute('#settings-ask-name', 'aria-checked'), 'false');
	await page.click('#settings-ask-name');
	assert.equal(await page.getAttribute('#settings-ask-name', 'aria-checked'), 'true');
	assert.equal(await remembered(page, 'askName'), true);
	await page.click('#settings-done');
	const asked = await visit({hash: code, storage: await ben.context.storageState()});
	await asked.page.waitForSelector('#lobby:not([hidden])');
	await sleep(500);
	assert.ok(await asked.page.isVisible('#lobby-form'));
	assert.equal(await asked.page.inputValue('#lobby-name'), 'Ben');
	assert.equal(await asked.page.textContent('#lobby-join'), `Join room ${code}`);
	assert.equal(await join(asked.page, 'Ben'), '');
});

scene('a link to a room with a password asks for it, without an error', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#room-lock');
	await ana.page.fill('#password-input', 'correct horse');
	await ana.page.click('#password-save');
	await ana.page.waitForFunction(() =>
		document.getElementById('room-lock-text').textContent === 'Password on');
	const ben = await visit({hash: code, init: remembering({name: 'Ben'})});
	const {page} = ben;
	await page.waitForSelector('#lobby-password-field:not([hidden])');
	assert.ok(await page.isVisible('#lobby-form'));
	assert.ok(await page.isHidden('#lobby-joining'));
	assert.ok(await page.isHidden('#lobby-error'));
	assert.equal(await page.inputValue('#lobby-name'), 'Ben');
	assert.equal(await join(page, 'Ben', {password: 'correct horse'}), '');
	// Joined by the form, so nothing is said about Settings.
	await sleep(300);
	assert.ok(!(await page.locator('.toast').allTextContents()).some((text) =>
		text.startsWith('Joined as')));
});

scene('a link to a room that does not exist says so once', async () => {
	// Counts the signaling sockets the page opens: one try, not a loop.
	const counting = `${remembering({name: 'Ben'})}
		window.__hywtSockets = 0;
		const Real = window.WebSocket;
		window.WebSocket = function (...args) { window.__hywtSockets++; return new Real(...args); };
		window.WebSocket.prototype = Real.prototype;
		Object.assign(window.WebSocket, {CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3});`;
	const ben = await visit({hash: 'ZZZZ22', init: counting});
	const {page} = ben;
	await page.waitForSelector('#lobby-error:not([hidden])');
	assert.equal(await page.textContent('#lobby-error'),
		'No room has that code. Check it with whoever invited you.');
	await sleep(1500);
	assert.ok(await page.isVisible('#lobby-form'));
	assert.ok(await page.isHidden('#room'));
	assert.equal(await page.evaluate(() => window.__hywtSockets), 1);
});

scene('the lists show the devices, and a pick moves the microphone and the speakers', async () => {
	const ana = await visit();
	const {page} = ana;
	await create(page, 'Ana');
	await page.click('#tool-mic');
	await page.waitForFunction(() => window.__hywtTest.room().captures.has('mic'));
	await page.click('#room-settings');
	await page.waitForFunction(() => document.querySelectorAll('#settings-mic option').length > 1);
	const mics = await options(page, 'settings-mic');
	const speakers = await options(page, 'settings-speaker');
	assert.equal(mics.length, 3, mics.join());
	assert.equal(speakers.length, 3, speakers.join());
	assert.equal(mics[0], 'System default');
	assert.equal(speakers[0], 'System default');
	assert.ok(await page.isHidden('#settings-devices-note'));
	assert.equal(await page.inputValue('#settings-mic'), '', 'the default is the one in use');
	// The second microphone, while it is shared: the live track is that device's.
	const second = await page.locator('#settings-mic option').nth(2).getAttribute('value');
	await page.selectOption('#settings-mic', second);
	await page.waitForFunction((id) => {
		const track = window.__hywtTest.room().captures.get('mic').stream.getAudioTracks()[0];
		return track.readyState === 'live' && track.getSettings().deviceId === id;
	}, second);
	assert.equal(await remembered(page, 'micId'), second);
	assert.equal(await page.inputValue('#settings-mic'), second);
	// The speakers move the page's sound clock, and Test plays on them.
	const speaker = await page.locator('#settings-speaker option').nth(2).getAttribute('value');
	await page.selectOption('#settings-speaker', speaker);
	await until(page, async (id) =>
		(await import('/js/engine/audio.js')).audioContext().sinkId === id, speaker);
	assert.equal(await remembered(page, 'speakerId'), speaker);
	assert.ok(await loudness(page) < 0.01, 'quiet before the test');
	const heard = loudness(page);
	await sleep(100);
	await page.click('#settings-speaker-test');
	assert.ok(await heard > 0.1, 'the test tone plays');
	// The next time it opens, it shows the same.
	await page.click('#settings-done');
	await page.click('#room-settings');
	await page.waitForFunction((id) => document.getElementById('settings-speaker').value === id,
		speaker);
	assert.equal(await page.inputValue('#settings-mic'), second);
});

test('before the microphone is allowed, the lists hold the default and say how to name them', async () => {
	// No fake prompt: the page has not been allowed the microphone, and headless Chromium
	// refuses to ask, which is what a person saying no looks like.
	const plain = await chromium.launch({args: ['--use-fake-device-for-media-stream']});
	try {
		const page = await (await plain.newContext()).newPage();
		const errors = [];
		page.on('pageerror', (error) => errors.push(String(error)));
		await page.goto(server.url);
		await page.click('#lobby-settings');
		await page.waitForSelector('#settings-devices-note:not([hidden])');
		assert.equal(await page.$eval('#settings-sound', (title) => title.nextElementSibling.id),
			'settings-devices-note', 'right under the heading');
		assert.deepEqual(await options(page, 'settings-mic'), ['System default']);
		assert.deepEqual(await options(page, 'settings-speaker'), ['System default']);
		await page.click('#settings-devices-allow');
		await toasted(page, 'The microphone is blocked for this site. Allow it in the browser\'s '
			+ 'address bar and try again.');
		assert.ok(await page.isVisible('#settings-devices-note'));
		assert.deepEqual(errors, []);
	} finally {
		await plain.close();
	}
});

// Firefox's way with speakers (helpers.cjs's `firefoxSpeakers`): the browser asks the person
// about each one in a prompt of its own.
scene('where the browser asks about each speaker, a no says so and the list goes back', async () => {
	const {page} = await visit({init: firefoxSpeakers});
	await create(page, 'Ana');
	await page.click('#room-settings');
	await page.waitForFunction(() =>
		document.querySelectorAll('#settings-speaker option').length === 3);
	assert.ok(await page.isVisible('#settings-speaker-field'));
	const id = await page.locator('#settings-speaker option').nth(2).getAttribute('value');
	await page.evaluate(() => { window.__hywtAnswer = 'refuse'; });
	await page.selectOption('#settings-speaker', id);
	await toasted(page, 'Those speakers could not be used, so the system default is playing.');
	assert.equal(await page.inputValue('#settings-speaker'), '');
	assert.equal(await remembered(page, 'speakerId'), '');
	// Allowed, it stays chosen and the Test tone has somewhere to play.
	await page.evaluate(() => { window.__hywtAnswer = ''; });
	await page.selectOption('#settings-speaker', id);
	await until(page, async (which) =>
		(await import('/js/engine/audio.js')).outputId() === which, id);
	assert.equal(await page.inputValue('#settings-speaker'), id);
	assert.equal(await remembered(page, 'speakerId'), id);
	await page.click('#settings-speaker-test');
	assert.equal(await page.evaluate(() => window.__hywtPlayer.paused), false);
});

// A list has no arrow of the browser's (a stub against the edge): app.css draws one, which a
// `background` shorthand on a list would take away.
scene('every list draws the page\'s own arrow, clear of its text', async () => {
	const {page} = await visit();
	await create(page, 'Ana');
	await page.click('#room-settings');
	const lists = await page.evaluate(() => [...document.querySelectorAll('select')].map((list) => {
		const style = getComputedStyle(list);
		return {
			id: list.id,
			appearance: style.appearance,
			arrow: style.backgroundImage.startsWith('url("data:image/svg+xml'),
			repeat: style.backgroundRepeat,
			room: parseFloat(style.paddingRight),
		};
	}));
	assert.deepEqual(lists.map((list) => list.id).sort(),
		['person-status', 'settings-mic', 'settings-speaker', 'settings-voice']);
	for (const list of lists) {
		assert.equal(list.appearance, 'none', list.id);
		assert.ok(list.arrow, `${list.id} has the arrow`);
		assert.equal(list.repeat, 'no-repeat', list.id);
		assert.ok(list.room >= 20, `${list.id} keeps its text off the arrow`);
	}
});

scene('settings sit evenly apart, each heading by its own section, and a slider is as wide as a field',
	async () => {
		const {page} = await visit();
		await page.click('#lobby-settings');
		// The space above each heading and each setting shown, with the notice about the device
		// names and without it.
		const spaces = (noted) => page.evaluate((shown) => {
			document.getElementById('settings-devices-note').hidden = !shown;
			// Focus mode's switches are a section inside a section, measured as one part.
			const parts = [...document.querySelectorAll(
				'.settings-section:not(.settings-section .settings-section) > :not(.visually-hidden)')]
				.filter((node) => !node.hidden);
			return parts.slice(1).map((node, index) => ({
				kind: node.className,
				after: parts[index].className,
				space: node.getBoundingClientRect().top - parts[index].getBoundingClientRect().bottom,
			}));
		}, noted);
		for (const noted of [false, true]) {
			const found = await spaces(noted);
			assert.equal(found.filter(({kind}) => kind.startsWith('notice')).length, noted ? 1 : 0);
			assert.ok(found.length >= 8, JSON.stringify(found));
			for (const {kind, after, space} of found) {
				const wanted = kind === 'settings-title' ? 36
					// Noise cancelling and Easier listening each sit below a rule, a little further down.
					: after === 'settings-title' || after === 'settings-note' ? 12
						: kind === 'noise' || kind === 'comfort' ? 28 : 20;
				assert.ok(Math.abs(space - wanted) < 0.1, `${kind} after ${after}: ${space}`);
			}
		}
		const laid = await page.evaluate(() => {
			const box = (id) => document.getElementById(id).getBoundingClientRect();
			const right = (part) => document.querySelector(`#settings-tts-volume-field ${part}`)
				.getBoundingClientRect().right;
			return {
				slider: box('settings-tts-volume-field').right - right('.volume'),
				value: box('settings-tts-volume-field').right - right('.volume-value'),
				wide: box('settings-tts-volume').width > box('settings-mic').width * 0.8,
			};
		});
		assert.deepEqual(laid, {slider: 0, value: 0, wide: true});
	});

scene('the bandwidth saver is remembered and makes every watch an end of the tree', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code, init: remembering({name: 'Ben'})});
	const {page} = ben;
	await inRoom(page);
	await watches(page, 'Ana');
	const leaf = () => page.evaluate(async () => {
		const {links} = await import('/js/engine/state.js');
		const current = window.__hywtTest.room();
		const anaId = [...current.members.values()].find((member) => member.name === 'Ana').id;
		const watcher = current.streams.watchers.get(`${anaId}:screen`);
		return !!links.get(watcher.link).leaf;
	});
	assert.equal(await leaf(), false);
	await page.click('#room-settings');
	await page.click('#settings-saver');
	assert.equal(await page.getAttribute('#settings-saver', 'aria-checked'), 'true');
	assert.equal(await remembered(page, 'bandwidthSaver'), true);
	await until(page, async () => {
		const {links} = await import('/js/engine/state.js');
		const current = window.__hywtTest.room();
		return [...current.streams.watchers.values()].every((watcher) =>
			!watcher.link || links.get(watcher.link).leaf);
	});
	assert.equal(await leaf(), true);
	await page.click('#settings-done');
	// Reloaded on the room's link, the page joins again with the saver still on.
	await page.reload();
	await inRoom(page);
	await watches(page, 'Ana');
	assert.equal(await leaf(), true);
	await page.click('#room-settings');
	assert.equal(await page.getAttribute('#settings-saver', 'aria-checked'), 'true');
	// And off again.
	await page.click('#settings-saver');
	assert.equal(await remembered(page, 'bandwidthSaver'), false);
	await until(page, async () => {
		const {links} = await import('/js/engine/state.js');
		const current = window.__hywtTest.room();
		return [...current.streams.watchers.values()].some((watcher) =>
			watcher.link && links.get(watcher.link) && !links.get(watcher.link).leaf);
	});
});

scene('on a short window the dialog scrolls inside itself, and Done is in reach', async () => {
	const ana = await visit({viewport: {width: 1280, height: 700}});
	const {page} = ana;
	await create(page, 'Ana');
	await page.click('#room-settings');
	const box = await page.locator('#settings-dialog').boundingBox();
	assert.ok(box.y >= 0 && box.y + box.height <= 700, JSON.stringify(box));
	await page.locator('#settings-done').scrollIntoViewIfNeeded();
	const doneBox = await page.locator('#settings-done').boundingBox();
	assert.ok(doneBox.y >= 0 && doneBox.y + doneBox.height <= 700, JSON.stringify(doneBox));
	await page.click('#settings-done');
	assert.ok(!(await isOpen(page)));
});
