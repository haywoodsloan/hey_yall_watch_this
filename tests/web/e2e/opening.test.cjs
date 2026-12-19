// How a direct stream starts for a viewer on a page from before the viewer spoke first on its
// new channel. Its own file, and so its own server: room.test.cjs has no room creation to
// spare. Run with `npm run test:e2e`.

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
