// A connection that runs through a real TURN server (coturn), to see that the page tells.
// Skipped where `turnserver` is not installed. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {spawn, spawnSync} = require('node:child_process');
const {after, before, test} = require('node:test');
const {create, join, launch, person, room, startServer, watches} = require('./helpers.cjs');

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
