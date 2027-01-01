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
			const onward = line.onward = socket.connectToServer();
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
		send: (message) => line.onward.send(message),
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
	// Off, and not `disabled`, which would take the focus from it.
	assert.equal(await ana.page.$eval('#poll-post', (node) => node.disabled), false);
	line.refuse();
	await ana.page.waitForFunction(() => document.getElementById('poll-error').textContent);
	// The button pressed keeps the focus through the wait and the refusal.
	await sleep(300);
	assert.equal(await active(ana.page), 'poll-post');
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

// The page's poll, by its question, as it reads: each choice's name, whether pressed and able to
// be pressed, the bar's share of the choice's width, and the lines under.
const view = (page, question = 'What next?') => page.evaluate((asked) => {
	const poll = [...document.querySelectorAll('.chat-poll')].find((each) =>
		each.querySelector('.chat-poll-question').textContent === asked);
	return poll && {
		choices: [...poll.querySelectorAll('.chat-choice')].map((each) => ({
			label: each.getAttribute('aria-label'),
			pressed: each.getAttribute('aria-pressed') === 'true',
			disabled: each.getAttribute('aria-disabled') === 'true',
			mine: each.querySelector('.icon.shown') !== null,
			bar: each.querySelector('.chat-choice-bar').getBoundingClientRect().width
				/ each.clientWidth,
		})),
		foot: poll.querySelector('.chat-poll-count').textContent,
		line: poll.querySelector('.chat-poll-line').textContent,
		add: !poll.querySelector('.chat-poll-add').hidden,
		close: !poll.querySelector('.chat-poll-close').hidden,
	};
}, question);
const labels = (page) => view(page).then((poll) => poll.choices.map((each) => each.label));
const shows = (page, wanted) => page.waitForFunction((texts) => [...document
	.querySelectorAll('.chat-choice')].map((each) => each.getAttribute('aria-label'))
	.join('|') === texts.join('|'), wanted);
const choice = (page, text) => page.locator('.chat-choice', {hasText: text});
const post = async (page, choices, {others = false, question = 'What next?'} = {}) => {
	await command(page, `/poll ${question}`);
	await opened(page);
	for (const [index, each] of choices.entries()) await box(page, index + 1).fill(each);
	if (others) await page.click('#poll-others');
	await page.click('#poll-post');
	await shut(page);
};
const said = (page) => page.$$eval('#chat-said p', (nodes) => nodes.map((node) =>
	node.textContent));

scene('a poll shows for everyone, and a vote moves the count and the check', async () => {
	const {ana, ben} = await pair();
	await post(ana.page, ['Loops', 'Functions']);
	await shows(ben.page, ['Loops, 0 votes', 'Functions, 0 votes']);
	await choice(ben.page, 'Loops').click();
	await shows(ana.page, ['Loops, 1 vote', 'Functions, 0 votes']);
	await shows(ben.page, ['Loops, 1 vote', 'Functions, 0 votes']);
	let seen = await view(ben.page);
	assert.deepEqual(seen.choices.map((each) => [each.mine, each.pressed]),
		[[true, true], [false, false]]);
	assert.equal((await view(ana.page)).choices.some((each) => each.mine), false);
	assert.equal(seen.foot, '1 vote');
	await choice(ben.page, 'Functions').click();
	await shows(ana.page, ['Loops, 0 votes', 'Functions, 1 vote']);
	await shows(ben.page, ['Loops, 0 votes', 'Functions, 1 vote']);
	seen = await view(ben.page);
	assert.deepEqual(seen.choices.map((each) => each.mine), [false, true]);
	assert.equal(seen.foot, '1 vote');
	assert.ok(Math.abs(seen.choices[1].bar - 1) < 0.01, String(seen.choices[1].bar));
	// Only the creator has Close poll.
	assert.deepEqual([(await view(ana.page)).close, (await view(ben.page)).close], [true, false]);
	// No name in the poll, its titles, or its accessibility tree.
	const text = await ana.page.$eval('.chat-poll', (node) => node.outerHTML);
	assert.ok(!text.includes('Ben'), text);
});

scene('a poll\'s speaker button reads its question and choices, never the counts', async () => {
	const {ana, ben} = await pair({init: () => {
		window.__spoken = [];
	}});
	await post(ana.page, ['Loops', 'Functions']);
	await shows(ben.page, ['Loops, 0 votes', 'Functions, 0 votes']);
	await choice(ben.page, 'Loops').click();
	const heard = await ben.page.evaluate(async () => {
		const speech = await import('/js/ui/speech.js');
		const speak = speech.Speaker.prototype.speak;
		let list;
		speech.Speaker.prototype.speak = function (each) {
			list = each.map((one) => one.text);
		};
		document.querySelector('.chat-poll').closest('.chat-line').querySelector('.chat-speak')
			.click();
		speech.Speaker.prototype.speak = speak;
		return list;
	});
	assert.deepEqual(heard, ['Ana says:', 'What next?', 'Loops', 'Functions']);
});

scene('an added choice shows with its vote, by keyboard, and the switch off gives no way',
	async () => {
		const {ana, ben} = await pair();
		await post(ana.page, ['Loops', 'Functions'], {others: true});
		await shows(ben.page, ['Loops, 0 votes', 'Functions, 0 votes']);
		await ben.page.focus('.chat-poll-add');
		await ben.page.keyboard.press('Enter');
		assert.equal(await active(ben.page), 'Your own choice');
		await ben.page.keyboard.press('Escape');
		assert.equal(await active(ben.page), 'Add your own choice');
		await ben.page.keyboard.press('Enter');
		await ben.page.fill('.chat-poll-box input', 'c'.repeat(61));
		await ben.page.keyboard.press('Enter');
		assert.equal(await ben.page.textContent('.chat-poll-box .error'),
			'A choice holds 60 characters.');
		assert.equal(await ben.page.inputValue('.chat-poll-box input'), 'c'.repeat(61));
		await ben.page.fill('.chat-poll-box input', 'Classes');
		await ben.page.keyboard.press('Enter');
		await shows(ana.page, ['Loops, 0 votes', 'Functions, 0 votes', 'Classes, 1 vote']);
		await ben.page.waitForSelector('.chat-poll-box', {state: 'hidden'});
		assert.equal(await active(ben.page), 'Classes, 1 vote');
		assert.deepEqual((await view(ben.page)).choices.map((each) => each.mine),
			[false, false, true]);
		await post(ana.page, ['a', 'b'], {question: 'Closed ones?'});
		await ben.page.waitForFunction(() => document.querySelectorAll('.chat-poll').length === 2);
		assert.equal((await view(ben.page, 'Closed ones?')).add, false);
	});

scene('at ten choices the button goes, and a poll full for one says so', async () => {
	const line = wire();
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, prepare: line.prepare});
	assert.equal(await join(ben.page, 'Ben'), '');
	await ready(ben.page);
	await post(ana.page, Array.from({length: 9}, (_, i) => `c${i}`), {others: true});
	await ben.page.waitForSelector('.chat-poll-add:not([hidden])');
	// Ben's added choice is held back while Ana takes the last place.
	let held;
	line.up = (message) => {
		if (typeof message === 'string' && JSON.parse(message).type === 'chat') {
			held = () => line.send(message);
			return false;
		}
		return true;
	};
	await ben.page.click('.chat-poll-add');
	await ben.page.fill('.chat-poll-box input', 'mine');
	await ben.page.click('.chat-poll-box .button:not(.quiet)');
	await ana.page.click('.chat-poll-add');
	await ana.page.fill('.chat-poll-box input', 'theirs');
	await ana.page.click('.chat-poll-box .button:not(.quiet)');
	await ben.page.waitForFunction(() => document.querySelectorAll('.chat-choice').length === 10);
	line.up = () => true;
	held();
	await ben.page.waitForFunction(() =>
		document.querySelector('.chat-poll-line').textContent === 'This poll is full.');
	assert.equal((await view(ben.page)).add, false);
	assert.equal((await said(ben.page)).filter((words) => words === 'This poll is full.').length, 1);
	assert.equal((await said(ana.page)).includes('This poll is full.'), false);
	assert.equal((await view(ana.page)).add, false);
	assert.equal((await labels(ana.page)).length, 10);
});

scene('markup and links in a poll show as plain text on one line, also from another page',
	async () => {
		const {ana, ben} = await pair();
		await ben.page.evaluate(() => {
			const chat = window.__hywtTest.room().chat;
			chat.post({kind: 'poll', spec: {question: '<b>**q**</b>\nhttps://x.test',
				choices: ['<img src=x>\nmore', '[a](https://x.test)'], others: false}});
		});
		await ana.page.waitForSelector('.chat-poll');
		assert.equal(await ana.page.textContent('.chat-poll-question'),
			'<b>**q**</b> https://x.test');
		await shows(ana.page, ['<img src=x> more, 0 votes', '[a](https://x.test), 0 votes']);
		assert.equal(await ana.page.locator('.chat-poll a, .chat-poll img, .chat-poll b').count(),
			0);
	});

scene('a new poll is one unread, a toast, a sound, and said once; votes and the close are quiet',
	async () => {
		const chimes = () => {
			window.__chimes = 0;
		};
		const {ana, ben} = await pair({init: chimes});
		await ben.page.click('#room-people-toggle');
		await post(ana.page, ['Loops', 'Functions']);
		await ben.page.waitForSelector('#toasts .toast:has-text("Ana: Poll: What next?")');
		assert.equal(await ben.page.getAttribute('#toasts .toast:has-text("Poll:")', 'aria-hidden'),
			'true');
		assert.equal(await ben.page.textContent('#room-chat-unread'), '1');
		assert.deepEqual(await said(ben.page),
			['Ana\'s poll: What next? 2 choices: Loops, Functions']);
		assert.equal(await ben.page.evaluate(() => document.querySelector('.chat-poll')
			.getAttribute('aria-live')), 'off');
		await choice(ana.page, 'Loops').click();
		await shows(ana.page, ['Loops, 1 vote', 'Functions, 0 votes']);
		await ana.page.click('.chat-poll-close');
		await ben.page.waitForFunction(() => document.querySelector('.chat-poll-count')
			.textContent === 'Closed · 1 vote');
		assert.equal(await ben.page.textContent('#room-chat-unread'), '1');
		assert.deepEqual((await said(ben.page)).slice(1),
			['Poll closed: What next? Most votes: Loops, 1.']);
		assert.equal((await view(ben.page)).choices.every((each) => each.disabled), true);
	});

scene('a vote, an added choice, and a close never move a list scrolled up', async () => {
	const {ana, ben} = await pair();
	await post(ana.page, ['Loops', 'Functions'], {others: true});
	await ben.page.waitForSelector('.chat-poll');
	for (let i = 0; i < 25; i++) {
		await ana.page.evaluate((n) => window.__hywtTest.room().chat.send(`line ${n}`), i);
		await sleep(70);
	}
	await ben.page.waitForFunction(() => document.getElementById('chat-list')
		.textContent.includes('line 24'));
	const top = await ben.page.$eval('#chat-list', (list) => {
		list.scrollTop = Math.floor(list.scrollHeight / 2);
		return list.scrollTop;
	});
	await sleep(300);
	await ana.page.click('.chat-poll-add');
	await ana.page.fill('.chat-poll-box input', 'Classes');
	await ana.page.click('.chat-poll-box .button:not(.quiet)');
	await sleep(600);
	await ana.page.click('.chat-poll-close');
	await ben.page.waitForFunction(() => document.querySelector('.chat-poll-count')
		.textContent.startsWith('Closed'));
	const height = await ben.page.$eval('#chat-list', (list) => list.scrollTop);
	assert.ok(await ben.page.isHidden('#chat-new'));
	// The poll grew above the view, so the scroll follows it.
	const first = await ben.page.evaluate(() => {
		const list = document.getElementById('chat-list').getBoundingClientRect();
		return [...document.querySelectorAll('#chat-list .chat-text')]
			.find((node) => node.getBoundingClientRect().top >= list.top).textContent;
	});
	assert.ok(height >= top, `${height} ${top}`);
	assert.match(first, /^line /);
});

scene('a poll works by keyboard, keeps the focus, and never gives it to the page', async () => {
	const {ana, ben} = await pair();
	await post(ana.page, ['Loops', 'Functions'], {others: true});
	await ben.page.waitForSelector('.chat-choice');
	await ben.page.focus('.chat-choice >> nth=0');
	await ben.page.keyboard.press('Enter');
	await shows(ben.page, ['Loops, 1 vote', 'Functions, 0 votes']);
	assert.equal(await active(ben.page), 'Loops, 1 vote');
	await ben.page.keyboard.press('ArrowDown');
	assert.equal(await active(ben.page), 'Loops, 1 vote', 'arrows do not vote');
	// Someone writing a choice when the poll closes is left on the poll.
	await ben.page.click('.chat-poll-add');
	await ben.page.fill('.chat-poll-box input', 'half');
	await ana.page.focus('.chat-poll-close');
	await ana.page.keyboard.press('Enter');
	await ben.page.waitForSelector('.chat-poll-box', {state: 'hidden'});
	assert.equal(await ben.page.evaluate(() => document.activeElement.className), 'chat-poll');
	await ana.page.waitForSelector('.chat-poll-close', {state: 'hidden'});
	assert.equal(await ana.page.evaluate(() => document.activeElement.className), 'chat-poll');
	await ben.page.focus('.chat-choice >> nth=1');
	assert.equal(await active(ben.page), 'Functions, 0 votes');
	assert.equal(await ben.page.getAttribute(':focus', 'aria-disabled'), 'true');
	// The choices are a group named by the question.
	assert.equal(await ben.page.getAttribute('.chat-poll-choices', 'role'), 'group');
	const named = await ben.page.getAttribute('.chat-poll-choices', 'aria-labelledby');
	assert.equal(await ben.page.textContent(`#${named}`), 'What next?');
});

scene('an added choice typed in another Unicode form closes its box and takes the focus',
	async () => {
		const {ana} = await pair();
		await post(ana.page, ['Loops', 'Functions'], {others: true});
		await ana.page.click('.chat-poll-add');
		await ana.page.fill('.chat-poll-box input', 'Cafe\u0301  ');
		await ana.page.press('.chat-poll-box input', 'Enter');
		await shows(ana.page, ['Loops, 0 votes', 'Functions, 0 votes', 'Caf\u00e9, 1 vote']);
		await ana.page.waitForSelector('.chat-poll-box', {state: 'hidden', timeout: 3000});
		assert.equal(await active(ana.page), 'Caf\u00e9, 1 vote');
	});

scene('a rejoin that makes the list anew leaves the focus where it was', async () => {
	const {ana} = await pair();
	await post(ana.page, ['Loops', 'Functions']);
	await ana.page.waitForSelector('.chat-choice');
	// The form, closed, has given the chat box the focus.
	await ana.page.waitForFunction(() => document.activeElement.id === 'chat-input');
	await ana.page.focus('.chat-choice >> nth=1');
	const rejoin = () => ana.page.evaluate(() => {
		const room = window.__hywtTest.room();
		window.__old = document.querySelector('.chat-poll');
		room.chat.begin(room.code, false);
	});
	await rejoin();
	await ana.page.waitForFunction(() => !window.__old.isConnected);
	assert.equal(await active(ana.page), 'Functions, 0 votes');
	// Its message gone, the chat box takes it.
	await ana.page.evaluate(() => {
		const chat = window.__hywtTest.room().chat;
		chat.messages = [];
		chat.changed();
	});
	await ana.page.waitForFunction(() => !document.querySelector('.chat-poll'));
	assert.equal(await active(ana.page), 'chat-input');
});

scene('a rejoin keeps a half-typed choice, and a focus moved elsewhere stays there', async () => {
	const {ana} = await pair();
	await post(ana.page, ['Loops', 'Functions'], {others: true});
	await ana.page.waitForFunction(() => document.activeElement.id === 'chat-input');
	await ana.page.click('.chat-poll-add');
	await ana.page.fill('.chat-poll-box input', 'half');
	await ana.page.evaluate(() => {
		const room = window.__hywtTest.room();
		window.__old = document.querySelector('.chat-poll');
		room.chat.begin(room.code, false);
	});
	await ana.page.waitForFunction(() => !window.__old.isConnected);
	assert.equal(await ana.page.inputValue('.chat-poll-box input'), 'half');
	assert.equal(await active(ana.page), 'Your own choice');
	// The chat box, switched off, waits to take the focus back; not once it has gone elsewhere.
	await ana.page.focus('#chat-input');
	const ready = (on) => ana.page.evaluate((value) => {
		const chat = window.__hywtTest.room().chat;
		Object.defineProperty(chat, 'ready', {get: () => value, configurable: true});
		chat.changed();
	}, on);
	await ready(false);
	await ana.page.waitForSelector('#chat-input[aria-disabled]');
	await ana.page.focus('#room-settings');
	await ready(true);
	await ana.page.waitForSelector('#chat-input:not([aria-disabled])');
	await sleep(200);
	assert.equal(await active(ana.page), 'room-settings');
});
