// A share's full layer given more bits than its plan (Dec 27, engine/boost.js), in real pages: up
// to twice as many while everyone's connection carries it, back to the plan as soon as a viewer's
// stream queues, and never past it with a viewer on the relay. Its own server and browser, like the
// other files. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, fakeGame, join, launch, person, sleep, startServer, watches} =
	require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	const errors = open.flatMap((visitor) => visitor.errors);
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	if (browser) await browser.close();
	if (server) await server.stop();
	assert.deepEqual(errors, [], 'no page threw');
});

// The page's screen share: how many times its plan's bits it is given, its rung, and what its
// encoder has made so far.
const share = (page) => page.evaluate(async () => {
	const {links} = await import('/js/engine/state.js');
	const link = [...links.values()].find((each) => each.role === 'share' && each.plan);
	return {boost: link.boost ? link.boost.at : 1, bytes: link.fullBytes, made: link.fullFrames,
		rung: link.quality, bitrate: link.plan.bitrate, viewers: link.viewers};
});
// Waits until it is given between `least` and `most` times its plan.
const given = async (page, least, most, timeout) => {
	try {
		await page.waitForFunction(([from, to]) => {
			const {stats} = window.__hywtTest.room().streams.shares.get('screen');
			const times = stats && stats.quality ? stats.quality.boost : 0;
			return times >= from && times <= to;
		}, [least, most], {timeout});
	} catch (e) {
		throw new Error(`not given ${least} to ${most}: ${JSON.stringify(await share(page))}`,
			{cause: e});
	}
};
// The bits its encoder gives one picture, over `ms`.
const each = async (page, ms) => {
	const from = await share(page);
	await sleep(ms);
	const to = await share(page);
	return (to.bytes - from.bytes) * 8 / (to.made - from.made);
};

test('a busy picture climbs to twice its plan, and is back at it when a viewer\'s stream queues',
	async () => {
		const ana = await visit({init: fakeGame});
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		const planned = await share(ana.page);
		// Not at once: what the connection carries has to show first.
		assert.equal(planned.boost, 1);
		await given(ana.page, 2, 2, 60000);
		const most = await share(ana.page);
		assert.equal(most.rung, planned.rung);
		assert.equal(most.bitrate, planned.bitrate, 'the plan the room goes by stays');
		const rich = await each(ana.page, 4000);
		await ben.page.evaluate(() => { window.__hywtMediaRise = 400; });
		await given(ana.page, 1, 1, 6000);
		await ben.page.evaluate(() => { window.__hywtMediaRise = 0; });
		// The encoder takes a moment to come down to its bits, and then keeps to them.
		await sleep(1500);
		const plain = await each(ana.page, 3000);
		assert.ok(rich > 1.4 * plain, `${Math.round(rich)} bits a picture, then ${Math.round(plain)}`);
		assert.equal((await share(ana.page)).rung, planned.rung, 'no rung was stepped down for it');
	});

test('a share stays at its plan while someone watches through the relay', async () => {
	const ana = await visit({init: fakeGame});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	await given(ana.page, 1.1, 2, 60000);
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	const ids = await Promise.all([ana, ben].map((each) =>
		each.page.evaluate(() => window.__hywtTest.room().me)));
	// Cy reaches nobody but the server, and watches through its relay.
	await cy.page.evaluate((nobody) => {
		window.__hywtMediaNoRoute = nobody;
		const [watcher] = window.__hywtTest.room().streams.watchers.values();
		watcher.endWatch();
		watcher.toRelay(performance.now());
	}, ids);
	await watches(cy.page, 'Ana', 'screen', 'relay');
	await given(ana.page, 1, 1, 5000);
	await sleep(8000);
	const held = await share(ana.page);
	assert.equal(held.boost, 1);
	assert.equal(held.viewers, 1);
});
