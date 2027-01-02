// Direct first (engine/friend.js): a viewer whose screen comes through the TURN server moves to a
// friend who sends it directly. Every page is held to recorder.cjs's rules, so a move that shows
// fails here too. It needs the coturn the virtual machine runs, as turn.test.cjs does. Run with
// `npm run test:e2e`.

const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {after, before, test} = require('node:test');
const {
	create, fakeMic, join, launch, person, room, sleep, startServer, turnServer, watches, watching,
} = require('./helpers.cjs');

const PORT = 34781;
const TURN = turnServer();
// A viewer is tried friends 15 s after its route turns out to run through TURN (friend.js's
// TURN_MS), and a try takes up to 8 s.
const MOVE_MS = 60000;
let server, browser, turn;
const open = [];

before(async () => {
	if (TURN.skip) return;
	turn = spawn(TURN.program, ['-n', '--no-tls', '--lt-cred-mech',
		'--listening-ip=127.0.0.1', `--listening-port=${PORT}`, '--relay-ip=127.0.0.1',
		'--realm=hywt', '--user=hywt:hywt', '--allow-loopback-peers', '--log-file=stdout'],
	{stdio: 'ignore'});
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
	if (turn) turn.kill();
});

const scene = (name, run) => test(name, {skip: TURN.skip}, async () => {
	try {
		await run();
		assert.deepEqual(open.flatMap((each) => each.errors), [], 'no page threw');
	} finally {
		await Promise.all(open.splice(0).map((each) => each.close()));
	}
});
const visit = async (name, code = '', init = undefined) => {
	const visitor = await person(browser, code ? `${server.url}#${code}` : server.url, {init});
	open.push(visitor);
	const made = code ? '' : await create(visitor.page, name);
	if (code) await join(visitor.page, name);
	const id = await room(visitor.page, () => window.__hywtTest.room().me);
	return {...visitor, id, code: made};
};
// Each page of a pair reaches the other only through the TURN server. (One side alone is not
// enough: see turn.test.cjs.)
const strict = async (one, other) => {
	for (const [each, id] of [[one, other.id], [other, one.id]]) {
		await each.page.evaluate(([member, port]) => {
			const only = window.__hywtMediaTurnOnly || (window.__hywtMediaTurnOnly = {members: [],
				servers: [{urls: `turn:127.0.0.1:${port}?transport=udp`, username: 'hywt',
					credential: 'hywt'}]});
			only.members.push(member);
		}, [id, PORT]);
	}
};
const relayed = (page) => page.waitForSelector('.tile .tile-relay:not([hidden])',
	{timeout: 20000});
const via = (page, name) => page.waitForFunction((wanted) => {
	const note = document.querySelector('.tile .tile-via:not([hidden])');
	const badge = document.querySelector('.tile .tile-relay:not([hidden])');
	return !!note && !badge && note.textContent === wanted;
}, `Via ${name}`, {timeout: MOVE_MS});
const rowBadge = (page, name) => page.locator('.person', {hasText: name}).locator('.person-relay');
const source = async (page) => (await watching(page, 'Sam')).peer;
// Whether the sharer's page keeps a wait for the pair, a try of it having failed.
const waited = (page, viewer, friend) => page.evaluate(async (pair) => {
	const {links} = await import('/js/engine/state.js');
	return [...links.values()].some((link) => link.friends && link.friends.waits.has(pair));
}, `${viewer}:${friend}`);
const until = async (check, ms, words) => {
	const end = Date.now() + ms;
	while (!await check()) {
		assert.ok(Date.now() < end, words);
		await sleep(250);
	}
};

// Sam shares, and You reach him only through TURN. Jordan watches too.
const trio = async ({mic = false, apart = false} = {}) => {
	const sam = await visit('Sam', '', mic ? fakeMic : undefined);
	const jordan = await visit('Jordan', sam.code);
	const you = await visit('You', sam.code);
	await strict(sam, you);
	if (apart) await strict(jordan, you);
	if (mic) await sam.page.click('#tool-mic');
	await sam.page.click('#tool-screen');
	await watches(jordan.page, 'Sam', 'screen', 'direct');
	await watches(you.page, 'Sam', 'screen', 'direct');
	await relayed(you.page);
	return {sam, jordan, you};
};

scene('a viewer on TURN moves to a friend, and comes back when that friend leaves', async () => {
	const {jordan, you} = await trio();
	assert.equal(await rowBadge(you.page, 'Sam').isVisible(), true);
	await via(you.page, 'Jordan');
	assert.equal(await source(you.page), jordan.id);
	await rowBadge(you.page, 'Sam').waitFor({state: 'hidden'});
	await watches(you.page, 'Sam');
	await jordan.page.click('#room-leave');
	await relayed(you.page);
	await you.page.waitForSelector('.tile .tile-via', {state: 'hidden'});
	await watches(you.page, 'Sam');
});

scene('where the friend is on TURN too the viewer stays, until one it reaches joins', async () => {
	const {sam, jordan, you} = await trio({apart: true});
	await until(() => waited(sam.page, you.id, jordan.id), MOVE_MS, 'Jordan was never tried');
	assert.equal(await source(you.page), sam.id);
	assert.equal(await you.page.isVisible('.tile .tile-relay'), true);
	const priya = await visit('Priya', sam.code);
	await watches(priya.page, 'Sam');
	const joined = Date.now();
	await via(you.page, 'Priya');
	assert.ok(Date.now() - joined < 45000, 'without waiting out the minute for Jordan');
	assert.equal(await source(you.page), priya.id);
});

scene('a viewer under the one that moves stays under it', async () => {
	// Sam serves two, and Jordan passes nothing on at first, so Kim goes under You.
	const limit = 'window.__hywtMediaDirectLimit = 2;';
	const sam = await visit('Sam', '', limit);
	const you = await visit('You', sam.code, limit);
	await strict(sam, you);
	await sam.page.click('#tool-screen');
	await watches(you.page, 'Sam', 'screen', 'direct');
	await relayed(you.page);
	const jordan = await visit('Jordan', sam.code, limit);
	await jordan.page.evaluate(() => window.__hywtTest.room().setBandwidthSaver(true));
	await watches(jordan.page, 'Sam', 'screen', 'direct');
	const kim = await visit('Kim', sam.code, limit);
	await watches(kim.page, 'Sam', 'screen', 'forwarded');
	assert.equal(await source(kim.page), you.id);
	await jordan.page.evaluate(() => window.__hywtTest.room().setBandwidthSaver(false));
	await via(you.page, 'Jordan');
	const before = await watching(kim.page, 'Sam');
	await sleep(3000);
	const after = await watching(kim.page, 'Sam');
	assert.equal(after.peer, you.id, 'Kim is still under You');
	assert.ok(after.live && after.frames > before.frames, 'and her pictures go on');
});

scene('a voice stays on TURN after the screen moves, and the note names only the mic', async () => {
	const {you} = await trio({mic: true});
	await watches(you.page, 'Sam', 'mic', 'direct');
	await via(you.page, 'Jordan');
	const badge = rowBadge(you.page, 'Sam');
	await badge.waitFor({state: 'visible'});
	await badge.hover();
	await you.page.waitForFunction(() => /Sam's mic is reaching you/.test(
		document.querySelector('#tip')?.textContent || ''));
});
