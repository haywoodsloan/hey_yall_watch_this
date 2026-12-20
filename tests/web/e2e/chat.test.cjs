// The room's chat between people, and the same person across names and visits, driven through
// the page the way people use them: the box, Enter, Settings, Leave and reloads, with the real
// server passing the sealed messages and cards along. A person who comes back is a page given the
// same browser storage (`storage`): their key pair, their kept messages, and what they set for
// others all live there. Someone else is a page without it.
//
// What is written and how it shows is chat-text.test.cjs. Each file has a server of its own:
// every page here comes from one address, whose allowance of requests (`limits.py`: 2,000 saved
// up, 25 a second back) a page in these scenes spends about 70 of, and the two files' pages
// together ran it out, leaving a later page blank. A new scene goes where there is room for its
// pages.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, join, launch, person, room, sleep, startServer, watches} = require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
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

// The box takes a message once the page is connected and holds the room's keys.
const ready = (page) => page.waitForSelector('#chat-input:not([aria-disabled])');
// Writes `text` in the box and sends it with Enter, then waits for it to come back from the
// server, which is when it shows.
const say = async (page, text) => {
	await ready(page);
	await page.fill('#chat-input', text);
	await page.press('#chat-input', 'Enter');
	await shows(page, text);
};
// Waits until a message saying `text` is in the list.
const shows = (page, text) => page.waitForFunction((words) =>
	[...document.querySelectorAll('#chat-list .chat-text')].some((node) =>
		node.textContent === words), text);
// The list as it reads: a name line with its messages, or the line that marks an absence.
const transcript = (page) => page.evaluate(() =>
	[...document.getElementById('chat-list').children].map((node) =>
		(node.classList.contains('chat-gap') ? {gap: node.textContent}
			: {name: node.querySelector('.chat-name').textContent,
				mine: node.querySelector('.chat-head').classList.contains('mine'),
				texts: [...node.querySelectorAll('.chat-text')].map((text) => text.textContent)})));
// Waits until every name line in the list reads `name` or one of `others`.
const namedAs = (page, wanted) => page.waitForFunction((names) =>
	[...document.querySelectorAll('#chat-list .chat-name')].map((node) => node.textContent)
		.join('|') === names.join('|'), wanted);
const GAP = 'Messages sent while you were away are not shown.';
// Leaves the room with the Leave button and gives back what the browser keeps, for a return.
const leave = async (visitor) => {
	await visitor.page.click('#room-leave');
	await visitor.page.waitForSelector('#lobby:not([hidden])');
	return visitor.context.storageState();
};
// The watch of `name`'s `kind` stream on this page: what this person set for it.
const choice = (page, name, kind) => page.evaluate(([who, what]) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	const watcher = member && room.streams.watchers.get(`${member.id}:${what}`);
	return watcher ? {level: watcher.level, muted: watcher.muted, off: watcher.videoOff} : null;
}, [name, kind]);
// Waits until the person this page calls `name` has shown their card here.
const known = (page, name) => page.waitForFunction((who) => {
	const room = window.__hywtTest.room();
	const member = room && [...room.members.values()].find((each) => each.name === who);
	return !!member && !!room.cards.personOf(member.id);
}, name);

scene('two people chat, and each sees both messages in the same order', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	// Nothing yet: the section says what chat here is.
	assert.ok(await ana.page.isVisible('#chat-empty'));
	assert.equal(await ana.page.textContent('#chat-empty'), 'Messages are encrypted, only '
		+ 'people in this room can read them. Someone who joins later doesn\'t see earlier '
		+ 'messages.');
	assert.equal(await ana.page.getAttribute('#chat-input', 'aria-placeholder'), 'Message the room');
	assert.equal(await ana.page.getAttribute('#chat-list', 'role'), 'log');
	assert.equal(await ana.page.getAttribute('#people', 'aria-label'), 'People and chat');
	assert.equal(await ana.page.getAttribute('#room-people-toggle', 'title'),
		'Show or hide the people and the chat');
	const ben = await visit({hash: code});
	assert.equal(await join(ben.page, 'Ben'), '');
	await ready(ben.page);
	await say(ana.page, 'ok starting the movie');
	await say(ana.page, 'can everyone hear it?');
	await shows(ben.page, 'can everyone hear it?');
	await say(ben.page, 'yes, a bit quiet though');
	await shows(ana.page, 'yes, a bit quiet though');
	assert.ok(await ana.page.isHidden('#chat-empty'));
	const both = [['Ana', ['ok starting the movie', 'can everyone hear it?']],
		['Ben', ['yes, a bit quiet though']]];
	assert.deepEqual(await transcript(ana.page), both.map(([name, texts]) =>
		({name, mine: name === 'Ana', texts})));
	assert.deepEqual(await transcript(ben.page), both.map(([name, texts]) =>
		({name, mine: name === 'Ben', texts})));
	// Each name line has the time its first message arrived.
	assert.match(await ana.page.textContent('.chat-time'), /^\d{1,2}:\d{2}(\s[AP]M)?$/);
	// Sending keeps the focus in the emptied box, for the next message.
	assert.equal(await ben.page.$eval('#chat-input', (box) => box.value), '');
	assert.equal(await ben.page.evaluate(() => document.activeElement.id), 'chat-input');
	// The button sends too, and the focus stays in the box.
	await ben.page.fill('#chat-input', 'sent with the button');
	await ben.page.click('#chat-send');
	await shows(ana.page, 'sent with the button');
	assert.equal(await ben.page.evaluate(() => document.activeElement.id), 'chat-input');
	// Nothing to send is nothing sent.
	await ben.page.fill('#chat-input', '   \n  ');
	await ben.page.press('#chat-input', 'Enter');
	await sleep(500);
	assert.equal(await ana.page.locator('.chat-text').count(), 4);
});

scene('someone who joins later sees nothing earlier, then sees what is said', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await say(ana.page, 'before Cy');
	await shows(ben.page, 'before Cy');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await ready(cy.page);
	await sleep(500);
	assert.deepEqual(await transcript(cy.page), []);
	assert.ok(await cy.page.isVisible('#chat-empty'));
	await say(ben.page, 'hi Cy');
	await shows(cy.page, 'hi Cy');
	assert.deepEqual(await transcript(cy.page), [{name: 'Ben', mine: false, texts: ['hi Cy']}]);
});

scene('a new name shows on every earlier message, on every page', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await say(ana.page, 'first');
	await shows(ben.page, 'first');
	await say(ben.page, 'second');
	await say(ana.page, 'third');
	await shows(ben.page, 'third');
	await namedAs(ben.page, ['Ana', 'Ben', 'Ana']);
	await ana.page.click('#room-settings');
	await ana.page.fill('#settings-name', 'Ana B');
	await ana.page.press('#settings-name', 'Enter');
	await ana.page.click('#settings-done');
	for (const page of [ana.page, ben.page]) await namedAs(page, ['Ana B', 'Ben', 'Ana B']);
	assert.deepEqual((await transcript(ana.page)).map((group) => group.mine), [true, false, true]);
});

scene('a reload shows the kept messages, a line for the time away, then what comes after', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await say(ana.page, 'kept one');
	await shows(ben.page, 'kept one');
	await say(ben.page, 'kept two');
	await shows(ana.page, 'kept two');
	// A reload on the room's link joins again under the name remembered.
	await ben.page.reload();
	await ben.page.waitForSelector('#room:not([hidden])');
	await shows(ben.page, 'kept two');
	assert.deepEqual(await transcript(ben.page), [
		{name: 'Ana', mine: false, texts: ['kept one']},
		{name: 'Ben', mine: true, texts: ['kept two']},
		{gap: GAP}]);
	await ready(ben.page);
	await say(ana.page, 'after the reload');
	await shows(ben.page, 'after the reload');
	// Away from the page altogether: what is said meanwhile is not shown on the way back.
	await ben.page.goto('about:blank');
	await ana.page.waitForFunction(() => document.querySelectorAll('.person').length === 1);
	await say(ana.page, 'said while Ben was away');
	await ben.page.goto(`${server.url}#${code}`);
	await ben.page.waitForSelector('#room:not([hidden])');
	await ready(ben.page);
	await say(ana.page, 'welcome back');
	await shows(ben.page, 'welcome back');
	assert.deepEqual(await transcript(ben.page), [
		{name: 'Ana', mine: false, texts: ['kept one']},
		{name: 'Ben', mine: true, texts: ['kept two']},
		{gap: GAP},
		{name: 'Ana', mine: false, texts: ['after the reload']},
		{gap: GAP},
		{name: 'Ana', mine: false, texts: ['welcome back']}]);
	// Ana never left, so her page has no line.
	assert.ok(!(await transcript(ana.page)).some((entry) => entry.gap));
});

scene('someone who leaves and returns under another name is still the same person', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await say(ben.page, 'from Ben');
	await shows(ana.page, 'from Ben');
	await say(ana.page, 'from Ana');
	await shows(ben.page, 'from Ana');
	await known(ana.page, 'Ben');
	const storage = await leave(ben);
	await ben.close();
	// Someone who has left keeps the last name this page knew them by.
	await ana.page.waitForFunction(() => document.querySelectorAll('.person').length === 1);
	await namedAs(ana.page, ['Ben', 'Ana']);
	const back = await visit({storage});
	assert.equal(await join(back.page, 'Benjamin', {code}), '');
	await namedAs(ana.page, ['Benjamin', 'Ana']);
	// Their own page shows the kept messages as theirs, under the new name.
	await namedAs(back.page, ['Benjamin', 'Ana']);
	assert.deepEqual((await transcript(back.page)).map((entry) => entry.gap || entry.mine),
		[true, false, GAP]);
	// Someone else with the same name is someone else.
	const other = await visit({hash: code});
	await join(other.page, 'Ben');
	await say(other.page, 'another Ben');
	await shows(ana.page, 'another Ben');
	await namedAs(ana.page, ['Benjamin', 'Ana', 'Ben']);
});

// Ana shares her screen and her microphone, and Ben sets them his way in the people panel: her
// microphone to 150%, her screen hidden and its sound muted.
const setChoices = async (ana, ben) => {
	await ana.page.click('#tool-screen');
	await ana.page.click('#tool-mic');
	await watches(ben.page, 'Ana', 'mic');
	await ben.page.waitForFunction(() => document.querySelectorAll('.person-row').length === 2);
	await known(ben.page, 'Ana');
	const row = (label) => ben.page.locator('.person', {hasText: 'Ana'}).locator('.person-row',
		{hasText: label});
	await row('Mic').locator('input[type=range]').fill('150');
	await row('Screen').locator('.icon-button').first().click();
	await row('Screen').locator('.volume .icon-button').click();
	assert.deepEqual(await choice(ben.page, 'Ana', 'mic'), {level: 1.5, muted: false, off: false});
	assert.deepEqual(await choice(ben.page, 'Ana', 'screen'), {level: 1, muted: true, off: true});
	// Remembered for her person, twice a second.
	await ben.page.waitForFunction(() => {
		const people = JSON.parse(localStorage.getItem('hywt.people.v1') || '{}');
		const entries = Object.values(people);
		return entries.length === 1 && entries[0].mic && entries[0].mic.level === 1.5
			&& entries[0].screen && entries[0].screen.muted === true && entries[0].screen.off === true;
	});
};
// Ben's page has Ana (by `name`) as he set her: the watches, the people panel, and the stage.
const asSet = async (page, name) => {
	await page.waitForFunction((who) => {
		const room = window.__hywtTest.room();
		const member = [...room.members.values()].find((each) => each.name === who);
		const mic = member && room.streams.watchers.get(`${member.id}:mic`);
		const screen = member && room.streams.watchers.get(`${member.id}:screen`);
		return !!mic && !!screen && mic.level === 1.5 && !mic.muted && screen.videoOff
			&& screen.muted;
	}, name);
	const row = (label) => page.locator('.person', {hasText: name}).locator('.person-row',
		{hasText: label});
	await page.waitForFunction(() => document.querySelectorAll('.person-row').length === 2);
	assert.equal((await row('Mic').locator('.volume-value').textContent()).trim(), '150%');
	assert.equal((await row('Screen').locator('.volume-value').textContent()).trim(), 'Muted');
	await page.waitForSelector('#stage-hidden:not([hidden])');
	assert.equal(await page.textContent('#stage-hidden'), '1 screen hidden · Show');
	assert.equal(await page.locator('.tile').count(), 0);
};

scene('what someone set for a person stays set when that person returns under another name', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await setChoices(ana, ben);
	const storage = await leave(ana);
	await ana.close();
	await ben.page.waitForFunction(() => document.querySelectorAll('.person').length === 1);
	const back = await visit({storage});
	assert.equal(await join(back.page, 'Ana B', {code}), '');
	await back.page.click('#tool-screen');
	await back.page.click('#tool-mic');
	await asSet(ben.page, 'Ana B');
	// Someone who changed nothing gets her as she is.
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await watches(cy.page, 'Ana B', 'mic');
	await watches(cy.page, 'Ana B');
	await known(cy.page, 'Ana B');
	assert.deepEqual(await choice(cy.page, 'Ana B', 'mic'), {level: 1, muted: false, off: false});
	assert.deepEqual(await choice(cy.page, 'Ana B', 'screen'), {level: 1, muted: false, off: false});
	assert.equal(await cy.page.locator('.tile').count(), 1);
});

scene('what someone set for a person follows them into the next room', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await setChoices(ana, ben);
	const anaStorage = await leave(ana), benStorage = await leave(ben);
	await Promise.all([ana.close(), ben.close()]);
	const anaAgain = await visit({storage: anaStorage});
	const next = await create(anaAgain.page, 'Ana');
	assert.notEqual(next, code);
	const benAgain = await visit({storage: benStorage});
	assert.equal(await join(benAgain.page, 'Ben', {code: next}), '');
	await anaAgain.page.click('#tool-screen');
	await anaAgain.page.click('#tool-mic');
	await asSet(benAgain.page, 'Ana');
	// The stage's chip shows the hidden screen again, and a new room starts with no messages.
	await benAgain.page.click('#stage-hidden');
	await benAgain.page.waitForSelector('.tile');
	assert.deepEqual(await transcript(benAgain.page), []);
	// And showing it again is remembered too.
	await benAgain.page.waitForFunction(() => {
		const entry = Object.values(JSON.parse(localStorage.getItem('hywt.people.v1') || '{}'))[0];
		return !!entry && !!entry.screen && !entry.screen.off;
	});
});

scene('a room with a password chats, and a page without its keys reads nothing', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#room-lock');
	await ana.page.fill('#password-input', 'correct horse');
	await ana.page.click('#password-save');
	await ana.page.waitForFunction(() =>
		document.getElementById('room-lock-text').textContent === 'Password on');
	const ben = await visit({hash: code});
	assert.equal(await join(ben.page, 'Ben'), 'password');
	assert.equal(await join(ben.page, 'Ben', {password: 'correct horse'}), '');
	await say(ben.page, 'locked and talking');
	await shows(ana.page, 'locked and talking');
	await say(ana.page, 'agreed');
	await shows(ben.page, 'agreed');
	// A page that is in the room but never handed its keys: nothing opens, and its box waits.
	const keyless = () => {
		const Real = window.WebSocket;
		window.WebSocket = class extends Real {
			set onmessage(handler) {
				super.onmessage = (event) => {
					if (typeof event.data === 'string' && /"type":"key"/.test(event.data)) return;
					handler(event);
				};
			}

			get onmessage() {
				return super.onmessage;
			}
		};
	};
	const cy = await visit({hash: code, init: keyless});
	assert.equal(await join(cy.page, 'Cy'), 'password');
	assert.equal(await join(cy.page, 'Cy', {password: 'correct horse'}), '');
	assert.equal(await cy.page.getAttribute('#chat-input', 'aria-placeholder'), 'Connecting…');
	assert.ok(await cy.page.isDisabled('#chat-input'));
	await say(ana.page, 'only for those with keys');
	await shows(ben.page, 'only for those with keys');
	await sleep(1500);
	assert.deepEqual(await transcript(cy.page), []);
});

scene('a dropped connection gets what was said while it was down, once', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await say(ana.page, 'before');
	await shows(ben.page, 'before');
	const me = await room(ben.page, () => window.__hywtTest.room().me);
	// Ben writes as his connection drops, and Ana while it is down.
	await room(ben.page, () => {
		const current = window.__hywtTest.room();
		current.chat.send('sent as it dropped');
		current.net.socket.close();
	});
	// The box says so while the page reconnects.
	await ben.page.waitForFunction(() => window.__hywtTest.room().connection === 'reconnecting'
		&& document.getElementById('chat-input').getAttribute('aria-placeholder') === 'Connecting…');
	await say(ana.page, 'said while Ben was down');
	await ben.page.waitForFunction(() => window.__hywtTest.room().connection === 'open');
	assert.equal(await room(ben.page, () => window.__hywtTest.room().me), me, 'the same place');
	await shows(ben.page, 'said while Ben was down');
	await shows(ana.page, 'sent as it dropped');
	await shows(ben.page, 'sent as it dropped');
	await say(ana.page, 'after');
	await shows(ben.page, 'after');
	await sleep(1000);
	const texts = (page) => page.locator('.chat-text').allTextContents();
	for (const page of [ana.page, ben.page]) {
		const said = await texts(page);
		for (const text of ['before', 'sent as it dropped', 'said while Ben was down', 'after']) {
			assert.equal(said.filter((each) => each === text).length, 1, text);
		}
	}
	// No line for the time away: the page never left the room.
	assert.ok(!(await transcript(ben.page)).some((entry) => entry.gap));
});

scene('a room that has ended takes its kept messages with it', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await say(ana.page, 'soon gone');
	await shows(ben.page, 'soon gone');
	const kept = (page) => page.evaluate((room) => localStorage.getItem(`hywt.chat.v1.${room}`),
		code);
	assert.match(await kept(ben.page), /soon gone/);
	await leave(ana);
	await leave(ben);
	// A room ends 30 seconds after its last member leaves.
	await sleep(32000);
	await ben.page.goto(`${server.url}#${code}`);
	await ben.page.waitForSelector('#lobby-error:not([hidden])');
	assert.equal(await ben.page.textContent('#lobby-error'),
		'No room has that code. Check it with whoever invited you.');
	assert.equal(await kept(ben.page), null);
});
