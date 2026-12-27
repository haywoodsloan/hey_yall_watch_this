// A slow upload under real pages: what a person sharing a game over a home connection that
// cannot carry it at its best costs those who watch. The first half minute is what friends
// noticed (Dec 22 and 23): a picture that stood still for seconds until the page had found out
// what the upload carries. Run with `sudo -E env "PATH=$PATH" npm run test:net` (net.cjs says
// what it needs).

const assert = require('node:assert/strict');
const {after, afterEach, before, test} = require('node:test');
const {closeAll, create, fakeGame, join, person, sleep, startServer, watching} =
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
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
});
after(() => closeAll(house, others, server));

// Ana, at home, shares a game with `names`, who are in the room already, and everyone is followed
// for `seconds` from the moment she has picked it.
const share = async (names, seconds) => {
	const ana = await person(house.browser, house.address, {init: fakeGame, rough: ['freeze']});
	open.push(ana);
	const code = await create(ana.page, 'Ana');
	const viewers = [];
	for (const name of names) {
		const visitor = await person(others, `${server.url}#${code}`, {rough: ['freeze']});
		open.push(visitor);
		await join(visitor.page, name);
		await follow(visitor.page, 'Ana');
		viewers.push({name, page: visitor.page});
	}
	await sleep(3000);
	await ana.page.click('#tool-screen');
	await sleep(2000);
	const from = Date.now();
	await sleep(seconds * 1000);
	return Promise.all(viewers.map(async ({name, page}) => {
		const screen = await story(page, 'screen', from);
		const still = stops(screen, from, 0.5);
		const seen = {name, first: backAfter(screen, from), longest: Math.max(0, ...still),
			still: still.reduce((sum, gap) => sum + gap, 0),
			path: (await watching(page, 'Ana')).path};
		console.log(`${name}: first picture ${seen.first.toFixed(1)} s, stood still ${
			seen.still.toFixed(1)} s in all, ${seen.longest.toFixed(1)} s at most, ${screen.paths.join(', ')}`);
		return seen;
	}));
};

test('sharing on an upload of 3 Mbit/s: friends see it without long stops from the start', async () => {
	house.upload(3);
	for (const {name, still, path} of await share(['Ben', 'Cy'], 15)) {
		// 6.0 to 6.9 s before a page checked its upload, 0.5 to 0.9 s since.
		assert.ok(still < 3.5, `${name}'s picture stood still for ${still.toFixed(1)} s in all`);
		assert.notEqual(path, 'relay', `${name} does not end up on the server's relay`);
	}
});

test('four friends on an upload of 8 Mbit/s: nobody is served who does not fit', async () => {
	house.upload(8);
	for (const {name, longest, path} of await share(['Ben', 'Cy', 'Dee', 'Eve'], 15)) {
		// 3.1 to 3.4 s before a page checked its upload, 0.6 to 1.0 s since.
		assert.ok(longest < 2.5, `${name}'s picture stood still for ${longest.toFixed(1)} s`);
		assert.notEqual(path, 'relay', `${name} does not end up on the server's relay`);
	}
});
