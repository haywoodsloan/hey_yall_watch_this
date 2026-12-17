// The room's chat, and the same person across names and visits, driven through the page the way
// people use them: the box, Enter, the People button, full screen, Settings, Leave and reloads,
// with the real server passing the sealed messages and cards along. A person who comes back is
// a page given the same browser storage (`storage`): their key pair, their kept messages, and
// what they set for others all live there. Someone else is a page without it.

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

const TITLE = 'Hey Y\'all Watch This';

// The box takes a message once the page is connected and holds the room's keys.
const ready = (page) => page.waitForSelector('#chat-input:not([disabled])');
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
const toasts = (page) => page.locator('#toasts .toast').allTextContents();
const toasted = (page, text) => page.waitForFunction((words) =>
	[...document.querySelectorAll('#toasts .toast')].some((node) => node.textContent === words),
text);
const GAP = 'Messages sent while you were away are not shown.';
// Waits until `read` (run in the page, and may be async) gives true. Playwright's own wait
// takes a promise for a true answer, so an async check needs this.
const until = async (page, read, arg, ms = 20000) => {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
		if (await page.evaluate(read, arg)) return;
	}
	assert.fail('it did not happen in time');
};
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
	assert.equal(await ana.page.textContent('#chat-empty'), 'No messages yet. Messages are '
		+ 'encrypted, so only people in this room can read them. Someone who joins later does not '
		+ 'see earlier messages.');
	assert.equal(await ana.page.getAttribute('#chat-input', 'placeholder'), 'Message the room');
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
	assert.equal(await ben.page.inputValue('#chat-input'), '');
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

scene('a link is a link, and anything else typed is text', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const text = 'trailer: https://example.com/trailer?t=1. <b>not bold</b> '
		+ '<img src=x onerror="window.__hywtBad = 1"> javascript:alert(1)';
	await say(ana.page, text);
	await shows(ben.page, text);
	const message = await ben.page.evaluate(() => {
		const node = document.querySelector('.chat-text');
		return {elements: [...node.querySelectorAll('*')].map((child) => child.tagName),
			links: [...node.querySelectorAll('a')].map((link) => ({href: link.getAttribute('href'),
				target: link.target, rel: link.rel, text: link.textContent})),
			bad: window.__hywtBad};
	});
	// One paragraph holding the link: the markup is text.
	assert.deepEqual(message.elements, ['P', 'A']);
	assert.deepEqual(message.links, [{href: 'https://example.com/trailer?t=1', target: '_blank',
		rel: 'noopener noreferrer', text: 'https://example.com/trailer?t=1'}]);
	assert.equal(message.bad, undefined);
	// A long address wraps inside the panel instead of widening it.
	await say(ana.page, `https://example.com/${'a'.repeat(300)}`);
	const wide = await ben.page.evaluate(() => {
		const list = document.getElementById('chat-list');
		return list.scrollWidth <= list.clientWidth;
	});
	assert.ok(wide, 'nothing reaches past the panel');
});

scene('Shift+Enter starts a new line, Enter sends, and the box grows to five lines', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ana;
	await ready(page);
	const height = () => page.evaluate(() => document.getElementById('chat-input').offsetHeight);
	const one = await height();
	await page.click('#chat-input');
	await page.keyboard.type('line one');
	await page.keyboard.press('Shift+Enter');
	await page.keyboard.type('line two');
	assert.equal(await page.inputValue('#chat-input'), 'line one\nline two');
	assert.ok(await height() > one, 'the box grew a line');
	for (let line = 3; line <= 8; line++) {
		await page.keyboard.press('Shift+Enter');
		await page.keyboard.type(`line ${line}`);
	}
	const five = await height();
	assert.equal(five, one + 4 * 20, 'five lines at the most');
	assert.equal(await page.locator('.chat-text').count(), 0, 'nothing sent yet');
	await page.keyboard.press('Enter');
	const sent = ['line one', 'line two', 'line 3', 'line 4', 'line 5', 'line 6', 'line 7',
		'line 8'].join('\n');
	await shows(ben.page, sent);
	assert.equal(await page.inputValue('#chat-input'), '');
	assert.equal(await height(), one, 'back to one line');
	// The line breaks show as line breaks.
	const lines = await ben.page.evaluate(() => {
		const node = document.querySelector('.chat-text');
		return Math.round(node.offsetHeight / parseFloat(getComputedStyle(node).lineHeight));
	});
	assert.equal(lines, 8);
	// While a composition is under way, Enter belongs to it and sends nothing.
	await page.fill('#chat-input', 'にほ');
	await page.evaluate(() => document.getElementById('chat-input').dispatchEvent(
		new window.KeyboardEvent('keydown', {key: 'Enter', isComposing: true, bubbles: true,
			cancelable: true})));
	await sleep(500);
	assert.equal(await page.inputValue('#chat-input'), 'にほ');
	assert.equal(await ben.page.locator('.chat-text').count(), 1);
	// The box takes a long paste whole (its count says when it is too long to send).
	assert.equal(await page.getAttribute('#chat-input', 'maxlength'), '20000');
});

scene('with the panel away, what arrives is counted on the People button and shown briefly', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ben;
	await ready(page);
	await page.click('#room-people-toggle');
	assert.ok(await page.isHidden('#people'));
	assert.ok(await page.isHidden('#room-chat-unread'));
	await say(ana.page, 'one');
	await toasted(page, 'Ana: one');
	await say(ana.page, 'two');
	await say(ana.page, 'three');
	await page.waitForFunction(() => document.getElementById('room-chat-unread').textContent === '3');
	assert.ok(await page.isVisible('#room-chat-unread'));
	assert.equal(await page.getAttribute('#room-people-toggle', 'aria-label'),
		'People · 2, 3 unread messages');
	// Long ones are cut, on one line.
	await say(ana.page, `${'word '.repeat(40)}end`);
	await toasted(page, `Ana: ${'word '.repeat(24).trim()}…`);
	// The panel back clears the count.
	await page.click('#room-people-toggle');
	await page.waitForSelector('#room-chat-unread', {state: 'hidden'});
	assert.equal(await page.getAttribute('#room-people-toggle', 'aria-label'), null);
	// The page's own messages count for nothing.
	await page.click('#room-people-toggle');
	await room(page, () => window.__hywtTest.room().chat.send('from Ben'));
	await shows(ana.page, 'from Ben');
	await sleep(300);
	assert.ok(await page.isHidden('#room-chat-unread'));
	await page.click('#room-people-toggle');
	// While the chat is on screen nothing is counted or shown as a toast.
	const before = (await toasts(page)).length;
	await say(ana.page, 'seen at once');
	await shows(page, 'seen at once');
	await sleep(300);
	assert.ok(await page.isHidden('#room-chat-unread'));
	assert.ok(!(await toasts(page)).slice(before).some((text) => text.includes('seen at once')));
	// A hidden tab says how many wait in its title, and shows no toast.
	assert.equal(await page.title(), `${code} · ${TITLE}`);
	await page.evaluate(() => {
		Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'hidden'});
		document.dispatchEvent(new Event('visibilitychange'));
	});
	await say(ana.page, 'while hidden one');
	await say(ana.page, 'while hidden two');
	await page.waitForFunction((title) => document.title === title, `(2) ${code} · ${TITLE}`);
	assert.ok(!(await toasts(page)).some((text) => text.includes('while hidden')));
	await page.evaluate(() => {
		delete document.visibilityState;
		document.dispatchEvent(new Event('visibilitychange'));
	});
	await page.waitForFunction((title) => document.title === title, `${code} · ${TITLE}`);
	assert.ok(await page.isHidden('#room-chat-unread'));
});

scene('scrolled up to read, the list stays put and offers a way down to what is new', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ben;
	await ready(page);
	await ready(ana.page);
	// Enough to scroll, sent from the page as the box would send them.
	await room(ana.page, () => {
		for (let index = 0; index < 30; index++) window.__hywtTest.room().chat.send(`filler ${index}`);
	});
	await shows(page, 'filler 29');
	const atEnd = () => page.evaluate(() => {
		const list = document.getElementById('chat-list');
		return list.scrollHeight - list.scrollTop - list.clientHeight <= 1;
	});
	assert.ok(await atEnd(), 'the list follows the newest');
	await page.evaluate(() => { document.getElementById('chat-list').scrollTop = 0; });
	await sleep(200);
	assert.ok(await page.isHidden('#chat-new'));
	await say(ana.page, 'something new');
	await shows(page, 'something new');
	await page.waitForSelector('#chat-new:not([hidden])');
	assert.equal(await page.textContent('#chat-new'), 'New messages');
	assert.equal(await page.evaluate(() => document.getElementById('chat-list').scrollTop), 0);
	await page.click('#chat-new');
	await page.waitForSelector('#chat-new', {state: 'hidden'});
	assert.ok(await atEnd());
	// Sending one's own goes to the newest too.
	await page.evaluate(() => { document.getElementById('chat-list').scrollTop = 0; });
	await say(page, 'mine');
	await until(page, () => {
		const list = document.getElementById('chat-list');
		return list.scrollHeight - list.scrollTop - list.clientHeight <= 1;
	});
});

scene('in full screen a message shows as a toast, and the panel stays out while writing', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	const {page} = ben;
	await ready(page);
	await page.click('#tool-full');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await page.mouse.move(640, 300);
	await say(ana.page, 'look at this part');
	await toasted(page, 'Ana: look at this part');
	// The floating panel holds the chat, with a height of its own for it.
	await page.mouse.move(1270, 300);
	await page.waitForFunction(() => document.getElementById('room').classList.contains('show-people'));
	const panel = await page.locator('#people').boundingBox();
	assert.equal(Math.round(panel.height), 640);
	assert.ok(await page.isVisible('#chat-input'));
	// While it is in sight, nothing more is toasted.
	await say(ana.page, 'seen in the panel');
	await shows(page, 'seen in the panel');
	await sleep(300);
	assert.ok(!(await toasts(page)).some((text) => text.includes('seen in the panel')));
	// A click into the box holds the panel out, though the pointer leaves it and rests.
	await page.click('#chat-input');
	await page.mouse.move(640, 300);
	await sleep(3200);
	assert.ok((await page.evaluate(() => document.getElementById('room').className))
		.includes('show-people'));
	await page.keyboard.type('typed in full screen');
	await page.keyboard.press('Enter');
	await shows(ana.page, 'typed in full screen');
	assert.equal(await page.evaluate(() => document.activeElement.id), 'chat-input');
	// A press on Send keeps the box's focus, and the panel with it.
	await page.mouse.move(1270, 300);
	await page.fill('#chat-input', 'sent with the button');
	await page.click('#chat-send');
	await shows(ana.page, 'sent with the button');
	await page.mouse.move(640, 300);
	await sleep(1000);
	assert.ok((await page.evaluate(() => document.getElementById('room').className))
		.includes('show-people'));
	// A click on the picture takes the focus away, and the panel goes.
	await page.mouse.click(640, 300);
	await page.waitForFunction(() => !document.getElementById('room').classList.contains('show-people'));
	assert.notEqual(await page.evaluate(() => document.activeElement.id), 'chat-input');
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
	assert.equal(await cy.page.getAttribute('#chat-input', 'placeholder'), 'Connecting…');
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
		&& document.getElementById('chat-input').placeholder === 'Connecting…');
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

// The newest message in the list, as its elements say it.
const lastMessage = (page) => page.evaluate(() => {
	const node = [...document.querySelectorAll('#chat-list .chat-text')].at(-1);
	const text = (selector) => [...node.querySelectorAll(selector)].map((each) => each.textContent);
	return {
		blocks: [...node.children].map((child) => child.tagName.toLowerCase()
			+ (child.className ? `.${child.className.replace(/ /g, '.')}` : '')),
		strong: text('strong'), em: text('em'), struck: text('s'), code: text('p code'),
		pre: text('pre > code'), bullets: text('ul > li'), numbered: text('ol > li'),
		start: node.querySelector('ol') && node.querySelector('ol').getAttribute('start'),
		quote: text('blockquote'), rules: node.querySelectorAll('hr').length,
		links: [...node.querySelectorAll('a')].map((link) => ({href: link.getAttribute('href'),
			target: link.target, rel: link.rel, title: link.getAttribute('title'),
			text: link.textContent})),
	};
});
// Waits until the newest message in the list holds an element `selector` finds.
const showsFormatted = (page, selector) => page.waitForFunction((wanted) => {
	const node = [...document.querySelectorAll('#chat-list .chat-text')].at(-1);
	return !!node && !!node.querySelector(wanted);
}, selector);
// What a message may be made of, in full.
const ALLOWED = ['P', 'STRONG', 'EM', 'S', 'CODE', 'PRE', 'A', 'BLOCKQUOTE', 'UL', 'OL', 'LI',
	'HR'];
// Puts `text` in the box the way a paste does: the whole value at once, then `input`.
const paste = (page, text) => page.evaluate((value) => {
	const box = document.getElementById('chat-input');
	box.focus();
	box.value = value;
	box.setSelectionRange(value.length, value.length);
	box.dispatchEvent(new Event('input', {bubbles: true}));
}, text);

const EVERYTHING = [
	'# Movie night',
	'**bold** *italic* ~~struck~~ `code` [the trailer](https://example.com/trailer) and '
		+ 'https://example.com/bare',
	'- popcorn',
	'- drinks',
	'',
	'3. first',
	'4. second',
	'',
	'> a quote',
	'',
	'---',
	'```js',
	'const a = 1;',
	'```',
].join('\n');

scene('markdown shows formatted on every page', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ready(ana.page);
	await paste(ana.page, EVERYTHING);
	await ana.page.press('#chat-input', 'Enter');
	for (const page of [ana.page, ben.page]) {
		await showsFormatted(page, 'pre');
		assert.deepEqual(await lastMessage(page), {
			blocks: ['p.chat-heading.chat-heading-1', 'p', 'ul', 'ol', 'blockquote', 'hr', 'pre'],
			strong: ['bold'], em: ['italic'], struck: ['struck'], code: ['code'],
			pre: ['const a = 1;'], bullets: ['popcorn', 'drinks'], numbered: ['first', 'second'],
			start: '3', quote: ['a quote'], rules: 1,
			links: [
				{href: 'https://example.com/trailer', target: '_blank', rel: 'noopener noreferrer',
					title: 'https://example.com/trailer', text: 'the trailer'},
				{href: 'https://example.com/bare', target: '_blank', rel: 'noopener noreferrer',
					title: null, text: 'https://example.com/bare'}],
		});
	}
	// The heading is a paragraph: the page's heading outline is as it was.
	assert.equal(await ben.page.locator('#chat-list :is(h1, h2, h3, h4, h5, h6)').count(), 0);
	// Blocks sit 6px apart, with none above the first or below the last.
	const spacing = await ben.page.evaluate(() => {
		const node = [...document.querySelectorAll('#chat-list .chat-text')].at(-1);
		const boxes = [...node.children].map((child) => child.getBoundingClientRect());
		const outer = node.getBoundingClientRect();
		return {top: Math.round(boxes[0].top - outer.top),
			bottom: Math.round(outer.bottom - boxes[boxes.length - 1].bottom),
			gap: Math.round(boxes[2].top - boxes[1].bottom)};
	});
	assert.deepEqual(spacing, {top: 0, bottom: 0, gap: 6});
});

scene('a hostile message makes only the allowed elements and http or https links', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const dialogs = [];
	ben.page.on('dialog', (dialog) => {
		dialogs.push(dialog.type());
		dialog.dismiss().catch(() => {});
	});
	const text = [
		'<img src=x onerror="window.__hywtBad = 1"> <script>window.__hywtBad = 2</script>',
		'[x](javascript:window.__hywtBad=3) [https://good.example](https://bad.example)',
		'<a href="javascript:alert(4)">y</a> ![z](data:text/html,hi) <svg onload=alert(5)>',
		'[w](vbscript:x) [v](//evil.example) <style>*{display:none}</style>',
	].join('\n');
	await say(ana.page, text);
	await shows(ben.page, text);
	const message = await ben.page.evaluate(() => {
		const node = [...document.querySelectorAll('#chat-list .chat-text')].at(-1);
		const all = [...document.querySelectorAll('#chat-list .chat-text *')];
		return {elements: [...new Set(all.map((each) => each.tagName))],
			attributes: [...new Set(all.flatMap((each) => [...each.attributes]
				.map((attribute) => `${each.tagName}.${attribute.name}`)))],
			links: [...node.querySelectorAll('a')].map((link) => [link.textContent, link.href]),
			bad: window.__hywtBad};
	});
	assert.ok(message.elements.every((tag) => ALLOWED.includes(tag)), message.elements.join());
	assert.deepEqual(message.attributes.sort(), ['A.href', 'A.rel', 'A.target']);
	// Each address shown is linked to where it says, and nothing else is a link.
	assert.deepEqual(message.links, [['https://good.example', 'https://good.example/'],
		['https://bad.example', 'https://bad.example/']]);
	assert.equal(message.bad, undefined);
	assert.deepEqual(dialogs, []);
});

scene('pasted markdown goes as one message, and shows formatted again after a reload', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ready(ana.page);
	const text = 'Plan for tonight:\n- **pizza** at 7\n- the movie at 8\n\n> bring a blanket';
	await paste(ana.page, text);
	assert.ok(await ana.page.isHidden('#chat-count'));
	await ana.page.press('#chat-input', 'Enter');
	await showsFormatted(ben.page, 'blockquote');
	const read = async (page) => {
		const message = await lastMessage(page);
		return {blocks: message.blocks, strong: message.strong, bullets: message.bullets,
			quote: message.quote};
	};
	const wanted = {blocks: ['p', 'ul', 'blockquote'], strong: ['pizza'],
		bullets: ['pizza at 7', 'the movie at 8'], quote: ['bring a blanket']};
	assert.deepEqual(await read(ben.page), wanted);
	assert.equal(await ben.page.locator('#chat-list .chat-text').count(), 1, 'one message');
	assert.equal(await ana.page.inputValue('#chat-input'), '');
	// What is kept is what was written, and it is drawn again from that.
	assert.equal(await ben.page.evaluate((room) => JSON.parse(localStorage.getItem(
		`hywt.chat.v1.${room}`)).messages[0].text, code), text);
	await ben.page.reload();
	await ben.page.waitForSelector('#room:not([hidden])');
	await showsFormatted(ben.page, 'blockquote');
	await ben.page.waitForSelector('#chat-list .chat-gap');
	const kept = await ben.page.evaluate(() => {
		const node = document.querySelector('#chat-list .chat-text');
		return {blocks: [...node.children].map((child) => child.tagName.toLowerCase()),
			strong: [...node.querySelectorAll('strong')].map((each) => each.textContent)};
	});
	assert.deepEqual(kept, {blocks: ['p', 'ul', 'blockquote'], strong: ['pizza']});
});

scene('the box counts a long text, and does not send one past 1,000 characters', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ana;
	await ready(page);
	const box = () => page.evaluate(() => {
		const count = document.getElementById('chat-count');
		return {count: count.hidden ? null : count.textContent, over: count.classList.contains('over'),
			invalid: document.getElementById('chat-input').getAttribute('aria-invalid'),
			send: !document.getElementById('chat-send').disabled};
	});
	await paste(page, 'x'.repeat(900));
	assert.deepEqual(await box(), {count: null, over: false, invalid: null, send: true});
	await paste(page, 'x'.repeat(940));
	assert.deepEqual(await box(), {count: '940 / 1,000', over: false, invalid: null, send: true});
	// Characters are counted, not UTF-16 units: a thousand emoji fit.
	await paste(page, '😀'.repeat(1000));
	assert.deepEqual(await box(), {count: '1,000 / 1,000', over: false, invalid: null, send: true});
	// A long paste is kept whole, said to be too long, and sent by neither Enter nor Send.
	const long = `${'A long paste, line after line.\n'.repeat(40)}The end.`;
	await paste(page, long);
	assert.deepEqual(await box(), {count: '1,248 / 1,000', over: true, invalid: 'true',
		send: false});
	assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('chat-count'))
		.color), 'rgb(255, 107, 107)');
	await page.press('#chat-input', 'Enter');
	await page.evaluate(() => document.getElementById('chat-form').requestSubmit());
	await sleep(500);
	assert.equal(await page.inputValue('#chat-input'), long);
	assert.equal(await ben.page.locator('#chat-list .chat-text').count(), 0);
	// Shortened to the limit, it goes.
	const fits = 'y'.repeat(1000);
	await paste(page, fits);
	assert.deepEqual(await box(), {count: '1,000 / 1,000', over: false, invalid: null, send: true});
	await page.press('#chat-input', 'Enter');
	await shows(ben.page, fits);
	assert.deepEqual(await box(), {count: null, over: false, invalid: null, send: true});
});

scene('Enter inside an open code block adds a line, and after its closing fence sends', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ana;
	await ready(page);
	await page.click('#chat-input');
	await page.keyboard.type('try this:');
	await page.keyboard.press('Shift+Enter');
	await page.keyboard.type('```py');
	await page.keyboard.press('Enter');
	await page.keyboard.type('def f():');
	await page.keyboard.press('Enter');
	await page.keyboard.type('    return 1');
	await page.keyboard.press('Enter');
	assert.equal(await page.inputValue('#chat-input'), 'try this:\n```py\ndef f():\n    return 1\n');
	await page.keyboard.type('```');
	await page.keyboard.press('Enter');
	await showsFormatted(ben.page, 'pre');
	assert.deepEqual((await lastMessage(ben.page)).pre, ['def f():\n    return 1']);
	assert.equal(await page.inputValue('#chat-input'), '');
	assert.equal(await page.locator('#chat-list .chat-text').count(), 1);
});

scene('a preview of a formatted message shows its words without the markers', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ben;
	await ready(page);
	await page.click('#room-people-toggle');
	assert.ok(await page.isHidden('#people'));
	await ready(ana.page);
	await paste(ana.page, '**ok** starting [the movie](https://example.com/m)\n- with `subtitles`');
	await ana.page.press('#chat-input', 'Enter');
	await toasted(page, 'Ana: ok starting the movie with subtitles');
});

// Last: it spends this address's chat allowance, which every page here shares.
scene('a message sent too fast comes back into the box, with the reason under it', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ready(ana.page);
	await ready(ben.page);
	// Messages at the longest, each costing its bytes for every page it reaches, until the
	// server takes no more.
	const flood = await ana.page.evaluate(async () => {
		const chat = window.__hywtTest.room().chat;
		const error = document.getElementById('chat-error');
		const fill = '😀'.repeat(980);
		for (let index = 0; index < 400; index++) {
			const text = `flood ${index} ${fill}`;
			if (chat.send(text) !== '') return {index: -1};
			for (const end = Date.now() + 5000; Date.now() < end;) {
				await new Promise((resolve) => setTimeout(resolve, 10));
				if (!error.hidden) return {index, text};
				if (!chat.waiting.length) break;
			}
		}
		return {index: -2};
	});
	assert.ok(flood.index > 0, `refused after ${flood.index} messages`);
	assert.equal(await ana.page.textContent('#chat-error'),
		'You are sending messages too fast. Wait a moment and try again.');
	assert.equal(await ana.page.inputValue('#chat-input'), flood.text);
	assert.ok(!(await ana.page.locator('.chat-text').allTextContents()).includes(flood.text));
	assert.ok(!(await ben.page.locator('.chat-text').allTextContents()).includes(flood.text));
	// Ben's page saw every message that was taken, and stays in the room.
	await shows(ben.page, `flood ${flood.index - 1} ${'😀'.repeat(980)}`);
	assert.ok(await ana.page.isVisible('#room'));
	// The reason goes with the next change to the box, and a short message soon goes through.
	await ana.page.fill('#chat-input', 'sorry');
	assert.ok(await ana.page.isHidden('#chat-error'));
	await ana.page.press('#chat-input', 'Enter');
	await shows(ben.page, 'sorry');
});
