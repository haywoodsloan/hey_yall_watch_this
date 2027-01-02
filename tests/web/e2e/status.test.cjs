// A person's status (status.js): picked by hand on their own row, shown by their name to
// everyone, learned by a member who joins later, kept over a reload and forgotten on leaving.
// Its own file, and so its own server: room.test.cjs has no room creation to spare. Run with
// `npm run test:e2e`.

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

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

// The status sign beside `who`'s name in the people panel, by its label; '' when there is none.
const signOf = (page, who) => page.evaluate((name) => {
	const row = [...document.querySelectorAll('.person')].find((each) =>
		each.querySelector('.person-name').textContent.startsWith(name));
	const sign = row && row.querySelector('.person-status');
	return sign && !sign.hidden ? sign.getAttribute('aria-label') : '';
}, who);
const sees = (page, who, label) => page.waitForFunction(([name, wanted]) => {
	const row = [...document.querySelectorAll('.person')].find((each) =>
		each.querySelector('.person-name').textContent.startsWith(name));
	const sign = row && row.querySelector('.person-status');
	return (sign && !sign.hidden ? sign.getAttribute('aria-label') : '') === wanted;
}, [who, label]);
const pick = (page, code) => page.selectOption('.person-status-pick', code);

test('a status is picked by hand, seen by all, learned by a newcomer, and kept over a reload',
	async () => {
		try {
			const ana = await visit();
			const code = await create(ana.page, 'Ana');
			const ben = await visit({hash: code});
			assert.equal(await join(ben.page, 'Ben'), '');
			await sees(ana.page, 'Ben', '');
			assert.equal(await ana.page.locator('.person-status-pick').count(), 1,
				'only this person\'s own row has the picker');
			// And only its avatar says that it is theirs.
			for (const [page, name] of [[ana.page, 'Ana'], [ben.page, 'Ben']]) {
				assert.deepEqual(await page.locator('.person', {has: page.locator('.avatar.me')})
					.locator('.person-name').allTextContents(), [name]);
			}
			await ana.page.hover('.avatar.me');
			assert.equal(await ana.page.textContent('#tip'), 'You');
			await pick(ben.page, 'bath');
			await sees(ana.page, 'Ben', 'Bathroom');
			assert.equal(await signOf(ben.page, 'Ben'), 'Bathroom');
			const cy = await visit({hash: code});
			assert.equal(await join(cy.page, 'Cy'), '');
			await sees(cy.page, 'Ben', 'Bathroom');
			// A reload into the same room keeps it.
			await ben.page.reload();
			await ben.page.waitForSelector('#room:not([hidden])');
			await sees(ana.page, 'Ben', 'Bathroom');
			assert.equal(await ben.page.inputValue('.person-status-pick'), 'bath');
			// A message of one's own: typed, shown in full to the others, and kept over a reload.
			await pick(ben.page, 'custom');
			await ben.page.fill('#person-status-text', 'back in 5');
			await ben.page.press('#person-status-text', 'Enter');
			await sees(ana.page, 'Ben', 'back in 5');
			// The panel has its sign by the name, and the words in the sign's note.
			const sign = ana.page.locator('.person-head .person-status:not([hidden])');
			assert.equal(await sign.textContent(), '\u{1F4AC}');
			await sign.hover();
			assert.equal(await ana.page.textContent('#tip'), 'back in 5');
			assert.equal(await sign.getAttribute('title'), null, 'no note of the browser\'s own too');
			await ana.page.mouse.move(300, 300);
			assert.ok(!(await ana.page.isVisible('#tip')));
			await ben.page.reload();
			await ben.page.waitForSelector('#room:not([hidden])');
			await sees(ana.page, 'Ben', 'back in 5');
			assert.equal(await ben.page.inputValue('.person-status-pick'), 'custom:back in 5');
			// Escape leaves it as it was.
			await pick(ben.page, 'custom');
			await ben.page.fill('#person-status-text', 'never mind');
			await ben.page.press('#person-status-text', 'Escape');
			assert.equal(await ben.page.inputValue('.person-status-pick'), 'custom:back in 5');
			// Back to Here: no sign.
			await pick(ben.page, 'here');
			await sees(ana.page, 'Ben', '');
			await sees(cy.page, 'Ben', '');
		} finally {
			const errors = open.flatMap((visitor) => visitor.errors);
			await Promise.all(open.splice(0).map((visitor) => visitor.close()));
			assert.deepEqual(errors, [], 'no page threw');
		}
	});

test('a tap opens a status\'s note, and a new status takes the old note away', async () => {
	try {
		const ana = await visit();
		const code = await create(ana.page, 'Ana');
		const ben = await visit({hash: code, touch: true});
		assert.equal(await join(ben.page, 'Ben'), '');
		await pick(ana.page, 'eat');
		await sees(ben.page, 'Ana', 'Eating');
		await ben.page.tap('.person-status:not([hidden])');
		assert.equal(await ben.page.textContent('#tip'), 'Eating');
		assert.ok(await ben.page.isVisible('#tip'));
		await pick(ana.page, 'busy');
		await sees(ben.page, 'Ana', 'Busy');
		assert.ok(!(await ben.page.isVisible('#tip')));
		// A person's own line starts where their name does.
		const [name, line] = await ana.page.evaluate(() => ['.person-name', '.person-status-row']
			.map((each) => document.querySelector(each).getBoundingClientRect().left));
		assert.equal(line, name);
	} finally {
		const errors = open.flatMap((visitor) => visitor.errors);
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		assert.deepEqual(errors, [], 'no page threw');
	}
});

test('the status list looks like plain words until it is pointed at or used', async () => {
	try {
		const {page} = await visit();
		await create(page, 'Ana');
		const list = page.locator('.person-status-pick');
		// Whether its box shows, once it has faded in or out, and where the list lies.
		const boxed = (shown) => page.waitForFunction((wanted) => {
			const style = getComputedStyle(document.querySelector('.person-status-pick'));
			const clear = [style.borderTopColor, style.backgroundColor]
				.map((color) => color === 'rgba(0, 0, 0, 0)');
			return clear.every((each) => each === !wanted);
		}, shown);
		await boxed(false);
		const lies = await list.boundingBox();
		await list.hover();
		await boxed(true);
		assert.deepEqual(await list.boundingBox(), lies, 'nothing moves as its box shows');
		await page.mouse.move(300, 300);
		await boxed(false);
		// Open, it keeps its box while the pointer is elsewhere. Closed again, a click's focus
		// does not hold it.
		await list.click();
		await page.mouse.move(300, 300);
		await boxed(true);
		await list.click();
		await page.mouse.move(300, 300);
		await boxed(false);
		// Nor does a message typed after picking Custom… with the pointer.
		await pick(page, 'custom');
		await page.fill('#person-status-text', 'back in 5');
		await page.press('#person-status-text', 'Enter');
		await boxed(false);
		// The keyboard's focus does, there already or come back.
		await page.keyboard.press('Shift');
		await boxed(true);
		await page.keyboard.press('Shift+Tab');
		await boxed(false);
		await page.keyboard.press('Tab');
		await boxed(true);
	} finally {
		const errors = open.flatMap((visitor) => visitor.errors);
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		assert.deepEqual(errors, [], 'no page threw');
	}
});

test('a tile keeps its sharer\'s name whole, and cuts a long message short beside it', async () => {
	try {
		const ana = await visit();
		const code = await create(ana.page, 'Ana');
		// A window too narrow for the name and all of the message.
		const ben = await visit({hash: code, viewport: {width: 420, height: 500}});
		assert.equal(await join(ben.page, 'Ben'), '');
		await ana.page.click('#tool-screen');
		await watches(ben.page, 'Ana');
		await pick(ana.page, 'custom');
		await ana.page.fill('#person-status-text', 'W'.repeat(32));
		await ana.page.press('#person-status-text', 'Enter');
		await ben.page.waitForSelector('.tile-status.custom');
		const laid = await ben.page.evaluate(() => {
			const pill = document.querySelector('.tile:not(.mine) .tile-name');
			const [name, status] = pill.children;
			const words = status.querySelector('.status-words');
			return {name: name.textContent, nameCut: name.scrollWidth > name.clientWidth,
				statusCut: words.scrollWidth > words.clientWidth, status: status.clientWidth,
				inside: pill.getBoundingClientRect().right
					<= pill.closest('.tile-frame').getBoundingClientRect().right};
		});
		assert.deepEqual(laid, {name: 'Ana', nameCut: false, statusCut: true, status: laid.status,
			inside: true});
		assert.ok(laid.status >= 30, 'the message keeps room for its sign');
		// All of it is in the sign's note.
		await ben.page.hover('.tile-status');
		assert.equal(await ben.page.textContent('#tip'), 'W'.repeat(32));
		assert.ok(await ben.page.isVisible('#tip'));
	} finally {
		const errors = open.flatMap((visitor) => visitor.errors);
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		assert.deepEqual(errors, [], 'no page threw');
	}
});
