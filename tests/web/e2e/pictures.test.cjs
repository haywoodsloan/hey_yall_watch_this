// A stream's pictures on a lane of their own that gives up resending after a second, as WebRTC
// gives up a lost video packet (Dec 21, pictures.js): used between current pages, passed on
// through a forwarder, kept on the stream's channel for a page from before it, and a viewer whose
// lane loses some asks for a keyframe and plays on. Its own server and browser, like the other
// files. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	create, fakeTabWithSound, join, launch, person, room, sleep, startServer, watches, watching,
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

// What this page's watch of `name`'s screen says of its picture lane, with its keyframe asks.
const lane = (page, name) => page.evaluate((who) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	const watcher = member && room.streams.watchers.get(`${member.id}:screen`);
	const stats = (watcher && watcher.stats) || {};
	return {...(stats.pictures || {}), keysAsked: stats.keysAsked || 0};
}, name);
// How many of the page's screen share's direct viewers take their pictures on a lane.
const lanes = (page) => page.evaluate(() => {
	const share = window.__hywtTest.room().streams.shares.get('screen');
	return (share.stats && share.stats.pictures) || 0;
});
// Waits until the watch of `name`'s screen takes its pictures from its lane.
const carries = (page, name) => page.waitForFunction((who) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	const watcher = member && room.streams.watchers.get(`${member.id}:screen`);
	const pictures = watcher && watcher.stats && watcher.stats.pictures;
	return !!pictures && pictures.carries && pictures.messages > 20;
}, name);
// Pictures shown over `ms`.
const shown = async (page, name, ms) => {
	const then = await watching(page, name);
	await sleep(ms);
	return (await watching(page, name)).frames - then.frames;
};

scene('a screen\'s pictures take a lane of their own, and are shown', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	await carries(ben.page, 'Ana');
	assert.equal(await lanes(ana.page), 1);
	const then = await lane(ben.page, 'Ana');
	assert.ok(await shown(ben.page, 'Ana', 2000) > 20, 'pictures keep coming');
	const now = await lane(ben.page, 'Ana');
	assert.ok(now.messages > then.messages + 20, JSON.stringify(now));
	assert.equal(now.lost, 0);
	assert.equal((await watching(ben.page, 'Ana')).path, 'direct');
});

scene('a forwarder passes the pictures on, on a lane of its own to the viewer under it',
	async () => {
		const limit = `window.__hywtMediaDirectLimit = 1;`;
		const ana = await visit({init: `${limit}(${fakeTabWithSound})()`});
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code, init: limit});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		const cy = await visit({hash: code, init: limit});
		await join(cy.page, 'Cy');
		const watch = await watches(cy.page, 'Ana', 'screen', 'forwarded');
		const benId = await room(ben.page, () => window.__hywtTest.room().me);
		assert.equal(watch.peer, benId, 'Cy watches through Ben');
		await carries(ben.page, 'Ana');
		await carries(cy.page, 'Ana');
		assert.ok(await shown(cy.page, 'Ana', 2000) > 20, 'pictures two hops on');
		assert.equal((await lane(cy.page, 'Ana')).lost, 0);
	});

scene('a page from before the lane, viewer or sharer, keeps the pictures on the stream\'s channel',
	async () => {
		const ana = await visit({init: fakeTabWithSound});
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code, init: 'window.__hywtMediaNoPics = true;'});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		await sleep(1500);
		assert.ok(await shown(ben.page, 'Ana', 1500) > 15, 'an older viewer sees the pictures');
		assert.equal((await lane(ben.page, 'Ana')).messages || 0, 0);
		assert.equal(await lanes(ana.page), 0);
		// And a sharer from before it: its viewer never opens one.
		const dan = await visit({init: `window.__hywtMediaNoPicsOffer = true;(${fakeTabWithSound})()`});
		const second = await create(dan.page, 'Dan');
		await dan.page.click('#tool-screen');
		const eve = await visit({hash: second});
		await join(eve.page, 'Eve');
		await watches(eve.page, 'Dan', 'screen', 'direct');
		await sleep(1500);
		assert.ok(await shown(eve.page, 'Dan', 1500) > 15, 'pictures from an older sharer');
		const under = await lane(eve.page, 'Dan');
		assert.ok(!under.open && !under.messages, JSON.stringify(under));
	});

scene('a viewer whose lane gives some up asks for a keyframe and plays on, without the relay',
	async () => {
		const ana = await visit({init: fakeTabWithSound});
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		await carries(ben.page, 'Ana');
		// One in fifty of what comes on Ben's lane is lost on the way: every fiftieth message, not
		// one picked at random, which now and then lost none in the six seconds, or six. The lane
		// reads this once for a message it keeps and twice for one it drops.
		await ben.page.evaluate(() => {
			let read = 0;
			Object.defineProperty(window, '__hywtMediaPicsDrop', {configurable: true,
				get: () => (++read % 50 < 2 ? 1 : 0)});
		});
		const then = await lane(ben.page, 'Ana');
		const pictures = await shown(ben.page, 'Ana', 6000);
		await ben.page.evaluate(() => { delete window.__hywtMediaPicsDrop; });
		const now = await lane(ben.page, 'Ana');
		assert.ok(now.lost > then.lost, `some given up (${JSON.stringify(now)})`);
		assert.ok(now.keysAsked > then.keysAsked, 'and keyframes asked for');
		assert.ok(pictures > 6 * 12, `the picture plays on (${pictures} in 6 s)`);
		assert.equal((await watching(ben.page, 'Ana')).path, 'direct');
		// The last one lost may only just have been: its gap is given up after half a second
		// (HOLE_MS), and the keyframe asked for then may wait a second for its turn (KEY_GAP_MS).
		await sleep(2000);
		const after = await shown(ben.page, 'Ana', 2000);
		assert.ok(after > 30, `and is whole again after (${after} in 2 s)`);
	});
