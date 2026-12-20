// The sounds a room makes when someone joins and when someone starts sharing a screen
// (chimes.js): heard by the others, never for this person's own join or screen, not for a
// microphone, and not again for a return. Its own file, and so its own server: room.test.cjs has
// no room creation to spare. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, join, launch, person, sleep, startServer, watches} = require('./helpers.cjs');

// The notes of each sound, as whole hertz (chimes.js's SOUNDS).
const JOIN = [587, 880], SCREEN = [392, 494, 587];
// Longer than chimes.js's GAP_MS, so a sound not made is not just the wait between two.
const PAST_GAP_MS = 2500;

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), {init: listen, ...options});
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

// Notes in `__hywtTones` the frequency of every tone the page starts.
function listen() {
	window.__hywtTones = [];
	const tone = window.OscillatorNode.prototype, start = tone.start;
	tone.start = function startTone(...args) {
		window.__hywtTones.push(Math.round(this.frequency.value));
		return start.apply(this, args);
	};
}
// The tones the page started since the last look, which forgets them.
const tones = (page) => page.evaluate(() => window.__hywtTones.splice(0));
const toned = (page, count) => page.waitForFunction((least) => window.__hywtTones.length >= least,
	count);
// The loudest sample the page plays over the next `ms`, 0 to 1: measured after the limiter every
// stream and sound plays through, where the speakers would be.
const peakOver = (page, ms) => page.evaluate(async (span) => {
	const {audioContext, output} = await import('/js/engine/audio.js');
	const context = audioContext();
	const meter = context.createAnalyser();
	meter.fftSize = 2048;
	output(context).connect(meter);
	const samples = new Float32Array(2048);
	let peak = 0;
	for (const end = performance.now() + span; performance.now() < end;) {
		await new Promise((resolve) => setTimeout(resolve, 20));
		meter.getFloatTimeDomainData(samples);
		for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
	}
	output(context).disconnect(meter);
	return peak;
}, ms);

scene('someone joining makes a soft sound for those already in, and none for the one joining',
	async () => {
		const ana = await visit();
		const code = await create(ana.page, 'Ana');
		assert.deepEqual(await tones(ana.page), [], 'creating a room makes no sound');
		const heard = peakOver(ana.page, 6000);
		const ben = await visit({hash: code});
		assert.equal(await join(ben.page, 'Ben'), '');
		await toned(ana.page, JOIN.length);
		assert.deepEqual(await tones(ana.page), JOIN);
		const peak = await heard;
		// About -17.5 dBFS: heard, and well under a voice turned up.
		assert.ok(peak > 0.08 && peak < 0.2, `the sound peaks at ${peak}`);
		await sleep(PAST_GAP_MS);
		assert.deepEqual(await tones(ben.page), [], 'joining makes no sound for the one joining');
		assert.deepEqual(await tones(ana.page), [], 'one sound for one join');
	});

scene('starting to share a screen makes another sound for the others; a microphone makes none',
	async () => {
		const ana = await visit();
		const code = await create(ana.page, 'Ana');
		const ben = await visit({hash: code});
		await join(ben.page, 'Ben');
		await toned(ana.page, JOIN.length);
		await sleep(PAST_GAP_MS);
		await tones(ana.page);
		// Turning a microphone on is not starting a stream.
		await ben.page.click('#tool-mic');
		await watches(ana.page, 'Ben', 'mic');
		await ben.page.click('#tool-screen');
		await toned(ana.page, SCREEN.length);
		assert.deepEqual(await tones(ana.page), SCREEN);
		await watches(ana.page, 'Ben');
		await sleep(PAST_GAP_MS);
		// Stopping and sharing again at once (another window picked) is the same stream.
		await ben.page.click('#tool-screen');
		await ben.page.waitForSelector('#tool-screen[aria-pressed="false"]');
		await ben.page.click('#tool-screen');
		await watches(ana.page, 'Ben');
		await sleep(PAST_GAP_MS);
		assert.deepEqual(await tones(ana.page), [], 'no sound for a screen shared again');
		assert.deepEqual(await tones(ben.page), [], 'none for the sharer\'s own screen');
		// Ana's screen is Ben's to hear.
		await ana.page.click('#tool-screen');
		await toned(ben.page, SCREEN.length);
		assert.deepEqual(await tones(ben.page), SCREEN);
		await sleep(PAST_GAP_MS);
		assert.deepEqual(await tones(ana.page), []);
	});

scene('someone back at once under the same name makes no sound; someone new does', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await toned(ana.page, JOIN.length);
	await sleep(PAST_GAP_MS);
	await tones(ana.page);
	// Ben leaves and comes straight back, as a reload does.
	await ben.page.click('#room-leave');
	await ben.page.waitForSelector('#lobby:not([hidden])');
	await ana.page.waitForFunction(() => window.__hywtTest.room().members.size === 1);
	assert.equal(await join(ben.page, 'Ben', {code}), '');
	await ana.page.waitForFunction(() => window.__hywtTest.room().members.size === 2);
	await sleep(PAST_GAP_MS);
	assert.deepEqual(await tones(ana.page), [], 'no sound for Ben coming back');
	const cat = await visit({hash: code});
	await join(cat.page, 'Cat');
	await toned(ana.page, JOIN.length);
	assert.deepEqual(await tones(ana.page), JOIN);
	assert.deepEqual(await tones(ben.page), JOIN);
});
