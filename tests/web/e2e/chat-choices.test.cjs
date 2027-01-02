// What one person set for another (a microphone's volume, a screen hidden and muted) holding for
// that same person under another name and in the next room, driven through the page the way
// people do it. A person who comes back is a page given the same browser storage (`storage`),
// where their key pair and what they set for others live. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, join, launch, person, startServer, watches} = require('./helpers.cjs');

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

// The list as it reads: a name line with its messages, or the line that marks an absence.
const transcript = (page) => page.evaluate(() =>
	[...document.getElementById('chat-list').children].map((node) =>
		(node.classList.contains('chat-gap') ? {gap: node.textContent}
			: {name: node.querySelector('.chat-name').textContent,
				mine: node.querySelector('.chat-head').classList.contains('mine'),
				texts: [...node.querySelectorAll('.chat-text')].map((text) => text.textContent)})));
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
	// The first button of each row, one under the other.
	const [first, second] = await ben.page.locator('.person-row').evaluateAll((rows) =>
		rows.map((each) => each.querySelector('.icon-button').getBoundingClientRect().left));
	assert.equal(second, first);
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
	assert.equal(await row('Mic').locator('.volume-value').inputValue(), '150%');
	assert.equal(await row('Screen').locator('.volume-value').inputValue(), 'Muted');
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
