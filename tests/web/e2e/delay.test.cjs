// The sharer sending less as soon as a viewer's stream comes later than usual (Dec 21, rise.js),
// as WebRTC's delay-based estimate does: the viewer says a queue is building (QUEUED in its
// report), the sharer counts its pictures to that viewer as lost and steps its quality down, and
// the word ends when the delay does. Its own server and browser, like the other files. Run with
// `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, fakeTabWithSound, join, launch, person, sleep, startServer, watches} =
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

// The page's screen share: its rung, pictures lost, and how many viewers say a queue builds.
const share = (page) => page.evaluate(() => {
	const stats = window.__hywtTest.room().streams.shares.get('screen').stats || {};
	const quality = stats.quality || {};
	return {rung: quality.rung, lost: quality.lost || 0, queued: stats.queued || 0};
});
// The page's watch of `name`'s screen: how much later than usual it comes, and whether it says so.
const delay = (page, name) => page.evaluate((who) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	const stats = room.streams.watchers.get(`${member.id}:screen`).stats || {};
	return {queue: stats.queue || 0, queued: !!stats.queued};
}, name);

test('a viewer whose stream comes later than usual makes the sharer step down at once',
	async () => {
		const ana = await visit({init: fakeTabWithSound});
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		// Seconds of the usual delay first, then everything comes 400 ms later.
		await sleep(4000);
		// A few ms come and go by themselves even on one computer: no queue, not none at all.
		const usual = await delay(ben.page, 'Ana');
		assert.equal(usual.queued, false);
		assert.ok(usual.queue < 100, JSON.stringify(usual));
		const before = await share(ana.page);
		assert.equal(before.queued, 0);
		await ben.page.evaluate(() => { window.__hywtMediaRise = 400; });
		await ben.page.waitForFunction(() => {
			const room = window.__hywtTest.room();
			return [...room.streams.watchers.values()].some((each) => each.stats
				&& each.stats.queued);
		}, null, {timeout: 3000});
		const said = await delay(ben.page, 'Ana');
		assert.ok(said.queue >= 350, JSON.stringify(said));
		await ana.page.waitForFunction(() => {
			const stats = window.__hywtTest.room().streams.shares.get('screen').stats;
			return !!stats && stats.queued === 1;
		}, null, {timeout: 5000});
		const from = Date.now();
		await ana.page.waitForFunction((rung) => {
			const stats = window.__hywtTest.room().streams.shares.get('screen').stats;
			return !!stats && stats.quality.rung > rung;
		}, before.rung, {timeout: 15000});
		const stepped = Date.now() - from;
		assert.ok(stepped < 8000, `stepped down ${stepped} ms after Ben said so`);
		assert.ok((await share(ana.page)).lost > before.lost);
		// The delay ends, and so does the word.
		await ben.page.evaluate(() => { window.__hywtMediaRise = 0; });
		await ana.page.waitForFunction(() => {
			const stats = window.__hywtTest.room().streams.shares.get('screen').stats;
			return !!stats && stats.queued === 0;
		}, null, {timeout: 8000});
		assert.equal((await delay(ben.page, 'Ana')).queued, false);
	});
