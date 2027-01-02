// A Roku behind a router that no STUN answer opens, and the site's TURN server as its last
// resort (tv/roku/app/lib/turn.brs). The router gives every place the Roku sends to another
// outside port, so a page can't answer the address a STUN server saw. coturn runs with the
// settings the site's machine gives it, and so only passes between two of its own relay
// addresses: the Roku needs one of its own, and reaches the page's through it.
//
// Needs Linux, root, and coturn: `sudo -E env "PATH=$PATH" npm run test:roku:net`.
const assert = require('node:assert/strict');
const {after, afterEach, before, test} = require('node:test');
const {
	closeAll, create, fakeTabWithSound, join, person, sleep, startServer,
} = require('../../web/e2e/helpers.cjs');
const {until} = require('../helpers.cjs');
const {room: roku} = require('../brs-room.cjs');
const {build, turn} = require('./homes.cjs');

// Keeps a page's connections, so a test can ask which route each settled on.
const kept = () => {
	const Real = window.RTCPeerConnection;
	window.__hywtConnections = [];
	window.RTCPeerConnection = function Kept(settings) {
		const made = new Real(settings);
		window.__hywtConnections.push(made);
		return made;
	};
	window.RTCPeerConnection.prototype = Real.prototype;
};
// The kinds of the two ends of each route a page's connections settled on.
const routes = (page) => page.evaluate(async () => {
	const found = [];
	for (const connection of window.__hywtConnections) {
		if (connection.connectionState !== 'connected') continue;
		const stats = [...(await connection.getStats()).values()];
		const transport = stats.find((each) => each.type === 'transport');
		const pair = transport && stats.find((each) => each.id === transport.selectedCandidatePairId);
		if (!pair) continue;
		const kind = (id) => stats.find((each) => each.id === id).candidateType;
		found.push(`${kind(pair.localCandidateId)}-${kind(pair.remoteCandidateId)}`);
	}
	return found;
});

let net, relay, server, browser, url;
const open = [];
before(async () => {
	net = build();
	relay = await turn();
	// As on the site's machine: coturn is the room's STUN server too.
	server = await startServer({HYWT_BIND_ADDRESS: '0.0.0.0', HYWT_STUN_URLS: relay.stun,
		HYWT_TURN_URLS: relay.url, HYWT_TURN_SECRET_FILE: relay.secretFile});
	url = `http://${net.here}:${new URL(server.url).port}/`;
	browser = await net.browser('a', url);
});
afterEach(async () => {
	for (const thing of open.splice(0)) await (thing.close ? thing.close() : thing.leave());
	net.strict('b', false);
});
after(async () => {
	try {
		await closeAll(browser, server, relay);
	} finally {
		if (net) net.close();
	}
});

// A page in the first home, which shares a tab with sound when asked.
const visit = async (options = {}) => {
	const visitor = await person(browser, options.hash ? `${url}#${options.hash}` : url,
		{...options, init: `(${fakeTabWithSound})();(${kept})();`});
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
const ways = () => `${net.ways('a')}\n${net.ways('b')}`;

test('the router is that strict: a Roku with no relay address gets no picture', async () => {
	net.strict('b');
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const {room, welcome, streams, take} = await watcher(code, {relay: false});
	await until(() => room.current, 15000, 'the keys');
	await ana.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	const got = take(welcome.owner);
	await sleep(12000);
	assert.equal(got.pictures.length, 0, ways());
	// It did ask, and coturn told it the router's address: that alone opens nothing here.
	await room.report();
	assert.match(room.reflexive, new RegExp(` ${net.homes.b.outer.replaceAll('.', '\\.')} \\d+ typ srflx`));
	assert.equal(room.relay, '');
});

test('a Roku behind such a router takes a screen through the TURN server', async () => {
	net.strict('b');
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const {room, welcome, streams, take} = await watcher(code);
	await until(() => room.current, 15000, 'the keys');
	await ana.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 90 && got.sounds.length > 20, 40000, `the stream\n${ways()}`);
	assert.equal(got.watch.state, 'live');
	assert.equal(got.watch.source, welcome.owner);
	assert.equal(got.watch.counts.unopened, 0);
	await room.report();
	// Its relay address is the TURN server's, and both ends say the stream goes by there.
	assert.match(room.relay, new RegExp(` ${net.here.replaceAll('.', '\\.')} \\d+ typ relay`));
	assert.equal(room.ways.get(welcome.owner), 'relayed');
	assert.deepEqual(await routes(ana.page), ['relay-relay']);
});

test('a Roku that joined first offers its relay address, and the stream goes through it', async () => {
	net.strict('b');
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const {room, streams, take} = await watcher(code);
	await until(() => room.current, 15000, 'the keys');
	// Long enough for the relay address to be there before the offer is written.
	await sleep(1500);
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ben.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	assert.ok(streams[0].sharer > room.me);
	const got = take(streams[0].sharer);
	await until(() => got.pictures.length > 60, 40000, `the stream\n${ways()}`);
	assert.equal(got.watch.source, streams[0].sharer);
	await room.report();
	assert.equal(room.ways.get(streams[0].sharer), 'relayed');
	// Ben reaches Ana in his own home, and the Roku by the relay.
	assert.deepEqual((await routes(ben.page)).sort(), ['host-host', 'relay-relay']);
});

test('a relay address the Roku gets after its answer went out is told by itself', async () => {
	net.strict('b');
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	// What the Roku asks the TURN server is lost for its first second in the room, so the
	// address comes a second and a half after it joined.
	const mend = net.cut('b', relay.port);
	let joined;
	try {
		joined = await watcher(code);
		await sleep(1000);
	} finally {
		mend();
	}
	const {room, welcome, streams, take} = joined;
	await until(() => room.current, 15000, 'the keys');
	await ana.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 60, 40000, `the stream\n${ways()}`);
	assert.equal(got.watch.source, welcome.owner);
	await room.report();
	assert.equal(room.ways.get(welcome.owner), 'relayed');
});

test('behind ordinary routers the stream goes directly, though both ends hold a relay address', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const {room, welcome, streams, take} = await watcher(code);
	await until(() => room.current, 15000, 'the keys');
	await ana.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 90, 40000, `the stream\n${ways()}`);
	// Long enough for a relayed way to have been tried and taken, if it were going to be.
	await sleep(3000);
	await room.report();
	assert.match(room.relay, / typ relay/);
	assert.equal(room.ways.get(welcome.owner), 'direct');
	const found = await routes(ana.page);
	assert.equal(found.length, 1);
	assert.doesNotMatch(found[0], /relay/);
});

test('the TURN server takes it when the Roku asks for its relay address and its channel again', async () => {
	net.strict('b');
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	// The app asks again every five minutes and binds again every four. This one does both
	// every six seconds.
	const {room, welcome, streams, take} = await watcher(code, {hurry: {renew: 6000, rebind: 6000}});
	await until(() => room.current, 15000, 'the keys');
	await ana.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 60, 40000, `the stream\n${ways()}`);
	await room.report();
	const address = room.relay;
	assert.equal(room.ways.get(welcome.owner), 'relayed');
	await sleep(20000);
	// A refusal would have cost it the address, or the channel and with it the stream.
	const before = got.pictures.length;
	await until(() => got.pictures.length > before + 60, 10000, 'the stream after asking again');
	await room.report();
	assert.equal(room.relay, address);
	assert.equal(room.ways.get(welcome.owner), 'relayed');
	assert.equal(got.watch.counts.unopened, 0);
});

test('a Roku that leaves a room takes its relay address to the next one', async () => {
	net.strict('b');
	const ana = await visit();
	const first = await create(ana.page, 'Ana');
	const {room, streams, take} = await watcher(first);
	await until(() => room.current, 15000, 'the keys');
	await until(async () => {
		await sleep(100);
		await room.report();
		return room.relay;
	}, 10000, 'a relay address');
	const address = room.relay;
	await room.depart();
	// Long enough for a Roku that gave its address back to have been heard.
	await sleep(2000);
	const ben = await visit();
	const second = await create(ben.page, 'Ben');
	room.current = 0;
	const welcome = await room.join(second);
	await until(() => room.current, 15000, 'the keys');
	await ben.page.click('#tool-screen');
	await until(() => streams.some((stream) => stream.on), 10000, 'the share');
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 60, 40000, `the stream\n${ways()}`);
	await room.report();
	assert.equal(room.relay, address);
	assert.equal(room.ways.get(welcome.owner), 'relayed');
	assert.deepEqual(await routes(ben.page), ['relay-relay']);
});

// The two homes can't reach each other at first, so the stream starts on the relay. Then they
// can. What goes by the relay is counted against the Roku's address, so it has to move.
// `hold` keeps them apart that much longer.
const moves = async (rokuFirst, hold = 0) => {
	const mend = net.part();
	let room, sharer, got, page;
	try {
		const ana = await visit();
		const code = await create(ana.page, 'Ana');
		const joined = await watcher(code);
		room = joined.room;
		await until(() => room.current, 15000, 'the keys');
		page = ana.page;
		if (rokuFirst) {
			await sleep(1500);
			const ben = await visit({hash: code});
			await join(ben.page, 'Ben');
			page = ben.page;
		}
		await page.click('#tool-screen');
		await until(() => joined.streams.length, 10000, 'the share');
		sharer = joined.streams[0].sharer;
		got = joined.take(sharer);
		await until(() => got.pictures.length > 60, 40000, `the stream\n${ways()}`);
		await room.report();
		assert.equal(room.ways.get(sharer), 'relayed');
		assert.ok((await routes(page)).includes('relay-relay'));
		await sleep(hold);
	} finally {
		mend();
	}
	await until(async () => {
		await sleep(300);
		await room.report();
		return room.ways.get(sharer) === 'direct' && !/relay/.test((await routes(page)).join());
	}, 30000, `a direct way\n${ways()}`);
	// The stream went on through the move.
	const before = got.pictures.length;
	await until(() => got.pictures.length > before + 60, 20000, 'the stream after the move');
	assert.equal(got.watch.state, 'live');
	assert.equal(got.watch.source, sharer);
	assert.equal(got.watch.counts.unopened, 0);
};

test('a stream on the relay moves to a direct way once one opens', () => moves(false));

test('and so does one the Roku offered', () => moves(true));

// A page's browser gives up its direct ways after about 20 s. From then on only the Roku's
// own checks, which go on while it is on the relay, find the way that opened.
test('and one that opens after the page stopped looking', () => moves(false, 25000));
