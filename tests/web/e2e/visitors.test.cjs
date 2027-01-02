// The browser tests' own footing (helpers.cjs): each person is a visitor of their own to the
// server, as friends in a room are on the site, and a page the server refused anything is said
// out loud rather than left to look like a broken one. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {PYTHON, ROOT, closeAll, create, join, launch, person, startServer, watches,
	watching} = require('./helpers.cjs');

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

test('who has had their allowance is relayed nothing until it is back, and watches directly', async () => {
	// What the machine's firewall leaves the room server (infra/azure-vm/host/setup.sh).
	const machine = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-spent-'));
	fs.writeFileSync(path.join(machine, 'seed'), '12345\n');
	const say = (marks) => fs.writeFileSync(path.join(machine, 'spent'), marks);
	say('');
	const everyone = execFileSync(PYTHON, ['-c', `from hywt.visitors import mark
for last in range(1, 100): print(mark(bytes([10, 0, 0, last]), 12345).hex())`],
	{cwd: path.join(ROOT, 'server')});
	let server, browser;
	try {
		server = await startServer({HYWT_SPENT_DIR: machine});
		browser = await launch();
		const ana = await person(browser, server.url);
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		const cy = await person(browser, `${server.url}#${code}`,
			{rough: ['freeze'], init: () => { delete window.RTCPeerConnection; }});
		await join(cy.page, 'Cy');
		await watches(cy.page, 'Ana', 'screen', 'relay');
		say(everyone);
		await cy.page.waitForFunction(() => ![...window.__hywtTest.room().streams.watchers.values()]
			.some((watcher) => watcher.live));
		const ben = await person(browser, `${server.url}#${code}`);
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		const counts = await (await fetch(`${server.url}healthz`)).json();
		assert.ok(counts.refused_relay > 0, 'the server says so');
		assert.equal((await watching(cy.page, 'Ana')).live, false, 'and keeps to it');
		say('');
		await watches(cy.page, 'Ana', 'screen', 'relay');
		assert.deepEqual([...ana.errors, ...ben.errors, ...cy.errors], [], 'no page threw');
	} finally {
		await closeAll(browser, server);
		fs.rmSync(machine, {recursive: true, force: true});
	}
});
