// Shared scaffolding for the browser tests: the real server on a free port, one Chromium with
// a fake screen and microphone, and a page per person.
//
// Chromium's fake capture devices stand in for the picker: a moving test picture for the
// screen and a beeping tone for the microphone. Everything else is the real thing: the real
// server, real WebCodecs, real WebRTC between pages, real encryption.

const {spawn} = require('node:child_process');
const path = require('node:path');
const {chromium} = require('playwright');

const ROOT = path.resolve(__dirname, '../../..');
const PYTHON = process.env.HYWT_PYTHON || path.join(ROOT, '.venv',
	process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const WAIT_MS = 20000;

// Starts the server; resolves with {url, stop}.
const startServer = (env = {}) => new Promise((resolve, reject) => {
	const child = spawn(PYTHON, ['-m', 'hywt'], {
		cwd: path.join(ROOT, 'server'),
		// No STUN: the pages reach each other on this machine, and the tests stay offline.
		env: {...process.env, HYWT_PORT: '0', HYWT_BIND_ADDRESS: '127.0.0.1', HYWT_STUN_URLS: '',
			...env},
		stdio: ['ignore', 'pipe', 'inherit'],
	});
	let output = '';
	const timer = setTimeout(() => {
		child.kill();
		reject(new Error(`The server did not start: ${output}`));
	}, 15000);
	child.stdout.on('data', (chunk) => {
		output += chunk;
		const match = /listening on port (\d+)/.exec(output);
		if (!match) return;
		clearTimeout(timer);
		resolve({
			url: `http://127.0.0.1:${match[1]}/`,
			stop: () => new Promise((done) => {
				child.once('exit', done);
				child.kill();
			}),
		});
	});
	child.once('error', reject);
	child.once('exit', (code) => {
		clearTimeout(timer);
		reject(new Error(`The server exited with ${code}: ${output}`));
	});
});

const launch = () => chromium.launch({args: [
	'--use-fake-ui-for-media-stream',
	'--use-fake-device-for-media-stream',
	'--autoplay-policy=no-user-gesture-required',
]});

// One person's page. `options.init` runs before the site's scripts (to lower a limit, or take
// WebRTC away); `options.storage` carries a browser's remembered settings to another visit.
const person = async (browser, url, options = {}) => {
	const context = await browser.newContext({
		viewport: options.viewport || {width: 1280, height: 800},
		storageState: options.storage,
	});
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(String(error && error.stack || error)));
	await page.addInitScript(() => { window.__hywtTest = {}; });
	if (options.init) await page.addInitScript(options.init);
	await page.goto(url);
	page.setDefaultTimeout(WAIT_MS);
	return {page, context, errors, close: () => context.close()};
};

// Creates a room and returns its code.
const create = async (page, name) => {
	await page.fill('#lobby-name', name);
	await page.click('#lobby-create');
	await page.waitForSelector('#room:not([hidden])');
	return (await page.textContent('#room-code')).trim();
};

// Submits the join form; resolves once in the room, or with the lobby's error text.
const join = async (page, name, {code = '', password = ''} = {}) => {
	await page.fill('#lobby-name', name);
	if (code) await page.fill('#lobby-code', code);
	if (password) await page.fill('#lobby-password', password);
	await page.click('#lobby-join');
	await page.waitForFunction(() => !document.getElementById('room').hidden
		|| !document.getElementById('lobby-error').hidden
		|| !document.getElementById('lobby-password-field').hidden
			&& !document.getElementById('lobby-join').disabled);
	if (await page.isVisible('#room')) return '';
	return (await page.textContent('#lobby-error')) || 'password';
};

// What this page's watch of `name`'s `kind` stream is doing.
const watching = (page, name, kind = 'screen') => page.evaluate(([who, what]) => {
	const room = window.__hywtTest.room();
	const member = room && [...room.members.values()].find((each) => each.name === who);
	const watcher = member && room.streams.watchers.get(`${member.id}:${what}`);
	if (!watcher) return null;
	const stats = watcher.stats || {};
	return {path: watcher.path, live: watcher.live, full: watcher.full, peer: watcher.peer,
		frames: stats.frames || 0, audio: stats.audio || 0, unopened: stats.unopened || 0,
		state: stats.state || '', layer: stats.layer || 0, width: watcher.canvas
			? watcher.canvas.width : 0};
}, [name, kind]);

// Waits until the watch of `name`'s stream shows, over `route` if given; returns its state.
const watches = async (page, name, kind = 'screen', route = '') => {
	await page.waitForFunction(([who, what, how]) => {
		const room = window.__hywtTest.room();
		const member = room && [...room.members.values()].find((each) => each.name === who);
		const watcher = member && room.streams.watchers.get(`${member.id}:${what}`);
		if (!watcher || !watcher.live || !watcher.stats) return false;
		if (how && watcher.path !== how) return false;
		return what === 'mic' ? watcher.stats.audio > 5 : watcher.stats.frames > 5;
	}, [name, kind, route], {timeout: WAIT_MS});
	return watching(page, name, kind);
};

// Whether the picture drawn for `name`'s screen is a picture at all (not one flat colour).
const pictured = (page, name) => page.evaluate((who) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	const canvas = room.streams.watchers.get(`${member.id}:screen`).canvas;
	const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
	const seen = new Set();
	for (let at = 0; at < data.length; at += 4 * 997) {
		seen.add((data[at] >> 4) << 8 | (data[at + 1] >> 4) << 4 | data[at + 2] >> 4);
	}
	return seen.size > 1;
}, name);

const room = (page, read) => page.evaluate(read);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = {WAIT_MS, create, join, launch, person, pictured, room, sleep, startServer,
	watches, watching};
