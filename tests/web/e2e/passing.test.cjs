// Who a stream comes from as people come and go: a full sharer's viewer passing the stream on,
// a viewer cut off from the sharer watching through another, everything two people share riding
// one connection, someone leaving, the owner leaving, making someone else the owner, or
// removing someone, and a dropped connection taking its place back. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const util = require('node:util');
const {
	create, join, launch, person, pictured, room, sleep, startServer, watches, watching,
} = require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};
const done = async () => {
	const errors = open.flatMap((visitor) => visitor.errors);
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	assert.deepEqual(errors, [], 'no page threw');
};
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		await done();
	}
});

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

// Resolves once a page has said `text` in a toast.
const says = (page, text) => page.locator('#toasts .toast', {hasText: text}).waitFor();

// The red "Relayed" badges a page shows now, by their text.
const relayBadges = (page, selector = '.relay-badge') =>
	page.locator(`${selector}:not([hidden])`).allTextContents();

scene('when someone leaves, the keys change and the stream carries on', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await watches(cy.page, 'Ana');
	const epoch = () => room(ben.page, () => window.__hywtTest.room().keys.epoch);
	const before = await epoch();
	await cy.page.click('#room-leave');
	await ben.page.waitForFunction((was) => window.__hywtTest.room().keys.epoch > was, before);
	// The share moves to the new key a moment later; pictures keep arriving and opening.
	await sleep(2500);
	const then = await watching(ben.page, 'Ana');
	await sleep(1500);
	const now = await watching(ben.page, 'Ana');
	assert.ok(now.live && now.frames > then.frames, 'pictures still arrive');
	assert.equal(now.unopened, 0);
});

scene('people leaving together cost those who stay no picture', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await ben.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await watches(ana.page, 'Ben');
	// Each new key takes a while to reach Ben, as over a slower network: he goes on sharing under
	// a key that Ana's page, which makes them, has already let go.
	await ben.page.evaluate(() => {
		const {net} = window.__hywtTest.room(), take = net.onMessage;
		net.onMessage = (message) => (message.type === 'key' ? setTimeout(() => take(message), 200)
			: take(message));
	});
	// What the owner's page does as three people leave: more keys than are kept, all before the
	// share has moved to the first.
	const epoch = () => room(ben.page, () => window.__hywtTest.room().keys.epoch);
	const look = () => Promise.all([watching(ben.page, 'Ana'), watching(ana.page, 'Ben')]);
	const [before, then] = [await epoch(), await look()];
	await ana.page.evaluate(async () => {
		const room = window.__hywtTest.room();
		for (let i = 0; i < 3; i++) {
			room.keys.roster(room.me, room.others(), [], true);
			await new Promise((resolve) => setTimeout(resolve, 300));
		}
	});
	await sleep(2500);
	assert.equal(await epoch(), before + 3);
	for (const [i, now] of (await look()).entries()) {
		assert.ok(now.live && now.frames > then[i].frames, 'pictures still arrive');
		assert.equal(now.unopened, then[i].unopened);
	}
});

scene('a share that starts as someone leaves opens for everyone from its first picture', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ben.page.waitForFunction(() => window.__hywtTest.room().keys.ready);
	// The key made as someone left takes a second to reach Ben, and Ana shares meanwhile.
	await ben.page.evaluate(() => {
		const {net} = window.__hywtTest.room(), take = net.onMessage;
		net.onMessage = (message) => (message.type === 'key' ? setTimeout(() => take(message), 1000)
			: take(message));
	});
	await ana.page.evaluate(() => {
		const room = window.__hywtTest.room();
		room.keys.roster(room.me, room.others(), [], true);
	});
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await sleep(2000);
	const now = await watching(ben.page, 'Ana');
	assert.ok(now.live && now.frames > 5);
	assert.equal(now.unopened, 0);
});

scene('when the owner leaves, the next person owns the room and lets others in', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ben.page.click('#tool-screen');
	await watches(ana.page, 'Ben');
	await ana.page.click('#room-leave');
	await ben.page.waitForSelector('#room-lock:not([hidden])');
	const cy = await visit({hash: code});
	assert.equal(await join(cy.page, 'Cy'), '');
	await watches(cy.page, 'Ben');
	assert.ok(await pictured(cy.page, 'Ben'));
});

scene('an owner makes someone else the owner, and the streams and the keys carry on', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await watches(cy.page, 'Ana');
	// Only the owner has the way to do it, on everyone's row but their own.
	const ways = (page) => page.locator('.person-hand:not([hidden])').evaluateAll((buttons) =>
		buttons.map((button) => button.title));
	assert.deepEqual(await ways(ana.page), ['Make Ben the room owner', 'Make Cy the room owner']);
	assert.deepEqual(await ways(ben.page), []);
	const epoch = () => room(cy.page, () => window.__hywtTest.room().keys.epoch);
	const [then, held] = [await watching(cy.page, 'Ana'), await epoch()];
	await ana.page.click('[aria-label="Make Ben the room owner"]');
	await ana.page.click('#owner-save');
	await Promise.all([says(ana.page, 'Ben is the room owner now.'),
		says(ben.page, 'Ana made you the room owner. You can set its password now.'),
		says(cy.page, 'Ana made Ben the room owner.')]);
	assert.ok(!(await ana.page.isVisible('#owner-dialog')));
	assert.ok(!(await ana.page.isVisible('#room-lock')), 'the password is no longer Ana\'s');
	assert.ok(await ben.page.isVisible('#room-lock'));
	assert.deepEqual(await ways(ana.page), []);
	assert.deepEqual(await ways(ben.page), ['Make Ana the room owner', 'Make Cy the room owner']);
	for (const {page} of [ana, ben, cy]) {
		assert.deepEqual(await page.locator('.person', {has: page.locator('.owner')})
			.locator('.person-name').allTextContents(), [page === ben.page ? 'Ben (you)' : 'Ben']);
	}
	// Nobody's picture stopped for it, and no key changed.
	await sleep(1500);
	const now = await watching(cy.page, 'Ana');
	assert.ok(now.live && now.frames > then.frames, 'pictures still arrive');
	assert.equal(now.unopened, 0);
	assert.equal(await epoch(), held);
	// Ben sets the password, and lets in whoever knows it, to a stream that opens.
	await ben.page.click('#room-lock');
	await ben.page.fill('#password-input', 'correct horse');
	await ben.page.click('#password-save');
	await ana.page.waitForFunction(() =>
		document.getElementById('room-lock-text').textContent === 'Password protected');
	const dee = await visit({hash: code});
	assert.equal(await join(dee.page, 'Dee'), 'password');
	assert.equal(await join(dee.page, 'Dee', {password: 'correct horse'}), '');
	await watches(dee.page, 'Ana');
	assert.ok(await pictured(dee.page, 'Ana'));
	// Ben changes the keys when someone leaves, and the room is Ana's again once he does. The
	// share moves to the password's key first: 'people leaving together' is a scene of its own.
	await sleep(1500);
	const before = await epoch();
	await dee.page.click('#room-leave');
	await cy.page.waitForFunction((was) => window.__hywtTest.room().keys.epoch > was, before);
	await ben.page.click('#room-leave');
	await ana.page.waitForFunction(() => !document.getElementById('room-lock').disabled);
	assert.deepEqual(await ways(ana.page), ['Make Cy the room owner']);
	// Pictures under the newest key open too, however long a busy machine takes to show them.
	await sleep(2500);
	const last = await watching(cy.page, 'Ana');
	await cy.page.waitForFunction((shown) =>
		[...window.__hywtTest.room().streams.watchers.values()][0].stats.frames > shown + 10,
	last.frames);
	assert.equal((await watching(cy.page, 'Ana')).unopened, 0);
});

// The owner's page removes `name`, saying yes to the question.
const remove = async (page, name) => {
	await page.click(`[aria-label="Remove ${name} from the room"]`);
	await page.click('#kick-save');
};

scene('an owner removes someone, who cannot come back, and the streams and keys carry on', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await watches(cy.page, 'Ana');
	// Ben talks and writes, so there is something of his to end.
	await ben.page.click('#tool-mic');
	await watches(cy.page, 'Ben', 'mic');
	await ben.page.evaluate(() => {
		const room = window.__hywtTest.room();
		window.kept = {mic: room.mic, room};
		room.chat.send('hello');
	});
	await cy.page.locator('#chat-list', {hasText: 'hello'}).waitFor();
	const stored = () => ben.page.evaluate((key) => localStorage.getItem(key),
		`hywt.chat.v1.${code}`);
	await ben.page.waitForFunction((key) => localStorage.getItem(key), `hywt.chat.v1.${code}`);
	const epoch = () => room(cy.page, () => window.__hywtTest.room().keys.epoch);
	const held = await epoch();
	const benId = await room(ben.page, () => window.__hywtTest.room().me);
	const connected = (page) => page.evaluate(async (id) => {
		const {engine} = await import('/js/engine/index.js');
		return [...engine.peers.connected()].includes(id);
	}, benId);
	assert.ok(await connected(ana.page));
	await remove(ana.page, 'Ben');
	await Promise.all([says(ana.page, 'You removed Ben from the room.'),
		says(cy.page, 'Ana removed Ben from the room.')]);
	assert.ok(!(await ana.page.isVisible('#kick-dialog')));
	// Ben is back on the front page and told why, with nothing of the room left there.
	await ben.page.waitForSelector('#lobby:not([hidden])');
	assert.equal(await ben.page.textContent('#lobby-error'),
		'The room owner removed you from the room.');
	assert.equal(await ben.page.evaluate(() => location.hash), '');
	assert.equal(await ben.page.inputValue('#lobby-code'), '');
	assert.equal(await stored(), null);
	assert.deepEqual(await ben.page.evaluate(() => {
		const {mic, room} = window.kept;
		return {stopped: mic.stopped, mic: room.mic, watchers: room.streams.watchers.size,
			state: room.net.state};
	}), {stopped: true, mic: null, watchers: 0, state: 'closed'});
	// Nobody keeps a connection to him, and what is shared from now on is under a new key.
	for (const {page} of [ana, cy]) {
		assert.deepEqual(await page.locator('.person-name').allTextContents(),
			page === ana.page ? ['Ana (you)', 'Cy'] : ['Cy (you)', 'Ana']);
		assert.ok(!(await connected(page)));
	}
	await cy.page.waitForFunction((was) => window.__hywtTest.room().keys.epoch > was, held);
	// His page does not come back by itself, and by the link it is turned away, reloaded or not.
	await sleep(1500);
	assert.ok(await ben.page.isVisible('#lobby'));
	const refused = 'The room owner removed you, or someone on your network, from that room, so you '
		+ 'cannot join it again.';
	assert.equal(await join(ben.page, 'Ben', {code}), refused);
	await ben.page.goto(`${server.url}#${code}`);
	await ben.page.reload();
	await ben.page.locator('#lobby-error', {hasText: refused}).waitFor();
	assert.deepEqual(await ana.page.locator('.person-name').allTextContents(), ['Ana (you)', 'Cy']);
	// Cy still gets pictures, under the new key too.
	const then = await watching(cy.page, 'Ana');
	await cy.page.waitForFunction((shown) =>
		[...window.__hywtTest.room().streams.watchers.values()][0].stats.frames > shown + 10,
	then.frames);
	assert.equal((await watching(cy.page, 'Ana')).unopened, 0);
	// Anyone else may still join.
	const dee = await visit({hash: code});
	assert.equal(await join(dee.page, 'Dee'), '');
});

scene('someone removed who shares a network with a person still there can come back', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const home = {hash: code, address: '10.9.9.9'};
	const ben = await visit(home), cy = await visit(home);
	await join(ben.page, 'Ben');
	await join(cy.page, 'Cy');
	await remove(ana.page, 'Ben');
	await ben.page.locator('#lobby-error', {hasText: 'removed you from the room'}).waitFor();
	// Cy, whom the server cannot tell from Ben, may reload; and so Ben may join.
	await cy.page.reload();
	await cy.page.waitForSelector('#room:not([hidden])');
	assert.equal(await join(ben.page, 'Ben', {code}), '');
	// Once Cy has left, Ben has the network to himself, and is out for good.
	await cy.page.click('#room-leave');
	await ana.page.locator('.person', {hasText: 'Cy'}).waitFor({state: 'detached'});
	// His page never hears why its connection ended, comes back for its place, and learns it then.
	await room(ben.page, () => { window.__hywtTest.room().net.socket.onmessage = null; });
	await remove(ana.page, 'Ben');
	await ben.page.locator('#lobby-error', {hasText: 'cannot join it again'}).waitFor();
	assert.equal(await ben.page.evaluate(() => location.hash), '');
	assert.equal(await ben.page.inputValue('#lobby-code'), '');
	assert.match(await join(ben.page, 'Ben', {code}), /cannot join it again/);
});

scene('a full sharer passes viewers on: one viewer forwards the stream to the next', async () => {
	const limit = () => { window.__hywtMediaDirectLimit = 1; };
	const ana = await visit({init: limit});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code, init: limit});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	const cy = await visit({hash: code, init: limit});
	await join(cy.page, 'Cy');
	const watch = await watches(cy.page, 'Ana', 'screen', 'forwarded');
	const benId = await room(ben.page, () => window.__hywtTest.room().me);
	assert.equal(watch.peer, benId, 'Cy watches through Ben');
	assert.ok(await pictured(cy.page, 'Ana'));
	// The sharer counts everyone the stream reaches, not only the viewers it serves itself.
	await ana.page.waitForFunction(() => /2 people watching/.test(
		document.querySelector('.tile.mine').textContent));
	// The forwarder leaves: its viewer moves to another source and keeps its picture.
	await ben.page.click('#room-leave');
	await sleep(3000);
	const then = await watching(cy.page, 'Ana');
	await sleep(2000);
	const now = await watching(cy.page, 'Ana');
	assert.ok(now.live && now.frames > then.frames, 'pictures still arrive');
});

// Counts the WebRTC connections a page makes.
const countConnections = () => {
	const Real = window.RTCPeerConnection;
	window.__hywtConnections = 0;
	window.RTCPeerConnection = class extends Real {
		constructor(...given) {
			super(...given);
			window.__hywtConnections++;
		}
	};
};
// The connections a page holds to other members now, and the streams on each.
const connections = (page) => page.evaluate(async () => {
	const peers = await import('/js/engine/peers.js');
	return {made: window.__hywtConnections, held: peers.held().map((pair) =>
		({...pair, channels: pair.channels.sort()}))};
});
// Each stream's channel and its sound lane (lane.js), which a direct viewer opens beside it on
// the same connection a moment after the stream's channel.
// A stream's own channel, its sound lane, and for a screen its picture lane.
const withLanes = (labels) => labels.flatMap((label) => [label, `${label}:sound`,
	...(label.endsWith(':screen') ? [`${label}:pictures`] : [])]).sort();
// The connections once `want` (as `connections` gives them) or 5 seconds have passed.
const connectionsSettle = async (page, want) => {
	const until = Date.now() + 5000;
	let now = await connections(page);
	while (Date.now() < until && !util.isDeepStrictEqual(now, want)) {
		await sleep(100);
		now = await connections(page);
	}
	return now;
};

scene('everything two people share with each other rides one connection', async () => {
	const ana = await visit({init: countConnections});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: countConnections});
	await join(ben.page, 'Ben');
	const [anaId, benId] = await Promise.all([ana, ben].map((each) =>
		room(each.page, () => window.__hywtTest.room().me)));
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	const first = {made: 1, held: [
		{id: anaId, state: 'open', channels: withLanes([`${anaId}:screen`])}]};
	assert.deepEqual(await connectionsSettle(ben.page, first), first);
	// Three more streams between the two, in both directions: no connection is added.
	await ana.page.click('#tool-mic');
	await ben.page.click('#tool-screen');
	await ben.page.click('#tool-mic');
	await watches(ben.page, 'Ana', 'mic', 'direct');
	await watches(ana.page, 'Ben', 'screen', 'direct');
	await watches(ana.page, 'Ben', 'mic', 'direct');
	// `screens` is the channel their pages plan both screens on (screens.js), while both share.
	const all = [...withLanes([`${anaId}:mic`, `${anaId}:screen`, `${benId}:mic`,
		`${benId}:screen`]), 'screens'];
	const fromAna = {made: 1, held: [{id: benId, state: 'open', channels: all}]};
	const fromBen = {made: 1, held: [{id: anaId, state: 'open', channels: all}]};
	assert.deepEqual(await connectionsSettle(ana.page, fromAna), fromAna);
	assert.deepEqual(await connectionsSettle(ben.page, fromBen), fromBen);
	// One stream ending leaves the others, and their connection, as they were.
	await ben.page.click('#tool-screen');
	await ana.page.waitForFunction(() => document.querySelectorAll('.tile').length === 1);
	const then = await watching(ben.page, 'Ana');
	await sleep(1500);
	const now = await watching(ben.page, 'Ana');
	assert.ok(now.live && now.frames > then.frames, 'the other screen still arrives');
	const left = {made: 1, held: [{id: benId, state: 'open',
		channels: all.filter((label) => !label.startsWith(`${benId}:screen`)
			&& label !== 'screens')}]};
	assert.deepEqual((await connectionsSettle(ana.page, left)).held, left.held);
});

scene('a viewer that cannot connect to the sharer watches through another viewer', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code, rough: ['start']});
	await join(cy.page, 'Cy');
	const [anaId, benId] = await Promise.all([ana, ben].map((each) =>
		room(each.page, () => window.__hywtTest.room().me)));
	// Nothing gets through between Cy and Ana but the server.
	await cy.page.evaluate((id) => { window.__hywtMediaNoRoute = [id]; }, anaId);
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	// Once the connection to Ana is given up, Cy asks her who else has the stream.
	await cy.page.waitForFunction(([who]) => {
		const watcher = window.__hywtTest.room().streams.watchers.get(`${who}:screen`);
		return watcher && watcher.live && watcher.path === 'forwarded' && watcher.stats.frames > 5;
	}, [anaId], {timeout: 30000});
	const watch = await watching(cy.page, 'Ana');
	assert.equal(watch.peer, benId, 'Cy watches through Ben');
	assert.ok(await pictured(cy.page, 'Ana'));
	assert.deepEqual(await relayBadges(cy.page), [], 'the server relays nothing');
	const held = (await connections(cy.page)).held;
	assert.deepEqual(held.map((pair) => pair.id), [benId], 'and Cy holds no connection to Ana');
});

scene('a dropped connection takes its place back without losing the room', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	const me = await room(ben.page, () => window.__hywtTest.room().me);
	await room(ben.page, () => window.__hywtTest.room().net.socket.close());
	await ben.page.waitForFunction(() => window.__hywtTest.room().connection === 'reconnecting');
	await ben.page.waitForFunction(() => window.__hywtTest.room().connection === 'open');
	assert.equal(await room(ben.page, () => window.__hywtTest.room().me), me);
	const then = await watching(ben.page, 'Ana');
	await sleep(1500);
	const now = await watching(ben.page, 'Ana');
	assert.ok(now.live && now.frames > then.frames, 'the stream never stopped');
	assert.equal(await ana.page.locator('.person').count(), 2);
});
