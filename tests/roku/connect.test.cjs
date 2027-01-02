// The Roku's side of a pair connection, against real Chromium: the stand-in (`tv/roku/ref`)
// finds the route, makes the DTLS handshake as the client, and carries data channels, as the
// BrightScript in the app must. Run with `node --test tests/roku/connect.test.cjs`.
const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {launch, load, mark, open, poured, roughen, trickle, until} = require('./helpers.cjs');

// The site gives a pair this long to connect (`CONNECT_MS` in peers.js).
const CONNECT_MS = 7000;
let browser, plain, Peer, CBC_SHA, GCM;

before(async () => {
	({Peer} = await load('peer.mjs'));
	({CBC_SHA, GCM} = await load('dtls.mjs'));
	[browser, plain] = await Promise.all([launch(), launch(true)]);
});
// A test that fails leaves its stand-in open, which would keep this file from ending.
const peers = new Set();
after(() => {
	for (const peer of peers) peer.close();
	return Promise.all([browser.close(), plain.close()]);
});

// A stand-in and a page, connected: the page offers unless `offers` says the stand-in does.
// Returns them with the stand-in's view of the channels the page opened.
const pair = async ({offers = false, suites, rough, from = browser} = {}) => {
	const page = await open(from), theirs = new Map(), waiting = new Map();
	const peer = new Peer({suites, onChannel: (channel) => {
		channel.heard = [];
		channel.onmessage = (message) => channel.heard.push(message);
		theirs.set(channel.label, channel);
		if (waiting.has(channel.label)) waiting.get(channel.label)(channel);
	}});
	peers.add(peer);
	await peer.listen();
	const counts = rough ? roughen(peer, rough) : null;
	const started = Date.now();
	if (offers) peer.accept(await page.evaluate((sdp) => window.rig.answer(sdp), peer.offer()));
	else {
		const answer = peer.answer(await page.evaluate(() => window.rig.offer()));
		await page.evaluate((sdp) => window.rig.accept(sdp), answer);
	}
	const stop = trickle(page, peer);
	const late = new Promise((resolve, reject) => {
		setTimeout(() => reject(new Error('no connection')), CONNECT_MS);
	});
	const mine = await Promise.race([peer.open('roku'), late]);
	mine.heard = [];
	mine.onmessage = (message) => mine.heard.push(message);
	const took = Date.now() - started;
	const channel = (label) => theirs.get(label)
		|| new Promise((resolve) => waiting.set(label, resolve));
	const close = async () => {
		stop();
		peer.close();
		peers.delete(peer);
		await page.close();
	};
	return {page, peer, mine, channel, took, counts, close};
};
const heard = (page, label) => page.evaluate((name) => window.rig.heard[name] || [], label);

test('a page offers as the site does, and the stand-in answers', async () => {
	const {page, peer, mine, channel, took, close} = await pair();
	assert.ok(took < CONNECT_MS / 2, `connecting took ${took} ms`);
	const control = await channel('hywt');
	assert.equal(control.ordered, true);

	// Both ways on the page's channel and on one the stand-in opened, as text and as bytes.
	const bytes = Uint8Array.from({length: 5000}, (_, i) => i % 253);
	control.send('from the Roku');
	control.send(bytes);
	control.send('');
	mine.send('on its own channel');
	await page.evaluate(() => {
		window.rig.channels.hywt.send('from the page');
		window.rig.channels.hywt.send(new Uint8Array(70000).fill(9));
	});
	await until(async () => (await heard(page, 'hywt')).length === 3
		&& (await heard(page, 'roku')).length === 1 && control.heard.length === 2, 5000, 'the messages');
	assert.deepEqual(await heard(page, 'hywt'), ['from the Roku', mark(bytes), '']);
	assert.deepEqual(await heard(page, 'roku'), ['on its own channel']);
	assert.equal(control.heard[0], 'from the page');
	assert.equal(mark(control.heard[1]), mark(new Uint8Array(70000).fill(9)));

	// The page's voice transceiver is not one a call can use, so the page treats the Roku as a
	// page from before call audio and sends every voice on its stream.
	assert.notEqual(await page.evaluate(() => window.rig.pc.getTransceivers()[0].currentDirection),
		'sendrecv');
	assert.equal(peer.dtls.suite, CBC_SHA);
	await close();
});

test('the stand-in offers, and a page answers', async () => {
	const {page, mine, took, close} = await pair({offers: true});
	assert.ok(took < CONNECT_MS / 2, `connecting took ${took} ms`);
	mine.send('hello');
	await page.evaluate(() => window.rig.pc.createDataChannel('late'));
	await until(async () => (await heard(page, 'roku')).length === 1, 5000, 'the message');
	await page.evaluate(() => window.rig.channels.roku.send('hello back'));
	await until(() => mine.heard.length === 1, 5000, 'the answer');
	assert.equal(mine.heard[0], 'hello back');
	await close();
});

test('a page that shows its addresses connects as well', async () => {
	for (const offers of [false, true]) {
		const {mine, took, close} = await pair({offers, from: plain});
		assert.ok(took < CONNECT_MS / 2, `connecting took ${took} ms`);
		assert.equal(mine.open, true);
		await close();
	}
});

test('either cipher suite makes a connection', async () => {
	for (const suite of [CBC_SHA, GCM]) {
		const {page, peer, mine, close} = await pair({suites: [suite]});
		assert.equal(peer.dtls.suite, suite);
		mine.send('sealed');
		await until(async () => (await heard(page, 'roku')).length === 1, 5000, 'the message');
		await close();
	}
});

test('a stream of messages arrives whole and in order', async () => {
	const {page, channel, close} = await pair();
	const control = await channel('hywt');
	const started = Date.now();
	await page.evaluate(() => window.rig.pour('hywt', 3000, 1200));
	await until(() => control.heard.length >= 3000, 20000, 'the stream');
	assert.equal(control.heard.length, 3000);
	control.heard.forEach((bytes, n) => assert.ok(poured(bytes, n), `message ${n}`));
	const kbps = Math.round(3000 * 1200 * 8 / (Date.now() - started));
	assert.ok(kbps > 4000, `only ${kbps} kbps`);
	await close();
});

test('a rough link loses nothing of an ordered channel', async () => {
	for (const offers of [false, true]) {
		const {page, mine, channel, counts, close} = await pair({offers,
			rough: {loss: 0.05, late: 0.05, seed: offers ? 7 : 3}});
		const label = offers ? 'roku' : 'hywt';
		const control = offers ? mine : await channel('hywt');
		await page.evaluate((name) => window.rig.pour(name, 600, 3000), label);
		for (let n = 0; n < 40; n++) control.send(`report ${n}`);
		await until(() => control.heard.length >= 600, 30000, 'the stream');
		control.heard.forEach((bytes, n) => assert.ok(poured(bytes, n), `message ${n}`));
		await until(async () => (await heard(page, label)).length >= 40, 15000, 'the reports');
		assert.deepEqual(await heard(page, label), Array.from({length: 40}, (_, n) => `report ${n}`));
		assert.ok(counts.lost > 50, 'the link was rough');
		await close();
	}
});

test("the stand-in's first message never reaches a page before its link is up", async () => {
	// Nearly every packet late, so the stand-in's COOKIE_ACK often comes after the message that
	// opens its channel. A page handed that message first sees the channel open, go back to
	// connecting, and open again a second later.
	for (let n = 0; n < 6; n++) {
		const {page, close} = await pair({offers: true, rough: {late: 0.9, lateMs: 40, seed: 11 + n}});
		await new Promise((resolve) => setTimeout(resolve, 1300));
		assert.equal(await page.evaluate(() => window.rig.opened.roku), 1, `connection ${n}`);
		assert.equal(await page.evaluate(() => window.rig.channels.roku.readyState), 'open');
		await close();
	}
});

test('a lane that gives up its late messages brings the rest whole', async () => {
	const {page, channel, close} = await pair({rough: {loss: 0.1, seed: 5}});
	const control = await channel('hywt');
	await page.evaluate(() => {
		window.rig.keep(window.rig.pc.createDataChannel('lane',
			{ordered: false, maxPacketLifeTime: 150}));
	});
	const lane = await channel('lane');
	assert.equal(lane.ordered, false);
	await page.evaluate(() => window.rig.pour('lane', 400, 3000, 4));
	// The reliable channel still works behind everything the lane gave up.
	await page.evaluate(() => window.rig.channels.hywt.send('after the lane'));
	await until(() => control.heard.includes('after the lane'), 20000, 'the channel behind the lane');
	const seen = new Set();
	for (const bytes of lane.heard) {
		const n = bytes.readUInt32BE(0);
		assert.ok(poured(bytes, n), `message ${n}`);
		assert.ok(!seen.has(n), `message ${n} came twice`);
		seen.add(n);
	}
	assert.ok(seen.size > 200 && seen.size <= 400, `${seen.size} of 400 came`);
	await close();
});

test('a channel closes from either end', async () => {
	const {page, mine, channel, close} = await pair();
	const control = await channel('hywt');
	let closed = false;
	control.onclose = () => { closed = true; };
	await page.evaluate(() => window.rig.channels.hywt.close());
	await until(() => closed, 5000, "the page's close");
	await until(() => page.evaluate(() => window.rig.closed.hywt === true), 5000, 'the close');

	mine.close();
	await until(() => page.evaluate(() => window.rig.closed.roku === true), 5000,
		"the stand-in's close");

	// The connection is still good for new channels after both.
	await page.evaluate(() => window.rig.keep(window.rig.pc.createDataChannel('again')));
	const again = await channel('again');
	again.send('still here');
	await until(async () => (await heard(page, 'again')).length === 1, 5000, 'the message');
	await close();
});

test('the page learns at once that the stand-in left', async () => {
	const {page, peer, close} = await pair();
	peer.close();
	await until(() => page.evaluate(() => window.rig.closed.hywt === true), 3000, 'the page');
	await close();
});

test("an idle connection stays up past the browser's checks", {timeout: 60000}, async () => {
	const {page, mine, close} = await pair();
	await new Promise((resolve) => setTimeout(resolve, 35000));
	assert.equal(await page.evaluate(() => window.rig.pc.connectionState), 'connected');
	mine.send('awake');
	await until(async () => (await heard(page, 'roku')).length === 1, 5000, 'the message');
	await close();
});
