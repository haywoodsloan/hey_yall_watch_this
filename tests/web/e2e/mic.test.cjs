// The microphone turned off: it stays open and sends nothing, the page says so when its person
// talks into it anyway, the button is red while it is off, and a reload into the same room puts
// it back as it was. Its own file, and so its own server: room.test.cjs has no room creation
// to spare. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, fakeMic, join, launch, loudness, person, room, sleep, startServer, watches} =
	require('./helpers.cjs');

const TALKING = 'Your mic is off, so nobody can hear you.';
const OFF = 'Your mic is off. Click Mic to talk.';

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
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

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

// How many toasts on the page say `text` now.
const toasts = (page, text) => page.evaluate((wanted) => [...document.querySelectorAll('.toast')]
	.filter((each) => each.textContent === wanted && !each.classList.contains('leaving')).length, text);
const toasted = (page, text) => page.waitForFunction((wanted) => [...document.querySelectorAll(
	'.toast')].some((each) => each.textContent === wanted), text);
// The microphone button: pressed while on, red ('muted') while off.
const micButton = (page) => page.evaluate(() => {
	const button = document.getElementById('tool-mic');
	return {on: button.getAttribute('aria-pressed') === 'true',
		red: button.classList.contains('muted')};
});
// The microphone this page has open, on or off, and whether its sound still comes.
const openMic = (page) => page.evaluate(() => {
	const current = window.__hywtTest.room();
	const capture = current && current.mic;
	const track = capture && capture.stream && capture.stream.getAudioTracks()[0];
	return capture ? {on: current.captures.get('mic') === capture,
		held: current.heldMic === capture, live: !!track && track.readyState === 'live'} : null;
});
const voice = (page, gain) => page.evaluate((value) => { window.__hywtVoice.value = value; }, gain);
// Waits until `name`'s microphone no longer reaches this page.
const unheard = (page) => page.waitForFunction(() => !document.querySelector('.person-row'));

scene('a microphone turned off stays open, sends nothing and says so when talked into', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	// Joining, the microphone is off, red, and a toast says so.
	await toasted(ana.page, OFF);
	assert.deepEqual(await micButton(ana.page), {on: false, red: true});
	assert.equal(await openMic(ana.page), null, 'nothing is opened on joining');
	const ben = await visit({hash: code, init: fakeMic});
	await join(ben.page, 'Ben');
	await toasted(ben.page, OFF);
	// His microphone holds a steady note, which noise cancelling would treat as noise.
	await ben.page.click('#tool-noise');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	assert.deepEqual(await micButton(ben.page), {on: true, red: false});
	await room(ben.page, () => { window.__hywtTest.room().mic.__marked = true; });
	// Off: the room is sent nothing, and the microphone stays open.
	await voice(ben.page, 0);
	await ben.page.click('#tool-mic');
	await unheard(ana.page);
	assert.deepEqual(await micButton(ben.page), {on: false, red: true});
	assert.deepEqual(await openMic(ben.page), {on: false, held: true, live: true});
	// Silence says nothing.
	await sleep(2500);
	assert.equal(await toasts(ben.page, TALKING), 0);
	// Talking does, once, while it goes on, and still nothing reaches Ana.
	await voice(ben.page, 0.25);
	await toasted(ben.page, TALKING);
	await sleep(3000);
	assert.equal(await toasts(ben.page, TALKING), 1);
	assert.equal(await ana.page.locator('.person-row').count(), 0, 'Ana hears nothing');
	assert.equal(await toasts(ana.page, TALKING), 0);
	// On again, the same microphone goes out at once.
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	assert.ok(await loudness(ana.page) > 0.01, 'the voice is heard');
	assert.equal(await room(ben.page, () => window.__hywtTest.room().mic.__marked), true);
	// Leaving the room closes it.
	await ben.page.click('#tool-mic');
	await room(ben.page, () => {
		window.__hywtTrack = window.__hywtTest.room().heldMic.stream.getAudioTracks()[0];
	});
	await ben.page.click('#room-leave');
	await ben.page.waitForSelector('#lobby:not([hidden])');
	assert.equal(await ben.page.evaluate(() => window.__hywtTrack.readyState), 'ended');
});

scene('a reload into the same room puts the microphone back as it was', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeMic});
	await join(ben.page, 'Ben');
	await ben.page.click('#tool-noise');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	// Reloaded on the room's link with the name remembered, the page joins straight away, and
	// the microphone comes back on by itself, with no toast saying it is off.
	await ben.page.reload();
	await ben.page.waitForSelector('#room:not([hidden])');
	await ben.page.waitForSelector('#tool-mic[aria-pressed="true"]');
	await watches(ana.page, 'Ben', 'mic');
	assert.deepEqual(await micButton(ben.page), {on: true, red: false});
	assert.equal(await toasts(ben.page, OFF), 0);
	// Off and reloaded, it comes back open and off, and still says so when talked into.
	await ben.page.click('#tool-mic');
	await unheard(ana.page);
	await ben.page.reload();
	await ben.page.waitForSelector('#room:not([hidden])');
	await ben.page.waitForFunction(() => {
		const current = window.__hywtTest.room();
		return !!current && !!current.heldMic;
	});
	assert.deepEqual(await openMic(ben.page), {on: false, held: true, live: true});
	assert.deepEqual(await micButton(ben.page), {on: false, red: true});
	assert.equal(await toasts(ben.page, OFF), 0);
	await toasted(ben.page, TALKING);
	assert.equal(await ana.page.locator('.person-row').count(), 0, 'Ana hears nothing');
	// Leaving on purpose forgets it: joining the room again, the microphone is off and closed.
	await ben.page.click('#room-leave');
	await ben.page.waitForSelector('#lobby:not([hidden])');
	await join(ben.page, 'Ben', {code});
	await toasted(ben.page, OFF);
	assert.equal(await openMic(ben.page), null);
	assert.deepEqual(await micButton(ben.page), {on: false, red: true});
	// A new tab is a new start too.
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	const tab = await ben.context.newPage();
	await tab.addInitScript(() => { window.__hywtTest = {}; });
	await tab.goto(`${server.url}#${code}`);
	await tab.waitForSelector('#room:not([hidden])');
	await tab.waitForFunction((wanted) => [...document.querySelectorAll('.toast')]
		.some((each) => each.textContent === wanted), OFF);
	assert.equal(await tab.evaluate(() => window.__hywtTest.room().mic), null);
});
