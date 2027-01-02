// Feedback (ui/feedback-dialog.js): Settings' button, the form, and the issue it makes, through
// the real server and a stand-in for GitHub that answers what the server asks of it. What the
// server does with a note is test_feedback.py's. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {after, before, test} = require('node:test');
const {closeAll, create, fakeTabWithSound, join, launch, person, startServer, watches} =
	require('./helpers.cjs');

const ISSUES = 'https://github.com/haywoodsloan/hey_yall_watch_this/issues';
let server, browser, github, folder, key;
// The issues GitHub was asked for.
const issues = [];

before(async () => {
	folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-feedback-'));
	key = path.join(folder, 'feedback.key');
	github = http.createServer((request, response) => {
		let body = '';
		request.on('data', (chunk) => { body += chunk; });
		request.on('end', () => {
			if (request.url.endsWith('/issues')) issues.push(JSON.parse(body));
			response.end(JSON.stringify({id: 1, token: 'pass', html_url: `${ISSUES}/7`}));
		});
	});
	await new Promise((resolve) => { github.listen(0, '127.0.0.1', resolve); });
	server = await startServer({HYWT_FEEDBACK_KEY_FILE: key,
		HYWT_FEEDBACK_API: `http://127.0.0.1:${github.address().port}`});
	browser = await launch();
});
after(async () => {
	if (github) github.close();
	await closeAll(browser, server);
	fs.rmSync(folder, {recursive: true, force: true});
});

const setUp = () => {
	const made = spawnSync('openssl', ['genrsa', '-traditional', '2048'], {encoding: 'utf8'});
	assert.equal(made.status, 0, made.stderr);
	fs.writeFileSync(key, `123\n${made.stdout}`);
};
const openForm = async (page, where) => {
	await page.click(where);
	await page.click('#settings-feedback');
	await page.waitForSelector('#feedback-dialog[open]');
};

test('from the front page, a site that cannot post yet offers GitHub\'s own form', async () => {
	const ann = await person(browser, server.url);
	const {page} = ann;
	await openForm(page, '#lobby-settings');
	assert.equal(await page.textContent('#feedback-with-details-note'),
		'Which browser and system you use.');
	// Nothing written is nothing to send.
	await page.click('#feedback-send');
	assert.equal((await page.textContent('#feedback-error-text')).trim(), 'Write something first.');
	assert.ok(await page.isHidden('#feedback-around'));
	await page.fill('#feedback-text', 'More colors & a darker dark.');
	assert.ok(await page.isHidden('#feedback-error'));
	await page.click('#feedback-send');
	await page.waitForSelector('#feedback-around:not([hidden])');
	// The link is filled in as it's followed. The page it opens is GitHub's: not for a test.
	await page.evaluate(() => document.getElementById('feedback-dialog')
		.addEventListener('click', (event) => event.preventDefault(), {once: true}));
	await page.click('#feedback-github');
	const form = new URL(await page.getAttribute('#feedback-github', 'href'));
	assert.equal(form.origin + form.pathname, `${ISSUES}/new`);
	assert.equal(form.searchParams.get('title'), 'More colors & a darker dark.');
	assert.match(form.searchParams.get('body'), /Chrome \d+ on \w+\. Not in a room\./);

	// What was written is still there after the form was closed, and goes once the key is there.
	await page.keyboard.press('Escape');
	assert.ok(await page.isVisible('#settings-dialog'), 'Settings is still open under it');
	setUp();
	await page.click('#settings-feedback');
	await page.check('input[value="idea"]');
	assert.equal(await page.textContent('#feedback-label'), 'What\'s on your mind?');
	await page.click('#feedback-with-details');
	await page.click('#feedback-send');
	await page.waitForSelector('#feedback-sent:not([hidden])');
	assert.equal(await page.getAttribute('#feedback-issue', 'href'), `${ISSUES}/7`);
	assert.deepEqual(issues.splice(0).map(({title, labels}) => [title, labels]),
		[['More colors & a darker dark.', ['feedback']]]);
	// Done closes it, and the next time it is empty.
	await page.click('#feedback-send');
	await page.click('#settings-feedback');
	assert.ok(await page.isVisible('#feedback-writing'));
	assert.equal(await page.inputValue('#feedback-text'), '');
	await ann.close();
	assert.deepEqual(ann.errors, [], 'no page threw');
});

test('from a room, the issue has how the streams went, and no name or room code', async () => {
	setUp();
	const ana = await person(browser, server.url, {init: fakeTabWithSound});
	const code = await create(ana.page, 'Anastasia');
	await ana.page.click('#tool-screen');
	const ben = await person(browser, `${server.url}#${code}`);
	await join(ben.page, 'Benedict');
	await watches(ben.page, 'Anastasia', 'screen', 'direct');
	await openForm(ben.page, '#room-settings');
	await ben.page.fill('#feedback-text', 'It froze.\nThen it came back.');
	await ben.page.click('#feedback-send');
	await ben.page.waitForSelector('#feedback-sent:not([hidden])');
	const [issue] = issues.splice(0);
	assert.deepEqual([issue.title, issue.labels], ['It froze.', ['bug']]);
	assert.match(issue.body, /^```text\nIt froze\.\nThen it came back\.\n```\n/);
	assert.match(issue.body, /\n\nPerson 1's screen, watched for \d+ s\n {2}Now: direct, H\.264 /);
	for (const secret of ['Anastasia', 'Benedict', code]) assert.ok(!issue.body.includes(secret));
	await Promise.all([ana, ben].map((each) => each.close()));
	assert.deepEqual([...ana.errors, ...ben.errors], [], 'no page threw');
});
