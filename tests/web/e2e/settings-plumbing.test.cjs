// What the Settings dialog calls, driven through the room and the page's modules (the dialog
// itself is tested with the rest of the site): a new name, the microphone and speakers, and
// the bandwidth saver. Chromium's fake devices give three audio inputs and three outputs (a
// default and two more), named once the page may use the microphone, which the fake prompt
// allows.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {after, before, test} = require('node:test');
const {chromium} = require('playwright');
const {
	WAIT_MS, create, firefoxSpeakers, join, launch, person, room, sleep, startServer, watches,
	watching,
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

const me = (page) => room(page, () => window.__hywtTest.room().me);
const names = (page) => room(page, () =>
	[...window.__hywtTest.room().members.values()].map((member) => member.name).sort());
const remembered = (page, key) => page.evaluate(async (name) =>
	(await import('/js/settings.js')).settings.get(name), key);
// Makes the page's sound clock and keeps it where a wait can read it. A wait's own function
// must not be async: Playwright takes the promise it returns for a yes, and waits for nothing.
const clock = (page) => page.evaluate(async () => {
	window.__hywtClock = (await import('/js/engine/audio.js')).audioContext();
});
// The toasts showing now, by their text.
const toasts = (page) => page.locator('.toast').allTextContents();

scene('a new name reaches everyone in the room, and whoever joins later', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	assert.equal(await room(ben.page, () => window.__hywtTest.room().rename('')), false);
	// Asked of the server, the name is not this person's until the server says so.
	assert.deepEqual(await room(ben.page, () => {
		const here = window.__hywtTest.room();
		const asked = here.rename('  Benjamin ');
		return {asked, renaming: here.renaming, hello: here.net.hello.name,
			name: here.members.get(here.me).name};
	}), {asked: true, renaming: 'Benjamin', hello: 'Ben', name: 'Ben'});
	await ana.page.waitForFunction(() => [...window.__hywtTest.room().members.values()]
		.some((member) => member.name === 'Benjamin'));
	assert.deepEqual(await names(ana.page), ['Ana', 'Benjamin']);
	await ana.page.waitForFunction(() => [...document.querySelectorAll('.toast')]
		.some((node) => node.textContent === 'Ben is now Benjamin.'));
	// The one who renamed sees the roster change and no notice about themselves.
	await ben.page.waitForFunction(() => [...window.__hywtTest.room().members.values()]
		.some((member) => member.name === 'Benjamin'));
	assert.ok(!(await toasts(ben.page)).some((text) => text.includes('is now')));
	assert.equal(await remembered(ben.page, 'name'), 'Benjamin');
	assert.equal(await room(ben.page, () => window.__hywtTest.room().net.hello.name), 'Benjamin');
	assert.equal(await room(ben.page, () => window.__hywtTest.room().renaming), null);
	// The same name again sends nothing.
	assert.equal(await room(ben.page, () => window.__hywtTest.room().rename('Benjamin')), true);
	assert.equal(await room(ben.page, () => window.__hywtTest.room().renaming), null);
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	assert.deepEqual(await names(cy.page), ['Ana', 'Benjamin', 'Cy']);
	await sleep(300);
	assert.equal((await toasts(ana.page)).filter((text) => text.includes('is now')).length, 1);
});

scene('a name the server does not take changes nothing, here or for anyone', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	// The page only sends names the server takes, so this one goes around `rename`.
	await room(ben.page, () => {
		const here = window.__hywtTest.room();
		here.renaming = ' Benjamin';
		here.net.send({type: 'rename', name: ' Benjamin'});
	});
	await ben.page.waitForFunction(() => [...document.querySelectorAll('.toast.bad')]
		.some((node) => node.textContent === 'The server did not take that name. Try another.'));
	assert.deepEqual(await room(ben.page, () => {
		const here = window.__hywtTest.room();
		return {renaming: here.renaming, hello: here.net.hello.name,
			name: here.members.get(here.me).name};
	}), {renaming: null, hello: 'Ben', name: 'Ben'});
	assert.equal(await remembered(ben.page, 'name'), 'Ben');
	assert.deepEqual(await names(ana.page), ['Ana', 'Ben']);
	assert.ok(!(await toasts(ana.page)).some((text) => text.includes('is now')));
	// Changing names too often is answered the same way.
	await room(ben.page, () => window.__hywtTest.room().receive(
		{type: 'error', reason: 'too_many_renames'}));
	await ben.page.waitForFunction(() => [...document.querySelectorAll('.toast.bad')]
		.some((node) => node.textContent === 'Too many name changes. Wait a minute and try again.'));
});

scene('a name asked for as the connection dropped is asked for again', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	// As if the rename left the page and the socket died before the server read it.
	await room(ben.page, () => {
		const here = window.__hywtTest.room();
		here.renaming = 'Benjamin';
		here.net.socket.close();
	});
	await ana.page.waitForFunction(() => [...window.__hywtTest.room().members.values()]
		.some((member) => member.name === 'Benjamin'));
	await ben.page.waitForFunction(() => window.__hywtTest.room().renaming === null
		&& window.__hywtTest.room().net.hello.name === 'Benjamin');
	assert.equal(await remembered(ben.page, 'name'), 'Benjamin');
	assert.deepEqual(await names(ben.page), ['Ana', 'Benjamin']);
});

scene('devices are listed by name, and the speakers move the sound or fall back', async () => {
	const ana = await visit();
	const listed = await ana.page.evaluate(async () => {
		const devices = await import('/js/devices.js');
		return {list: await devices.listDevices(), can: devices.canPickSpeaker};
	});
	assert.equal(listed.can, true);
	assert.equal(listed.list.named, true);
	assert.equal(listed.list.mics.length, 2, 'the default entry is left out');
	assert.equal(listed.list.speakers.length, 2);
	for (const device of [...listed.list.mics, ...listed.list.speakers]) {
		assert.ok(device.id && device.id !== 'default' && device.label, JSON.stringify(device));
	}
	const speaker = listed.list.speakers[1].id;
	const moved = await ana.page.evaluate(async (id) => {
		const devices = await import('/js/devices.js');
		const {audioContext} = await import('/js/engine/audio.js');
		const picked = await devices.setSpeaker(id);
		const there = audioContext().sinkId;
		const played = await devices.testSpeaker();
		return {picked, there, played};
	}, speaker);
	assert.deepEqual(moved, {picked: true, there: speaker, played: true});
	assert.equal(await remembered(ana.page, 'speakerId'), speaker);
	// A device that cannot be used leaves the sound on the default, not silent, and is kept.
	const bogus = await ana.page.evaluate(async () => {
		const devices = await import('/js/devices.js');
		const {audioContext} = await import('/js/engine/audio.js');
		const picked = await devices.setSpeaker('no-such-speaker');
		return {picked, there: audioContext().sinkId};
	});
	assert.deepEqual(bogus, {picked: false, there: ''});
	assert.equal(await remembered(ana.page, 'speakerId'), 'no-such-speaker');
	await ana.page.reload();
	await clock(ana.page);
	// The default is where the clock starts, so this waits out the try at the remembered one.
	await sleep(500);
	assert.equal(await ana.page.evaluate(() => window.__hywtClock.sinkId), '');
	assert.equal(await ana.page.evaluate(async () =>
		(await import('/js/devices.js')).setSpeaker('')), true);
});

// Firefox cannot move the sound clock, only an <audio> element (helpers.cjs's
// `firefoxSpeakers` gives Chromium that shape; a real Firefox is not among these tests'
// browsers). What the page says it plays on, in the words of this file's other scenes.
const speakers = (page) => page.evaluate(async () => {
	const audio = await import('/js/engine/audio.js');
	const player = window.__hywtPlayer;
	return {
		out: audio.outputId(),
		asks: window.__hywtAsks.slice(),
		player: player ? {sink: player.sinkId, playing: !player.paused && !!player.srcObject} : null,
	};
});
// How loud the Test tone is in the stream the player plays: 0 when the sound goes elsewhere.
const toneInPlayer = (page) => page.evaluate(async () => {
	const {audioContext} = await import('/js/engine/audio.js');
	const devices = await import('/js/devices.js');
	const stream = window.__hywtPlayer && window.__hywtPlayer.srcObject;
	if (!stream) return 0;
	const ctx = audioContext(), probe = ctx.createAnalyser();
	probe.fftSize = 2048;
	ctx.createMediaStreamSource(stream).connect(probe);
	await devices.testSpeaker();
	await new Promise((resolve) => setTimeout(resolve, 250));
	const heard = new Float32Array(probe.fftSize);
	probe.getFloatTimeDomainData(heard);
	return Math.sqrt(heard.reduce((sum, value) => sum + value * value, 0) / heard.length);
});

scene('where only a player can be moved, the sound reaches the chosen speakers through one', async () => {
	const ana = await visit({init: firefoxSpeakers});
	const listed = await ana.page.evaluate(async () => {
		const devices = await import('/js/devices.js');
		return {list: await devices.listDevices(), can: devices.canPickSpeaker};
	});
	assert.equal(listed.can, true);
	const [first, second] = listed.list.speakers.map((speaker) => speaker.id);
	const pick = (id) => ana.page.evaluate(async (which) =>
		(await import('/js/devices.js')).setSpeaker(which), id);
	assert.equal(await pick(second), true);
	assert.deepEqual(await speakers(ana.page),
		{out: second, asks: [second], player: {sink: second, playing: true}});
	assert.ok(await toneInPlayer(ana.page) > 0.01, 'the tone goes through the player');
	assert.equal(await remembered(ana.page, 'speakerId'), second);
	// Another speaker moves the same player; the default needs none.
	assert.equal(await pick(first), true);
	assert.deepEqual((await speakers(ana.page)).player, {sink: first, playing: true});
	assert.ok(await toneInPlayer(ana.page) > 0.01);
	assert.equal(await pick(''), true);
	assert.deepEqual(await speakers(ana.page),
		{out: '', asks: [second, first], player: {sink: first, playing: false}});
	assert.equal(await toneInPlayer(ana.page), 0, 'the default plays from the clock itself');
	assert.equal(await ana.page.evaluate(async () =>
		(await import('/js/devices.js')).testSpeaker()), true);
	// A device that cannot be used leaves the sound on the default, and is kept.
	assert.equal(await pick(second), true);
	assert.equal(await pick('no-such-speaker'), false);
	assert.equal((await speakers(ana.page)).out, '');
	assert.equal(await toneInPlayer(ana.page), 0);
	assert.equal(await remembered(ana.page, 'speakerId'), 'no-such-speaker');
});

scene('a browser that asks about each speaker: a no is forgotten, another pick is taken', async () => {
	const ana = await visit({init: firefoxSpeakers});
	const [first, second] = await ana.page.evaluate(async () =>
		(await (await import('/js/devices.js')).listDevices()).speakers.map((speaker) => speaker.id));
	const pick = (id, answer) => ana.page.evaluate(async ([which, says]) => {
		window.__hywtAnswer = says;
		return (await import('/js/devices.js')).setSpeaker(which);
	}, [id, answer]);
	assert.equal(await pick(second, ''), true);
	// "Not now" in the browser's prompt: the default plays and nothing is remembered, so a
	// later visit has nothing to ask about.
	assert.equal(await pick(first, 'refuse'), false);
	assert.equal((await speakers(ana.page)).out, '');
	assert.equal(await remembered(ana.page, 'speakerId'), '');
	// The person picks the other speaker in the browser's prompt: that one plays.
	assert.equal(await pick(first, second), true);
	assert.equal((await speakers(ana.page)).out, second);
	assert.equal(await remembered(ana.page, 'speakerId'), second);
	// An asking that no click allowed still plays a speaker the browser lets the page use.
	assert.equal(await pick(first, 'later'), true);
	assert.equal((await speakers(ana.page)).out, first);
	assert.equal(await remembered(ana.page, 'speakerId'), first);
	// The system default is never asked about.
	const asked = (await speakers(ana.page)).asks.length;
	assert.equal(await pick('', 'refuse'), true);
	assert.equal((await speakers(ana.page)).asks.length, asked);
});

scene('on a later visit the remembered speaker is asked for at the first click', async () => {
	// The headless browser gives every page load new device ids, as a browser may give a
	// speaker a new one: the answer to the asking carries the id that works now.
	const stored = (speakerId) => `localStorage.setItem('hywt.settings.v1', ${
		JSON.stringify(JSON.stringify({speakerId}))});`;
	const current = (page) => page.evaluate(async () =>
		(await (await import('/js/devices.js')).listDevices()).speakers[1].id);
	const ana = await visit({init: firefoxSpeakers});
	await ana.context.addInitScript(stored('an-earlier-id'));
	await ana.page.reload();
	await clock(ana.page);
	// The player was tried on the remembered speaker and refused, as on a later visit.
	const idle = {sink: '', playing: false};
	assert.deepEqual(await speakers(ana.page), {out: '', asks: [], player: idle},
		'before a click the default plays and nothing is asked');
	const now = await current(ana.page);
	// A key that counts for nothing leaves it to the next click.
	await ana.page.evaluate(() => { window.__hywtAnswer = 'later'; });
	await ana.page.click('#lobby-name');
	await ana.page.waitForFunction(() => window.__hywtAsks.length === 1);
	await ana.page.evaluate((id) => { window.__hywtAnswer = id; }, now);
	await ana.page.click('#lobby-name');
	await ana.page.waitForFunction(() => window.__hywtPlayer && window.__hywtPlayer.sinkId
		&& !window.__hywtPlayer.paused);
	assert.deepEqual(await speakers(ana.page), {out: now, asks: ['an-earlier-id', 'an-earlier-id'],
		player: {sink: now, playing: true}});
	assert.equal(await remembered(ana.page, 'speakerId'), now);
	// Settled for this visit: later clicks ask nothing.
	await ana.page.click('#lobby-name');
	await sleep(200);
	assert.equal((await speakers(ana.page)).asks.length, 2);

	// A no at that first click forgets the speaker.
	const ben = await visit({init: firefoxSpeakers});
	await ben.context.addInitScript(stored('an-earlier-id'));
	await ben.page.reload();
	await clock(ben.page);
	await ben.page.evaluate(() => { window.__hywtAnswer = 'refuse'; });
	await ben.page.click('#lobby-name');
	await ben.page.waitForFunction(() => window.__hywtAsks.length === 1);
	await sleep(200);
	assert.equal(await remembered(ben.page, 'speakerId'), '');
	assert.deepEqual(await speakers(ben.page), {out: '', asks: ['an-earlier-id'], player: idle});
	await ben.page.click('#lobby-name');
	await sleep(200);
	assert.equal((await speakers(ben.page)).asks.length, 1);
});

test('the speakers and the microphone chosen are the ones used on the next visit', async () => {
	// The browser the other tests run in gives every page load new device ids, so nothing can be
	// remembered there. Chromium itself keeps them with the site's data, as a person's browser
	// does: this runs it on a profile folder, closes it, and opens it again.
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-profile-'));
	// The browser that is open, closed whatever happens: left open, it keeps this file waiting.
	let open = null;
	const visit = async () => {
		const context = await chromium.launchPersistentContext(profile, {channel: 'chromium', args: [
			'--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
			'--autoplay-policy=no-user-gesture-required']});
		open = context;
		const page = await context.newPage();
		const errors = [];
		page.on('pageerror', (error) => errors.push(String(error && error.stack || error)));
		await page.addInitScript(() => { window.__hywtTest = {}; });
		await page.goto(server.url);
		page.setDefaultTimeout(WAIT_MS);
		return {context, page, errors};
	};
	try {
		const first = await visit();
		const chosen = await first.page.evaluate(async () => {
			const devices = await import('/js/devices.js');
			const {settings} = await import('/js/settings.js');
			const list = await devices.listDevices();
			const speaker = list.speakers[1].id, mic = list.mics[1].id;
			settings.set('micId', mic);
			return {speaker, mic, picked: await devices.setSpeaker(speaker)};
		});
		assert.equal(chosen.picked, true);
		// A new browser's person agrees to the room rules before their first room (rules.js).
		await first.page.fill('#lobby-name', 'Ana');
		await first.page.click('#lobby-create');
		await first.page.click('#rules-agree');
		await first.page.waitForSelector('#room:not([hidden])');
		assert.deepEqual(first.errors, []);
		await first.context.close();

		const second = await visit();
		// The remembered speakers play from the moment the page's sound clock is made.
		await clock(second.page);
		await second.page.waitForFunction((id) => window.__hywtClock.sinkId === id, chosen.speaker);
		// The agreement is remembered too: this visit goes straight to its room.
		await create(second.page, 'Ana');
		const opened = await second.page.evaluate(async () => {
			const capture = await window.__hywtTest.room().startMic();
			return capture.deviceId;
		});
		assert.equal(opened, chosen.mic);
		assert.deepEqual(second.errors, []);
	} finally {
		if (open) await open.close().catch(() => {});
		fs.rmSync(profile, {recursive: true, force: true});
	}
});

test('before the microphone is allowed, devices are not listed by name', async () => {
	// No fake prompt here: the page has not been allowed the microphone, and headless Chromium
	// refuses to ask (it says NotSupportedError, even with the permission granted to the
	// context), so this shows only the side before an answer.
	const plain = await chromium.launch({args: ['--use-fake-device-for-media-stream']});
	try {
		const page = await (await plain.newContext()).newPage();
		await page.goto(server.url);
		const asked = await page.evaluate(async () => {
			const devices = await import('/js/devices.js');
			return {list: await devices.listDevices(), allowed: await devices.allowDevices()};
		});
		assert.deepEqual(asked,
			{list: {mics: [], speakers: [], named: false, withheld: true}, allowed: false});
	} finally {
		await plain.close();
	}
});

scene('a shared microphone moves to another device in place, and a missing one falls back', async () => {
	// A device remembered from another computer is not here: the default opens instead.
	const ana = await visit({init: `localStorage.setItem('hywt.settings.v1',
		JSON.stringify({micId: 'unplugged-microphone'}))`});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-mic');
	await watches(ben.page, 'Ana', 'mic', 'direct');
	assert.equal(await room(ana.page, () => window.__hywtTest.room().captures.get('mic').deviceId),
		'default');
	assert.equal(await remembered(ana.page, 'micId'), 'unplugged-microphone', 'and it is kept');
	const {mics} = await ana.page.evaluate(async () =>
		(await import('/js/devices.js')).listDevices());
	const before = await watching(ben.page, 'Ana', 'mic');
	const listening = await room(ben.page, () => {
		const current = window.__hywtTest.room();
		const anaId = [...current.members.values()].find((member) => member.name === 'Ana').id;
		return current.streams.watchers.get(`${anaId}:mic`).link;
	});
	// Picked while shared, with noise cancelling switched at the same moment: both happen, one
	// after the other, on the same share.
	const moved = await ana.page.evaluate(async (id) => {
		const current = window.__hywtTest.room();
		const capture = current.captures.get('mic'), link = current.streams.shares.get('mic').link;
		const [picked] = await Promise.all([current.setMic(id), current.setNoiseCancel(false)]);
		const after = current.captures.get('mic');
		return {picked, same: after === capture && current.streams.shares.get('mic').link === link,
			device: after.deviceId, live: after.stream.getAudioTracks()[0].readyState,
			suppression: after.suppression};
	}, mics[1].id);
	assert.deepEqual(moved, {picked: true, same: true, device: mics[1].id, live: 'live',
		suppression: 'off'});
	assert.equal(await remembered(ana.page, 'micId'), mics[1].id);
	await sleep(1500);
	const after = await watching(ben.page, 'Ana', 'mic');
	assert.ok(after.live && after.audio > before.audio + 30, 'the listener still hears it');
	assert.equal(await room(ben.page, () => {
		const current = window.__hywtTest.room();
		const anaId = [...current.members.values()].find((member) => member.name === 'Ana').id;
		return current.streams.watchers.get(`${anaId}:mic`).link;
	}), listening, 'on the same link');
	// Turned back on, noise cancelling reopens nothing: the new device stays.
	await room(ana.page, () => window.__hywtTest.room().setNoiseCancel(true, 'standard'));
	// One that cannot be opened leaves the microphone as it was.
	const refused = await room(ana.page, async () => {
		const current = window.__hywtTest.room();
		const picked = await current.setMic('no-such-microphone');
		const capture = current.captures.get('mic');
		return {picked, device: capture.deviceId, suppression: capture.suppression};
	});
	assert.deepEqual(refused, {picked: false, device: mics[1].id, suppression: 'standard'});
	assert.equal(await remembered(ana.page, 'micId'), mics[1].id, 'the one in use stays remembered');
});

// Lowers the fan-out, so a third member is forwarded, and remembers the bandwidth saver `on`.
const saver = (on) => `window.__hywtMediaDirectLimit = 1;
	localStorage.setItem('hywt.settings.v1', JSON.stringify({bandwidthSaver: ${!!on}}));`;
// Whom a page passes `sharer`'s screen on to now, by member id.
const serving = (page, sharer) => page.evaluate(async (who) => {
	const {links} = await import('/js/engine/state.js');
	const current = window.__hywtTest.room();
	const id = [...current.members.values()].find((member) => member.name === who).id;
	const watcher = current.streams.watchers.get(`${id}:screen`);
	const link = watcher && links.get(watcher.link);
	return link && link.peers ? [...link.peers.values()].filter((peer) => peer.open)
		.map((peer) => peer.id) : [];
}, sharer);
// Whether `name`'s screen still reaches the page, pictures arriving: sampled twice.
const flowing = async (page, name) => {
	const then = await watching(page, name);
	await sleep(1500);
	const now = await watching(page, name);
	return now.live && now.frames > then.frames;
};

scene('with the bandwidth saver on, a viewer passes nothing on, and others still watch', async () => {
	const ana = await visit({init: saver(false)});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code, init: saver(true)});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	const benId = await me(ben.page);
	// Ben's own microphone still goes to Ana, straight from him.
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic', 'direct');
	const cy = await visit({hash: code, init: saver(false)});
	await join(cy.page, 'Cy');
	const watch = await watches(cy.page, 'Ana');
	assert.notEqual(watch.peer, benId);
	assert.equal(watch.path, 'relay', 'Ana is full and Ben takes nobody');
	await sleep(2000);
	assert.deepEqual(await serving(ben.page, 'Ana'), []);
	assert.ok(await flowing(cy.page, 'Ana'));
	// Switched off, Ben forwards again: the next viewer watches through him.
	await room(ben.page, () => window.__hywtTest.room().setBandwidthSaver(false));
	assert.equal(await remembered(ben.page, 'bandwidthSaver'), false);
	await sleep(1500);
	const dan = await visit({hash: code, init: saver(false)});
	await join(dan.page, 'Dan');
	const through = await watches(dan.page, 'Ana', 'screen', 'forwarded');
	assert.equal(through.peer, benId, 'Dan watches through Ben');
});

scene('turning the bandwidth saver on mid-stream moves the viewers it had at once', async () => {
	const ana = await visit({init: saver(false)});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code, init: saver(false)});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	const benId = await me(ben.page);
	const cy = await visit({hash: code, init: saver(false)});
	await join(cy.page, 'Cy');
	assert.equal((await watches(cy.page, 'Ana', 'screen', 'forwarded')).peer, benId);
	const cyId = await me(cy.page);
	assert.deepEqual(await serving(ben.page, 'Ana'), [cyId]);
	// Ana has heard of Cy through Ben's report, as in a room watching a while: one she has not
	// heard of yet she holds up to three seconds for a forwarder that may soon take it.
	await ana.page.evaluate(async () => {
		window.__hywtLinks = (await import('/js/engine/state.js')).links;
	});
	await ana.page.waitForFunction((id) => [...window.__hywtLinks.values()].some((link) =>
		link.role === 'share' && link.known && link.known.has(id)), cyId);
	const started = Date.now();
	await room(ben.page, () => window.__hywtTest.room().setBandwidthSaver(true));
	// Cy is let go and moves on, without waiting for Ana to rebalance her tree.
	await cy.page.waitForFunction((id) => {
		const current = window.__hywtTest.room();
		const anaId = [...current.members.values()].find((member) => member.name === 'Ana').id;
		const watcher = current.streams.watchers.get(`${anaId}:screen`);
		return watcher && watcher.peer !== id || watcher.path === 'relay';
	}, benId);
	assert.ok(Date.now() - started < 5000, `moved after ${Date.now() - started} ms`);
	assert.deepEqual(await serving(ben.page, 'Ana'), []);
	await sleep(2000);
	assert.ok(await flowing(cy.page, 'Ana'), 'Cy keeps watching');
	assert.ok(await flowing(ben.page, 'Ana'), 'and so does Ben');
	const now = await watching(cy.page, 'Ana');
	assert.ok(now.path === 'relay' || now.peer !== benId);
	assert.deepEqual(await serving(ben.page, 'Ana'), [], 'nobody comes back to Ben');
});
