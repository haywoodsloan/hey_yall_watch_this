// What the signals' browser tests share: a room of people, each on a page of their own, and
// what they see of the queue and the topic.

const assert = require('node:assert/strict');
const {after, before} = require('node:test');
const {closeAll, create, join, launch, person, startServer} = require('./helpers.cjs');

// Starts a server and a browser for the file, and gives what its tests use.
const rooms = () => {
	const shared = {};
	const open = [];
	before(async () => {
		shared.server = await startServer();
		shared.browser = await launch();
	});
	after(() => closeAll(shared.browser, shared.server));

	const visit = async (options = {}) => {
		const url = shared.server.url;
		const visitor = await person(shared.browser, options.hash ? `${url}#${options.hash}` : url,
			options);
		open.push(visitor);
		return visitor;
	};
	// A test whose pages are closed afterwards, and fails if one of them threw.
	const run = (body) => async () => {
		try {
			await body();
		} finally {
			const errors = open.flatMap((visitor) => visitor.errors);
			await Promise.all(open.splice(0).map((visitor) => visitor.close()));
			assert.deepEqual(errors, [], 'no page threw');
		}
	};
	// The first of `names` creates a room and owns it, and the rest join it. `each[name]` are
	// options for that person's page, and `prepare(page, name)` runs before they are in.
	const room = async (names, {each = {}, prepare} = {}) => {
		const pages = {};
		let code = '';
		for (const name of names) {
			const visitor = await visit({...each[name], hash: code || undefined});
			if (prepare) await prepare(visitor.page, name);
			if (!code) code = await create(visitor.page, name);
			else assert.equal(await join(visitor.page, name), '');
			await ready(visitor.page);
			pages[name] = visitor.page;
		}
		return {...pages, code};
	};
	return {visit, run, room};
};

// On a narrow window the panel, and the box in it, starts hidden.
const ready = (page) => page.waitForSelector('#chat-input:not([aria-disabled])',
	{state: 'attached'});
// The queue's names, in order.
const queue = (page) => page.locator('#hands-list .hand-name').allTextContents();
const queueIs = (page, names) => page.waitForFunction((wanted) =>
	[...document.querySelectorAll('#hands-list .hand-name')].map((node) => node.textContent)
		.join() === wanted, names.join());
const toasted = (page, text) => page.locator('.toast', {hasText: text}).first().waitFor();
const topicIs = (page, text) => page.waitForFunction((wanted) => {
	const bar = document.getElementById('topic');
	return (bar.hidden ? '' : document.getElementById('topic-text').textContent) === wanted;
}, text);
// Saves `text` as the topic, by the buttons.
const saveTopic = async (page, text) => {
	const add = page.locator('#room-topic-add');
	if (await add.isVisible()) await add.click();
	else await page.click('#topic-edit');
	await page.fill('#topic-input', text);
	await page.press('#topic-input', 'Enter');
};

module.exports = {queue, queueIs, ready, rooms, saveTopic, toasted, topicIs};
