// The connection report (report.js, Settings' "Copy connection report"): what a viewer's and a
// sharer's pages write of their streams, the route each took, and the button that copies it,
// which shows only in a room. Its own server and browser, like the other files. Run with
// `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, fakeTabWithSound, join, launch, person, room, sleep, startServer, watches} =
	require('./helpers.cjs');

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

const report = (page) => room(page, () => window.__hywtTest.room().report());

scene('each page reports its streams: the route, the picture, and the sound', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code});
	// Outside a room there is nothing to report, so there is no button.
	await ben.page.click('#lobby-settings');
	assert.ok(await ben.page.isHidden('#settings-report'));
	await ben.page.click('#settings-done');
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	// Cy reaches nobody but through the server, so watches on the relay.
	const cy = await visit({hash: code, rough: ['start']});
	const ids = await Promise.all([ana, ben].map((each) =>
		room(each.page, () => window.__hywtTest.room().me)));
	await cy.page.evaluate((blocked) => { window.__hywtMediaNoRoute = blocked; }, ids);
	await join(cy.page, 'Cy');
	await watches(cy.page, 'Ana', 'screen', 'relay');
	await sleep(3000);

	const seen = await report(ben.page);
	assert.match(seen, /^Hey Y'all Watch This connection report, \d{4}-\d\d-\d\d \d\d:\d\d UTC\n/);
	assert.match(seen, /\nChrome \d+ on (Linux|Windows|macOS)\. In the room for \d+ s; room connection dropped 0 times;/);
	assert.match(seen, /\n\nAna's screen, watched for \d+ s\n {2}Now: direct, H\.264 \d+x\d+ at \d+ fps, (full|small) picture, [\d.]+ Mbit\/s/);
	assert.match(seen, /\n {2}Routes: direct \d+ s; changed 0 times; first live after \d+ s\n/);
	assert.match(seen, /\n {2}Pictures too late to show: \d+; keyframes asked for: \d+; decoder set up again: 0\n/);
	assert.match(seen, /\n {2}Sound: [\d,]+ came on their own lane, 0 lost, 0 saved by a second copy, 0 gaps covered, \d+ too late to play/);
	assert.ok(!seen.includes(code), 'the room\'s code is not in it');

	assert.match(await report(cy.page), /\n\nAna's screen, watched for \d+ s\n {2}Now: server relay, /);

	const shared = await report(ana.page);
	assert.match(shared, /\n\nYour screen, shared for \d+ s\n {2}Now: \d+p at \d+ fps in H\.264, 1 viewer direct, 2 in all, sending [\d.]+ Mbit\/s\n/);
	assert.match(shared, /\n {2}Stepped down \d+ times?; pictures the upload had no room for: \d+;/);
	assert.match(shared, /\n {2}Relay connection lost 0 times/);

	// In a room the button shows, and copies it (or saves it, where the browser will not copy).
	await ben.page.click('#room-settings');
	await ben.page.click('#settings-report');
	await ben.page.waitForFunction(() => [...document.querySelectorAll('#settings-toasts .toast')]
		.some((node) => /^(Connection report copied|The browser would not copy)/.test(node.textContent)));
});
