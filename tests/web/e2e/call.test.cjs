// Voices on the browser's own call audio (engine/call.js): between two current pages a voice
// rides the pair connection's RTP audio, sealed in a worker, and is heard and measured as one
// on the stream was; a page that cannot (or one from before it) still hears it on the stream,
// and a listener whose call opens nothing goes back to the stream by itself. Its own file, and
// so its own server: room.test.cjs has no room creation to spare. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const { pickLevel,create, fakeMic, join, launch, loudness, person, sleep, startServer, watches} =
	require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		const errors = open.flatMap((visitor) => visitor.errors);
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		assert.deepEqual(errors, [], 'no page threw');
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

// A page from before call audio.
const noCall = 'window.__hywtMediaNoCall = true;';
// One whose call worker never gets a key, so its call opens nothing.
const keyless = `(() => {
	const Made = window.Worker;
	window.Worker = class extends Made {
		constructor(url, options) {
			super(url, options);
			this.sealing = String(url).includes('call.worker');
		}
		postMessage(message, moved) {
			if (this.sealing && message && message.type === 'keys') return;
			return super.postMessage(message, moved);
		}
	};
})();`;
const talker = `(${fakeMic})();`;
// One whose sound clock runs only once the test says: a join straight from a link has none
// before its first click, and Firefox's starts a moment after the click that joined.
const lateClock = `(() => {
	const Made = window.AudioContext;
	let free = false;
	const held = [];
	window.AudioContext = class extends Made {
		constructor(options) {
			super(options);
			held.push(this);
			super.suspend();
		}
		resume() { return free ? super.resume() : Promise.resolve(); }
	};
	window.__hywtClockOn = () => {
		free = true;
		return Promise.all(held.map((one) => one.resume()));
	};
})();`;
// The call as `page` hears `name`'s voice (true or false), or as it sends its own (how many
// listeners): its engine's stats.
const onCall = (page, name) => page.evaluate((who) => {
	const room = window.__hywtTest.room();
	if (!who) {
		const share = room.streams.shares.get('mic');
		return share && share.stats ? share.stats.call : null;
	}
	const member = [...room.members.values()].find((each) => each.name === who);
	const watcher = member && room.streams.watchers.get(`${member.id}:mic`);
	return watcher && watcher.stats ? watcher.stats.call : null;
}, name);
const sounds = (page, name) => page.evaluate((who) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	const watcher = member && room.streams.watchers.get(`${member.id}:mic`);
	return watcher && watcher.stats ? watcher.stats.audio : 0;
}, name);
// Someone talks (Ben, a steady note, noise cancelling off) to someone else.
const talk = async (listener, speaker, name = 'Ben') => {
	await pickLevel(speaker.page, 'off');
	await speaker.page.click('#tool-mic');
	await watches(listener.page, name, 'mic');
};

scene('between two current pages a voice comes on call audio, heard and measured', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: talker});
	await join(ben.page, 'Ben');
	await talk(ana, ben);
	assert.equal(await onCall(ana.page, 'Ben'), true);
	await ben.page.waitForFunction(() => {
		const share = window.__hywtTest.room().streams.shares.get('mic');
		return share && share.stats && share.stats.call === 1;
	});
	assert.ok(await loudness(ana.page) > 0.01, 'the voice is heard');
	// Its Opus is held to the voice's own rate, not the browser's 32 kbps.
	assert.equal(await ben.page.evaluate(async () => {
		const {links} = await import('/js/engine/state.js');
		for (const link of links.values()) {
			for (const peer of link.role === 'share' && link.voice ? link.peers.values() : []) {
				if (!peer.rtp) continue;
				let bits = 0;
				(await peer.rtp.getStats()).forEach((each) => {
					if (each.type === 'outbound-rtp') bits = each.targetBitrate;
				});
				return bits;
			}
		}
		return 0;
	}), 64000);
	// It keeps coming, counted as the watch's sound.
	const before = await sounds(ana.page, 'Ben');
	await sleep(1000);
	assert.ok(await sounds(ana.page, 'Ben') - before >= 30, 'about 50 packets a second');
	// Quiet, it is quiet; louder, louder.
	await ben.page.evaluate(() => { window.__hywtVoice.value = 0; });
	await sleep(500);
	assert.ok(await loudness(ana.page) < 0.005, 'silence is silent');
	await ben.page.evaluate(() => { window.__hywtVoice.value = 0.25; });
	await sleep(500);
	assert.ok(await loudness(ana.page) > 0.01);
	// Ben turns his microphone off: the call goes quiet and the watch ends.
	await ben.page.click('#tool-mic');
	await ana.page.waitForFunction(() => !document.querySelector('.person-row'));
	await sleep(500);
	assert.ok(await loudness(ana.page) < 0.005, 'nothing left playing');
	// And on again, on the call again.
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	assert.equal(await onCall(ana.page, 'Ben'), true);
	assert.ok(await loudness(ana.page) > 0.01);
});

scene('people leaving cost those who stay none of a voice', async () => {
	const ana = await visit({init: talker});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await talk(ben, ana, 'Ana');
	assert.equal(await onCall(ben.page, 'Ana'), true);
	// Each new key takes a while to reach Ben, as over a slower network.
	await ben.page.evaluate(() => {
		const {net} = window.__hywtTest.room(), take = net.onMessage;
		net.onMessage = (message) => (message.type === 'key' ? setTimeout(() => take(message), 200)
			: take(message));
	});
	const epoch = () => ben.page.evaluate(() => window.__hywtTest.room().keys.epoch);
	const [before, heard] = [await epoch(), await sounds(ben.page, 'Ana')];
	// One leaves, and then three together: more keys than are kept, before the voice has moved to
	// the first.
	await cy.page.click('#room-leave');
	await sleep(2500);
	await ana.page.evaluate(async () => {
		const room = window.__hywtTest.room();
		for (let i = 0; i < 3; i++) {
			room.keys.roster(room.me, room.others(), [], true);
			await new Promise((resolve) => setTimeout(resolve, 300));
		}
	});
	await sleep(2500);
	assert.equal(await epoch(), before + 4);
	assert.equal(await onCall(ben.page, 'Ana'), true);
	assert.ok(await sounds(ben.page, 'Ana') - heard > 250, 'the voice went on');
	// That none of it was lost on the way is the recorder's to say (recorder.cjs).
});

scene('a page from before call audio hears a voice on the stream, and is heard so', async () => {
	const ana = await visit({init: noCall});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: talker});
	await join(ben.page, 'Ben');
	await talk(ana, ben);
	assert.equal(await onCall(ana.page, 'Ben'), false);
	assert.equal(await onCall(ben.page, ''), 0);
	assert.ok(await loudness(ana.page) > 0.01, 'the voice is heard');
	// The other way round: Ben's page is the old one.
	const cy = await visit({hash: code, init: `${talker}${noCall}`});
	await join(cy.page, 'Cy');
	await pickLevel(cy.page, 'off');
	await cy.page.click('#tool-mic');
	await watches(ana.page, 'Cy', 'mic');
	await watches(ben.page, 'Cy', 'mic');
	assert.equal(await onCall(ben.page, 'Cy'), false);
	assert.ok(await loudness(ben.page) > 0.01);
});

scene('a listener whose call opens nothing goes back to the stream by itself', async () => {
	const ana = await visit({init: keyless, rough: ['unopened']});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: talker});
	await join(ben.page, 'Ben');
	await talk(ana, ben);
	// Its sound came on the stream from the start, or within the call's wait.
	await ana.page.waitForFunction(() => {
		const room = window.__hywtTest.room();
		const member = [...room.members.values()].find((each) => each.name === 'Ben');
		const watcher = member && room.streams.watchers.get(`${member.id}:mic`);
		return watcher && watcher.stats && watcher.stats.call === false;
	}, null, {timeout: 10000});
	await ben.page.waitForFunction(() => {
		const share = window.__hywtTest.room().streams.shares.get('mic');
		return share && share.stats && share.stats.call === 0;
	});
	const before = await sounds(ana.page, 'Ben');
	await sleep(1000);
	assert.ok(await sounds(ana.page, 'Ben') - before >= 30, 'the voice comes on the stream');
	assert.ok(await loudness(ana.page) > 0.01, 'and is heard');
});

scene('a voice already talking is heard on the call by a page whose sound starts late', async () => {
	const ana = await visit({init: talker});
	const code = await create(ana.page, 'Ana');
	await pickLevel(ana.page, 'off');
	await ana.page.click('#tool-mic');
	const ben = await visit({hash: code, init: lateClock});
	await join(ben.page, 'Ben');
	// Ana's voice calls Ben's page while it cannot play anything yet.
	await ana.page.waitForFunction(() => {
		const share = window.__hywtTest.room().streams.shares.get('mic');
		return share && share.stats && share.stats.call === 1;
	});
	// Longer than a call or a watch that plays nothing is given (CALL_WAIT_MS, START_MS).
	await sleep(5000);
	assert.equal(await onCall(ana.page, ''), 1, 'the call waits rather than going back to the stream');
	await ben.page.evaluate(() => window.__hywtClockOn());
	await watches(ben.page, 'Ana', 'mic', 'direct');
	assert.equal(await onCall(ben.page, 'Ana'), true, 'heard on call audio once the clock runs');
	assert.equal(await onCall(ana.page, ''), 1);
	assert.ok(await loudness(ben.page) > 0.01, 'and heard');
});
