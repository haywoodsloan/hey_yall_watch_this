// A network that goes away for some seconds, or loses packets, under real pages: what the people
// at the other end see and hear of it. Every limit here lies between what the page did before it
// learned to ride a cut out (Dec 21) and what it has done since; the figures are beside each.
// Run with `sudo -E env "PATH=$PATH" npm run test:net` (net.cjs says what it needs).

const assert = require('node:assert/strict');
const {after, afterEach, before, test} = require('node:test');
const { pickLevel,closeAll, create, fakeMic, fakeTabWithSound, join, person, sleep, startServer, watches} =
	require('../e2e/helpers.cjs');
const {backAfter, everyoneElse, follow, home, stops, story} = require('./net.cjs');

let server, others, house;
const open = [];
before(async () => {
	server = await startServer({HYWT_BIND_ADDRESS: '0.0.0.0'});
	house = await home(server.url);
	others = await everyoneElse();
});
afterEach(async () => {
	house.mend();
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
});
after(() => closeAll(house, others, server));

// What a cut does to a picture is judged here, not by the recorder.
const rough = ['freeze'];
const talker = `(${fakeTabWithSound})();(${fakeMic})();`;
// Ana shares and talks to Ben and Cy, all of them directly connected. `away` is who is in the home.
const room = async (away) => {
	const visit = async (name, code = '', init = '') => {
		const [browser, url] = name === away ? [house.browser, house.address] : [others, server.url];
		const visitor = await person(browser, code ? `${url}#${code}` : url, {init, rough});
		open.push(visitor);
		return visitor;
	};
	const ana = await visit('Ana', '', talker);
	const code = await create(ana.page, 'Ana');
	await pickLevel(ana.page, 'off');
	await ana.page.click('#tool-mic');
	await ana.page.click('#tool-screen');
	const viewers = [];
	for (const name of ['Ben', 'Cy']) {
		const viewer = await visit(name, code);
		await join(viewer.page, name);
		viewers.push({name, page: viewer.page});
	}
	for (const {page} of viewers) {
		await watches(page, 'Ana', 'screen', 'direct');
		await watches(page, 'Ana', 'mic', 'direct');
		await follow(page, 'Ana');
	}
	await sleep(4000);
	return {ana, viewers};
};
// The links of what Ana shares: a share that started over has another.
const shares = (page) => page.evaluate(() =>
	[...window.__hywtTest.room().streams.shares.values()].map((share) => share.link));
const said = (name, what, value) => console.log(`${name}: ${what} ${value.toFixed(1)} s`);

test('the sharer\'s network goes away for 8 seconds: pictures and voice are back at once', async () => {
	const {ana, viewers} = await room('Ana');
	const [before, from] = [await shares(ana.page), Date.now()];
	house.cut();
	await sleep(8000);
	house.mend();
	const back = Date.now();
	await sleep(12000);
	assert.deepEqual(await shares(ana.page), before, 'nothing she shares started over');
	for (const {name, page} of viewers) {
		const [screen, voice] = [await story(page, 'screen', from), await story(page, 'mic', from)];
		said(name, 'pictures back after', backAfter(screen, back));
		said(name, 'voice back after', backAfter(voice, back));
		assert.deepEqual([screen.links, screen.paths], [1, ['direct']], 'the same direct watch');
		assert.deepEqual([voice.links, voice.paths], [1, ['direct']]);
		// 7.6 to 8.0 s before, 1.1 to 2.1 s since.
		assert.ok(backAfter(screen, back) < 4, 'pictures again within 4 seconds');
		// 6.7 s before, 0.1 to 0.9 s since.
		assert.ok(backAfter(voice, back) < 3, 'the voice again within 3 seconds');
	}
});

test('a viewer\'s network goes away for 14 seconds: they come back to the direct route', async () => {
	const {viewers: [ben, cy]} = await room('Ben');
	const from = Date.now();
	house.cut();
	await sleep(14000);
	house.mend();
	const back = Date.now();
	await sleep(14000);
	const [screen, voice] = [await story(ben.page, 'screen', from), await story(ben.page, 'mic', from)];
	said('Ben', 'pictures back after', backAfter(screen, back));
	said('Ben', 'voice back after', backAfter(voice, back));
	// At last through the server's relay before; direct since.
	assert.deepEqual(screen.paths, ['direct'], 'never on the relay');
	assert.deepEqual(voice.paths, ['direct']);
	// 4.6 to 4.9 s before, 0.5 s since.
	assert.ok(backAfter(screen, back) < 4, 'pictures again within 4 seconds');
	assert.ok(backAfter(voice, back) < 4, 'the voice too');
	// Ben's trouble is nobody else's.
	const other = await story(cy.page, 'screen', from);
	assert.deepEqual(stops(other, from, 1), [], 'Cy saw nothing of it');
});

test('a talker who loses three packets in ten is still heard without a gap', async () => {
	const {viewers} = await room('Ana');
	const from = Date.now();
	house.lose(0.3);
	await sleep(10000);
	house.mend();
	for (const {name, page} of viewers) {
		const voice = await story(page, 'mic', from);
		const gaps = stops(voice, from, 0.2);
		said(name, 'longest silence', Math.max(0, ...gaps));
		assert.ok(gaps.every((gap) => gap < 1), `silent for ${gaps.join(', ')} seconds`);
	}
});
