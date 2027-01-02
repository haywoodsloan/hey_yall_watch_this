// The Roku app's room (tv/roku/app/lib/room.brs) when the server can't be reached: it opens
// its socket again and asks for its place back, as a page does (web/js/net/signaling.js),
// and what it plays goes on meanwhile, since a stream comes from its sharer and not through
// the server. Each Roku here reaches the real server through a door a test can shut
// (`door` in helpers.cjs), and the room's other members are real pages.
//
// The simulator is not a Roku, so nothing here says how fast a Roku is.
// Run with `node --test tests/roku/brs-return.test.cjs`.
const assert = require('node:assert/strict');
const {after, afterEach, before, test} = require('node:test');
const {
	closeAll, create, fakeTabWithSound, join, launch, person, sleep, startServer,
} = require('../web/e2e/helpers.cjs');
const {door, until} = require('./helpers.cjs');
const {room: make} = require('./brs-room.cjs');

let server, browser;
const open = [];
before(async () => {
	[server, browser] = await Promise.all([startServer(), launch()]);
});
afterEach(async () => {
	for (const thing of open.splice(0).reverse()) await (thing.close ? thing.close() : thing.leave());
});
after(() => closeAll(browser, server));

const visit = async (options = {}) => {
	const visitor = await person(browser, options.hash ? `${server.url}#${options.hash}`
		: server.url, options);
	open.push(visitor);
	return visitor;
};
// The others in a page's room, as the server told the page of them.
const seen = (page) => page.evaluate(() => window.__hywtTest.room().others()
	.map((member) => ({id: member.id, name: member.name, away: !!member.away})));
// Ana's room with a Roku in it that reaches the server through a door. `share: false`
// leaves her screen unshared, and `lost` is as brs-room.cjs says.
const scene = async ({password = '', share = true, lost = null} = {}) => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	if (password) {
		await ana.page.evaluate((word) => window.__hywtTest.room().setPassword(word), password);
		await until(() => ana.page.evaluate(() => window.__hywtTest.room().locked), 5000, 'the lock');
	}
	const way = await door(Number(new URL(server.url).port));
	open.push(way);
	const streams = [], closed = [];
	const room = await make({url: `${way.url.replace('http', 'ws')}ws`, name: 'Roku', lost,
		onStream: (sharer, kind, on) => streams.push({sharer, kind, on}),
		onClosed: (reason) => closed.push(reason)});
	open.push(room);
	const welcome = await room.join(code, password);
	await until(() => room.current, 5000, 'the keys');
	const take = () => {
		const got = {pictures: 0};
		got.watch = room.watch(welcome.owner, 'screen', {onPicture: () => { got.pictures += 1; }});
		return got;
	};
	let got = null;
	if (share) {
		await ana.page.click('#tool-screen');
		await until(() => streams.length, 10000, 'the share');
		got = take();
		await until(() => got.pictures > 30, 30000, 'the stream');
	}
	return {ana, code, way, room, welcome, streams, closed, got, take};
};
// Whether the stream moves: `count` pictures more within `ms`.
const moving = async (got, count, ms, what) => {
	const from = got.pictures;
	await until(() => got.pictures > from + count, ms, what);
};

test('a Roku that loses the server keeps its picture, and takes its place back', async () => {
	const {ana, way, room, streams, got} = await scene();
	const me = room.me;
	way.shut(true);
	await until(() => room.state !== 'open', 3000, 'the loss');
	// The server holds its place, and tells the others so.
	await until(async () => (await seen(ana.page)).some((member) => member.id === me && member.away),
		5000, 'the page hearing of it');
	await moving(got, 60, 6000, 'the picture, with no server');
	assert.notEqual(room.state, 'open');

	way.shut(false);
	await until(() => room.state === 'open', 8000, 'the return');
	assert.equal(room.me, me);
	assert.equal(room.welcomes, 1, 'the same place, not a new one');
	assert.equal(room.losses, 1);
	await until(async () => (await seen(ana.page)).some((member) => member.id === me && !member.away),
		5000, 'the page seeing it back');
	await moving(got, 60, 6000, 'the picture, after it');
	assert.deepEqual(streams, [{sharer: room.owner, kind: 'screen', on: true}]);
	assert.equal(got.watch.counts.unopened, 0);
	assert.equal(got.watch.state, 'live');
});

test('a Roku learns as it returns what it missed: the keys, who left, and what is shared', async () => {
	const {ana, code, way, room, streams} = await scene({share: false});
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await until(() => room.members.size === 3, 5000, 'Ben');
	const before = room.current;
	way.shut(true);
	await until(() => room.state !== 'open', 3000, 'the loss');
	// Someone leaves, so the owner makes a new key. Its box for the Roku goes nowhere, and
	// neither does word of the screen she shares then.
	await ben.page.click('#room-leave');
	await until(async () => (await seen(ana.page)).length === 1, 5000, 'Ben leaving');
	await ana.page.click('#tool-screen');
	await sleep(1500);
	assert.equal(room.current, before);
	assert.deepEqual(streams, []);

	way.shut(false);
	await until(() => room.state === 'open', 8000, 'the return');
	// Nothing plays, so no stream that fails to open would ever say the keys are old.
	await until(() => room.current !== before, 5000, 'the new key');
	// The welcome says what else it missed: who left, and what is shared now.
	assert.equal(room.members.size, 2);
	await until(() => streams.length, 5000, 'the share, told as it returned');
	assert.deepEqual(streams, [{sharer: room.owner, kind: 'screen', on: true}]);
});

test('a Roku whose socket goes silent gives it up and takes its place back', async () => {
	const {way, room, got} = await scene();
	const me = room.me, at = Date.now();
	way.hush();
	await until(() => room.state !== 'open', 14000, 'the loss');
	// Ten seconds of silence, as the site's pages wait.
	assert.ok(Date.now() - at > 9000, `gave it up after ${Date.now() - at} ms`);
	await until(() => room.state === 'open', 8000, 'the return');
	assert.equal(room.me, me);
	assert.equal(room.welcomes, 1);
	await moving(got, 60, 6000, 'the picture');
	assert.equal(got.watch.counts.unopened, 0);
});

test('a Roku away longer than the server keeps its place joins again as someone new', async () => {
	const {ana, way, room, streams, take} = await scene({password: 'k7m4q-x9p2w'});
	const me = room.me;
	way.shut(true);
	await until(() => room.state !== 'open', 3000, 'the loss');
	// The server lets the place go after half a minute.
	await until(async () => (await seen(ana.page)).length === 0, 40000, 'the place let go');
	way.shut(false);
	await until(() => room.welcomes === 2, 10000, 'the new place');
	assert.notEqual(room.me, me);
	assert.equal(room.state, 'open');
	// The old place's stream ended, and the new place's began, a moment after its welcome.
	await until(() => streams.length === 3, 5000, 'the share, told to the new place');
	assert.deepEqual(streams.map((stream) => stream.on), [true, false, true]);
	await until(() => room.current, 5000, 'the keys, by the password it joined with');
	const got = take();
	await moving(got, 60, 30000, 'the stream again');
	assert.equal(got.watch.counts.unopened, 0);
	assert.deepEqual((await seen(ana.page)).map((member) => member.name), ['Roku']);
});

test('a Roku that returns to a server without its room is told so', async () => {
	const {way, room, closed} = await scene({share: false});
	// The server started again: the same address, and no rooms.
	const next = await startServer();
	open.push({close: () => next.stop()});
	way.aim(Number(new URL(next.url).port));
	way.cut();
	await until(() => closed.length, 8000, 'the end');
	assert.deepEqual(closed, ['room_not_found']);
	assert.equal(room.state, 'closed');
});

test('a Roku gives its room up when the server stays away', async () => {
	const {way, room, closed, got} = await scene({lost: {gone: 3000}});
	way.shut(true);
	await until(() => closed.length, 10000, 'the end');
	assert.deepEqual(closed, ['unreachable']);
	assert.equal(room.state, 'closed');
	assert.equal(got.watch.state, 'stopped');
});
