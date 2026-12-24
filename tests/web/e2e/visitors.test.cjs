// The browser tests' own footing (helpers.cjs): each person is a visitor of their own to the
// server, as friends in a room are on the site, and a page the server refused anything is said
// out loud rather than left to look like a broken one. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {create, join, launch, person, startServer} = require('./helpers.cjs');

test('each person has an address of their own, for the page and its sockets', async () => {
	const server = await startServer();
	const browser = await launch();
	try {
		const ana = await person(browser, server.url);
		const code = await create(ana.page, 'Ana');
		const ben = await person(browser, `${server.url}#${code}`);
		assert.equal(await join(ben.page, 'Ben'), '');
		const counts = await (await fetch(`${server.url}healthz`)).json();
		assert.equal(counts.members, 2);
		assert.equal(counts.visitors, 2, 'whose signaling sockets the server counts apart');
	} finally {
		await browser.close();
		await server.stop();
	}
});

test('a page past its allowance fails the file it is in, by name', async () => {
	const server = await startServer();
	// One visitor's saved up requests (`requests` in limits.py), and enough over them to be
	// refused whatever came back meanwhile.
	const headers = {'X-Forwarded-For': '10.1.0.1'};
	let refused = 0;
	for (let sent = 0; sent < 20000 && !refused; sent += 100) {
		const answers = await Promise.all(Array.from({length: 100}, () =>
			fetch(`${server.url}healthz`, {headers}).then((answer) => answer.status)));
		refused = answers.filter((status) => status === 429).length;
	}
	assert.ok(refused > 0, 'the server refuses in the end');
	await assert.rejects(server.stop(), /A page went past its allowance .* requests \d+ times/);
});
