// Polls driven through the page the way people use them: `/poll`, the form, and the poll in the
// chat, with the real server passing the sealed boxes along. What pages do between reloads,
// drops, and other pages is polls-room.test.cjs.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, join, launch, person, sleep, startServer} = require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	// Before the room is entered, whose socket it takes.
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
const command = async (page, text) => {
	await ready(page);
	await page.fill('#chat-input', text);
	await page.press('#chat-input', 'Enter');
};
const opened = (page) => page.waitForSelector('#poll-dialog[open]');
const shut = (page) => page.waitForSelector('#poll-dialog:not([open])', {state: 'attached'});
const box = (page, number) => page.locator(`#poll-choices input[aria-label="Choice ${number}"]`);
const fill = async (page, question, ...choices) => {
	await page.fill('#poll-question', question);
	for (const [index, choice] of choices.entries()) await box(page, index + 1).fill(choice);
};
const form = (page) => page.evaluate(() => ({
	question: document.getElementById('poll-question').value,
	choices: [...document.querySelectorAll('#poll-choices input')].map((each) => each.value),
	others: document.getElementById('poll-others').getAttribute('aria-checked'),
	timer: document.querySelector('input[name="poll-timer"]:checked').value,
}));
const polls = (page) => page.evaluate(() => window.__hywtTest.room().chat.messages
	.filter((message) => message.poll).map((message) => message.poll.question));
const active = (page) => page.evaluate(() => document.activeElement.id
	|| document.activeElement.getAttribute('aria-label'));

// A page's room connection, to hold back, answer for, or drop its chat messages.
const wire = () => {
	const line = {sockets: [], up: () => true, chats: 0, down: false,
		prepare: (page) => page.routeWebSocket(/\/ws$/, (socket) => {
			if (line.down) {
				socket.close();
				return;
			}
			const onward = socket.connectToServer();
			line.sockets.push(socket);
			line.page = socket;
			socket.onMessage((message) => {
				if (typeof message === 'string' && JSON.parse(message).type === 'chat') {
					line.chats++;
				}
				if (line.up(message) !== false) onward.send(message);
			});
			onward.onMessage((message) => socket.send(message));
		}),
		refuse: () => line.page.send(JSON.stringify({type: 'error', reason: 'chat_too_fast'})),
		async drop(ms = 1500) {
			line.down = true;
			line.sockets.at(-1).close();
			await sleep(ms);
			line.down = false;
		},
	};
	return line;
};

const pair = async (options = {}) => {
	const ana = await visit(options);
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	assert.equal(await join(ben.page, 'Ben'), '');
	await ready(ben.page);
	return {ana, ben, code};
};

scene('/poll opens the form by one Enter, and sends nothing', async () => {
	const line = wire();
	const {ana} = await pair({prepare: line.prepare});
	await ready(ana.page);
	await ana.page.type('#chat-input', '/po');
	assert.equal(await ana.page.textContent('.chat-command-name'), '/poll');
	assert.equal(await ana.page.textContent('.chat-command-note'), 'Ask the room a question');
	await ana.page.type('#chat-input', 'll');
	const before = line.chats;
	await ana.page.press('#chat-input', 'Enter');
	await opened(ana.page);
	assert.equal(await ana.page.$eval('#chat-input', (node) => node.value), '');
	assert.equal(await active(ana.page), 'poll-question');
	assert.deepEqual(await form(ana.page),
		{question: '', choices: [''], others: 'false', timer: 'off'});
	await sleep(200);
	assert.equal(line.chats, before);
	assert.equal(await ana.page.locator('button:has-text("New poll"), #tool-poll').count(), 0);
	await ana.page.keyboard.press('Escape');
	await shut(ana.page);
	assert.equal(await active(ana.page), 'chat-input');
	await command(ana.page, '/poll What next?');
	await opened(ana.page);
	assert.equal((await form(ana.page)).question, 'What next?');
});

scene('each problem shows its words, focuses its box, and posts nothing', async () => {
	const line = wire();
	const {ana, ben} = await pair({prepare: line.prepare});
	await command(ana.page, '/poll');
	await opened(ana.page);
	const post = async (words, focus) => {
		await ana.page.click('#poll-post');
		assert.equal(await ana.page.textContent('#poll-error'), words);
		assert.equal(await active(ana.page), focus);
		assert.equal(await ana.page.$eval(':focus', (node) => node.getAttribute('aria-invalid')),
			'true');
		assert.equal(await ana.page.$eval(':focus',
			(node) => node.getAttribute('aria-describedby')), 'poll-error');
	};
	await post('Write a question.', 'poll-question');
	await ana.page.fill('#poll-question', 'q'.repeat(201));
	await post('A question holds 200 characters.', 'poll-question');
	assert.equal((await form(ana.page)).question.length, 201, 'nothing is cut');
	await ana.page.fill('#poll-question', 'Lunch?');
	assert.ok(await ana.page.isHidden('#poll-error'), 'the mark goes once the text changes');
	await box(ana.page, 1).fill('Pizza');
	await post('Write at least two choices.', 'Choice 2');
	await box(ana.page, 2).fill('p'.repeat(61));
	await post('A choice holds 60 characters.', 'Choice 2');
	await box(ana.page, 2).fill('PIZZA');
	await post('Two choices are the same.', 'Choice 2');
	await box(ana.page, 2).fill('Soup');
	await ana.page.click('.poll-time:has-text("Custom")');
	await ana.page.fill('#poll-minutes', '121');
	await post('Set the timer from 1 to 120 minutes.', 'poll-minutes');
	// Enter in a text box moves on and never posts.
	await ana.page.fill('#poll-minutes', '2');
	await ana.page.focus('#poll-question');
	await ana.page.keyboard.press('Enter');
	assert.equal(await active(ana.page), 'Choice 1');
	await ana.page.keyboard.press('Enter');
	await ana.page.keyboard.press('Enter');
	await ana.page.keyboard.press('Enter');
	await ana.page.keyboard.press('Enter');
	await sleep(200);
	assert.equal(line.chats, 0);
	assert.ok(await ana.page.isVisible('#poll-dialog'));
	// With others adding, a poll without choices posts.
	await box(ana.page, 1).fill('');
	await box(ana.page, 2).fill('');
	await ana.page.click('#poll-others');
	await ana.page.click('#poll-post');
	await shut(ana.page);
	await ben.page.waitForFunction(() => window.__hywtTest.room().chat.messages
		.some((message) => message.poll));
});

scene('Cancel keeps the draft, /poll with words changes the question, and posting clears it',
	async () => {
		const {ana, ben} = await pair();
		await command(ana.page, '/poll What next?');
		await opened(ana.page);
		await fill(ana.page, 'What next?', 'Loops', 'Functions');
		await ana.page.click('#poll-others');
		await ana.page.click('.poll-time:has-text("5 min")');
		const draft = await form(ana.page);
		await ana.page.click('#poll-cancel');
		await shut(ana.page);
		await command(ana.page, '/poll');
		await opened(ana.page);
		assert.deepEqual(await form(ana.page), draft);
		await ana.page.keyboard.press('Escape');
		await command(ana.page, '/poll Lunch?');
		await opened(ana.page);
		assert.deepEqual(await form(ana.page), {...draft, question: 'Lunch?'});
		await ana.page.click('#poll-post');
		await shut(ana.page);
		await ben.page.waitForFunction(() => window.__hywtTest.room().chat.messages
			.some((message) => message.poll && message.poll.question === 'Lunch?'));
		assert.equal(await active(ana.page), 'chat-input');
		await command(ana.page, '/poll');
		await opened(ana.page);
		assert.deepEqual(await form(ana.page),
			{question: '', choices: [''], others: 'false', timer: 'off'});
		// A /tts message that says /poll is a message.
		await ana.page.keyboard.press('Escape');
		await command(ana.page, '/tts /poll');
		await ben.page.waitForFunction(() => window.__hywtTest.room().chat.messages
			.some((message) => message.text === '/tts /poll'));
	});

scene('a refused poll stays in the form with why, or comes back as the draft', async () => {
	const line = wire();
	const {ana} = await pair({prepare: line.prepare});
	const held = () => {
		line.up = (message) => !(typeof message === 'string'
			&& JSON.parse(message).type === 'chat');
	};
	await command(ana.page, '/poll');
	await opened(ana.page);
	await fill(ana.page, 'What next?', 'Loops', 'Functions');
	held();
	await ana.page.click('#poll-post');
	await ana.page.waitForFunction(() =>
		document.getElementById('poll-status').textContent === 'Posting…');
	assert.equal(await ana.page.textContent('#poll-cancel'), 'Close');
	assert.equal(await ana.page.$eval('#poll-question', (node) => node.readOnly), true);
	assert.equal(await ana.page.isDisabled('#poll-post'), true);
	line.refuse();
	await ana.page.waitForFunction(() => document.getElementById('poll-error').textContent);
	assert.match(await ana.page.textContent('#poll-error'), /too fast/);
	assert.equal((await form(ana.page)).question, 'What next?');
	// Closed before the refusal: the chat says why, and the poll is the draft again.
	await ana.page.click('#poll-post');
	await ana.page.waitForFunction(() =>
		document.getElementById('poll-status').textContent === 'Posting…');
	await ana.page.click('#poll-cancel');
	await shut(ana.page);
	line.refuse();
	await ana.page.waitForFunction(() => !document.getElementById('chat-error').hidden);
	assert.match(await ana.page.textContent('#chat-error'), /too fast/);
	await command(ana.page, '/poll');
	await opened(ana.page);
	assert.deepEqual((await form(ana.page)).choices, ['Loops', 'Functions', '']);
	// A draft started meanwhile stays as it is.
	await ana.page.click('#poll-post');
	await ana.page.click('#poll-cancel');
	await command(ana.page, '/poll Another?');
	await opened(ana.page);
	line.refuse();
	await sleep(300);
	assert.equal((await form(ana.page)).question, 'Another?');
	assert.deepEqual((await form(ana.page)).choices, ['']);
});

scene('a poll posted as the connection drops is posted once after the resume', async () => {
	const line = wire();
	const {ana, ben} = await pair({prepare: line.prepare});
	await command(ana.page, '/poll');
	await opened(ana.page);
	await fill(ana.page, 'What next?', 'Loops', 'Functions');
	line.up = (message) => !(typeof message === 'string' && JSON.parse(message).type === 'chat');
	await ana.page.click('#poll-post');
	await sleep(300);
	line.up = () => true;
	await line.drop();
	await shut(ana.page);
	await ben.page.waitForFunction(() => window.__hywtTest.room().chat.messages
		.some((message) => message.poll));
	await sleep(1000);
	assert.deepEqual(await polls(ben.page), ['What next?']);
	assert.deepEqual(await polls(ana.page), ['What next?']);
});
