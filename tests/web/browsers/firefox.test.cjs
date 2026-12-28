// A friend on Firefox, in the real Firefox: they join a room where someone already talks and
// shares, hear and see them, talk back, and chat. The browser tests stand in for other browsers
// with a Chromium that lacks something, which says nothing of Firefox's own way with a call, a
// stream, or a sound device. Run with `npm run test:browsers`. It needs Playwright's Firefox, and
// a sound device, without which Firefox's sound never starts (.github/workflows/tests.yml sets up
// both).
//
// What it cannot show is Firefox keeping a page silent until its first click: whatever Playwright
// asks of a page there counts as one. `call.test.cjs` plays that with a Chromium whose sound
// starts late.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {firefox} = require('playwright');
const {closeAll, create, fakeMic, fakeTabWithSound, join, launch, loudness, person, pictured, sleep,
	startServer, watches, watching} = require('../e2e/helpers.cjs');

let server, chrome, fox;
before(async () => {
	server = await startServer();
	chrome = await launch();
	fox = await firefox.launch({firefoxUserPrefs: {
		'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true,
	}});
});
after(() => closeAll(chrome, fox, server));

const say = async (page, text) => {
	await page.waitForSelector('#chat-input:not([aria-disabled])');
	await page.fill('#chat-input', text);
	await page.press('#chat-input', 'Enter');
};
const reads = (page, text) => page.waitForFunction((words) =>
	document.getElementById('chat-list').textContent.includes(words), text);
const onCall = (page, name) => page.evaluate((who) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	return room.streams.watchers.get(`${member.id}:mic`).stats.call;
}, name);

test('a friend on Firefox sees, hears, talks, and chats', async () => {
	const ana = await person(chrome, server.url,
		{init: `(${fakeTabWithSound})();(${fakeMic})();`});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-noise');
	await ana.page.click('#tool-mic');
	await ana.page.click('#tool-screen');
	await sleep(2000);
	const fay = await person(fox, `${server.url}#${code}`);
	await join(fay.page, 'Fay');
	const joined = Date.now();
	// The voice, on the call.
	await watches(fay.page, 'Ana', 'mic');
	const heard = (Date.now() - joined) / 1000;
	console.log(`Fay hears Ana after ${heard.toFixed(1)} s`);
	assert.ok(heard < 10, `Fay heard Ana after ${heard} s`);
	assert.equal(await onCall(fay.page, 'Ana'), true, 'the voice comes on the call');
	assert.ok(await loudness(fay.page) > 0.02, 'and out of the speakers');
	// The pictures.
	const before = await watches(fay.page, 'Ana', 'screen', 'direct');
	await sleep(5000);
	const shown = (await watching(fay.page, 'Ana')).frames - before.frames;
	console.log(`Fay sees ${shown / 5} pictures a second`);
	assert.ok(shown > 50, `${shown} pictures in 5 seconds`);
	assert.ok(await pictured(fay.page, 'Ana'));
	// Fay talks: Firefox's own stand-in for a microphone is a tone.
	await fay.page.click('#tool-mic');
	await watches(ana.page, 'Fay', 'mic');
	assert.equal(await onCall(ana.page, 'Fay'), true);
	await say(ana.page, 'hello from Chrome');
	await reads(fay.page, 'hello from Chrome');
	await say(fay.page, 'hello from Firefox');
	await reads(ana.page, 'hello from Firefox');
	assert.deepEqual([...ana.errors, ...fay.errors], [], 'no page threw');
	await Promise.all([ana.close(), fay.close()]);
});

test('the loudness ceiling\'s worklet loads in Firefox and holds its step', async () => {
	const fay = await person(fox, server.url);
	const got = await fay.page.evaluate(async () => {
		const audio = await import('/js/engine/audio.js');
		const Node = window.AudioWorkletNode;
		let made = 0;
		window.AudioWorkletNode = class extends Node {
			constructor(...args) {
				super(...args);
				made++;
			}
		};
		audio.setCeiling(10 ** (-12 / 20));
		const ctx = new OfflineAudioContext(2, 48000, 48000);
		await audio.loadCeiling(ctx);
		const tone = ctx.createOscillator(), level = ctx.createGain();
		tone.type = 'square';
		level.gain.value = 5;
		tone.connect(level).connect(audio.output(ctx));
		tone.start();
		const out = await ctx.startRendering();
		let peak = 0;
		for (const sample of out.getChannelData(0)) peak = Math.max(peak, Math.abs(sample));
		return {made, db: 20 * Math.log10(peak)};
	});
	assert.equal(got.made, 1, 'the worklet was made');
	assert.ok(got.db <= -12 + 0.01 && got.db > -14, `the peak is ${got.db} dBFS`);
	assert.deepEqual(fay.errors, [], 'no page threw');
	await fay.close();
});
