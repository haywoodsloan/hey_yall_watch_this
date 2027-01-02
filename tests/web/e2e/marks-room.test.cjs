// Marks in rooms where things go on: someone joins late, drops and comes back, leaves or
// reloads; a page or a server from before marks; a box refused, replayed, or waited for. Run
// with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeTabWithSound, join, launch, person, sleep, startServer, watches,
} = require('./helpers.cjs');

let server, browser;
const open = [];
const scene = (name, run) => test(name, {timeout: 150000}, async () => {
	try {
		await run();
		assert.deepEqual(open.flatMap((visitor) => visitor.errors), [], 'no page threw');
	} finally {
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	}
});

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(() => closeAll(browser, server));

// A page's line to the server, which a test can cut, and whose messages it can change. `up` sees
// what the page sends and `down` what comes to it; each returns false to keep a message back.
const wire = () => {
	const line = {down: false, sockets: [], sent: [], up: () => true, heard: () => true,
		prepare: (page) => page.routeWebSocket(/\/ws$/, (socket) => {
			if (line.down) {
				socket.close();
				return;
			}
			const onward = socket.connectToServer();
			socket.onClose(() => {});
			line.sockets.push(socket);
			socket.onMessage((message) => {
				if (typeof message === 'string') line.sent.push(JSON.parse(message));
				if (line.up(message, socket) !== false) onward.send(message);
			});
			onward.onMessage((message) => {
				if (line.heard(message, socket) !== false) socket.send(message);
			});
		}),
		async drop(ms = 1500) {
			line.down = true;
			line.sockets.at(-1).close();
			await sleep(ms);
			line.down = false;
		},
		marks: () => line.sent.filter((message) => message.type === 'mark').length,
	};
	return line;
};

// One person with a page, whose line is `over` when given; `old` is a page from before marks.
const visit = async (name, code = '', {over = null, init = null, old = false, rough} = {}) => {
	const visitor = await person(browser, code ? `${server.url}#${code}` : server.url, {init, rough});
	open.push(visitor);
	const {page} = visitor;
	// Read as the room is entered, and the line's socket opens then too.
	if (old) await page.evaluate(() => { window.__hywtMediaNoMarks = true; });
	if (over) await over.prepare(page);
	if (code) {
		await join(page, name);
		return {page, visitor};
	}
	return {page, visitor, code: await create(page, name)};
};
const THEIRS = '.tile:not(.mine)', MINE = '.tile.mine';
const draws = (page) => page.waitForSelector(`${THEIRS} .tile-bar .mark-draw:not([hidden])`,
	{state: 'attached'});
const share = async (ana, ...watchers) => {
	await ana.click('#tool-screen');
	for (const page of watchers) {
		await watches(page, 'Ana');
		await page.waitForSelector(`${THEIRS} canvas:not([hidden])`);
	}
};
// Draws a line across at height `v`, kept or not.
const line = async (page, v, {keep = true, tile = THEIRS} = {}) => {
	const draw = page.locator(`${tile} .tile-bar .mark-draw`);
	if (await draw.getAttribute('aria-pressed') !== 'true') await draw.click();
	const button = page.locator(`${tile} .tile-bar .mark-keep`);
	if (await button.getAttribute('aria-pressed') !== String(keep)) await button.click();
	const box = await page.locator(`${tile} :is(canvas, video)`).boundingBox();
	await page.mouse.move(box.x + box.width * .2, box.y + box.height * v);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * .6, box.y + box.height * v, {steps: 5});
	await page.mouse.up();
};
// The heights of the lines showing in `tile`, in tenths of the picture.
const heights = (page, tile) => page.evaluate((selector) => {
	const node = document.querySelector(selector);
	if (!node) return [];
	const box = node.querySelector('canvas, video').getBoundingClientRect();
	const frame = node.querySelector('.tile-marks').getBoundingClientRect();
	return [...node.querySelectorAll('.marks-line')].map((path) => Math.round(
		(Number(/M-?[\d.]+ (-?[\d.]+)/.exec(path.getAttribute('d'))[1]) + frame.top - box.top)
			/ box.height * 10)).sort();
}, tile);
const shows = async (page, tile, wanted, words = '') => {
	const until = Date.now() + 20000;
	let seen;
	for (;;) {
		seen = await heights(page, tile);
		if (String(seen) === String(wanted)) return;
		assert.ok(Date.now() < until, `${words}: lines at ${seen}, not ${wanted}`);
		await sleep(100);
	}
};
const clearMine = (page) => page.click(`${THEIRS} .tile-bar .mark-clear-mine`);

scene('a newcomer gets kept lines and no faded one; a leaver\'s marks go, and a reload\'s',
	async () => {
		const ana = await visit('Ana', '', {init: fakeTabWithSound});
		const ben = await visit('Ben', ana.code), cy = await visit('Cy', ana.code);
		await share(ana.page, ben.page, cy.page);
		await draws(ben.page);
		await draws(cy.page);
		await line(ben.page, .2);
		await line(ben.page, .4, {keep: false});
		await line(cy.page, .6);
		await shows(ana.page, MINE, [2, 4, 6]);
		await shows(ana.page, MINE, [2, 6]);
		const dee = await visit('Dee', ana.code);
		await watches(dee.page, 'Ana');
		await shows(dee.page, THEIRS, [2, 6], 'the newcomer');
		await cy.page.click('#room-leave');
		for (const [page, tile] of [[ana.page, MINE], [ben.page, THEIRS], [dee.page, THEIRS]]) {
			await shows(page, tile, [2], 'after Cy left');
		}
		await ben.page.reload();
		await ben.page.waitForSelector('#room:not([hidden])');
		await shows(ana.page, MINE, [], 'after Ben reloaded');
		await shows(dee.page, THEIRS, [], 'after Ben reloaded');
		// And a new share starts clean.
		await watches(ben.page, 'Ana');
		await draws(ben.page);
		await line(ben.page, .3);
		await shows(dee.page, THEIRS, [3]);
		await ana.page.click('#tool-screen');
		await share(ana.page, dee.page);
		await sleep(1000);
		await shows(dee.page, THEIRS, [], 'a new share');
	});

scene('a member who drops and resumes ends with what everyone has, and so does everyone',
	async () => {
		const over = wire();
		const ana = await visit('Ana', '', {init: fakeTabWithSound});
		const ben = await visit('Ben', ana.code, {over}), cy = await visit('Cy', ana.code);
		await share(ana.page, ben.page, cy.page);
		await draws(ben.page);
		await draws(cy.page);
		await line(ben.page, .2);
		await line(cy.page, .4);
		await shows(ben.page, THEIRS, [2, 4]);
		// Ben clears his own as the connection goes: the box is lost on the way.
		over.up = (message) => !String(message).startsWith('{"type":"mark"');
		await clearMine(ben.page);
		await sleep(300);
		over.down = true;
		over.sockets.at(-1).close();
		over.up = () => true;
		await ben.page.waitForSelector('#room-connection:not([hidden])');
		await ben.page.locator(`${THEIRS} .tile-view`).click({position: {x: 100, y: 100}});
		await ben.page.waitForFunction(() => document.querySelector('.tile:not(.mine) .tile-notice')
			.textContent === 'Reconnecting. Marks aren\'t sent.');
		await line(cy.page, .6);
		await cy.page.click(`${THEIRS} .tile-bar .mark-clear-mine`);
		await line(cy.page, .7);
		await ana.page.click(`${MINE} .tile-bar .mark-draw`);
		await line(ana.page, .8, {tile: MINE});
		await sleep(1000);
		over.down = false;
		for (const [page, tile] of [[ana.page, MINE], [ben.page, THEIRS], [cy.page, THEIRS]]) {
			await shows(page, tile, [7, 8], 'after the resume');
		}
	});

scene('someone who joins while a member is away gets their kept lines once they are back',
	async () => {
		const over = wire();
		const ana = await visit('Ana', '', {init: fakeTabWithSound, over});
		const ben = await visit('Ben', ana.code, {old: true});
		const cy = await visit('Cy', ana.code);
		await share(ana.page, ben.page, cy.page);
		await draws(cy.page);
		await ana.page.click(`${MINE} .tile-bar .mark-draw`);
		await line(ana.page, .3, {tile: MINE});
		await shows(cy.page, THEIRS, [3]);
		// The sharer is away when Dee joins.
		over.down = true;
		over.sockets.at(-1).close();
		// Dee's watch starts late on purpose: the sharer is not there yet.
		const dee = await visit('Dee', ana.code, {rough: ['start']});
		await sleep(5000);
		over.down = false;
		await watches(dee.page, 'Ana');
		await shows(dee.page, THEIRS, [3], 'the newcomer');
		await draws(dee.page);
		await line(dee.page, .6);
		await shows(cy.page, THEIRS, [3, 6]);
		await shows(ana.page, MINE, [3, 6]);
		assert.equal(await ben.page.locator('.mark-button:not([hidden])').count(), 0,
			'the page from before marks offers none');
	});

scene('with a sharer from before marks no one is offered Draw, and nothing is sent', async () => {
	const over = wire();
	const ana = await visit('Ana', '', {init: fakeTabWithSound, old: true});
	const ben = await visit('Ben', ana.code, {over});
	await share(ana.page, ben.page);
	await sleep(2000);
	assert.equal(await ben.page.locator('.mark-button:not([hidden])').count(), 0);
	const box = await ben.page.locator(`${THEIRS} canvas`).boundingBox();
	await ben.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	await sleep(20000);
	// Asks alone, and no more than 4 a minute.
	assert.ok(over.marks() <= 4, `${over.marks()} boxes`);
});

scene('with a server that says nothing of marks, no page sends or offers any', async () => {
	const over = wire(), theirs = wire();
	for (const each of [over, theirs]) {
		each.heard = (message, socket) => {
			if (typeof message !== 'string' || !message.includes('"welcome"')) return true;
			const welcome = JSON.parse(message);
			delete welcome.marks;
			socket.send(JSON.stringify(welcome));
			return false;
		};
	}
	const ana = await visit('Ana', '', {init: fakeTabWithSound, over});
	const ben = await visit('Ben', ana.code, {over: theirs});
	await share(ana.page, ben.page);
	await sleep(7000);
	assert.equal(await ben.page.locator('.mark-button:not([hidden])').count(), 0);
	assert.equal(await ana.page.locator('.mark-button:not([hidden])').count(), 0);
	assert.equal(over.marks() + theirs.marks(), 0);
});

scene('one refused box: the page takes marks again within 10 s, and the kept line arrives',
	async () => {
		const over = wire();
		const ana = await visit('Ana', '', {init: fakeTabWithSound});
		const ben = await visit('Ben', ana.code, {over}), cy = await visit('Cy', ana.code);
		await share(ana.page, ben.page, cy.page);
		await draws(ben.page);
		await sleep(2000);
		let refused = 0;
		over.up = (message, socket) => {
			if (refused || !String(message).startsWith('{"type":"mark"')) return true;
			refused++;
			socket.send(JSON.stringify({type: 'error', reason: 'marks_too_fast'}));
			return false;
		};
		await line(ben.page, .5);
		await shows(cy.page, THEIRS, [5], 'the refused line');
		await sleep(8000);
		await line(ben.page, .7);
		await shows(ana.page, MINE, [5, 7]);
		assert.equal(refused, 1);
		assert.equal(await ben.page.textContent(`${THEIRS} .tile-notice`), '');
	});

scene('a screen said to be off and on again takes marks within 5 s, with no old one', async () => {
	const over = wire();
	const ana = await visit('Ana', '', {init: fakeTabWithSound});
	const ben = await visit('Ben', ana.code, {over});
	await share(ana.page, ben.page);
	await draws(ben.page);
	await line(ben.page, .3);
	await shows(ana.page, MINE, [3]);
	const sharer = await ben.page.evaluate(() =>
		[...window.__hywtTest.room().members.values()].find((member) => member.name === 'Ana').id);
	for (const on of [false, true]) {
		over.sockets.at(-1).send(JSON.stringify({type: 'stream', sharer, kind: 'screen', on}));
		await sleep(200);
	}
	await watches(ben.page, 'Ana');
	await ben.page.waitForSelector(`${THEIRS} .tile-bar .mark-draw:not([hidden])`,
		{state: 'attached', timeout: 5000});
	await shows(ben.page, THEIRS, [], 'no old mark');
});

scene('someone away while the keys changed reads chat sent after they are back', async () => {
	const over = wire();
	const ana = await visit('Ana'), ben = await visit('Ben', ana.code, {over});
	const cy = await visit('Cy', ana.code);
	await ben.page.waitForSelector('#chat-input:not([aria-disabled])');
	over.down = true;
	over.sockets.at(-1).close();
	await sleep(500);
	await cy.page.click('#room-leave');
	await sleep(1500);
	over.down = false;
	await sleep(4000);
	await ana.page.fill('#chat-input', 'after you came back');
	await ana.page.press('#chat-input', 'Enter');
	await ben.page.waitForFunction(() =>
		document.getElementById('chat-list').textContent.includes('after you came back'));
});
