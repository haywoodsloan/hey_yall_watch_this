// How a direct stream starts: for a viewer on a page from before the viewer spoke first on its
// new channel, and for one that asks before the share is live. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, join, launch, person, pictured, startServer, watches} = require('./helpers.cjs');

let server, browser;

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

test('a viewer whose page says nothing first is still let in', async () => {
	const ana = await person(browser, server.url);
	let ben;
	try {
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		// Ben's page stands in for one from before the viewer's hello: nothing it sends on a
		// channel it made leaves until that channel has heard its first message. The sharer
		// admits it anyway, ADMIT_MS after its channel opened.
		ben = await person(browser, `${server.url}#${code}`, {init: () => {
			window.__swallowed = 0;
			const make = RTCPeerConnection.prototype.createDataChannel;
			RTCPeerConnection.prototype.createDataChannel = function (...args) {
				const dc = make.apply(this, args), send = dc.send;
				let heard = false;
				dc.addEventListener('message', () => { heard = true; });
				dc.send = function (data) {
					if (heard) return send.call(this, data);
					window.__swallowed++;
				};
				return dc;
			};
		}});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		assert.ok(await ben.page.evaluate(() => window.__swallowed) >= 1, 'the hello never left');
		assert.ok(await pictured(ben.page, 'Ana'));
		assert.deepEqual(await ben.page.locator('.relay-badge:not([hidden])').allTextContents(),
			[], 'the server relays nothing');
		assert.deepEqual([...ana.errors, ...ben.errors], [], 'no page threw');
	} finally {
		await Promise.all([ana, ben].map((visitor) => visitor && visitor.close()));
	}
});

test('a viewer that asks for the large picture before the share is live gets it', async () => {
	// Ana's share hears of its key late, as on a computer busy with starting it, so it goes live
	// a second and a half after the server told Ben of it; Ben's page asks straight away, over
	// the connection the two already have.
	const ana = await person(browser, server.url, {viewport: {width: 1920, height: 1200}, init: () => {
		// Only a share's worker is sent keys with no `tag` (a call's names its voice by one).
		const post = Worker.prototype.postMessage, live = new WeakSet();
		window.__early = false;
		Worker.prototype.postMessage = function (message, ...rest) {
			if (message && message.type === 'direct' && message.full > 0 && !live.has(this)) {
				window.__early = true;
			}
			if (!message || message.type !== 'keys' || 'tag' in message || live.has(this)) {
				return post.call(this, message, ...rest);
			}
			setTimeout(() => {
				live.add(this);
				post.call(this, message, ...rest);
			}, 1500);
		};
	}});
	let ben;
	try {
		const code = await create(ana.page, 'Ana');
		ben = await person(browser, `${server.url}#${code}`, {viewport: {width: 1920, height: 1200}});
		await join(ben.page, 'Ben');
		await ana.page.click('#tool-screen');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		await ben.page.waitForFunction(() => [...window.__hywtTest.room().streams.watchers.values()]
			.some((watcher) => watcher.stats && watcher.stats.layer === 1), null, {timeout: 15000});
		assert.ok(await ana.page.evaluate(() => window.__early), 'the request came first');
		assert.deepEqual([...ana.errors, ...ben.errors], [], 'no page threw');
	} finally {
		await Promise.all([ana, ben].map((visitor) => visitor && visitor.close()));
	}
});
