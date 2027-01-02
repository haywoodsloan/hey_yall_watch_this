// The server restarts while people are in a room (specs/010-room-recovery): the notice, the room
// coming back by itself, and the front page when it cannot. Each test has a server of its own,
// with a folder for its tickets, since a server takes them only just after it starts.

const assert = require('node:assert/strict');
// Named for the functions that run in the page.
/* global MutationObserver */
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeMic, fakeTabWithSound, join, launch, person, sleep, startServer, watches,
} = require('./helpers.cjs');

const WEB = path.resolve(__dirname, '../../../web');
const NOTICE = 'Server restarted, getting your room back…';
const LOST = 'The server restarted and your room could not be brought back. '
	+ 'Create a new room and send the new link.';
const NOT_BACK = 'The server just restarted, and no room with that code is back yet. '
	+ 'Try again in a minute.';
const GONE = 'The server says your room has no password now, but its owner, or whoever stood in '
	+ 'for them, did not confirm it. Ask them, then join again.';
const PASSWORD = 'a long enough password';
// A graceful stop is a signal, which Windows does not have.
const GRACEFUL = {skip: process.platform === 'win32' && 'a graceful stop needs Linux'};

let browser;
const open = [], servers = [], folders = [];
before(async () => {
	browser = await launch();
});
after(() => closeAll(browser));

const folder = () => {
	folders.push(fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-rooms-')));
	return folders.at(-1);
};
const start = async (env = {}) => {
	const rooms = folder();
	const server = await startServer({HYWT_ROOMS_DIR: rooms, ...env});
	servers.push(server);
	return {server, rooms};
};
const scene = (name, options, run) => test(name, options, async () => {
	try {
		await run();
		assert.deepEqual(open.flatMap((visitor) => visitor.errors), [], 'no page threw');
	} finally {
		// The pages first: a server that stops under them tells them so.
		await closeAll(...open.splice(0));
		await closeAll(...servers.splice(0));
		for (const each of folders.splice(0)) {
			fs.rmSync(each, {recursive: true, force: true, maxRetries: 10});
		}
	}
});

// Runs in every page: when the notice's words change, and a hand on the page's connections,
// which fail while `__held` is set, as if this person's network were still down.
const prepare = () => {
	window.__notice = [];
	window.addEventListener('DOMContentLoaded', () => {
		const notice = document.getElementById('stage-restart');
		new MutationObserver(() => window.__notice.push([notice.textContent, performance.now()]))
			.observe(notice, {childList: true, characterData: true, subtree: true});
	});
	const Made = window.WebSocket;
	window.WebSocket = class extends Made {
		constructor(...args) {
			if (window.__held) throw new Error('held');
			super(...args);
		}
	};
};
const INIT = `(${fakeTabWithSound})();(${fakeMic})();(${prepare})();`;

// Breaking the server costs a pause in every picture and sound, and a lost connection says so in
// the console.
const ROUGH = ['start', 'freeze', 'errors'];

const visit = async (url, options = {}) => {
	const visitor = await person(browser, url, {init: INIT, rough: ROUGH, ...options});
	open.push(visitor);
	return visitor.page;
};
// Someone makes a room, with a password if one is given, and returns its code.
const host = async (page, name, password = '') => {
	const code = await create(page, name);
	if (password) {
		await page.click('#room-lock');
		await page.fill('#password-input', password);
		await page.click('#password-save');
		await page.waitForSelector('#password-dialog', {state: 'hidden'});
	}
	return code;
};
const guest = async (url, name, code, password = '', options = {}) => {
	const page = await visit(`${url}#${code}`, options);
	let said = await join(page, name);
	if (password && said === 'password') said = await join(page, name, {password});
	assert.equal(said, '', `${name} joins`);
	return page;
};

// Waits until the page has its place in the room again.
const back = (page, count) => page.waitForFunction((wanted) => {
	const room = window.__hywtTest.room();
	return !!room && room.connection === 'open' && !room.restarting
		&& (!wanted || room.members.size === wanted);
}, count, {timeout: 30000});
const noticed = (page) => page.waitForFunction((words) =>
	document.getElementById('stage-restart').textContent === words, NOTICE, {timeout: 20000});
const said = (page) => page.evaluate(() => document.getElementById('lobby').hidden
	? '' : document.getElementById('lobby-error').textContent);
const send = async (page, line) => {
	await page.waitForSelector('#chat-input:not([aria-disabled])');
	await page.fill('#chat-input', line);
	await page.press('#chat-input', 'Enter');
};
const read = (page, line) => page.waitForFunction((words) => [...document
	.querySelectorAll('#chat-list .chat-text')].some((node) => node.textContent === words), line);
const focused = (page) => page.evaluate(() => document.activeElement.id);
// Hides the page as a minimized window is.
const hide = (page) => page.evaluate(() => {
	Object.defineProperty(document, 'hidden', {configurable: true, get: () => true});
	Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'hidden'});
	document.dispatchEvent(new Event('visibilitychange'));
});

// The front page after a room that did not come back (spec, behavior 14).
const lost = async (page, code) => {
	await page.waitForSelector('#lobby:not([hidden])', {timeout: 30000});
	assert.equal(await said(page), LOST);
	assert.equal(await page.inputValue('#lobby-code'), code, 'the code stays');
	assert.notEqual(await page.inputValue('#lobby-name'), '', 'the name stays');
	assert.equal(await focused(page), 'lobby-create');
	const primary = (id) => page.evaluate((which) =>
		document.getElementById(which).classList.contains('primary'), id);
	assert.equal(await primary('lobby-create'), true);
	assert.equal(await primary('lobby-join'), false);
};
const remake = async (page) => {
	await page.click('#lobby-create');
	await page.waitForSelector('#room:not([hidden])');
};

const together = async (how) => {
	const {server} = await start();
	const ana = await visit(server.url);
	const code = await host(ana, 'Ana', PASSWORD);
	const ben = await guest(server.url, 'Ben', code, PASSWORD);
	const cy = await guest(server.url, 'Cy', code, PASSWORD);
	const all = [ana, ben, cy];
	await ana.click('#tool-screen');
	await ben.click('#tool-mic');
	await cy.click('#tool-mic');
	await cy.click('#tool-mic');
	for (const page of [ben, cy]) await watches(page, 'Ana');
	await watches(ana, 'Ben', 'mic');
	await watches(cy, 'Ben', 'mic');

	await cy.click('#room-topic-add');
	await cy.fill('#topic-input', 'Loops');
	await cy.press('#topic-input', 'Enter');
	await cy.selectOption('.person-status-pick', {index: 1});
	// A status that stays a few seconds posts its note in the chat.
	await read(cy, 'is away');
	await cy.click('#tool-hand');
	await cy.locator('input[aria-label^="Volume of"]').first().fill('60');
	await send(ana, 'Before');
	await read(cy, 'Before');
	await cy.click('#chat-input');
	await cy.keyboard.type('half a thought');
	const kept = () => cy.evaluate(() => ({
		topic: document.getElementById('topic-text').textContent,
		status: document.querySelector('.person-status-pick').value,
		hand: document.getElementById('tool-hand-text').textContent,
		volume: document.querySelector('input[aria-label^="Volume of"]').value,
		draft: document.getElementById('chat-input').textContent,
		focus: document.activeElement.id,
		mic: document.getElementById('tool-mic').getAttribute('aria-pressed'),
		chat: [...document.querySelectorAll('#chat-list .chat-text')].map((node) => node.textContent),
		address: location.href,
	}));
	const before = await kept();
	assert.equal(before.mic, 'false');
	for (const page of all) {
		await page.evaluate(() => {
			const room = window.__hywtTest.room(), chime = room.onChime;
			window.__chimes = [];
			window.__toasts = [];
			window.__notice.length = 0;
			room.onChime = (sound) => {
				window.__chimes.push(sound);
				chime(sound);
			};
			new MutationObserver((changes) => {
				for (const change of changes) {
					for (const node of change.addedNodes) window.__toasts.push(node.textContent);
				}
			}).observe(document.getElementById('toasts'), {childList: true});
		});
	}

	await how(server, all);

	for (const page of all) await back(page, 3);
	for (const page of [ben, cy]) await watches(page, 'Ana');
	await watches(ana, 'Ben', 'mic');
	await watches(cy, 'Ben', 'mic');
	// The notice comes, stays long enough to be read, and goes.
	for (const page of all) {
		await page.waitForFunction(() => window.__notice.length >= 2
			&& window.__notice.at(-1)[0] === '', null, {timeout: 20000});
		const changes = await page.evaluate(() => window.__notice);
		assert.equal(changes[0][0], NOTICE);
		assert.ok(changes.at(-1)[1] - changes[0][1] >= 3000, `${changes.at(-1)[1] - changes[0][1]} ms`);
		assert.equal(await page.getAttribute('#stage-restart', 'role'), 'status');
		assert.equal(await page.isVisible('#password-dialog'), false);
		assert.deepEqual(await page.evaluate(() => window.__chimes), [], 'no sound');
		assert.deepEqual((await page.evaluate(() => window.__toasts))
			.filter((words) => /join|left/i.test(words)), [], 'nobody is news');
	}
	assert.deepEqual(await kept(), before);
	await send(ana, 'After');
	for (const page of all) await read(page, 'After');
	const dee = await guest(server.url, 'Dee', code, PASSWORD);
	await watches(dee, 'Ana');
};

scene('a room comes back by itself after the server stops and starts', GRACEFUL, () =>
	together((server) => server.restart()));

scene('a room comes back after the server is killed, also for a hidden page', {}, () =>
	together(async (server, [, ben]) => {
		await hide(ben);
		await server.kill();
		await sleep(2000);
		await server.restart();
	}));

// The server comes back without its folder, so no ticket of before counts. Each page's clock is
// moved over the 2 minutes it tries for.
const emptied = async (newer) => {
	const {server} = await start();
	const ana = await visit(server.url, {clock: true});
	const code = await host(ana, 'Ana');
	await server.kill();
	await server.restart({HYWT_ROOMS_DIR: folder()});
	await noticed(ana);
	await ana.clock.fastForward('01:40');
	await sleep(1500);
	assert.equal(await said(ana), '', 'not before 2 minutes');
	if (newer) {
		// The page's next look for a new version (version.js) sees another one.
		await ana.evaluate(() => {
			window.fetch = async () => new Response('', {headers: {etag: '"newer"'}});
		});
		const loaded = ana.waitForEvent('load');
		await ana.clock.fastForward('00:30');
		await loaded;
	} else {
		await ana.clock.fastForward('00:30');
	}
	await lost(ana, code);
	await remake(ana);
};

scene('a room that cannot come back leaves the front page with what to do', {}, () =>
	emptied(false));

scene('the same words are there after the page reloads to a newer version', {}, () =>
	emptied(true));

scene('an outdated ticket ends the same way, also for four pages at one address', {}, async () => {
	const {server, rooms} = await start();
	const options = {clock: true, address: '10.9.9.9'};
	const ana = await visit(server.url, options);
	const code = await host(ana, 'Ana');
	const pages = [ana];
	for (const name of ['Ben', 'Cy', 'Dee']) {
		pages.push(await guest(server.url, name, code, '', options));
	}
	await server.kill();
	// The room's change count goes up behind their backs, so what they hold is old.
	for (const name of fs.readdirSync(rooms).filter((file) => file !== 'secret')) {
		const file = path.join(rooms, name);
		fs.writeFileSync(file, String(Number(fs.readFileSync(file, 'utf8')) + 1));
	}
	await server.restart();
	for (const page of pages) await noticed(page);
	for (const page of pages) await page.clock.fastForward('01:40');
	await sleep(1500);
	for (const page of pages) {
		assert.equal(await said(page), '', 'not before 2 minutes');
		await page.clock.fastForward('00:30');
	}
	for (const page of pages) await lost(page, code);
});

scene('a link opened before the room is back says so, and works after', {}, async () => {
	const {server} = await start();
	const ana = await visit(server.url);
	const code = await host(ana, 'Ana');
	await ana.evaluate(() => { window.__held = true; });
	await server.kill();
	await server.restart();
	const ben = await visit(`${server.url}#${code}`);
	assert.equal(await join(ben, 'Ben'), NOT_BACK);
	await ana.evaluate(() => { window.__held = false; });
	await back(ana);
	assert.equal(await join(ben, 'Ben'), '');
});

scene('a reload while the server is down brings the room back with the password', {}, async () => {
	// The page is served apart from the room server, so that it can load while that one is down.
	let server = null;
	const types = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html',
		'.svg': 'image/svg+xml', '.wasm': 'application/wasm'};
	const site = http.createServer((request, answer) => {
		const name = new URL(request.url, 'http://site').pathname;
		const file = path.join(WEB, name === '/' ? 'index.html' : name);
		let body;
		try {
			body = fs.readFileSync(file);
		} catch (e) {
			answer.writeHead(404).end();
			return;
		}
		if (file.endsWith('index.html')) {
			body = String(body).replace('<head>', `<head><meta name="hywt-server" content="ws://${
				new URL(server.url).host}">`);
		}
		answer.writeHead(200, {'Content-Type': types[path.extname(file)] || 'application/octet-stream'});
		answer.end(body);
	});
	await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
	const url = `http://127.0.0.1:${site.address().port}/`;
	try {
		server = (await start({HYWT_SITE: '0', HYWT_ALLOWED_ORIGINS: url.slice(0, -1)})).server;
		const ana = await visit(url);
		const code = await host(ana, 'Ana', PASSWORD);
		await server.kill();
		await ana.reload();
		await ana.waitForSelector('#lobby-error:not([hidden])');
		await server.restart();
		let answer = await join(ana, 'Ana');
		assert.equal(answer, 'password');
		answer = await join(ana, 'Ana', {password: PASSWORD});
		assert.equal(answer, '');
		assert.equal((await ana.textContent('#room-code')).trim(), code);
		assert.equal(await ana.evaluate(() => window.__hywtTest.room().locked), true);
	} finally {
		site.closeAllConnections();
		site.close();
	}
});

scene('a popped-out screen waits for a sharer who comes back later', {}, async () => {
	const {server} = await start();
	const ana = await visit(server.url);
	const code = await host(ana, 'Ana');
	const ben = await guest(server.url, 'Ben', code);
	await ana.click('#tool-screen');
	await watches(ben, 'Ana');
	const [win] = await Promise.all([ben.context().waitForEvent('page'),
		ben.click('[aria-label="Pop out Ana\'s screen"]', {force: true})]);
	await win.waitForSelector('.tile canvas:not([hidden])');
	await ana.evaluate(() => { window.__held = true; });
	await server.kill();
	await server.restart();
	await back(ben);
	await sleep(1500);
	assert.equal(win.isClosed(), false, 'the window stays');
	assert.ok(await win.textContent('body').then((words) => words.includes('Ana')), 'and has her name');
	assert.equal(await ben.isVisible('#stage-empty'), false);
	await ana.evaluate(() => { window.__held = false; });
	await back(ana, 2);
	await watches(ben, 'Ana');
	assert.equal(win.isClosed(), false);
	assert.equal(await win.locator('.tile').count(), 1);
});

scene('a page that nobody can tell the password is gone leaves with words', {}, async () => {
	const {server} = await start();
	const ana = await visit(server.url);
	await host(ana, 'Ana', PASSWORD);
	// As after a server that calls the password gone, with nobody there to confirm it.
	await ana.evaluate(() => {
		const room = window.__hywtTest.room();
		room.keys.doubted();
		room.doubtAt = performance.now();
	});
	await ana.waitForSelector('#lobby:not([hidden])', {timeout: 30000});
	assert.equal(await said(ana), GONE);
	assert.equal(await ana.isVisible('#lobby-join'), true);
});
