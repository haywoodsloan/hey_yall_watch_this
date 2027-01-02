// A room's password set, changed, and removed with people in the room: who is asked to type it,
// what is paused meanwhile, and what brings it back. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	create, fakeMic, fakeTabWithSound, join, launch, person, sleep, startServer, watches,
} = require('./helpers.cjs');
const {changing} = require('./recorder.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, options.hash ? `${server.url}#${options.hash}`
		: server.url, options);
	open.push(visitor);
	return visitor;
};
const scene = (name, run) => test(name, async () => {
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
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

// A room with someone in it for each of `names`, the first its owner.
const party = async (names, options = []) => {
	const pages = [];
	let code = '';
	for (const [at, name] of names.entries()) {
		const visitor = await visit(code ? {...options[at], hash: code} : options[at] || {});
		if (code) assert.equal(await join(visitor.page, name), '');
		else code = await create(visitor.page, name);
		pages.push(visitor.page);
	}
	for (const page of pages) {
		await page.waitForFunction((count) => window.__hywtTest.room().members.size === count
			&& window.__hywtTest.room().chat.ready, names.length);
	}
	return {code, pages};
};

// The owner saves `password` in their dialog, or with '' removes it.
const setPassword = async (page, password) => {
	await page.click('#room-lock');
	if (password) {
		await page.fill('#password-input', password);
		await page.click('#password-save');
	} else await page.click('#password-remove');
	await page.waitForSelector('#password-dialog', {state: 'hidden'});
};

const asked = (page) => page.waitForSelector('#question-field:not([hidden])');
const type = async (page, password) => {
	await page.fill('#question-input', password);
	await page.press('#question-input', 'Enter');
};
const answered = (page) => page.waitForSelector('#question-field', {state: 'hidden'});
const text = (page, selector) => page.textContent(selector);
// What this page's own streams and captures are now.
const sending = (page) => page.evaluate(() => {
	const room = window.__hywtTest.room();
	return {shares: [...room.streams.shares.keys()], captures: [...room.captures.keys()].sort()};
});
const says = (page, words) => page.waitForFunction((wanted) =>
	[...document.querySelectorAll('.chat-message, #chat-list p')]
		.some((each) => each.textContent.includes(wanted)), words);
// The line under `name` in the people panel, and whether the star that hands them the room
// shows.
const row = (page, name) => page.evaluate((who) => {
	const person = [...document.querySelectorAll('.person')]
		.find((each) => each.querySelector('.person-name').textContent === who);
	const note = person.querySelector('.person-note');
	return {line: note.hidden ? '' : note.textContent,
		star: !person.querySelector('.person-hand').hidden};
}, name);
const rowShows = (page, name, line) => page.waitForFunction(([who, words]) => {
	const person = [...document.querySelectorAll('.person')]
		.find((each) => each.querySelector('.person-name').textContent === who);
	const note = person && person.querySelector('.person-note');
	return !!note && (note.hidden ? '' : note.textContent) === words;
}, [name, line]);
const chat = async (page, words) => {
	await page.click('#chat-input');
	await page.keyboard.type(words);
	await page.keyboard.press('Enter');
};

scene('a password set with people in the room is typed by each, and everything comes back',
	async () => {
		const {pages: [ana, ben, cy]} = await party(['Ana', 'Ben', 'Cy'],
			[{init: fakeTabWithSound}, {init: fakeMic}]);
		await ana.click('#tool-screen');
		await ben.click('#tool-mic');
		await watches(cy, 'Ana');
		await watches(cy, 'Ben', 'mic');
		// Until the pictures are back, they stand still on purpose.
		await changing([ana, ben, cy], ['freeze']);
		await setPassword(ana, 'correct horse');
		for (const page of [ben, cy]) {
			await asked(page);
			assert.equal(await text(page, '#question-title'), 'This room has a new password');
			assert.equal(await page.isVisible('#stage-empty'), false);
			assert.equal(await page.locator('.tile').count(), 0);
			assert.equal(await text(page, '#room-lock-text'), 'Password needed');
			assert.equal(await text(page, '#chat-placeholder'), 'Type the room password to write');
		}
		assert.deepEqual(await sending(ben), {shares: [], captures: ['mic']});
		assert.equal(await text(ana, '#room-lock-text'), 'Password on');
		for (const name of ['Ben', 'Cy']) {
			await rowShows(ana, name, 'Hasn\'t typed the password yet');
			assert.equal((await row(ana, name)).star, false);
		}
		for (const page of [ben, cy]) {
			await type(page, 'correct horse');
			await answered(page);
			assert.equal(await text(page, '#room-lock-text'), 'Password protected');
		}
		for (const name of ['Ben', 'Cy']) {
			await rowShows(ana, name, '');
			assert.equal((await row(ana, name)).star, true);
		}
		await watches(cy, 'Ana');
		await watches(cy, 'Ben', 'mic');
		await sleep(1000);
		await changing([ana, ben, cy], []);
		await chat(ben, 'still here');
		await says(cy, 'still here');
		await says(ana, 'still here');
		assert.match(await ben.evaluate(() => location.hash), /^#-/);
	});

scene('a wait that ends by itself puts whoever was in the field on the screens too', async () => {
	const {pages: [ana, ben]} = await party(['Ana', 'Ben']);
	await setPassword(ana, 'correct horse');
	await asked(ben);
	await type(ben, 'correct horse');
	await answered(ben);
	await setPassword(ana, 'battery staple');
	await asked(ben);
	await ben.click('#question-input');
	await ben.evaluate(() => { document.getElementById('toasts').textContent = ''; });
	// The owner goes back to the one Ben has, so what they send opens without typing.
	await setPassword(ana, 'correct horse');
	await answered(ben);
	await ben.waitForFunction(() => document.activeElement.id === 'stage');
	await ben.waitForFunction(() => document.getElementById('toasts').textContent
		.includes('back in the room'));
});

scene('a removed password has the others leave and join again by a new link', async () => {
	const {code, pages: [ana, ben]} = await party(['Ana', 'Ben'], [{init: fakeTabWithSound}]);
	await ana.click('#tool-screen');
	// Ben shows no screen from here until he leaves, on purpose.
	await changing([ben], ['freeze']);
	await setPassword(ana, 'correct horse');
	await asked(ben);
	await type(ben, 'correct horse');
	await watches(ben, 'Ana');
	await setPassword(ana, '');
	await rowShows(ana, 'Ben', 'Hasn\'t joined again yet');
	await ben.waitForFunction(() => document.getElementById('question-title').textContent
		=== 'The password may have been removed');
	await ben.waitForFunction(() => [...window.__hywtTest.room().streams.watchers.values()]
		.every((each) => !each.live && !each.link));
	assert.equal(new URL(ana.url()).hash, `#${code}`);
	await ben.click('#room-leave');
	await ben.waitForSelector('#lobby:not([hidden])');
	const old = await visit({hash: `-${code}`});
	await old.page.fill('#lobby-name', 'Cy');
	assert.ok(await old.page.isVisible('#lobby-link-password'));
	assert.equal(await join(old.page, 'Cy', {password: 'correct horse'}), '');
	await asked(old.page);
	await old.page.waitForFunction(() => document.getElementById('question-title').textContent
		=== 'The password may have been removed');
	const again = await visit({hash: code});
	assert.equal(await join(again.page, 'Ben'), '');
	await watches(again.page, 'Ana');
	await chat(again.page, 'back again');
	await says(ana, 'back again');
});

scene('a wrong password says so and keeps the text, and a space too many does not count',
	async () => {
		const {code, pages: [ana, ben]} = await party(['Ana', 'Ben']);
		await setPassword(ana, 'correct horse');
		await asked(ben);
		await type(ben, 'wrong horse');
		await ben.waitForSelector('#question-error:not([hidden])');
		assert.match(await text(ben, '#question-error'), /^That password didn't open the room/);
		assert.equal(await ben.inputValue('#question-input'), 'wrong horse');
		assert.equal(await ben.getAttribute('#question-input', 'aria-invalid'), 'true');
		await type(ben, 'correct horse ');
		await answered(ben);
		const cy = await visit({hash: code});
		await cy.page.fill('#lobby-name', 'Cy');
		await cy.page.click('#lobby-join');
		await cy.page.waitForSelector('#lobby-password-field:not([hidden])');
		assert.equal(await join(cy.page, 'Cy', {password: 'correct horse '}), '');
	});

scene('someone away while the password changes is asked as soon as they are back', async () => {
	const {pages: [ana, ben]} = await party(['Ana', 'Ben']);
	await ben.context().setOffline(true);
	await ben.evaluate(() => window.__hywtTest.room().net.socket.close());
	await ben.waitForFunction(() => window.__hywtTest.room().connection === 'reconnecting');
	await setPassword(ana, 'correct horse');
	await ben.context().setOffline(false);
	await asked(ben);
	await type(ben, 'correct horse');
	await answered(ben);
});

scene('a link with the dash asks before anything connects, opened or pasted', async () => {
	const count = () => {
		const Socket = window.WebSocket;
		window.__sockets = 0;
		window.WebSocket = class extends Socket {
			constructor(...args) {
				super(...args);
				window.__sockets++;
			}
		};
	};
	const linked = await visit({hash: '-HYWT22', init: count});
	assert.ok(await linked.page.isVisible('#lobby-password'));
	assert.equal(await text(linked.page, '#lobby-link-password'),
		'This link is for a room with a password.');
	await linked.page.fill('#lobby-name', 'Ben');
	await linked.page.click('#lobby-join');
	await linked.page.waitForSelector('#lobby-error:not([hidden])');
	const pasted = await visit({init: count});
	await pasted.page.fill('#lobby-name', 'Cy');
	await pasted.page.fill('#lobby-code', `${server.url}#-HYWT22`);
	assert.ok(await pasted.page.isVisible('#lobby-password'));
	await pasted.page.click('#lobby-join');
	await sleep(500);
	for (const {page} of [linked, pasted]) {
		assert.equal(await page.evaluate(() => window.__sockets), 0);
	}
});

scene('a half-typed message stays, keeps the focus, and is sent afterwards', async () => {
	const {pages: [ana, ben]} = await party(['Ana', 'Ben']);
	await ben.click('#chat-input');
	await ben.keyboard.type('half a thought');
	await setPassword(ana, 'correct horse');
	await asked(ben);
	assert.equal(await ben.evaluate(() => document.activeElement.id), 'chat-input');
	assert.equal(await ben.getAttribute('#chat-input', 'tabindex'), '0');
	await type(ben, 'correct horse');
	await answered(ben);
	await ben.waitForFunction(() => window.__hywtTest.room().chat.ready
		&& document.getElementById('chat-input').isContentEditable);
	assert.equal(await text(ben, '#chat-input'), 'half a thought');
	assert.equal(await ben.getAttribute('#chat-input', 'tabindex'), null);
	await ben.focus('#chat-input');
	await ben.keyboard.press('Enter');
	await says(ana, 'half a thought');
});

scene('while waiting, Mic and Share screen stay off, and a microphone on can be turned off',
	async () => {
		const {pages: [ana, ben]} = await party(['Ana', 'Ben'], [{}, {init: fakeMic}]);
		await ben.click('#tool-mic');
		await setPassword(ana, 'correct horse');
		await asked(ben);
		assert.equal(await ben.getAttribute('#tool-screen', 'aria-disabled'), 'true');
		assert.equal(await ben.getAttribute('#tool-screen', 'title'),
			'Type the room password first');
		assert.equal(await ben.getAttribute('#tool-mic', 'aria-disabled'), null);
		await ben.click('#tool-mic');
		await ben.waitForFunction(() => document.getElementById('tool-mic')
			.getAttribute('aria-disabled') === 'true');
		await ben.click('#tool-mic', {force: true});
		await ben.click('#tool-screen', {force: true});
		await sleep(500);
		assert.deepEqual(await sending(ben), {shares: [], captures: []});
		await type(ben, 'correct horse');
		await answered(ben);
		assert.equal(await ben.getAttribute('#tool-mic', 'aria-disabled'), null);
		assert.equal(await ben.getAttribute('#tool-screen', 'aria-disabled'), null);
		assert.deepEqual(await sending(ben), {shares: [], captures: []});
	});

scene('nobody who joins is named for the password, with one or without', async () => {
	const {code, pages: [ana]} = await party(['Ana', 'Ben']);
	// Past the moment a missing proof is named.
	await sleep(4000);
	assert.equal((await row(ana, 'Ben')).line, '');
	await setPassword(ana, 'correct horse');
	const cy = await visit({hash: `-${code}`});
	assert.equal(await join(cy.page, 'Cy', {password: 'correct horse'}), '');
	await cy.page.waitForFunction(() => window.__hywtTest.room().chat.ready);
	await sleep(4000);
	assert.equal((await row(ana, 'Cy')).line, '');
	assert.equal((await row(cy.page, 'Ana')).line, '');
});

scene('the question works by keyboard alone, and is announced and labelled', async () => {
	const {pages: [ana, ben]} = await party(['Ana', 'Ben']);
	await setPassword(ana, 'correct horse');
	await asked(ben);
	// It never takes the focus by itself.
	assert.notEqual(await ben.evaluate(() => document.activeElement.id), 'question-input');
	assert.equal(await ben.getAttribute('#question-words', 'aria-live'), 'polite');
	assert.equal(await ben.getAttribute('#question-error', 'role'), 'alert');
	assert.equal(await ben.getAttribute('#question-input', 'aria-describedby'), 'question-error');
	assert.equal(await text(ben, 'label[for="question-input"]'), 'Room password');
	assert.equal(await ben.getAttribute('#question-input', 'type'), 'text');
	for (let presses = 0; presses < 30; presses++) {
		if (await ben.evaluate(() => document.activeElement.id) === 'question-input') break;
		await ben.keyboard.press('Tab');
	}
	await ben.keyboard.type('correct horse');
	await ben.keyboard.press('Tab');
	assert.equal(await ben.evaluate(() => document.activeElement.id), 'question-continue');
	await ben.keyboard.press('Enter');
	await answered(ben);
	// The field is gone: the focus is on the screens, which are back, and it is said.
	await ben.waitForFunction(() => document.activeElement.id === 'stage');
	await ben.waitForFunction(() => document.getElementById('toasts').textContent
		.includes('Password accepted.'));
});
