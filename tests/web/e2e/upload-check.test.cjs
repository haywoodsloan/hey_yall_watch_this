// A page finds out what its upload carries before anyone's picture depends on it
// (engine/upload-check.js): the sharer's while the browser's picker is open, so the share starts
// at a size that fits, and a viewer's before it takes viewers of its own. One computer has no
// slow upload, so `__hywtMediaUplink` stands in for one: the checks run as they would, and find
// that. Its own server and browser, like the other files. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, fakeTabWithSound, join, launch, person, sleep, startServer, watches} =
	require('./helpers.cjs');

let server, browser;
const open = [], errors = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};
const leave = async () => {
	errors.push(...open.flatMap((visitor) => visitor.errors));
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
};

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	await leave();
	if (browser) await browser.close();
	if (server) await server.stop();
	assert.deepEqual(errors, [], 'no page threw');
});

// What the page takes its upload for: the measure (0 unmeasured), and whether a check said so.
const uplink = (page) => page.evaluate(async () => {
	const {page: own} = await import('/js/engine/capacity.js');
	return {upload: own.upload, told: own.told};
});
const told = async (page) => {
	for (let i = 0; i < 50; i++) {
		if ((await uplink(page)).told) return;
		await sleep(200);
	}
	assert.fail('no check found anything');
};
// The screen the page shares: the rung it asks for, and the pictures of the large layer it made.
const share = (page) => page.evaluate(() => {
	const one = window.__hywtTest.room().streams.shares.get('screen');
	return {rung: one.rung, choice: one.choice, peers: (one.stats && one.stats.peers) || 0,
		rungs: window.__rungs};
});
const MBIT = 1000000;
const small = `window.__hywtMediaUplink = ${3 * MBIT};`;

test('with nobody slow, checks find a quick upload and nothing else changes', async () => {
	const ana = await visit({init: fakeTabWithSound}), code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await sleep(500);
	assert.equal((await uplink(ana.page)).told, false, 'nobody shares: no connection is opened');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	for (const {page} of [ana, ben]) {
		await told(page);
		assert.deepEqual(await uplink(page), {upload: 0, told: true});
	}
	const {rung, choice} = await share(ana.page);
	assert.equal(rung, choice);
	await leave();
});

test('a sharer with a small upload starts at a rung it carries, the second viewer under the first',
	async () => {
		const ana = await visit({init: `(${fakeTabWithSound})();${small}`});
		const code = await create(ana.page, 'Ana');
		const ben = await visit({hash: code}), cy = await visit({hash: code});
		await join(ben.page, 'Ben');
		await join(cy.page, 'Cy');
		await ana.page.click('#tool-screen');
		await watches(ben.page, 'Ana');
		await watches(cy.page, 'Ana');
		assert.deepEqual(await uplink(ana.page), {upload: 3 * MBIT, told: true});
		const {rung, choice} = await share(ana.page);
		assert.ok(rung > choice, `rung ${rung} of ${choice}`);
		const paths = await Promise.all([ben, cy].map(({page}) => page.evaluate(() =>
			[...window.__hywtTest.room().streams.watchers.values()].map((one) => one.path)[0])));
		assert.deepEqual(paths.sort(), ['direct', 'forwarded']);
		await leave();
	});

test('a viewer whose upload cannot carry a copy is given nobody, and a page from before is watched',
	async () => {
		const limit = 'window.__hywtMediaDirectLimit = 1;';
		const ana = await visit({init: `(${fakeTabWithSound})();${limit}`});
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code, init: `window.__hywtMediaUplink = ${MBIT};`});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		await told(ben.page);
		await sleep(1500);
		const cy = await visit({hash: code, init: 'window.__hywtMediaNoCheck = true;'});
		await join(cy.page, 'Cy');
		await watches(cy.page, 'Ana', 'screen', 'relay');
		assert.deepEqual(await uplink(cy.page), {upload: 0, told: false});
		await leave();
	});
