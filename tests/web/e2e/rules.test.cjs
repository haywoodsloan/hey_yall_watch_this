// The room rules on a computer: a new browser's person agrees to them before their first room
// (ui/rules-dialog.js), and anyone in a room can report someone to its owner, who is told and
// can kick them (reports.js, ui/report-dialog.js). A TV's side of both is in tv.test.cjs. Run
// with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {closeAll, create, join, launch, person, sleep, startServer} = require('./helpers.cjs');

let server, browser;
const open = [];
// `options.fresh` is a browser whose person has agreed to nothing yet (helpers.cjs).
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};
const scene = (name, run) => test(name, async () => {
	try {
		await run();
		assert.deepEqual(open.flatMap((visitor) => visitor.errors), [], 'no page threw');
	} finally {
		await closeAll(...open.splice(0));
	}
});
before(async () => {
	server = await startServer();
	browser = await launch();
});
after(() => closeAll(browser, server));

const focused = (page) => page.evaluate(() => document.activeElement.id);
const stored = (page) => page.evaluate(() => localStorage.getItem('hywt.rules.v1'));
const inRoom = (page) => page.waitForSelector('#room:not([hidden])');
const asked = (page) => page.waitForSelector('#rules-dialog[open]');
const closed = (page) => page.waitForSelector('#rules-dialog', {state: 'hidden'});
// Which of the dialog's buttons show.
const buttons = (page) => page.evaluate(() => ['rules-cancel', 'rules-agree', 'rules-done']
	.filter((id) => !document.getElementById(id).hidden));
// How many others the room on `page` has.
const others = (page) => page.evaluate(() => window.__hywtTest.room().others().length);
// The notices `page` shows now.
const notices = (page) => page.evaluate(() =>
	[...document.querySelectorAll('#toasts .toast')].map((node) => node.textContent));
const says = (page, text) => page.waitForFunction((wanted) =>
	[...document.querySelectorAll('#toasts .toast')].some((node) => node.textContent === wanted), text);
// The Report buttons that show in the people panel, by their labels.
const ways = (page) => page.locator('.person-report:not([hidden])').evaluateAll((all) =>
	all.map((button) => button.getAttribute('aria-label')));
// Who the people panel marks as reported, with what each mark says.
const marks = (page) => page.evaluate(() => [...document.querySelectorAll('.person')]
	.filter((row) => row.querySelector('.person-tags .reported'))
	.map((row) => [row.querySelector('.person-name').textContent,
		row.querySelector('.person-tags .reported').title]));

scene('a new browser\'s person agrees to the rules, which say the age, before their first room', async () => {
	const {page} = await visit({fresh: true});
	await page.fill('#lobby-name', 'Ana');
	await page.focus('#lobby-create');
	await page.keyboard.press('Enter');
	await asked(page);
	// The ask holds the rules, whose first line says the age, and a button that agrees to them.
	// It starts on the heading: a second Enter must not agree.
	assert.deepEqual(await buttons(page), ['rules-cancel', 'rules-agree']);
	assert.deepEqual([await page.textContent('#rules-title'), await page.textContent('#rules-words p'),
		await page.textContent('#rules-agree'), await page.textContent('#lobby-rules-link'),
		await page.textContent('#settings-rules')],
	['Rules', 'You must be 18 or older to join a room.', 'Agree', 'Rules', 'Rules']);
	assert.equal(await page.locator('#rules-words li').count(), 7);
	assert.equal(await page.isVisible('#rules-agreed'), false);
	assert.equal(await focused(page), 'rules-title');
	await page.keyboard.press('Enter');
	await sleep(300);
	assert.deepEqual([await page.isVisible('#rules-dialog'), await page.isVisible('#room'),
		await stored(page)], [true, false, null]);
	// Escape and Cancel agree to nothing: no room, and the next try asks again.
	await page.keyboard.press('Escape');
	await closed(page);
	await page.click('#lobby-create');
	await asked(page);
	await page.click('#rules-cancel');
	await closed(page);
	await sleep(300);
	assert.deepEqual([await page.isVisible('#room'), await page.isVisible('#lobby-form'),
		await stored(page)], [false, true, null]);
	// Yes: the room, and the browser remembers.
	await page.click('#lobby-create');
	await asked(page);
	await page.click('#rules-agree');
	await inRoom(page);
	assert.equal(await stored(page), '1');
	// The rules are there to read, now saying the person agreed, with nothing to agree to.
	await page.click('#room-settings');
	await page.click('#settings-rules');
	await asked(page);
	assert.deepEqual([await buttons(page), await page.isVisible('#rules-agreed'), await focused(page)],
		[['rules-done'], true, 'rules-done']);
	await page.click('#rules-done');
	await closed(page);
	await page.click('#settings-done');
	// The next room asks nothing, and neither does the next visit.
	await page.click('#room-leave');
	await page.waitForSelector('#lobby:not([hidden])');
	const code = await create(page, 'Ana');
	// The link joins at once, as it does for anyone with a name remembered.
	const again = await visit({hash: code, storage: await page.context().storageState()});
	await inRoom(again.page);
	assert.equal(await again.page.isVisible('#rules-dialog'), false);
});

scene('an invite link joins nobody who has not agreed, and the rules can be read first', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	// Ben has a name from an earlier visit, so the link would join at once, but never agreed.
	const old = await visit({hash: code});
	assert.equal(await join(old.page, 'Ben'), '');
	const kept = await old.context.storageState();
	for (const origin of kept.origins) {
		origin.localStorage = origin.localStorage.filter((item) => item.name !== 'hywt.rules.v1');
	}
	await old.close();
	await ana.page.waitForFunction(() => window.__hywtTest.room().others().length === 0);
	const {page} = await visit({hash: code, storage: kept});
	await asked(page);
	assert.deepEqual(await buttons(page), ['rules-cancel', 'rules-agree']);
	await sleep(500);
	assert.equal(await others(ana.page), 0, 'nobody joined');
	// No: the form, as after a refusal, with the keyboard on Join.
	await page.click('#rules-cancel');
	await closed(page);
	// The browser says the dialog closed a moment after it has.
	await page.waitForFunction(() => document.activeElement.id === 'lobby-join');
	assert.equal(await page.isVisible('#lobby-form'), true);
	// Reading the rules from the front page asks for nothing and agrees to nothing.
	await page.click('#lobby-rules-link');
	await asked(page);
	assert.deepEqual([await buttons(page), await page.isVisible('#rules-agreed')],
		[['rules-done'], false]);
	await page.click('#rules-done');
	await closed(page);
	assert.equal(await stored(page), null);
	assert.equal(await others(ana.page), 0);
	// Join asks again, and yes joins.
	await page.click('#lobby-join');
	await asked(page);
	await page.click('#rules-agree');
	await inRoom(page);
	await ana.page.waitForFunction(() => window.__hywtTest.room().others().length === 1);
	// A reload into the room asks nothing more.
	await page.reload();
	await inRoom(page);
	assert.equal(await page.isVisible('#rules-dialog'), false);
});

scene('someone reports another to the room\'s owner, who is told once and can kick them', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	const page = ben.page, way = page.locator('[aria-label="Report Cy"]');
	const gone = () => page.waitForSelector('#report-dialog', {state: 'hidden'});
	// Everyone but the owner has the way to do it, on everyone's row but their own.
	assert.deepEqual(await ways(page), ['Report Ana', 'Report Cy']);
	assert.deepEqual(await ways(cy.page), ['Report Ana', 'Report Ben']);
	assert.deepEqual(await ways(ana.page), []);
	// The question says what a report does, and starts on Cancel: Enter there reports nobody.
	await way.focus();
	await page.keyboard.press('Enter');
	assert.equal(await page.textContent('#report-title'), 'Report Cy?');
	assert.equal(await page.textContent('#report-text'), 'This tells Ana, the room\'s owner, that you '
		+ 'reported Cy for breaking the room rules. The owner can remove Cy from the room.');
	assert.equal(await focused(page), 'report-cancel');
	await page.keyboard.press('Enter');
	await gone();
	await sleep(500);
	assert.deepEqual(await marks(ana.page), []);
	// Yes: the owner is told who reported whom, and the person who did is told that it arrived.
	await way.click();
	await page.click('#report-save');
	await gone();
	await says(ana.page, 'Ben reported Cy for breaking the room rules. You can kick Cy from the room in People.');
	await says(page, 'Your report of Cy reached Ana, the room\'s owner.');
	assert.deepEqual(await marks(ana.page), [['Cy', 'Reported by Ben for breaking the room rules']]);
	// The button shows it was done, and the question now says what came of it, with nothing to do.
	await page.waitForSelector('.person-report.on');
	assert.deepEqual(await ways(page), ['Report Ana', 'You reported Cy to the room\'s owner']);
	await page.click('.person-report.on');
	assert.equal(await page.textContent('#report-title'), 'Report Cy');
	assert.equal(await page.textContent('#report-text'), 'Your report of Cy reached Ana, the room\'s '
		+ 'owner. You can also hide Cy\'s screen or mute them.');
	assert.deepEqual([await page.isVisible('#report-save'), await page.textContent('#report-cancel')],
		[false, 'Close']);
	await page.click('#report-cancel');
	await gone();
	// The person reported is told nothing and sees nothing of it, and neither does anyone else.
	await sleep(500);
	const quiet = (all) => all.filter((text) => /report/i.test(text));
	assert.deepEqual([quiet(await notices(cy.page)), await marks(cy.page), await marks(page)],
		[[], [], []]);
	assert.deepEqual(await ways(cy.page), ['Report Ana', 'Report Ben']);
	// The owner kicks them from where the mark is, and the mark goes with them.
	await ana.page.click('[aria-label="Kick Cy from the room"]');
	await ana.page.click('#kick-save');
	await cy.page.waitForSelector('#lobby:not([hidden])');
	await ana.page.waitForFunction(() => window.__hywtTest.room().others().length === 1);
	assert.deepEqual([await marks(ana.page), await ways(page)], [[], ['Report Ana']]);
});

scene('there is nobody to report the room\'s owner to, and whoever owns the room reports nobody', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	const page = ben.page;
	await page.click('[aria-label="Report Ana"]');
	assert.equal(await page.textContent('#report-title'), 'Report Ana');
	assert.equal(await page.textContent('#report-text'), 'Ana owns this room, so there is no one in it '
		+ 'to report them to. You can hide Ana\'s screen or mute them, or leave the room.');
	assert.deepEqual([await page.isVisible('#report-save'), await page.textContent('#report-cancel')],
		[false, 'Close']);
	// Ana makes Ben the owner while he reads that: the question goes, and so do his ways to report.
	await ana.page.click('[aria-label="Make Ben the room owner"]');
	await ana.page.click('#owner-save');
	await page.waitForSelector('#report-dialog', {state: 'hidden'});
	await page.waitForFunction(() => !document.querySelector('.person-report:not([hidden])'));
	// Ana, no longer the owner, can report Cy to Ben, and Cy can report Ana.
	await ana.page.waitForSelector('.person-report:not([hidden])');
	assert.deepEqual(await ways(ana.page), ['Report Ben', 'Report Cy']);
	await ana.page.click('[aria-label="Report Cy"]');
	assert.match(await ana.page.textContent('#report-text'), /^This tells Ben, the room's owner, /);
	await ana.page.click('#report-save');
	await says(page, 'Ana reported Cy for breaking the room rules. You can kick Cy from the room in People.');
	await cy.page.click('[aria-label="Report Ana"]');
	await cy.page.click('#report-save');
	await says(page, 'Cy reported Ana for breaking the room rules. You can kick Ana from the room in People.');
	assert.deepEqual(await marks(page), [['Ana', 'Reported by Cy for breaking the room rules'],
		['Cy', 'Reported by Ana for breaking the room rules']]);
});

scene('child sexual abuse material is reported to the owner too, with how to reach the authorities, '
	+ 'which is all the page can do about the owner', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	const page = ben.page;
	const help = 'If a child is in danger right now, call 911 or your local emergency number. This site '
		+ 'can\'t see what is shared in a room, so report child sexual abuse material to the authorities '
		+ 'yourself. In the US, the National Center for Missing & Exploited Children takes reports at '
		+ 'report.cybertip.org or 1-800-843-5678. Anywhere else, tell your local police. Do not save, '
		+ 'record, or share what you saw, even to report it: that can be a crime. Instead, write down '
		+ 'the time and the names people used.';
	const grave = (from) => from.locator('#report-why label', {hasText: 'Child sexual abuse material'}).click();
	const why = (from) => from.evaluate(() => [...document.querySelectorAll('#report-why input')]
		.map((input) => input.checked));
	// The question asks what it is about, with breaking the rules chosen, which says nothing of
	// the authorities.
	await page.click('[aria-label="Report Cy"]');
	assert.deepEqual(await page.locator('#report-why label').allTextContents(),
		['Breaking the room rules', 'Child sexual abuse material']);
	assert.deepEqual([await why(page), await page.isVisible('#report-help')], [[true, false], false]);
	// The other choice says what the owner is told, and how to reach the authorities: a link to
	// the tip line, in a new tab that is told nothing of this one.
	await grave(page);
	assert.equal(await page.textContent('#report-text'), 'This tells Ana, the room\'s owner, that you '
		+ 'reported Cy for child sexual abuse material. The owner can remove Cy from the room.');
	assert.equal(await page.textContent('#report-help'), help);
	assert.deepEqual(await page.locator('#report-help a').evaluate((link) =>
		[link.textContent, link.href, link.target, link.rel]),
	['report.cybertip.org', 'https://report.cybertip.org/', '_blank', 'noopener noreferrer']);
	// Nothing is sent by choosing. Report tells the owner why, and how to reach the authorities,
	// in the same words.
	await sleep(500);
	assert.deepEqual(await marks(ana.page), []);
	await page.click('#report-save');
	await says(ana.page, 'Ben reported Cy for child sexual abuse material. You can kick Cy from the '
		+ `room in People. ${help}`);
	assert.deepEqual(await marks(ana.page), [['Cy', 'Reported by Ben for child sexual abuse material']]);
	// The question stays open, with what came of it and what is left to do.
	await page.waitForFunction(() => /reached/.test(document.getElementById('report-text').textContent));
	assert.equal(await page.textContent('#report-text'), 'Your report of Cy for child sexual abuse '
		+ 'material reached Ana, the room\'s owner. To stop seeing it, hide Cy\'s screen or leave the room.');
	assert.deepEqual([await page.isVisible('#report-help'), await page.isVisible('#report-save'),
		await page.textContent('#report-cancel')], [true, false, 'Close']);
	await page.click('#report-cancel');
	await page.waitForSelector('#report-dialog', {state: 'hidden'});

	// Someone already reported for breaking the rules can still be reported for this, and the
	// owner hears of it again.
	await cy.page.click('[aria-label="Report Ben"]');
	await cy.page.click('#report-save');
	await says(ana.page, 'Cy reported Ben for breaking the room rules. You can kick Ben from the room in People.');
	await cy.page.click('.person-report.on');
	assert.deepEqual([await why(cy.page), await cy.page.isVisible('#report-save')], [[true, false], false]);
	await grave(cy.page);
	assert.equal(await cy.page.isVisible('#report-save'), true);
	await cy.page.click('#report-save');
	await ana.page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')]
		.some((node) => node.textContent.startsWith('Cy reported Ben for child sexual abuse material.')));
	assert.deepEqual(await marks(ana.page), [['Ben', 'Reported by Cy for child sexual abuse material'],
		['Cy', 'Reported by Ben for child sexual abuse material']]);

	// The room's owner: nobody in the room is told, whatever it is about, so nothing is asked.
	// The page says how to reach the authorities.
	await page.click('[aria-label="Report Ana"]');
	assert.equal(await page.textContent('#report-text'), 'Ana owns this room, so there is no one in it '
		+ 'to report them to. You can hide Ana\'s screen or mute them, or leave the room.');
	assert.deepEqual([await page.isVisible('#report-why'), await page.isVisible('#report-save'),
		await page.isVisible('#report-help'), await page.textContent('#report-help')],
	[false, false, true, help]);
	await page.click('#report-cancel');
	// The next person asked about starts on breaking the rules again.
	await page.click('.person-report.on');
	assert.deepEqual(await why(page), [true, false]);
	await sleep(300);
	assert.deepEqual((await notices(ana.page)).filter((text) => /reported Ana/.test(text)), []);
});

scene('a report the owner\'s page never answers is given up, said so, and can be made again', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	// An owner's page from before reports knows nothing of one in a card.
	await ana.page.evaluate(() => {
		const room = window.__hywtTest.room();
		window.__heard = room.cards.onReport;
		room.cards.onReport = () => {};
	});
	const page = ben.page;
	await page.click('[aria-label="Report Cy"]');
	await page.click('#report-save');
	// Meanwhile the question says it is on its way, and offers nothing.
	await page.waitForSelector('.person-report.on');
	await page.click('.person-report.on');
	assert.equal(await page.textContent('#report-text'), 'Sending your report to Ana, the room\'s owner…');
	assert.equal(await page.isVisible('#report-save'), false);
	await page.click('#report-cancel');
	await says(page, 'Your report of Cy may not have reached Ana, the room\'s owner. Try again in a moment.');
	assert.deepEqual([await ways(page), await marks(ana.page)], [['Report Ana', 'Report Cy'], []]);
	// Again, to a page that hears it.
	await ana.page.evaluate(() => { window.__hywtTest.room().cards.onReport = window.__heard; });
	await page.click('[aria-label="Report Cy"]');
	assert.match(await page.textContent('#report-text'), /may not have reached/);
	await page.click('#report-save');
	await says(page, 'Your report of Cy reached Ana, the room\'s owner.');
	assert.deepEqual(await marks(ana.page), [['Cy', 'Reported by Ben for breaking the room rules']]);
});
