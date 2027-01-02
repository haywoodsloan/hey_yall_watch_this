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
// Named for the functions that run in the page.
/* global ClipboardEvent, DataTransfer, File */
const {after, before, test} = require('node:test');
const {firefox} = require('playwright');
const { pickLevel,closeAll, create, fakeMic, fakeTabWithSound, join, launch, loudness, person, pictured, sleep,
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
	await pickLevel(ana.page, 'off');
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

test('a friend on Firefox pastes a picture, shows one, and votes', async () => {
	const ana = await person(chrome, server.url);
	const code = await create(ana.page, 'Ana');
	const fay = await person(fox, `${server.url}#${code}`);
	await join(fay.page, 'Fay');
	const paste = (page) => page.evaluate(async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 640;
		canvas.height = 400;
		const pen = canvas.getContext('2d');
		pen.fillStyle = 'rgb(40 90 160)';
		pen.fillRect(0, 0, 640, 400);
		const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
		const data = new DataTransfer();
		data.items.add(new File([blob], 'shot', {type: 'image/png'}));
		// Firefox's constructor takes no clipboardData.
		const event = new ClipboardEvent('paste', {bubbles: true, cancelable: true});
		Object.defineProperty(event, 'clipboardData', {value: data});
		const input = document.getElementById('chat-input');
		input.focus();
		input.dispatchEvent(event);
	});
	const shows = async (page) => {
		await page.waitForSelector('.chat-cover');
		await page.locator('.chat-cover').last().click();
		await page.waitForFunction(() => [...document.querySelectorAll('.chat-canvas')]
			.some((canvas) => canvas.width > 0));
	};
	for (const [from, to] of [[fay, ana], [ana, fay]]) {
		await from.page.waitForSelector('#chat-input:not([aria-disabled])');
		await paste(from.page);
		await from.page.waitForSelector('#chat-tray-canvas:not([hidden])');
		await from.page.press('#chat-input', 'Enter');
		await shows(to.page);
	}
	await ana.page.evaluate(() => window.__hywtTest.room().chat.postPoll(
		{question: 'What next?', choices: ['Loops', 'Functions'], others: false}));
	await fay.page.locator('.chat-choice', {hasText: 'Loops'}).click();
	await ana.page.waitForFunction(() =>
		document.querySelector('.chat-poll-count')?.textContent === '1 vote');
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

// Sound comfort, rendered offline: nothing is heard.
test('the voice gate, Even out loudness, and noise cancelling work in Firefox', async () => {
	const fay = await person(fox, server.url);
	const got = await fay.page.evaluate(async () => {
		const audio = await import('/js/engine/audio.js');
		const comfort = await import('/js/engine/comfort.js');
		const {denoiser} = await import('/js/engine/denoise.js');
		const RATE = 48000, amp = (db) => 10 ** (db / 20);
		let state = 3;
		const noise = (db) => Float32Array.from({length: 4 * RATE}, () => {
			state = (state * 48271) % 2147483647;
			return (state / 2147483647 * 2 - 1) * amp(db) * Math.sqrt(3);
		});
		const tone = (db) => Float32Array.from({length: 4 * RATE},
			(_, i) => amp(db) * Math.sin(2 * Math.PI * 440 * i / RATE));
		// The level of the last 2 s of `samples` through a voice's chain.
		const level = async (samples, clean, even) => {
			const ctx = new OfflineAudioContext(2, samples.length, RATE);
			comfort.setPresets({which: 'all', even: {on: even, step: 2},
				gentle: {on: false, step: 1}, clear: {on: false, step: 1}});
			await comfort.loadComfort(ctx);
			if (clean?.denoise) (await denoiser(ctx)).stop();
			const chain = comfort.chain(ctx, 'voice', audio.output(ctx), {clean});
			// Until the chain's own suppressor is in.
			for (let i = 0; clean?.denoise && !chain.cancelling && i < 200; i++) {
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			const buffer = ctx.createBuffer(1, samples.length, RATE);
			buffer.copyToChannel(samples, 0);
			const source = ctx.createBufferSource();
			source.buffer = buffer;
			source.connect(chain.head);
			source.start();
			const out = (await ctx.startRendering()).getChannelData(0).subarray(2 * RATE);
			chain.stop();
			return 10 * Math.log10(out.reduce((sum, each) => sum + each * each, 0) / out.length || 1e-20);
		};
		// The gate on your own microphone, on noise alone.
		const {micChain} = await import('/js/engine/mic-chain.js');
		const own = async (samples, on) => {
			const ctx = new OfflineAudioContext(1, samples.length, RATE);
			const head = ctx.createGain();
			const chain = micChain(ctx, head, ctx.destination);
			chain.set({gate: {on, step: 1}});
			await chain.ready();
			const buffer = ctx.createBuffer(1, samples.length, RATE);
			buffer.copyToChannel(samples, 0);
			const source = ctx.createBufferSource();
			source.buffer = buffer;
			source.connect(head);
			source.start();
			const out = (await ctx.startRendering()).getChannelData(0).subarray(2 * RATE);
			chain.stop();
			return 10 * Math.log10(out.reduce((sum, each) => sum + each * each, 0) / out.length || 1e-20);
		};
		const gated = {gate: true, strictness: 1, denoise: false, strength: 1};
		const cancelled = {gate: false, strictness: 1, denoise: true, strength: 2};
		const quiet = noise(-45), hiss = noise(-30), loud = tone(-12);
		return {
			gate: await level(quiet, gated, false) - await level(quiet, null, false),
			own: await own(quiet, true) - await own(quiet, false),
			even: await level(loud, null, true) - await level(loud, null, false),
			noise: await level(hiss, cancelled, false) - await level(hiss, null, false),
		};
	});
	assert.ok(got.gate <= -40, `the gate: ${got.gate} dB`);
	assert.ok(got.own <= -40, `your own microphone's gate: ${got.own} dB`);
	assert.ok(Math.abs(got.even + 9) <= 1.5, `Even out: ${got.even} dB`);
	assert.ok(got.noise <= -30, `noise cancelling: ${got.noise} dB`);
	assert.deepEqual(fay.errors, [], 'no page threw');
	await fay.close();
});
