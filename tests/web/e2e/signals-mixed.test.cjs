// The signals where things go wrong or differ: keys that come late, a drop the server does not
// notice, a page from before the signals, privacy on the wire, the keyboard, and a narrow
// window. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {rgb, sleep} = require('./helpers.cjs');
const {queueIs, rooms, saveTopic, topicIs} = require('./signals-room.cjs');

const {run, room} = rooms();
const statusIs = (page, who, label) => page.waitForFunction(([name, wanted]) => {
	const row = [...document.querySelectorAll('.person')].find((each) =>
		each.querySelector('.person-name').textContent.startsWith(name));
	const sign = row && row.querySelector('.person-status');
	return !!sign && !sign.hidden && sign.getAttribute('aria-label') === wanted;
}, [who, label]);
const command = async (page, text) => {
	await page.click('#chat-input');
	await page.keyboard.type(text);
	await page.keyboard.press('Enter');
};

// Routes a page's room socket through the test: `held` keeps the server's `key` messages until
// `release`, `drop` closes the page's side only and refuses new sockets for `ms`.
const wire = () => {
	const state = {held: false, down: false, waiting: [], sockets: []};
	return {
		state,
		prepare: (page) => page.routeWebSocket(/\/ws$/, (socket) => {
			if (state.down) {
				socket.close();
				return;
			}
			const server = socket.connectToServer();
			// The page's side alone closing is not the server's to hear.
			socket.onClose(() => {});
			state.sockets.push(socket);
			server.onMessage((message) => {
				if (state.held && JSON.parse(message).type === 'key') {
					state.waiting.push(() => socket.send(message));
				} else {
					socket.send(message);
				}
			});
		}),
		release() {
			state.held = false;
			for (const send of state.waiting.splice(0)) send();
		},
		async drop(ms) {
			state.down = true;
			state.sockets.at(-1).close();
			await sleep(ms);
			state.down = false;
		},
	};
};

test('what changed just before a page got new keys reaches it', run(async () => {
	const late = wire();
	const {Ana, Ben, Cy} = await room(['Ana', 'Ben', 'Cy'],
		{prepare: (page, name) => name === 'Cy' && late.prepare(page)});
	late.state.held = true;
	await Ana.click('#room-lock');
	await Ana.fill('#password-input', 'a new password');
	await Ana.click('#password-save');
	// Each of the others types the new password; Cy's new keys are still on their way.
	const type = async (page) => {
		await page.fill('#question-input', 'a new password');
		await page.press('#question-input', 'Enter');
		await page.waitForSelector('#question-field', {state: 'hidden'});
	};
	await type(Ben);
	await sleep(1000);
	await command(Ben, '/busy');
	await Ben.click('#tool-hand');
	await saveTopic(Ben, 'Said under the new keys');
	await statusIs(Ana, 'Ben', 'Busy');
	await sleep(500);
	assert.equal(await Cy.isVisible('#topic'), false, 'Cy cannot open it yet');
	late.release();
	await type(Cy);
	await statusIs(Cy, 'Ben', 'Busy');
	await queueIs(Cy, ['Ben']);
	await topicIs(Cy, 'Said under the new keys');
}));

test('a drop the server did not notice is caught up within 5 seconds', run(async () => {
	const link = wire();
	const {Ana, Ben, Cy} = await room(['Ana', 'Ben', 'Cy'],
		{prepare: (page, name) => name === 'Cy' && link.prepare(page)});
	const dropped = link.drop(2000);
	await Cy.waitForFunction(() => window.__hywtTest.room().connection === 'reconnecting');
	await Ben.click('#tool-hand');
	await saveTopic(Ana, 'The first topic');
	await dropped;
	await Cy.waitForFunction(() => window.__hywtTest.room().connection === 'open', null,
		{timeout: 10000});
	const back = Date.now();
	assert.equal(await Ana.evaluate(() => [...window.__hywtTest.room().members.values()]
		.some((member) => member.away)), false, 'the server did not notice');
	await queueIs(Cy, ['Ben']);
	await topicIs(Cy, 'The first topic');
	assert.ok(Date.now() - back < 5000, `${Date.now() - back} ms after the resume`);
}));

test('a page from before the signals keeps statuses and shows notes as messages', run(async () => {
	const {Ana, Ben} = await room(['Ana', 'Ben'], {each: {Ben: {init: () => {
		window.__hywtMediaNoSignals = true;
	}}}});
	for (const selector of ['#tool-hand', '#room-topic-add', '#topic', '#hands']) {
		assert.equal(await Ben.isVisible(selector), false, selector);
	}
	await command(Ana, '/eating');
	await statusIs(Ben, 'Ana', 'Eating');
	await Ana.click('#tool-hand');
	await saveTopic(Ana, 'Not for Ben');
	await sleep(3500);
	await statusIs(Ben, 'Ana', 'Eating');
	assert.equal(await Ben.textContent('#chat-list .chat-text'), 'is eating');
	assert.equal(await Ben.locator('.chat-note').count(), 0);
	assert.equal(await Ben.isVisible('#topic'), false);
	// And its own slash goes as a message.
	await command(Ben, '/away');
	await Ana.waitForFunction(() => document.getElementById('chat-list').textContent.includes('/away'));
}));

test('no status, note, hand, or topic goes to the server in the clear', run(async () => {
	const frames = [];
	const {Ana, Ben} = await room(['Ana', 'Ben'], {prepare: (page) => {
		page.on('websocket', (socket) => socket.on('framesent', (frame) =>
			frames.push(String(frame.payload))));
	}});
	await command(Ana, '/status zebra crossing');
	await Ana.click('#tool-hand');
	await saveTopic(Ana, 'xylophone lessons');
	await queueIs(Ben, ['Ana']);
	await topicIs(Ben, 'xylophone lessons');
	await command(Ben, '/bathroom');
	await statusIs(Ana, 'Ben', 'Bathroom');
	await Ana.waitForFunction(() => document.querySelectorAll('.chat-note').length === 2);
	assert.ok(frames.some((frame) => frame.includes('"type":"card"')));
	for (const text of ['zebra', 'xylophone', 'bathroom', '"bath"', 'set their status', '"hand"',
		'"topic"', '"mark":', '"pad"', '"note"']) {
		assert.ok(!frames.some((frame) => frame.includes(text)), text);
	}
}));

test('every new control works by keyboard alone, under its name', run(async () => {
	const {Ana, Ben} = await room(['Ana', 'Ben']);
	const press = async (name, role = 'button') => {
		const control = Ana.getByRole(role, {name, exact: true});
		await control.focus();
		await Ana.keyboard.press('Enter');
	};
	await press('Add a topic');
	await Ana.getByRole('textbox', {name: 'Room topic'}).waitFor();
	await Ana.keyboard.type('keys only');
	await press('Save the topic');
	await topicIs(Ben, 'keys only');
	await press('Edit the topic');
	await press('Cancel editing the topic');
	await press('Raise hand');
	await queueIs(Ben, ['Ana']);
	await press('Lower your hand');
	await queueIs(Ben, []);
	await Ben.click('#tool-hand');
	await press("Lower Ben's hand");
	await queueIs(Ben, []);
	await press('Raise hand');
	await press('Lower hand');
	await queueIs(Ben, []);
}));

test('at 360 pixels wide nothing scrolls sideways, and the count and names stay', run(async () => {
	const {Ana, Ben} = await room(['Ana', 'Ben'],
		{each: {Ana: {viewport: {width: 360, height: 700}}}});
	await Ben.click('#tool-hand');
	await saveTopic(Ben, `${'a long topic that wraps '.repeat(3)}${'w'.repeat(28)}`);
	await Ben.evaluate(() => window.__hywtTest.room().chat.send('unread'));
	await Ana.waitForSelector('#room-chat-unread:not([hidden])');
	const fits = async (where) => {
		const wide = await Ana.evaluate(() => ['body', '.topbar', '#topic', '#toolbar', '#hands',
			'#people'].map((selector) => document.querySelector(selector)).filter((node) =>
			node.offsetParent || node === document.body).filter((node) =>
			node.scrollWidth > node.clientWidth + 1 || node.getBoundingClientRect().right > 361)
			.map((node) => node.id || node.className || node.tagName));
		assert.deepEqual(wide, [], where);
		const outside = await Ana.evaluate(() => [...document.querySelectorAll(
			'.topbar button, .toolbar button, #topic button')].filter((node) => node.offsetParent
			&& node.getBoundingClientRect().right > 361).map((node) => node.id));
		assert.deepEqual(outside, [], where);
	};
	await fits('panel away');
	assert.equal(await Ana.textContent('#room-hands'), '\u270b 1');
	assert.equal(await Ana.isVisible('#room-hands'), true);
	for (const name of [/1 hand raised, 1 unread message/, 'Raise hand', 'Edit the topic']) {
		assert.equal(await Ana.getByRole('button', {name}).count(), 1, String(name));
	}
	await Ana.click('#tool-hand');
	await fits('hand up');
	// The sign is a yellow one, so it stands on a dark fill, on the button and in the count.
	await Ana.mouse.move(0, 0);
	// The button's colors ease in.
	await sleep(400);
	const fills = await Ana.evaluate(() => {
		const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent');
		const probe = document.body.appendChild(document.createElement('i'));
		probe.style.color = accent;
		const yellow = getComputedStyle(probe).color;
		probe.remove();
		return ['tool-hand', 'room-hands'].map((id) => {
			const style = getComputedStyle(document.getElementById(id));
			return [id, style.backgroundColor, style.borderTopColor === yellow,
				style.boxShadow.includes(yellow)];
		});
	});
	// Dark's note-bg.
	const dark = [38, 36, 32];
	// The button, which may show the sign alone, has a ring too: a border of 1 px says little.
	assert.deepEqual(fills.map(([id, fill, ...rest]) => [id, rgb(fill), ...rest]),
		[['tool-hand', dark, true, true], ['room-hands', dark, true, false]]);
	await Ana.click('#topic-edit');
	await fits('editing');
	await Ana.click('#topic-cancel');
	await Ana.click('#room-people-toggle');
	await queueIs(Ana, ['Ben', 'You']);
	await fits('panel out');
	await Ana.click('#room-people-toggle');
	await Ana.click('#tool-full');
	await Ana.waitForSelector('.room.immersive');
	// The floating toolbar slides to its place.
	await sleep(600);
	await fits('full screen');
}));
