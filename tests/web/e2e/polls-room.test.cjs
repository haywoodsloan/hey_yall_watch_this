// Polls across pages that reload, drop, come back, and differ: one vote a person, closing, the
// timer, catching up, and what the server sees. A poll by itself is polls.test.cjs.
//
// A timed poll's end is reached by moving `Date.now` (`__ahead`), which the poll's times go by,
// and no other clock: Playwright's would fake performance.now too, and drop signaling.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, join, launch, person, sleep, startServer} = require('./helpers.cjs');

let server, browser;
const open = [];
const clock = () => {
	const real = Date.now.bind(Date);
	window.__ahead = 0;
	Date.now = () => real() + window.__ahead;
};
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), {init: clock, ...options});
	open.push(visitor);
	if (options.prepare) await options.prepare(visitor.page);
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

const ready = (page) => page.waitForSelector('#chat-input:not([aria-disabled])');
// A person who joins `code`, or comes back with what `gone` kept in the browser.
const arrive = async (code, name, gone, options = {}) => {
	const visitor = await visit({hash: code, ...gone && {storage: gone}, ...options});
	// A browser that remembers the name joins by itself.
	if (gone) await visitor.page.waitForSelector('#room:not([hidden])');
	else assert.equal(await join(visitor.page, name), '');
	await ready(visitor.page);
	return visitor;
};
const host = async (options = {}) => {
	const ana = await visit(options);
	const code = await create(ana.page, 'Ana');
	await ready(ana.page);
	return {ana, code};
};
const leave = async (visitor) => {
	await visitor.page.click('#room-leave');
	await visitor.page.waitForSelector('#lobby:not([hidden])');
	return visitor.context.storageState();
};
const post = (page, spec = {}) => page.evaluate((each) => window.__hywtTest.room().chat
	.postPoll({question: 'What next?', choices: ['Loops', 'Functions'], others: false, ...each}),
spec);
const shows = (page, id, wanted) => page.waitForFunction(([poll, labels]) => {
	const message = window.__hywtTest.room().chat.pollOf(poll);
	if (!message) return false;
	const node = [...document.querySelectorAll('.chat-poll')].find((each) =>
		each.querySelector('.chat-poll-question').textContent === message.poll.question);
	return !!node && [...node.querySelectorAll('.chat-choice-count')]
		.map((each) => each.textContent).join() === labels.join();
}, [id, wanted]);
const foot = (page) => page.textContent('.chat-poll-count');
const closed = (page, ms = 20000) => page.waitForFunction(() =>
	document.querySelector('.chat-poll-count').textContent.startsWith('Closed'), null,
{timeout: ms});
const pick = (page, text) => page.locator('.chat-choice', {hasText: text}).click();
const advance = (pages, ms) => Promise.all(pages.map((page) =>
	page.evaluate((by) => { window.__ahead += by; }, ms)));
const known = (page, name) => page.waitForFunction((who) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	return !!member && !!room.cards.personOf(member.id);
}, name);

// A page's room connection, to hold back or drop what it sends.
const wire = () => {
	const line = {down: false, sockets: [], sent: [], up: () => true,
		prepare: (page) => page.routeWebSocket(/\/ws$/, (socket) => {
			if (line.down) {
				socket.close();
				return;
			}
			const onward = socket.connectToServer();
			line.sockets.push(socket);
			socket.onMessage((message) => {
				if (typeof message === 'string') line.sent.push(message);
				if (line.up(message) !== false) onward.send(message);
			});
			onward.onMessage((message) => socket.send(message));
		}),
		async cut() {
			line.down = true;
			line.sockets.at(-1).close();
		},
		restore() {
			line.down = false;
		},
	};
	return line;
};
const chat = (message) => typeof message === 'string' && JSON.parse(message).type === 'chat';

scene('one vote a browser, through a rejoin, two tabs, and a vote lost to a reload', async () => {
	const {ana, code} = await host();
	const line = wire();
	let ben = await arrive(code, 'Ben', null, {prepare: line.prepare});
	const id = await post(ana.page);
	await ben.page.waitForSelector('.chat-poll');
	await pick(ben.page, 'Loops');
	await shows(ana.page, id, ['1', '0']);
	const kept = await leave(ben);
	ben = await arrive(code, 'Ben', kept);
	await ben.page.waitForSelector('.chat-poll');
	await ben.page.waitForFunction(() => document.querySelector('.chat-choice')
		.getAttribute('aria-disabled') === 'false', null, {timeout: 20000});
	await pick(ben.page, 'Functions');
	await shows(ana.page, id, ['0', '1']);
	// A second tab of the same browser shares the vote.
	const tab = await arrive(code, 'Ben', await ben.context.storageState());
	await tab.page.waitForFunction(() => document.querySelector('.chat-choice')
		?.getAttribute('aria-disabled') === 'false', null, {timeout: 20000});
	await pick(tab.page, 'Loops');
	await shows(ana.page, id, ['1', '0']);
	await shows(ben.page, id, ['1', '0']);
});

scene('a vote that had not come back when the page was left goes again, under its number',
	async () => {
		const {ana, code} = await host();
		const line = wire();
		let ben = await arrive(code, 'Ben', null, {prepare: line.prepare});
		const id = await post(ana.page);
		await ben.page.waitForSelector('.chat-poll');
		line.up = (message) => !chat(message);
		await pick(ben.page, 'Loops');
		await sleep(200);
		const kept = await leave(ben);
		await shows(ana.page, id, ['0', '0']);
		ben = await arrive(code, 'Ben', kept);
		await shows(ana.page, id, ['1', '0']);
		await ben.page.waitForFunction(() => document.querySelector('.chat-choice')
			.getAttribute('aria-disabled') === 'false', null, {timeout: 20000});
		await pick(ben.page, 'Functions');
		await shows(ana.page, id, ['0', '1']);
	});

scene('only the creator can close, not even the owner; the creator can after leaving', async () => {
	const {ana, code} = await host();
	let ben = await arrive(code, 'Ben');
	await known(ana.page, 'Ben');
	const id = await post(ben.page);
	await ana.page.waitForSelector('.chat-poll');
	assert.equal(await ana.page.isHidden('.chat-poll-close'), true);
	assert.equal(await ana.page.evaluate((poll) => window.__hywtTest.room().chat.close(poll), id),
		false);
	// The creator leaves: the poll can still be voted on, and closed on their return.
	const kept = await leave(ben);
	await pick(ana.page, 'Loops');
	await shows(ana.page, id, ['1', '0']);
	ben = await arrive(code, 'Ben', kept);
	await ben.page.waitForSelector('.chat-poll-close:not([hidden])');
	await ben.page.click('.chat-poll-close');
	await closed(ana.page);
	assert.equal(await foot(ana.page), 'Closed · 1 vote');
	assert.equal(await ana.page.getAttribute('.chat-choice', 'aria-disabled'), 'true');
});

scene('a reload as a vote is cast and the poll closed shows it closed, each time', async () => {
	const {ana, code} = await host();
	const cy = await arrive(code, 'Cy');
	let ben = await arrive(code, 'Ben');
	await known(ana.page, 'Ben');
	const id = await post(ana.page);
	await ben.page.waitForSelector('.chat-poll');
	await cy.page.fill('#chat-input', '/status brb');
	await cy.page.press('#chat-input', 'Enter');
	let kept = await leave(ben);
	await pick(cy.page, 'Loops');
	await shows(ana.page, id, ['1', '0']);
	await ana.page.click('.chat-poll-close');
	await closed(cy.page);
	for (let round = 0; round < 3; round++) {
		ben = await arrive(code, 'Ben', kept);
		await closed(ben.page, 12000);
		await shows(ben.page, id, ['1', '0']);
		await ben.page.waitForFunction(() => document.body.textContent.includes('brb'));
		kept = await leave(ben);
	}
});

scene('a timed poll closes on every page once its time has run, hidden ones too', async () => {
	const {ana, code} = await host();
	const ben = await arrive(code, 'Ben');
	const cy = await arrive(code, 'Cy');
	const id = await post(ana.page, {ms: 60000});
	await ben.page.waitForSelector('.chat-poll');
	await cy.page.waitForSelector('.chat-poll');
	assert.match(await foot(ben.page), /^0 votes · closes in (1:00|0:5\d)$/);
	await cy.page.evaluate(() => Object.defineProperty(document, 'visibilityState',
		{get: () => 'hidden'}));
	await ana.page.click('#room-leave');
	// Pages that have only just joined are catching up for ten seconds.
	await sleep(10500);
	await advance([ben.page, cy.page], 59000 - 10500);
	await pick(ben.page, 'Loops');
	await shows(cy.page, id, ['1', '0']);
	await advance([ben.page, cy.page], 2000);
	await ben.page.waitForFunction(() =>
		document.querySelector('.chat-poll-count').textContent === 'Closing…');
	assert.equal(await ben.page.getAttribute('.chat-choice >> nth=1', 'aria-disabled'), 'true');
	await advance([ben.page, cy.page], 4000);
	await closed(ben.page, 6000);
	await closed(cy.page, 6000);
	assert.equal(await foot(cy.page), 'Closed · 1 vote');
});

scene('a page offline over the end ends with the same counts, and not before it is back',
	async () => {
		const {ana, code} = await host();
		const line = wire();
		const ben = await arrive(code, 'Ben', null, {prepare: line.prepare});
		const cy = await arrive(code, 'Cy');
		const id = await post(ana.page, {ms: 60000});
		await ben.page.waitForSelector('.chat-poll');
		await cy.page.waitForSelector('.chat-poll');
		await sleep(10500);
		await pick(cy.page, 'Loops');
		await shows(ben.page, id, ['1', '0']);
		const pages = [ana.page, ben.page, cy.page];
		await advance(pages, 50000 - 10500);
		await line.cut();
		await sleep(300);
		// The vote Ben had counted is moved while Ben is away.
		await pick(cy.page, 'Functions');
		await shows(ana.page, id, ['0', '1']);
		await advance(pages, 20000);
		await closed(ana.page);
		await ben.page.waitForFunction(() =>
			document.querySelector('.chat-poll-count').textContent === 'Closing…');
		await sleep(1000);
		assert.equal(await foot(ben.page), 'Closing…', 'not closed while away');
		line.restore();
		await closed(ben.page);
		await shows(ben.page, id, ['0', '1']);
	});

scene('a page from before polls shows it as a message, and the others count without it',
	async () => {
		const {ana, code} = await host();
		const old = await arrive(code, 'Old', null,
			{init: () => { window.__hywtMediaNoExtras = true; }});
		const ben = await arrive(code, 'Ben');
		const id = await post(ana.page, {others: true});
		await old.page.waitForFunction(() => [...document.querySelectorAll('.chat-text')]
			.some((node) => node.textContent === 'Poll: What next?'));
		await ben.page.waitForSelector('.chat-poll');
		await pick(ben.page, 'Loops');
		await shows(ana.page, id, ['1', '0']);
		await ana.page.click('.chat-poll-close');
		await closed(ben.page);
		// A picture is nothing to it either.
		await ana.page.evaluate(() => window.__hywtTest.room().chat.sendPicture({type: 2,
			width: 4, height: 4, color: [1, 2, 3], file: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)}));
		await ben.page.waitForSelector('.chat-picture-words');
		await sleep(500);
		assert.equal(await old.page.locator('.chat-text').count(), 1);
		assert.equal(await old.page.locator('.chat-poll').count(), 0);
		assert.equal(await old.page.locator('.chat-poll, #chat-error:not([hidden])').count(), 0);
	});

scene('nothing of a poll goes to the server in the clear', async () => {
	const line = wire();
	const {ana, code} = await host({prepare: line.prepare});
	const ben = await arrive(code, 'Ben');
	const id = await post(ana.page, {question: 'Zebraquestion?',
		choices: ['Zebraloops', 'Zebrafuncs'], others: true});
	await ben.page.waitForSelector('.chat-poll');
	await pick(ana.page, 'Zebraloops');
	await shows(ben.page, id, ['1', '0']);
	await ana.page.click('.chat-poll-add');
	await ana.page.fill('.chat-poll-box input', 'Zebramore');
	await ana.page.press('.chat-poll-box input', 'Enter');
	await shows(ben.page, id, ['0', '0', '1']);
	const all = line.sent.join('\n');
	assert.ok(line.sent.some(chat));
	assert.ok(!/zebra/i.test(all), 'in the clear');
});

scene('a press and a waiting vote on a poll that closed unseen count nowhere', async () => {
	const {ana, code} = await host();
	const line = wire();
	const ben = await arrive(code, 'Ben', null, {prepare: line.prepare});
	const id = await post(ana.page);
	await ben.page.waitForSelector('.chat-poll');
	await sleep(10500);
	line.up = (message) => !chat(message);
	await pick(ben.page, 'Loops');
	await line.cut();
	line.up = () => true;
	await ana.page.click('.chat-poll-close');
	await closed(ana.page);
	line.restore();
	await ready(ben.page);
	// Held while catching up: the press does nothing.
	await ben.page.locator('.chat-choice', {hasText: 'Functions'}).click({force: true});
	await closed(ben.page);
	await sleep(500);
	await shows(ana.page, id, ['0', '0']);
	await shows(ben.page, id, ['0', '0']);
});

scene('a dropped connection counts from when the socket was last heard', async () => {
	const {ana} = await host();
	const behind = await ana.page.evaluate(() => {
		const room = window.__hywtTest.room();
		room.net.heardAt = performance.now() - 8000;
		room.netState('reconnecting', '');
		const ago = Date.now() - room.chat.droppedAt;
		room.netState('open', '');
		return ago;
	});
	assert.ok(behind >= 7900 && behind < 9000, String(behind));
});
