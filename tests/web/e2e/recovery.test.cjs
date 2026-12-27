// The stream recovering as WebRTC's own would (Dec 21): a screen's sound on a lane of its own
// beside its pictures (lane.js), passed on through a forwarder, kept on the stream's channel for
// a page from before the lane, and saved or covered where the lane loses some; and a viewer on
// the relay that lost its place asking the relay, which asks the sharer, for a keyframe. Its own
// server and browser, like the other files. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	create, fakeTabWithSound, join, launch, loudness, person, room, sleep, startServer, watches,
	watching,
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

// What this page's watch of `name`'s screen says of its sound: played, and its lane's count.
const heard = (page, name) => page.evaluate((who) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	const watcher = member && room.streams.watchers.get(`${member.id}:screen`);
	const stats = (watcher && watcher.stats) || {};
	return {audio: stats.audio || 0, ...(stats.sound || {})};
}, name);
// How many of the page's screen share's direct viewers take its sound on a lane, and with RED.
const lanes = (page) => page.evaluate(() => {
	const share = window.__hywtTest.room().streams.shares.get('screen');
	return (share.stats && share.stats.lanes) || {lanes: 0, red: 0};
});
// Waits until the watch of `name`'s screen has played `count` sounds from its lane.
const laneCarries = (page, name, count = 50) => page.waitForFunction(([who, most]) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	const watcher = member && room.streams.watchers.get(`${member.id}:screen`);
	const sound = watcher && watcher.stats && watcher.stats.sound;
	return !!sound && sound.open && sound.sounds >= most;
}, [name, count]);
// Sound played over `ms`, and how much of it came on the lane.
const over = async (page, name, ms) => {
	const then = await heard(page, name);
	await sleep(ms);
	const now = await heard(page, name);
	return {audio: now.audio - then.audio, lane: (now.sounds || 0) - (then.sounds || 0),
		lost: (now.lost || 0) - (then.lost || 0), saved: (now.saved || 0) - (then.saved || 0),
		concealed: (now.concealed || 0) - (then.concealed || 0)};
};

scene('a screen\'s sound takes a lane of its own beside the pictures, and is heard', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	await laneCarries(ben.page, 'Ana');
	assert.deepEqual(await lanes(ana.page), {lanes: 1, red: 0});
	const second = await over(ben.page, 'Ana', 1000);
	assert.ok(second.audio > 35, `sound plays, fifty packets a second (${second.audio})`);
	assert.ok(second.lane >= second.audio - 2, 'all of it from the lane');
	assert.equal(second.lost, 0);
	assert.ok(await loudness(ben.page) > 0.05, 'the tone is heard');
	const pictures = await watching(ben.page, 'Ana');
	await sleep(1000);
	assert.ok((await watching(ben.page, 'Ana')).frames > pictures.frames + 10, 'pictures too');
});

scene('a forwarder passes the sound on, on a lane of its own to the viewer under it', async () => {
	const limit = `window.__hywtMediaDirectLimit = 1;`;
	const ana = await visit({init: `${limit}(${fakeTabWithSound})()`});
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
	await laneCarries(cy.page, 'Ana');
	await laneCarries(ben.page, 'Ana');
	const second = await over(cy.page, 'Ana', 1000);
	assert.ok(second.audio > 35 && second.lane >= second.audio - 2, JSON.stringify(second));
	assert.ok(await loudness(cy.page) > 0.05, 'the tone is heard two hops on');
});

scene('a page from before the lane, viewer or sharer, keeps the sound on the stream\'s channel',
	async () => {
		const ana = await visit({init: fakeTabWithSound});
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code, init: 'window.__hywtMediaNoLane = true;'});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		await sleep(1500);
		const older = await over(ben.page, 'Ana', 1000);
		assert.ok(older.audio > 35 && older.lane === 0, JSON.stringify(older));
		assert.deepEqual(await lanes(ana.page), {lanes: 0, red: 0});
		assert.ok(await loudness(ben.page) > 0.05);
		// And a sharer from before it: its viewer never opens one.
		const dan = await visit({init: `window.__hywtMediaNoApart = true;(${fakeTabWithSound})()`});
		const second = await create(dan.page, 'Dan');
		await dan.page.click('#tool-screen');
		const eve = await visit({hash: second});
		await join(eve.page, 'Eve');
		await watches(eve.page, 'Dan', 'screen', 'direct');
		await sleep(1500);
		const under = await over(eve.page, 'Dan', 1000);
		assert.ok(under.audio > 35 && under.lane === 0, JSON.stringify(under));
		assert.equal((await heard(eve.page, 'Dan')).open, false);
	});

scene('sound the lane loses is brought by its second copy or covered, and plays on', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	// A fifth of what comes on Ben's lane is lost on the way.
	const ben = await visit({hash: code, init: 'window.__hywtMediaLaneDrop = 0.2;'});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	await laneCarries(ben.page, 'Ana', 20);
	// Ben says he lost some, and Ana sends him each packet with the one before it.
	await ana.page.waitForFunction(() => {
		const share = window.__hywtTest.room().streams.shares.get('screen');
		return share.stats && share.stats.lanes && share.stats.lanes.red === 1;
	});
	const lossy = await over(ben.page, 'Ana', 4000);
	assert.ok(lossy.saved > lossy.lost, `most of what was lost came again (${JSON.stringify(lossy)})`);
	assert.ok(lossy.lost > 0 && lossy.concealed > 0, 'and what both copies lost was covered');
	assert.ok(lossy.audio > 4 * 40, 'the sound plays on');
	assert.ok(await loudness(ben.page) > 0.05);
});

// A shared screen that stays still: the worker sends a picture only every REFRESH_MS, so a
// keyframe of its own (every 60 pictures) is half a minute away.
const stillTabWithSound = () => {
	navigator.mediaDevices.getDisplayMedia = async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 1280;
		canvas.height = 720;
		const pen = canvas.getContext('2d');
		pen.fillStyle = '#246';
		pen.fillRect(0, 0, canvas.width, canvas.height);
		const paint = () => {
			pen.fillStyle = '#fff';
			pen.fillRect(400, 300, 300, 80);
		};
		paint();
		// Painted again twice as the capture starts, so that it has a picture to hold.
		setTimeout(paint, 300);
		setTimeout(paint, 1000);
		const sound = new AudioContext();
		const tone = sound.createOscillator(), level = sound.createGain();
		const out = sound.createMediaStreamDestination();
		level.gain.value = 0.25;
		tone.connect(level).connect(out);
		tone.start();
		return new MediaStream([canvas.captureStream(30).getVideoTracks()[0],
			out.stream.getAudioTracks()[0]]);
	};
};

scene('a viewer on the relay that lost its place on a still screen asks for a keyframe, and '
	+ 'the relay passes the ask to the sharer', async () => {
	const ana = await visit({init: stillTabWithSound});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code, init: () => { delete window.RTCPeerConnection; },
		rough: ['freeze']});
	await join(ben.page, 'Ben');
	await ben.page.waitForFunction(() => {
		const room = window.__hywtTest.room();
		const watcher = [...room.streams.watchers.values()][0];
		return !!watcher && watcher.path === 'relay' && !!watcher.stats
			&& watcher.stats.frames > 2;
	});
	await sleep(3000);
	// Ben's decoder looks swamped: he drops what comes and waits for a keyframe, then it is fine.
	await ben.page.evaluate(() => { window.__hywtMediaDecodeQueue = 20; });
	await sleep(2500);
	const stuck = await watching(ben.page, 'Ana');
	await ben.page.evaluate(() => { window.__hywtMediaDecodeQueue = 0; });
	const from = Date.now();
	await ben.page.waitForFunction((count) => {
		const room = window.__hywtTest.room();
		const watcher = [...room.streams.watchers.values()][0];
		return watcher.stats.frames >= count + 2;
	}, stuck.frames, {timeout: 10000});
	const waited = Date.now() - from;
	assert.ok(waited < 5000, `pictures again within seconds, not half a minute (${waited} ms)`);
	assert.equal((await watching(ben.page, 'Ana')).path, 'relay');
});
