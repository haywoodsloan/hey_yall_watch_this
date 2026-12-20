// Connections that run through a real TURN server (coturn): the page tells, and the sharer puts
// nobody under a viewer reached only through it. Skipped where `turnserver` is not installed.
// Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {spawn, spawnSync} = require('node:child_process');
const {after, before, test} = require('node:test');
const {
	create, join, launch, person, room, sleep, startServer, watches, watching,
} = require('./helpers.cjs');

const PORT = 34780;
const HAVE = spawnSync('turnserver', ['--version']).status === 0;
let server, browser, turn;

before(async () => {
	if (!HAVE) return;
	turn = spawn('turnserver', ['-n', '--no-cli', '--no-tls', '--no-dtls', '--lt-cred-mech',
		'--listening-ip=127.0.0.1', `--listening-port=${PORT}`, '--relay-ip=127.0.0.1',
		'--realm=hywt', '--user=hywt:hywt', '--allow-loopback-peers', '--log-file=stdout'],
	{stdio: 'ignore'});
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
	if (turn) turn.kill();
});

test('a watch over a connection through a TURN server is marked as relayed',
	{skip: !HAVE && 'turnserver is not installed'}, async () => {
		const ana = await person(browser, server.url);
		const code = await create(ana.page, 'Ana');
		const ben = await person(browser, `${server.url}#${code}`);
		try {
			await join(ben.page, 'Ben');
			const [anaId, benId] = await Promise.all([ana, ben].map((each) =>
				room(each.page, () => window.__hywtTest.room().me)));
			// Neither side of the pair may use anything but the TURN server. (One side alone
			// is not enough here: a browser never pairs its TURN address with the other's
			// hidden local one, and these pages have no STUN server to learn another from.)
			await Promise.all([[ana, benId], [ben, anaId]].map(([each, other]) =>
				each.page.evaluate(([id, port]) => {
					window.__hywtMediaTurnOnly = {members: [id], servers: [{
						urls: `turn:127.0.0.1:${port}?transport=udp`, username: 'hywt',
						credential: 'hywt'}]};
				}, [other, PORT])));
			await ana.page.click('#tool-screen');
			const watch = await watches(ben.page, 'Ana', 'screen', 'direct');
			assert.equal(watch.peer, anaId, 'Ben still watches Ana herself');
			await ben.page.waitForFunction((who) => window.__hywtTest.room().streams.watchers
				.get(`${who}:screen`).relayed, anaId, {timeout: 15000});
			assert.deepEqual(await ben.page.locator('.relay-badge:not([hidden])')
				.allTextContents(), ['Relayed', 'Relayed'], 'on the tile and in the people panel');
			assert.deepEqual([...ana.errors, ...ben.errors], [], 'no page threw');
		} finally {
			await Promise.all([ana.close(), ben.close()]);
		}
	});

// Lets `page` reach the members `ids` only through the TURN server.
const turnOnly = (page, ids) => page.evaluate(([members, port]) => {
	window.__hywtMediaTurnOnly = {members, servers: [{
		urls: `turn:127.0.0.1:${port}?transport=udp`, username: 'hywt', credential: 'hywt'}]};
}, [ids, PORT]);
const memberId = (page) => room(page, () => window.__hywtTest.room().me);
// What the sharer's page saw of its route to member `id` (peers.js's `relayed`), and whether it
// reaches anyone without a relay.
const route = (page, id) => page.evaluate(async (member) => {
	const peers = await import('/js/engine/peers.js');
	return {relayed: peers.relayed(member), anyDirect: peers.anyDirect()};
}, id);
// The ids the sharer's page keeps as costly in its direct viewer `id`'s report (direct.js's
// `heard`), or null.
const costly = (page, id) => page.evaluate(async (member) => {
	const {links} = await import('/js/engine/state.js');
	const share = [...links.values()].find((link) => link.role === 'share' && !link.voice);
	const peer = share && share.peers.get(member);
	return peer && peer.costly ? [...peer.costly] : null;
}, id);

test('a viewer reached only through the TURN server passes the stream to nobody',
	{skip: !HAVE && 'turnserver is not installed'}, async () => {
		const ana = await person(browser, server.url);
		const code = await create(ana.page, 'Ana');
		const viewers = [];
		try {
			const ben = await person(browser, `${server.url}#${code}`);
			viewers.push(ben);
			await join(ben.page, 'Ben');
			const [anaId, benId] = await Promise.all([ana.page, ben.page].map(memberId));
			// Ben's network lets nothing through but the TURN server: each of his pairs runs
			// through it, from both ends (see above).
			const strict = [anaId];
			await Promise.all([turnOnly(ana.page, [benId]), turnOnly(ben.page, strict)]);
			await ana.page.click('#tool-screen');
			await watches(ben.page, 'Ana', 'screen', 'direct');
			// Cy, Di and Ed join one after another and reach Ana directly: Cy and Di take her
			// other seats.
			const ids = {};
			for (const name of ['Cy', 'Di', 'Ed']) {
				const viewer = await person(browser, `${server.url}#${code}`);
				viewers.push(viewer);
				await join(viewer.page, name);
				ids[name] = await memberId(viewer.page);
				strict.push(ids[name]);
				await Promise.all([turnOnly(viewer.page, [benId]), turnOnly(ben.page, strict)]);
				await watches(viewer.page, 'Ana');
				if (name !== 'Cy') continue;
				// Ana's page has seen Ben's route run through the server, and Cy's not.
				for (let look = 0; look < 60; look++) {
					const seen = await route(ana.page, benId);
					if (seen.relayed && seen.anyDirect) break;
					await sleep(250);
				}
				assert.deepEqual(await route(ana.page, benId), {relayed: true, anyDirect: true});
			}
			const [, , , ed] = viewers;
			// Ana keeps Ben's report without TAKES, so Ed goes under Cy or Di, and Ben serves
			// nobody.
			assert.deepEqual(await costly(ana.page, benId), [benId]);
			const watch = await watching(ed.page, 'Ana');
			assert.ok([ids.Cy, ids.Di].includes(watch.peer), `Ed watches through ${watch.peer}`);
			assert.equal(watch.path, 'forwarded');
			const benWatch = await ben.page.evaluate((who) => window.__hywtTest.room().streams
				.watchers.get(`${who}:screen`).stats.viewers, anaId);
			assert.equal(benWatch, 0);
			assert.deepEqual([ana, ...viewers].flatMap((each) => each.errors), [], 'no page threw');
		} finally {
			await Promise.all([ana, ...viewers].map((each) => each.close()));
		}
	});
