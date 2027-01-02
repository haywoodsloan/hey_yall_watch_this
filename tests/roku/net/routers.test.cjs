// A Roku in one home and a page in another, each behind a router of its own (homes.cjs), with
// the room server and a STUN server on the internet between them. Neither can name the
// other's computer, so a connection forms only where each learns the other's address from
// outside and both send to it.
//
// Needs Linux and root: `sudo -E env "PATH=$PATH" npm run test:roku:net`.
const assert = require('node:assert/strict');
const {after, afterEach, before, test} = require('node:test');
const {
	closeAll, create, fakeTabWithSound, join, person, sleep, startServer,
} = require('../../web/e2e/helpers.cjs');
const {until} = require('../helpers.cjs');
const {room: roku} = require('../brs-room.cjs');
const {build, stun} = require('./homes.cjs');

let net, finder, server, browser, url;
const open = [];
before(async () => {
	net = build();
	finder = await stun();
	server = await startServer({HYWT_BIND_ADDRESS: '0.0.0.0', HYWT_STUN_URLS: finder.url});
	url = `http://${net.here}:${new URL(server.url).port}/`;
	browser = await net.browser('a', url);
});
afterEach(async () => {
	for (const thing of open.splice(0)) await (thing.close ? thing.close() : thing.leave());
});
after(async () => {
	try {
		await closeAll(browser, server, finder);
	} finally {
		if (net) net.close();
	}
});

// A page in the first home.
const visit = async (options = {}) => {
	const visitor = await person(browser, options.hash ? `${url}#${options.hash}` : url, options);
	open.push(visitor);
	return visitor;
};
// A Roku in the second home, in room `code`.
const watcher = async (code, options = {}) => {
	const streams = [], room = await roku({url: `${url.replace('http', 'ws')}ws`, name: 'Roku',
		onStream: (sharer, kind, on) => streams.push({sharer, kind, on}), home: net.roku('b'),
		...options});
	open.push(room);
	const welcome = await room.join(code);
	const take = (sharer) => {
		const got = {pictures: [], sounds: []};
		got.watch = room.watch(sharer, 'screen', {onPicture: (picture) => got.pictures.push(picture),
			onSound: (sound) => got.sounds.push(sound)});
		return got;
	};
	return {room, welcome, streams, take};
};

test('the homes are real: a Roku that never asks its address from outside gets no picture', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const {room, welcome, streams, take} = await watcher(code, {seek: false});
	await until(() => room.current, 15000, 'the keys');
	await ana.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	const got = take(welcome.owner);
	await sleep(12000);
	assert.equal(got.pictures.length, 0, net.ways('b'));
});

test('a Roku in one home takes a screen shared from another home', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const asked = finder.asked.length;
	const {room, welcome, streams, take} = await watcher(code);
	await until(() => room.current, 15000, 'the keys');
	await ana.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 90 && got.sounds.length > 20, 40000,
		`the stream\n${net.ways('a')}\n${net.ways('b')}`);
	assert.equal(got.watch.state, 'live');
	assert.equal(got.watch.source, welcome.owner);
	assert.equal(got.watch.counts.unopened, 0);
	// The Roku asked from behind its router, which is the address the server saw.
	assert.ok(finder.asked.slice(asked).some((from) => from.startsWith(`${net.homes.b.outer}:`)),
		`asked from ${finder.asked.slice(asked).join(', ')}`);
});

test('a Roku that joined first offers someone in another home the connection, with its address in it', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const {room, streams, take} = await watcher(code);
	await until(() => room.current, 15000, 'the keys');
	// Long enough for the answer to be there before the offer is written.
	await sleep(1500);
	const ben = await visit({hash: code, init: fakeTabWithSound});
	await join(ben.page, 'Ben');
	await ben.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	assert.ok(streams[0].sharer > room.me);
	const got = take(streams[0].sharer);
	await until(() => got.pictures.length > 60, 40000,
		`the stream\n${net.ways('a')}\n${net.ways('b')}`);
	assert.equal(got.watch.source, streams[0].sharer);
});

test('an address the Roku learns after its answer went out is told by itself', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	// Two lost requests: the answer comes a second and a half after the Roku joined.
	finder.deaf(net.homes.b.outer, 2);
	const {room, welcome, streams, take} = await watcher(code);
	await until(() => room.current, 15000, 'the keys');
	await ana.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 60, 40000,
		`the stream\n${net.ways('a')}\n${net.ways('b')}`);
	assert.equal(got.watch.source, welcome.owner);
});
