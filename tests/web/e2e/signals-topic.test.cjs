// The topic line (topic.js, ui/topic-bar.js). Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {sleep} = require('./helpers.cjs');
const {ready, rooms, saveTopic, topicIs} = require('./signals-room.cjs');

const {visit, run, room} = rooms();
const by = (page) => page.textContent('#topic-by');
const byIs = (page, text) => page.waitForFunction((wanted) =>
	document.getElementById('topic-by').textContent === wanted, text);
const join = async (code, name) => {
	const {page} = await visit({hash: code});
	await page.fill('#lobby-name', name);
	await page.click('#lobby-join');
	await ready(page);
	return page;
};
const focused = (page) => page.evaluate(() => document.activeElement.id);

test('a topic is added, edited, and removed by anyone, and a newcomer sees it', run(async () => {
	const {Ana, Ben, code} = await room(['Ana', 'Ben']);
	assert.equal(await Ana.isVisible('#topic'), false);
	await Ana.click('#room-topic-add');
	assert.equal(await focused(Ana), 'topic-input');
	await Ana.keyboard.type('Chapter 4 <b>**questions**</b>');
	await Ana.keyboard.press('Enter');
	assert.equal(await focused(Ana), 'topic-edit');
	for (const page of [Ana, Ben]) await topicIs(page, 'Chapter 4 <b>**questions**</b>');
	assert.equal(await Ana.isVisible('#room-topic-add'), false);
	assert.equal(await by(Ana), 'written by you');
	assert.equal(await by(Ben), 'written by Ana');
	assert.equal(await Ben.textContent('#topic-said'),
		'Topic: Chapter 4 <b>**questions**</b>, written by Ana');
	assert.equal(await Ben.locator('#topic-text b').count(), 0);
	// In full screen the bar goes, and the change is still said.
	await Ben.click('#tool-full');
	await Ben.waitForSelector('.room.immersive');
	assert.equal(await Ben.isVisible('#topic'), false);
	await saveTopic(Ana, 'Question 2');
	await Ben.waitForFunction(() =>
		document.getElementById('topic-said').textContent === 'Topic: Question 2, written by Ana');
	await Ben.evaluate(() => document.exitFullscreen());
	await Ben.waitForSelector('.room:not(.immersive)');
	await topicIs(Ben, 'Question 2');
	// The writer's name follows a rename, and stays once they leave.
	await Ana.click('#room-settings');
	await Ana.fill('#settings-name', 'Annie');
	await Ana.click('#settings-done');
	await byIs(Ben, 'written by Annie');
	const Cy = await join(code, 'Cy');
	await topicIs(Cy, 'Question 2');
	await byIs(Cy, 'written by Annie');
	await Ana.click('#room-leave');
	await sleep(500);
	assert.equal(await by(Ben), 'written by Annie');
	const Dee = await join(code, 'Dee');
	await topicIs(Dee, 'Question 2');
	await byIs(Dee, 'written by Annie');
	// Saving it empty removes it, for a newcomer too.
	await Ben.click('#topic-edit');
	await Ben.fill('#topic-input', '');
	await Ben.press('#topic-input', 'Enter');
	assert.equal(await focused(Ben), 'room-topic-add');
	for (const page of [Ben, Cy, Dee]) await topicIs(page, '');
	assert.equal(await Cy.textContent('#topic-said'), 'The topic was removed.');
	const Eve = await join(code, 'Eve');
	await sleep(2500);
	await topicIs(Eve, '');
	assert.ok(await Eve.evaluate(() => window.__hywtTest.room().topic), 'it holds the removal');
	assert.equal(await Eve.textContent('#topic-said'), '', 'and never saw a topic to lose');
}));

test('a held Enter acts once on the topic box, Edit, and Add a topic', run(async () => {
	const {Ana} = await room(['Ana']);
	const held = async () => {
		await Ana.keyboard.down('Enter');
		await Ana.keyboard.down('Enter');
		await Ana.keyboard.up('Enter');
	};
	await Ana.focus('#room-topic-add');
	await held();
	assert.equal(await Ana.isVisible('#topic-input'), true, 'Add a topic, held, leaves it open');
	await Ana.keyboard.type('held');
	await held();
	assert.equal(await Ana.isVisible('#topic-input'), false, 'the box, held, saves and stays shut');
	assert.equal(await focused(Ana), 'topic-edit');
	await held();
	assert.equal(await Ana.isVisible('#topic-input'), true, 'Edit, held, leaves it open');
}));

test('focus on Add a topic or Edit moves to the other when someone else changes the topic', run(async () => {
	const {Ana, Ben} = await room(['Ana', 'Ben']);
	await Ben.focus('#room-topic-add');
	await saveTopic(Ana, 'Arrived');
	await topicIs(Ben, 'Arrived');
	assert.equal(await focused(Ben), 'topic-edit');
	await saveTopic(Ana, '');
	await topicIs(Ben, '');
	assert.equal(await focused(Ben), 'room-topic-add');
}));

test('a draft stays through someone else\'s save, and Cancel shows theirs', run(async () => {
	const {Ana, Ben} = await room(['Ana', 'Ben']);
	await saveTopic(Ana, 'First');
	await topicIs(Ben, 'First');
	await Ben.click('#topic-edit');
	await Ben.fill('#topic-input', 'my draft');
	await saveTopic(Ana, 'Second');
	await Ben.waitForSelector('#topic-conflict:not([hidden])');
	assert.equal(await Ben.textContent('#topic-conflict'), 'Ana changed the topic: Second');
	assert.equal(await Ben.inputValue('#topic-input'), 'my draft');
	await sleep(1000);
	await saveTopic(Ana, '');
	await Ben.waitForFunction(() =>
		document.getElementById('topic-conflict').textContent === 'Ana removed the topic.');
	assert.equal(await Ben.isVisible('#topic-input'), true);
	// Clicking away keeps it, and Escape cancels.
	await Ben.click('#chat-input');
	assert.equal(await Ben.inputValue('#topic-input'), 'my draft');
	await Ben.click('#topic-cancel');
	assert.equal(await focused(Ben), 'room-topic-add');
	// Two saves at once end the same on every page.
	await saveTopic(Ana, 'base');
	await topicIs(Ben, 'base');
	await Promise.all([Ana, Ben].map((page) => page.click('#topic-edit')));
	await Ana.fill('#topic-input', 'from Ana');
	await Ben.fill('#topic-input', 'from Ben');
	await Promise.all([Ana, Ben].map((page) => page.press('#topic-input', 'Enter')));
	await sleep(1500);
	assert.equal(await Ana.textContent('#topic-text'), await Ben.textContent('#topic-text'));
}));

test('the box holds 100 characters, takes a paste on one line, and composes', run(async () => {
	const {Ana, Ben} = await room(['Ana', 'Ben']);
	await Ana.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	await Ana.click('#room-topic-add');
	await Ana.evaluate(() => navigator.clipboard.writeText('one\ntwo\tthree'));
	await Ana.keyboard.press('Control+V');
	assert.equal(await Ana.inputValue('#topic-input'), 'one two three');
	assert.equal(await Ana.isVisible('#topic-cut'), false);
	await Ana.evaluate(() => navigator.clipboard.writeText('\u{1F355}'.repeat(120)));
	await Ana.keyboard.press('Control+A');
	await Ana.keyboard.press('Control+V');
	assert.equal([...await Ana.inputValue('#topic-input')].length, 100);
	assert.equal(await Ana.textContent('#topic-cut:not([hidden])'), 'A topic holds 100 characters.');
	await Ana.keyboard.type('x');
	assert.equal([...await Ana.inputValue('#topic-input')].length, 100);
	assert.ok(!(await Ana.inputValue('#topic-input')).includes('x'));
	// While composing, Enter and Escape are the composition's.
	await Ana.fill('#topic-input', 'compose');
	await Ana.$eval('#topic-input', (input) => {
		for (const key of ['Enter', 'Escape']) {
			input.dispatchEvent(new window.KeyboardEvent('keydown', {key, isComposing: true, bubbles: true}));
		}
	});
	assert.equal(await Ana.isVisible('#topic-input'), true);
	await Ana.press('#topic-input', 'Enter');
	await topicIs(Ben, 'compose');
	// A line break another page sent unclean shows as a space.
	await Ben.evaluate(() => {
		const {cards} = window.__hywtTest.room();
		cards.topics.save('un\nclean\ttext', cards.me, 'Ben');
		for (const id of cards.members.keys()) cards.post(id, 'topic');
	});
	await topicIs(Ana, 'un clean text');
}));
