// A page left behind another tab for two minutes, as the browser really treats one: from the
// second minute on it runs the page's own timers once a minute. Someone who only sits in the
// room keeps their place in it, and a share goes on at its pace.
//
// Playwright keeps every page it drives showing and its timers running, whatever is in front, so
// the hidden pages here are driven by hand over the browser's debugging pipe, with none of
// Playwright's switches. The friends who look on are ordinary test pages. Run with
// `npm run test:browsers`: it takes over two minutes.

const assert = require('node:assert/strict');
const {Buffer} = require('node:buffer');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {after, before, test} = require('node:test');
const {chromium} = require('playwright');
const {closeAll, create, launch, person, sleep, startServer, watches, watching} =
	require('../e2e/helpers.cjs');

const HIDDEN_S = 130;

let server, friends;
const open = [];
before(async () => {
	server = await startServer();
	friends = await launch();
});
after(() => closeAll(...open, friends, server));

// A browser as a person starts it, with one page open at `url`. Messages on its debugging pipe
// end with a zero byte.
const plain = async (url) => {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-hidden-'));
	const child = spawn(chromium.executablePath(), ['--headless=new', '--no-sandbox',
		'--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run',
		'--disable-background-networking', '--disable-component-update',
		'--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
		'--autoplay-policy=no-user-gesture-required', 'about:blank'],
	{stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']});
	const [, , , into, from] = child.stdio, waiting = new Map();
	let read = Buffer.alloc(0), sent = 0;
	from.on('data', (chunk) => {
		read = Buffer.concat([read, chunk]);
		for (let end = read.indexOf(0); end >= 0; end = read.indexOf(0)) {
			const {id, error, result} = JSON.parse(read.subarray(0, end).toString('utf8'));
			read = read.subarray(end + 1);
			const asked = waiting.get(id);
			waiting.delete(id);
			if (asked && error) asked.reject(new Error(error.message));
			else if (asked) asked.resolve(result);
		}
	});
	const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
		waiting.set(++sent, {resolve, reject});
		into.write(`${JSON.stringify({id: sent, method, params, sessionId})}\0`);
	});
	open.push({close: async () => {
		const gone = new Promise((resolve) => child.once('exit', resolve));
		child.kill();
		await gone;
		// Its helpers may still be writing there for seconds after it. What is left is in the
		// machine's folder for passing things.
		try {
			fs.rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
		} catch (e) { /* left there */ }
	}});
	const {targetInfos} = await send('Target.getTargets');
	const {targetId} = targetInfos.find((target) => target.type === 'page');
	const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
	await send('Page.enable', {}, sessionId);
	await send('Page.addScriptToEvaluateOnNewDocument', {source: 'window.__hywtTest = {};'}, sessionId);
	const evaluate = async (expression) => {
		const {exceptionDetails, result} = await send('Runtime.evaluate',
			{expression, awaitPromise: true, returnByValue: true, userGesture: true}, sessionId);
		if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails));
		return result.value;
	};
	const until = async (expression) => {
		for (let tries = 0; tries < 120; tries++) {
			if (await evaluate(expression).catch(() => false)) return;
			await sleep(250);
		}
		throw new Error(`The hidden page never came to: ${expression}`);
	};
	await send('Page.navigate', {url}, sessionId);
	await until('!!document.getElementById("lobby-join") && document.readyState === "complete"');
	return {evaluate,
		press: (id) => evaluate(`document.getElementById('${id}').click()`),
		join: async (name) => {
			// This browser agreed to the room rules on an earlier visit (rules.js).
			await evaluate(`(() => {
				localStorage.setItem('hywt.rules.v1', '1');
				const box = document.getElementById('lobby-name');
				box.value = '${name}';
				box.dispatchEvent(new Event('input', {bubbles: true}));
				document.getElementById('lobby-join').click();
			})()`);
			await until('!document.getElementById("room").hidden');
		},
		// Another tab comes to the front. From here the page counts its own timer, once a second.
		hide: async () => {
			await evaluate('window.__timer = 0, setInterval(() => { window.__timer++; }, 1000), 0');
			await send('Target.createTarget', {url: 'about:blank'});
			await until('document.visibilityState === "hidden"');
		}};
};

// Counts on `page` how often `name` is marked as away.
const countAway = (page, name) => page.evaluate((who) => {
	window.__away = 0;
	let was = false;
	setInterval(() => {
		const room = window.__hywtTest.room();
		const member = [...room.members.values()].find((each) => each.name === who);
		const away = !member || !!member.away;
		if (away && !was) window.__away++;
		was = away;
	}, 100);
}, name);

// The two wait out the same two minutes.
test('a page behind another tab for two minutes', {concurrency: true}, async (t) => {
	await Promise.all([
		t.test('someone who only sits in the room keeps their place', async () => {
			const ana = await person(friends, server.url);
			const code = await create(ana.page, 'Ana');
			const ben = await plain(`${server.url}#${code}`);
			await ben.join('Ben');
			await ana.page.waitForFunction(() => window.__hywtTest.room().members.size === 2);
			await countAway(ana.page, 'Ben');
			await ben.hide();
			await sleep(HIDDEN_S * 1000);
			// The browser did hold the page back, or this says nothing.
			const ran = await ben.evaluate('window.__timer');
			assert.ok(ran < HIDDEN_S * 0.8, `its timers were held back: ${ran} in ${HIDDEN_S} s`);
			// Every 24 seconds before the room was kept up from a worker.
			assert.equal(await ana.page.evaluate(() => window.__away), 0, 'Ben was never away');
		}),
		t.test('a share goes on at its pace', async () => {
			const cy = await person(friends, server.url);
			const code = await create(cy.page, 'Cy');
			const dee = await plain(`${server.url}#${code}`);
			await dee.join('Dee');
			await dee.press('tool-screen');
			await watches(cy.page, 'Dee', 'screen', 'direct');
			await countAway(cy.page, 'Dee');
			const rate = async (seconds) => {
				const start = (await watching(cy.page, 'Dee')).frames;
				await sleep(seconds * 1000);
				return ((await watching(cy.page, 'Dee')).frames - start) / seconds;
			};
			await sleep(3000);
			const shown = await rate(10);
			await dee.hide();
			const hidden = await rate(HIDDEN_S);
			console.log(`${shown.toFixed(1)} pictures a second shown, ${hidden.toFixed(1)} hidden`);
			assert.ok(hidden > shown * 0.8, `${hidden} pictures a second, ${shown} while it showed`);
			assert.equal(await cy.page.evaluate(() => window.__away), 0, 'Dee was never away');
		}),
	]);
});
