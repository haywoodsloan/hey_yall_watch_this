// The playback mix: friends' voices placed left and right (voice-places.js, engine/watch.js's
// `seat`), and screen sound turned down while a friend talks (duck.js). Both only change what
// this page plays, measured at its last sound stage. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeMic, fakeTabWithSound, join, launch, meterStage, person, sleep,
	stagePeaks, startServer, watches,
} = require('./helpers.cjs');

let server, browser;
before(async () => {
	server = await startServer();
	browser = await launch();
});
after(() => closeAll(browser, server));

const pages = [];
// A test of running pages: they are closed after it, and none may have thrown.
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		const errors = pages.flatMap((each) => each.errors);
		await Promise.all(pages.splice(0).map((each) => each.close()));
		assert.deepEqual(errors, [], 'no page threw');
	}
});
const visit = async (options) => {
	const made = await person(browser, server.url, options);
	pages.push(made);
	return made;
};

// Ana, and a room of her own.
const host = async (options) => {
	const ana = await visit(options);
	const code = await create(ana.page, 'Ana');
	return {...ana, code};
};
// A friend in that room whose microphone is a tone, turned on.
const friend = async (code, name, options) => {
	const made = await visit(options);
	// A steady tone is what noise cancelling takes out: without it the level holds.
	await made.page.evaluate(() => localStorage.setItem('hywt.settings.v1',
		JSON.stringify({noiseCancel: false})));
	await made.page.reload();
	await made.page.evaluate(fakeMic);
	assert.equal(await join(made.page, name, {code}), '');
	await made.page.click('#tool-mic');
	return made;
};

const spread = (page, on) => page.evaluate((want) => window.__hywtTest.room()
	.setSpreadVoices(want), on);
const placed = async (page, want) => {
	try {
		await waitPlaced(page, want);
	} catch (e) {
		console.log('places', await page.evaluate(() => {
			const room = window.__hywtTest.room();
			return [...room.streams.watchers.values()].filter((each) => each.voice)
				.map((each) => [room.nameOf(each.sharer), each.place, each.stats && each.stats.state]);
		}));
		throw e;
	}
};
const waitPlaced = (page, want) => page.waitForFunction((expected) => {
	const room = window.__hywtTest.room();
	const got = {};
	for (const watcher of room.streams.watchers.values()) {
		if (watcher.voice && room.sharing(watcher.sharer, 'mic')) {
			got[room.nameOf(watcher.sharer)] = watcher.place;
		}
	}
	return JSON.stringify(Object.keys(got).sort().map((name) => [name, got[name]]))
		=== JSON.stringify(Object.keys(expected).sort().map((name) => [name, expected[name]]));
}, want);
// Moves `name`'s voice as their slider or Auto (null) would.
const choose = (page, name, value) => page.evaluate(([who, at]) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	room.choosePlace(member.id, at);
}, [name, value]);
// The volume of `name`'s voice on this page, 0 for none.
const volume = (page, name, level) => page.evaluate(([who, to]) => {
	const room = window.__hywtTest.room();
	for (const watcher of room.streams.watchers.values()) {
		if (watcher.voice && room.nameOf(watcher.sharer) === who) watcher.level = to;
	}
}, [name, level]);

const db = (peak) => 20 * Math.log10(peak || 1e-9);
// Each ear's level over `ms`, after a moment to settle: the middle of its readings' RMS, so
// that one stumble of the stream does not count, and its loudest sample. [left, right] in dB.
const ears = async (page, ms = 800) => {
	await sleep(300);
	return page.evaluate(async (span) => {
		const {audioContext, stageEnd} = await import('/js/engine/audio.js');
		const context = audioContext(), split = context.createChannelSplitter(2);
		const meters = [0, 1].map((ear) => {
			const meter = context.createAnalyser();
			meter.fftSize = 2048;
			split.connect(meter, ear);
			return meter;
		});
		stageEnd(context).connect(split);
		const samples = new Float32Array(2048), readings = [[], []];
		for (const end = performance.now() + span; performance.now() < end;) {
			await new Promise((resolve) => setTimeout(resolve, 40));
			for (const [ear, meter] of meters.entries()) {
				meter.getFloatTimeDomainData(samples);
				readings[ear].push(Math.sqrt(samples.reduce((sum, each) => sum + each * each, 0)
					/ samples.length));
			}
		}
		stageEnd(context).disconnect(split);
		return readings.map((list) => {
			list.sort((a, b) => a - b);
			return 20 * Math.log10(list[Math.floor(list.length / 2)] || 1e-9);
		});
	}, ms);
};
const near = (got, want, how, what) =>
	assert.ok(Math.abs(got - want) <= how, `${what}: ${got} dB against ${want}`);

scene('with the switch off no voice is placed; on, friends take left, right, and center in turn',
	async () => {
		const ana = await host();
		const ben = await friend(ana.code, 'Ben');
		await friend(ana.code, 'Cat');
		await friend(ana.code, 'Dee');
		for (const name of ['Ben', 'Cat', 'Dee']) await watches(ana.page, name, 'mic');
		await placed(ana.page, {Ben: null, Cat: null, Dee: null});
		await spread(ana.page, true);
		await placed(ana.page, {Ben: -60, Cat: 60, Dee: 0});
		await friend(ana.code, 'Eve');
		await placed(ana.page, {Ben: -60, Cat: 60, Dee: 0, Eve: -30});
		// The microphone off and on, a mute, and a resume keep the place, and no one else moves
		// when someone leaves.
		await ben.page.click('#tool-mic');
		await placed(ana.page, {Cat: 60, Dee: 0, Eve: -30});
		await ben.page.click('#tool-mic');
		await placed(ana.page, {Ben: -60, Cat: 60, Dee: 0, Eve: -30});
		await ana.page.evaluate(() => {
			for (const watcher of window.__hywtTest.room().streams.watchers.values()) {
				watcher.muted = true;
			}
		});
		await sleep(500);
		await ana.page.evaluate(() => {
			for (const watcher of window.__hywtTest.room().streams.watchers.values()) {
				watcher.muted = false;
			}
		});
		await placed(ana.page, {Ben: -60, Cat: 60, Dee: 0, Eve: -30});
		await ben.page.evaluate(() => window.__hywtTest.room().net.socket.close(4000));
		await ana.page.waitForFunction(() => [...window.__hywtTest.room().members.values()]
			.every((member) => !member.away));
		await placed(ana.page, {Ben: -60, Cat: 60, Dee: 0, Eve: -30});
		await ana.page.evaluate(() => window.__hywtTest.room().net.socket.close(4000));
		await ana.page.waitForFunction(() => window.__hywtTest.room().connection === 'open');
		await watches(ana.page, 'Cat', 'mic');
		await placed(ana.page, {Ben: -60, Cat: 60, Dee: 0, Eve: -30});
		await ben.page.click('#room-leave');
		await placed(ana.page, {Cat: 60, Dee: 0, Eve: -30});
		await spread(ana.page, false);
		await placed(ana.page, {Cat: null, Dee: null, Eve: null});
		// Voices on again take places in the order their people joined.
		await spread(ana.page, true);
		await placed(ana.page, {Cat: 60, Dee: 0, Eve: -30});
	});

for (const [route, init] of [['call audio', undefined],
	['streamed', () => { window.__hywtMediaNoCall = true; }]]) {
	scene(`a ${route} voice: centered as before, and a move only turns the far ear down`,
		async () => {
			const ana = await host({init});
			await friend(ana.code, 'Ben', {init});
			await watches(ana.page, 'Ben', 'mic');
			const [offLeft, offRight] = await ears(ana.page);
			assert.ok(offLeft > -30, `heard at ${offLeft} dB`);
			near(offLeft, offRight, 0.5, 'both ears alike with the switch off');
			await spread(ana.page, true);
			await choose(ana.page, 'Ben', 0);
			const [left, right] = await ears(ana.page);
			near(left, offLeft, 0.5, 'center, left');
			near(right, offRight, 0.5, 'center, right');
			await choose(ana.page, 'Ben', -100);
			const full = await ears(ana.page);
			near(full[0], offLeft, 0.5, 'full left keeps the left ear');
			assert.ok(full[1] < -60, `right at ${full[1]} dB`);
			await choose(ana.page, 'Ben', 100);
			const other = await ears(ana.page);
			near(other[1], offRight, 0.5, 'full right keeps the right ear');
			assert.ok(other[0] < -60, `left at ${other[0]} dB`);
			await choose(ana.page, 'Ben', 60);
			const part = await ears(ana.page);
			near(part[1], offRight, 0.5, 'the near ear');
			// The far ear at 40% of it, which is 8 dB down.
			near(part[0], offRight + 20 * Math.log10(0.4), 1, 'the far ear');
			// Off again: as before.
			await spread(ana.page, false);
			const [again, also] = await ears(ana.page);
			near(again, offLeft, 0.5, 'off again, left');
			near(also, offRight, 0.5, 'off again, right');
		});
}

scene('screen sound, the chimes, and the robot voice are never placed', async () => {
	const ana = await host();
	const ben = await friend(ana.code, 'Ben');
	await watches(ana.page, 'Ben', 'mic');
	await ben.page.evaluate(fakeTabWithSound);
	await ben.page.click('#tool-screen');
	await watches(ana.page, 'Ben');
	await volume(ana.page, 'Ben', 0);
	const heard = async (what) => {
		const [left, right] = await ears(ana.page);
		assert.ok(left > -45, `${what} is heard: ${left} dB`);
		near(left, right, 0.5, `${what} in both ears`);
		return left;
	};
	const before = await heard('the screen');
	await spread(ana.page, true);
	await choose(ana.page, 'Ben', -100);
	near(await heard('the screen, voices spread'), before, 0.5, 'the screen as it was');
	// Ben's screen muted, so the page's own sounds are alone.
	await ana.page.evaluate(() => {
		for (const watcher of window.__hywtTest.room().streams.watchers.values()) {
			watcher.muted = true;
		}
	});
	await sleep(500);
	for (const play of ['chime', 'robot']) {
		await meterStage(ana.page);
		await ana.page.evaluate(async (which) => {
			if (which === 'chime') (await import('/js/chimes.js')).chime('join');
			else (await import('/js/ui/robot/voice.js')).speakRobot([{text: 'Hey y\'all.',
				volume: 1}], () => {}, 1);
		}, play);
		await sleep(play === 'chime' ? 700 : 2500);
		const [left, right] = await stagePeaks(ana.page);
		assert.ok(db(left) > -30, `${play} is heard: ${db(left)}`);
		near(left, right, 0.1, `${play} in both ears`);
	}
});
