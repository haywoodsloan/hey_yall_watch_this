// The playback mix: friends' voices placed left and right (voice-places.js, engine/watch.js's
// `seat`), and screen sound turned down while a friend talks (duck.js). Both only change what
// this page plays, measured at its last sound stage. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeMic, fakeNoisyMic, fakeTabWithSound, join, launch, meterStage, person, sleep,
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
		// Ana sees Ben go and come back.
		await ana.page.evaluate(() => {
			const seen = setInterval(() => {
				if (![...window.__hywtTest.room().members.values()].some((member) => member.away)) return;
				window.__hywtAway = true;
				clearInterval(seen);
			}, 10);
		});
		await ben.page.evaluate(() => window.__hywtTest.room().net.socket.close(4000));
		await ana.page.waitForFunction(() => window.__hywtAway
			&& [...window.__hywtTest.room().members.values()].every((member) => !member.away));
		await placed(ana.page, {Ben: -60, Cat: 60, Dee: 0, Eve: -30});
		await ben.page.click('#room-leave');
		await placed(ana.page, {Cat: 60, Dee: 0, Eve: -30});
		// Ana's own resume, with Ben gone: places handed out afresh would differ.
		await ana.page.evaluate(async () => {
			const room = window.__hywtTest.room();
			room.net.socket.close(4000);
			while (room.connection !== 'reconnecting') await new Promise((done) => setTimeout(done, 10));
		});
		await ana.page.waitForFunction(() => window.__hywtTest.room().connection === 'open');
		await watches(ana.page, 'Cat', 'mic');
		// Longer than an upkeep tick, which would seat anyone anew.
		await sleep(1000);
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

const SLIDER = 'input[aria-label="Left and right of Ben\'s mic"]';
const AUTO = 'button[aria-label="Auto: put Ben\'s mic back in its automatic place"]';
// Ben's place as the slider says it, and whether Auto shows.
const shown = async (page) => ({value: await page.inputValue(SLIDER),
	text: await page.getAttribute(SLIDER, 'aria-valuetext'), auto: await page.isVisible(AUTO)});
// What keyboard focus is on.
const focused = (page) => page.evaluate(() => {
	const at = document.activeElement;
	return at === document.body ? 'body' : at.getAttribute('aria-label') || at.id || at.tagName;
});
const stored = (page) => page.evaluate(() => {
	const people = JSON.parse(localStorage.getItem('hywt.people.v1') || '{}');
	return Object.values(people).map((entry) => entry.mic);
});

scene('a slider under the Mic row moves a voice, Auto puts it back, and the choice is remembered',
	async () => {
		const ana = await host();
		const ben = await friend(ana.code, 'Ben');
		await watches(ana.page, 'Ben', 'mic');
		assert.equal(await ana.page.isVisible(SLIDER), false, 'no slider with the switch off');
		await ana.page.click('#room-settings');
		await ana.page.click('#settings-spread');
		await ana.page.click('#settings-done');
		// The dialog hands the focus back again as its `close` event comes, a frame after the
		// click: not before the test moves the focus itself.
		await ana.page.evaluate(() => new Promise((done) =>
			requestAnimationFrame(() => requestAnimationFrame(done))));
		await ana.page.waitForSelector(SLIDER);
		assert.deepEqual(await shown(ana.page), {value: '-60', text: '60% left', auto: false});
		await placed(ana.page, {Ben: -60});
		// The keyboard, in tens: reached by Tab from the volume slider, with a ring.
		await ana.page.focus('input[aria-label="Volume of Ben\'s mic"]');
		await ana.page.keyboard.press('Tab');
		assert.equal(await focused(ana.page), 'Volume of Ben\'s mic, as a percentage');
		await ana.page.keyboard.press('Tab');
		assert.equal(await focused(ana.page), 'Left and right of Ben\'s mic');
		assert.notEqual(await ana.page.$eval(SLIDER, (node) => getComputedStyle(node).outlineStyle),
			'none');
		await ana.page.keyboard.press('ArrowRight');
		assert.deepEqual(await shown(ana.page), {value: '-50', text: '50% left', auto: true});
		await placed(ana.page, {Ben: -50});
		await ana.page.keyboard.press('End');
		assert.deepEqual(await shown(ana.page), {value: '100', text: '100% right', auto: true});
		await ana.page.keyboard.press('Home');
		assert.equal((await shown(ana.page)).text, '100% left');
		await ana.page.fill(SLIDER, '0');
		assert.equal((await shown(ana.page)).text, 'center');
		assert.deepEqual(await stored(ana.page), [{place: 0}], 'a chosen center is remembered');
		// Auto, by keyboard: the automatic place again, and the focus on the slider.
		await ana.page.keyboard.press('Tab');
		assert.equal(await focused(ana.page),
			'Auto: put Ben\'s mic back in its automatic place');
		await ana.page.keyboard.press('Enter');
		assert.deepEqual(await shown(ana.page), {value: '-60', text: '60% left', auto: false});
		assert.equal(await focused(ana.page), 'Left and right of Ben\'s mic');
		assert.deepEqual(await stored(ana.page), []);
		// Volume and mute keep the place.
		await ana.page.fill(SLIDER, '30');
		await ana.page.fill('input[aria-label="Volume of Ben\'s mic"]', '150');
		await ana.page.click('button[aria-label="Mute Ben\'s mic"]');
		await ana.page.waitForFunction(() => JSON.parse(localStorage.getItem('hywt.people.v1'))
			&& Object.values(JSON.parse(localStorage.getItem('hywt.people.v1')))[0].mic.muted);
		assert.deepEqual(await stored(ana.page), [{level: 1.5, muted: true, place: 30}]);
		await ana.page.click('button[aria-label="Unmute Ben\'s mic"]');
		// Mic off takes the row and the focus in it, and it comes back with the same place.
		await ana.page.focus(SLIDER);
		await ben.page.click('#tool-mic');
		await ana.page.waitForSelector(SLIDER, {state: 'detached'});
		assert.equal(await focused(ana.page), 'body');
		await ben.page.click('#tool-mic');
		await ana.page.waitForSelector(SLIDER);
		assert.equal((await shown(ana.page)).value, '30');
		// A reload, and a rejoin under another name.
		await ana.page.reload();
		// The invite link in the address takes a page with a remembered name straight back in.
		await ana.page.waitForSelector('#room:not([hidden])');
		await ana.page.waitForSelector(SLIDER);
		await placed(ana.page, {Ben: 30});
		assert.deepEqual(await shown(ana.page), {value: '30', text: '30% right', auto: true});
		await ana.page.click('#room-leave');
		assert.equal(await join(ana.page, 'Someone else', {code: ana.code}), '');
		await ana.page.waitForSelector(SLIDER);
		await placed(ana.page, {Ben: 30});
		// Turning the switch off takes the slider away and keeps the choice for next time.
		await spread(ana.page, false);
		await ana.page.waitForSelector(SLIDER, {state: 'detached'});
		await placed(ana.page, {Ben: null});
		await spread(ana.page, true);
		await placed(ana.page, {Ben: 30});
	});

for (const [route, init] of [['call audio', undefined],
	['streamed', () => { window.__hywtMediaNoCall = true; }]]) {
	scene(`a moved slider places a ${route} voice at once, and a fallback keeps it`, async () => {
		const ana = await host({init});
		await friend(ana.code, 'Ben', {init});
		await watches(ana.page, 'Ben', 'mic');
		await spread(ana.page, true);
		await ana.page.waitForSelector(SLIDER);
		await ana.page.fill(SLIDER, '100');
		const [left, right] = await ears(ana.page);
		assert.ok(right > -30 && left < -60, `${left}, ${right}`);
		if (route === 'call audio') {
			// The call goes back to the stream on the same watch.
			await ana.page.evaluate(async () => {
				const {links} = await import('/js/engine/state.js');
				const {hangUp} = await import('/js/engine/call.js');
				const link = [...links.values()].find((each) => each.voice && each.call);
				hangUp(link);
				link.dc.send(new Uint8Array([(await import('/js/net/protocol.js')).WIRE,
					(await import('/js/net/protocol.js')).CALL, 0, 0]));
			});
			await sleep(1500);
			const after = await ears(ana.page);
			assert.ok(after[1] > -30 && after[0] < -60, `streamed again: ${after}`);
		}
	});
}

scene('a move made before the card wins, and a card that comes late slides the voice', async () => {
	const ana = await host();
	await friend(ana.code, 'Ben');
	await watches(ana.page, 'Ben', 'mic');
	await spread(ana.page, true);
	await placed(ana.page, {Ben: -60});
	// The page forgets it has Ben's card and takes it again, as when it arrives late.
	const late = (before) => ana.page.evaluate(async (move) => {
		const room = window.__hywtTest.room();
		const ben = [...room.members.values()].find((each) => each.name === 'Ben');
		const person = room.cards.personOf(ben.id);
		room.places.drop(ben.id);
		room.placed.delete(ben.id);
		room.prefs.setPlace(person, 40);
		room.placeVoices();
		if (move !== null) room.choosePlace(ben.id, move);
		room.personKnown(ben.id, person);
		const watcher = room.streams.watchers.get(`${ben.id}:mic`);
		return {place: watcher.place, slide: watcher.slide, stored: room.prefs.place(person)};
	}, before);
	assert.deepEqual(await late(null), {place: 40, slide: true, stored: 40});
	assert.deepEqual(await late(-20), {place: -20, slide: false, stored: -20});
});

// Ducking. The screen's sound is a 440 Hz tone and a friend's voice a 1500 Hz one, so each is
// measured alone in what leaves the page.
const SCREEN_HZ = 440, VOICE_HZ = 1500, DUCK_DB = -12;
// Listens from now on: [seconds on the clock, the screen's level, the voice's level] in dB, read
// every 20 ms from the last 43 ms of the stage.
const listen = (page) => page.evaluate(async ([screen, voice]) => {
	const {audioContext, stageEnd} = await import('/js/engine/audio.js');
	const context = audioContext(), meter = context.createAnalyser();
	meter.fftSize = 2048;
	stageEnd(context).connect(meter);
	const samples = new Float32Array(meter.fftSize);
	const level = (hz) => {
		// One frequency's amplitude, through a Hann window.
		let re = 0, im = 0, weight = 0;
		for (let i = 0; i < samples.length; i++) {
			const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / samples.length);
			const turn = 2 * Math.PI * hz * i / context.sampleRate;
			re += samples[i] * w * Math.cos(turn);
			im += samples[i] * w * Math.sin(turn);
			weight += w;
		}
		return 20 * Math.log10(2 * Math.hypot(re, im) / weight || 1e-9);
	};
	window.__hywtHeard = [];
	clearInterval(window.__hywtListener);
	window.__hywtListener = setInterval(() => {
		meter.getFloatTimeDomainData(samples);
		window.__hywtHeard.push([context.currentTime, level(screen), level(voice)]);
	}, 20);
}, [SCREEN_HZ, VOICE_HZ]);
const heardSoFar = (page) => page.evaluate(() => window.__hywtHeard.splice(0));
const middle = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
// The screen's level over the next `ms`.
const screenLevel = async (page, ms = 600) => {
	await heardSoFar(page);
	await sleep(ms);
	return middle((await heardSoFar(page)).map((row) => row[1]));
};
// Ben's microphone's loudness: its tone's amplitude, 0 for silence.
const say = (page, amplitude) => page.evaluate((to) => { window.__hywtVoice.value = to; },
	amplitude);

// Ana watching Ben's screen, its sound at -20 dBFS, and his microphone, silent, on a page that
// quiets screens.
const quietRoom = async (options = {}) => {
	const ana = await host(options.ana);
	const ben = await visit();
	await ben.page.evaluate(() => localStorage.setItem('hywt.settings.v1',
		JSON.stringify({noiseCancel: false})));
	await ben.page.reload();
	await ben.page.evaluate(fakeMic, VOICE_HZ);
	await ben.page.evaluate(fakeTabWithSound);
	assert.equal(await join(ben.page, 'Ben', {code: ana.code}), '');
	await ben.page.click('#tool-mic');
	await ben.page.waitForFunction(() => window.__hywtVoice);
	await say(ben.page, 0);
	await watches(ana.page, 'Ben', 'mic');
	if (options.screen !== false) await shareScreen(ana, ben);
	if (options.quiet !== false) await quietScreens(ana.page, true);
	await listen(ana.page);
	await sleep(1000);
	return {ana, ben, base: await screenLevel(ana.page)};
};
const shareScreen = async (ana, ben) => {
	await ben.page.click('#tool-screen');
	await ben.page.waitForFunction(() => window.__hywtTone);
	await ben.page.evaluate(() => { window.__hywtTone.value = 0.1; });
	await watches(ana.page, 'Ben');
};
const quietScreens = async (page, on) => {
	await page.click('#room-settings');
	if (await page.getAttribute('#settings-quiet-screens', 'aria-checked') !== String(on)) {
		await page.click('#settings-quiet-screens');
	}
	await page.click('#settings-done');
};

scene('a friend talking turns a screen down 12 dB, and 1 to 2 s after it comes back', async () => {
	const {ana, ben, base} = await quietRoom();
	assert.ok(base > -30 && base < -10, `the screen at ${base}`);
	await heardSoFar(ana.page);
	// A voice at -20 dBFS.
	await say(ben.page, 0.1);
	await sleep(1500);
	const talking = await heardSoFar(ana.page);
	const starts = talking.find((row) => row[2] > -35);
	const down = talking.find((row) => row[1] < base + DUCK_DB + 1);
	assert.ok(starts && down, `voice ${!!starts}, screen down ${!!down}`);
	assert.ok(down[0] - starts[0] <= 0.45, `down ${down[0] - starts[0]} s after the voice`);
	const held = talking.filter((row) => row[0] > starts[0] + 0.8).map((row) => row[1]);
	assert.ok(Math.abs(middle(held) - (base + DUCK_DB)) <= 1, `${middle(held)} against ${base}`);
	await say(ben.page, 0);
	await sleep(3000);
	const after = await heardSoFar(ana.page);
	const ends = after.filter((row) => row[2] > -35).at(-1);
	const back = after.find((row) => row[0] > (ends ? ends[0] : after[0][0]) && row[1] > base - 1);
	assert.ok(ends && back, `voice ${!!ends}, back ${!!back}`);
	const waited = back[0] - ends[0];
	assert.ok(waited >= 1 && waited <= 2, `back ${waited} s after the voice`);
});

scene('it stays down through half-second gaps between words', async () => {
	const {ana, ben, base} = await quietRoom();
	await say(ben.page, 0.1);
	await sleep(1000);
	await heardSoFar(ana.page);
	for (let word = 0; word < 4; word++) {
		await say(ben.page, 0);
		await sleep(500);
		await say(ben.page, 0.1);
		await sleep(400);
	}
	const rows = await heardSoFar(ana.page);
	const most = Math.max(...rows.map((row) => row[1]));
	assert.ok(most < base + DUCK_DB + 2, `up to ${most} against ${base}`);
});

scene('what is not a friend talking leaves screens as they were', async () => {
	const {ana, ben, base} = await quietRoom();
	// `of` reads the screen's level from the readings: the one a quarter are under. Screens that
	// turn down stay down at least a second, most of the readings, while a busy machine can leave
	// a short hole in the screen's sound that is no turning down.
	const low = (levels) => [...levels].sort((a, b) => a - b)[Math.floor(levels.length / 4)];
	const unchanged = async (what, play, of = low) => {
		await heardSoFar(ana.page);
		await play();
		await sleep(1500);
		const got = of((await heardSoFar(ana.page)).map((row) => row[1]));
		assert.ok(got > base - 2, `${what}: down to ${got} from ${base}`);
	};
	// Below -40 dBFS, a tone's amplitude of 0.008 being -45 dBFS.
	await unchanged('a voice under the level', () => say(ben.page, 0.008));
	await say(ben.page, 0);
	// On the sound clock: a busy machine's timer would make the click a long one.
	await unchanged('a click of 10 ms', () => ben.page.evaluate(() => {
		const at = window.__hywtVoiceClock.currentTime + 0.1;
		window.__hywtVoice.setValueAtTime(0.5, at);
		window.__hywtVoice.setValueAtTime(0, at + 0.01);
	}));
	await sleep(1500);
	for (const [what, muted, level] of [['a muted voice', true, 1], ['a voice at 0%', false, 0]]) {
		await ana.page.evaluate(([off, to]) => {
			for (const watcher of window.__hywtTest.room().streams.watchers.values()) {
				if (watcher.voice) Object.assign(watcher, {muted: off, level: to});
			}
		}, [muted, level]);
		await unchanged(what, () => say(ben.page, 0.1));
		await say(ben.page, 0);
		await sleep(1500);
	}
	await ana.page.evaluate(() => {
		for (const watcher of window.__hywtTest.room().streams.watchers.values()) {
			if (watcher.voice) Object.assign(watcher, {muted: false, level: 1});
		}
	});
	await unchanged('a chime', () => ana.page.evaluate(async () =>
		(await import('/js/chimes.js')).chime('join')));
	// The robot voice has sound of its own at the screen's pitch, so its middle level is read.
	await unchanged('the robot voice', () => ana.page.evaluate(async () =>
		(await import('/js/ui/robot/voice.js')).speakRobot([{text: 'Hey y\'all, watch this.',
			volume: 1}], () => {}, 1)), middle);
	await sleep(2000);
	// This person's own voice.
	await ana.page.evaluate(fakeMic, VOICE_HZ);
	await unchanged('their own voice', () => ana.page.click('#tool-mic'));
});

scene('off it changes nothing; turning it off while down brings screens back at once', async () => {
	const {ana, ben, base} = await quietRoom({quiet: false});
	await say(ben.page, 0.1);
	await sleep(1500);
	assert.ok(Math.abs(await screenLevel(ana.page) - base) <= 1, 'the switch off');
	await quietScreens(ana.page, true);
	await sleep(1000);
	assert.ok(await screenLevel(ana.page) < base + DUCK_DB + 1, 'on');
	await ana.page.click('#room-settings');
	await ana.page.click('#settings-quiet-screens');
	await sleep(600);
	assert.ok(await screenLevel(ana.page, 300) > base - 1, 'back within 0.6 s of switching off');
});

scene('it works while the page is hidden, and changes no volume, mute, or stored choice',
	async () => {
		const {ana, ben, base} = await quietRoom();
		const set = () => ana.page.evaluate(() => [
			[...window.__hywtTest.room().streams.watchers.values()]
				.map((watcher) => [watcher.kind, watcher.level, watcher.muted]),
			localStorage.getItem('hywt.people.v1'),
			[...document.querySelectorAll('.volume input')].map((input) => input.value)]);
		const before = await set();
		await ana.page.evaluate(() => {
			Object.defineProperty(document, 'hidden', {configurable: true, get: () => true});
			Object.defineProperty(document, 'visibilityState', {configurable: true,
				get: () => 'hidden'});
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await say(ben.page, 0.1);
		await sleep(1000);
		assert.ok(await screenLevel(ana.page) < base + DUCK_DB + 1, 'down while hidden');
		assert.deepEqual(await set(), before);
		await say(ben.page, 0);
		await sleep(2000);
		assert.ok(await screenLevel(ana.page) > base - 1, 'and back');
	});

scene('a screen that starts while a friend already talks starts down', async () => {
	// The first screen of the page's clock, so its way to the speakers is made while down.
	const {ana, ben} = await quietRoom({screen: false});
	await say(ben.page, 0.1);
	await sleep(800);
	await heardSoFar(ana.page);
	await shareScreen(ana, ben);
	await sleep(1000);
	const rows = (await heardSoFar(ana.page)).map((row) => row[1]).filter((db) => db > -60);
	await say(ben.page, 0);
	await sleep(2000);
	const base = await screenLevel(ana.page);
	assert.ok(rows.length > 5 && Math.max(...rows) < base + DUCK_DB + 2,
		`${Math.max(...rows)} against ${base}`);
});

// Notes what the page sends, by kind: a signaling message's type, and for a data channel or the
// relay, the first two bytes.
const noteSends = () => {
	window.__hywtSent = [];
	const kind = (data) => {
		if (typeof data === 'string') {
			try {
				return `${JSON.parse(data).type}`;
			} catch (e) {
				return 'text';
			}
		}
		const bytes = new Uint8Array(ArrayBuffer.isView(data) ? data.buffer : data, 0, 2);
		return `bytes ${bytes.join(',')}`;
	};
	for (const Made of [window.WebSocket, window.RTCDataChannel]) {
		const send = Made.prototype.send;
		Made.prototype.send = function sending(data) {
			window.__hywtSent.push(`${Made.name} ${kind(data)}`);
			return send.call(this, data);
		};
	}
};
const sent = (page) => page.evaluate(() => window.__hywtSent.splice(0));

scene('changing any of the three sends nothing of its own, and no one else\'s page changes',
	async () => {
		const ana = await host({init: noteSends});
		const ben = await friend(ana.code, 'Ben');
		await watches(ana.page, 'Ben', 'mic');
		await ana.page.click('#room-settings');
		await ana.page.click('#settings-spread');
		await ana.page.click('#settings-done');
		await ana.page.waitForSelector(SLIDER);
		await sleep(3000);
		await sent(ana.page);
		// What a quiet room sends on its own, over as long as the changes take.
		await sleep(4000);
		const quiet = await sent(ana.page);
		const fetched = [];
		ana.page.on('request', (request) => fetched.push(request.url()));
		const others = () => ben.page.evaluate(() => [localStorage.getItem('hywt.people.v1'),
			localStorage.getItem('hywt.ceiling'), localStorage.getItem('hywt.settings.v1'),
			document.querySelectorAll('.person-place').length]);
		const before = await others();
		await ana.page.fill(SLIDER, '40');
		await ana.page.click(AUTO);
		await ana.page.click('#room-settings');
		for (const id of ['#settings-spread', '#settings-spread', '#settings-quiet-screens',
			'#settings-quiet-screens']) await ana.page.click(id);
		for (const step of ['0', '2', '4']) await ana.page.fill('#settings-ceiling', step);
		await ana.page.click('#settings-ceiling-test');
		await sleep(2000);
		await ana.page.click('#settings-done');
		await sleep(2000);
		const changing = await sent(ana.page);
		const fresh = [...new Set(changing)].filter((each) => !quiet.includes(each));
		assert.deepEqual(fresh, [], 'nothing of a new kind');
		assert.ok(changing.length <= quiet.length * 1.5 + 4,
			`${changing.length} sent while changing, ${quiet.length} in as long a quiet`);
		assert.deepEqual(fetched, [], 'nothing fetched');
		assert.deepEqual(await others(), before);
	});

// Every new control by the name a screen reader gives it, its value, and the keyboard.
scene('the new controls have names and values, a focus ring, and work from the keyboard',
	async () => {
		const ana = await host();
		await friend(ana.code, 'Ben');
		await watches(ana.page, 'Ben', 'mic');
		const page = ana.page;
		const ringed = () => page.evaluate(() => {
			const at = document.activeElement;
			return at.matches(':focus-visible') && getComputedStyle(at).outlineStyle !== 'none';
		});
		// The next Tab stop from `selector`.
		const tabTo = async (selector) => {
			await page.focus(selector);
			await page.keyboard.press('Shift+Tab');
			await page.keyboard.press('Tab');
			assert.ok(await ringed(), `${selector} has a ring`);
		};
		await page.click('#room-settings');
		const spreadSwitch = page.getByRole('switch', {name: 'Spread voices left and right'});
		const quietSwitch = page.getByRole('switch',
			{name: 'Quieter screen sound while someone talks'});
		for (const [control, id] of [[spreadSwitch, '#settings-spread'],
			[quietSwitch, '#settings-quiet-screens']]) {
			assert.equal(await control.count(), 1);
			await tabTo(id);
			await page.keyboard.press('Space');
			assert.equal(await control.getAttribute('aria-checked'), 'true');
		}
		const ceiling = page.getByRole('slider', {name: 'Loudness ceiling', exact: true});
		assert.equal(await ceiling.count(), 1);
		assert.equal(await page.getAttribute('#settings-ceiling', 'aria-describedby'),
			'settings-ceiling-note');
		await tabTo('#settings-ceiling');
		const word = () => page.getAttribute('#settings-ceiling', 'aria-valuetext');
		assert.equal(await word(), 'No limit');
		await page.keyboard.press('ArrowLeft');
		assert.equal(await word(), 'Loud');
		await page.keyboard.press('Home');
		assert.equal(await word(), 'Quietest');
		await page.keyboard.press('ArrowRight');
		assert.equal(await word(), 'Quiet');
		await page.keyboard.press('End');
		assert.equal(await word(), 'No limit');
		await page.keyboard.press('Tab');
		const test_ = page.getByRole('button', {name: 'Test the loudness ceiling'});
		assert.equal(await test_.count(), 1);
		assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-ceiling-test');
		assert.ok(await ringed());
		await page.keyboard.press('Enter');
		assert.equal(await page.getByRole('button', {name: 'Stop the test'}).count(), 1);
		await page.keyboard.press('Enter');
		assert.equal(await page.getByRole('button', {name: 'Test the loudness ceiling'}).count(), 1);
		await page.click('#settings-done');
		// The dialog hands the focus back a frame later: not before the slider takes it.
		await page.evaluate(() => new Promise((done) =>
			requestAnimationFrame(() => requestAnimationFrame(done))));
		const slider = page.getByRole('slider', {name: 'Left and right of Ben\'s mic'});
		await slider.waitFor();
		await slider.press('ArrowRight');
		await page.getByRole('button', {name: 'Auto: put Ben\'s mic back in its automatic place'})
			.waitFor();
	});

// What keeps a new control from being seen or reached: cut off by the window or its panel, or
// under something else. '' for nothing.
const hidden = (page, selector) => page.$eval(selector, (node) => {
	node.scrollIntoView({block: 'nearest'});
	const box = node.getBoundingClientRect();
	const panel = node.closest('dialog, #people').getBoundingClientRect();
	if (box.width < 4 || box.height < 4) return `no size ${box.width}x${box.height}`;
	if (box.left < Math.max(0, panel.left) - 0.5
		|| box.right > Math.min(window.innerWidth, panel.right) + 0.5) {
		return `past the sides: ${box.left} to ${box.right} in ${panel.left} to ${panel.right}`;
	}
	if (box.top < -0.5 || box.bottom > window.innerHeight + 0.5) return `past the top or bottom`;
	const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
	return at && (node === at || node.contains(at)) ? '' : `under ${at && at.outerHTML.slice(0, 80)}`;
});
const fits = async (page, selectors, where) => {
	for (const selector of selectors) assert.equal(await hidden(page, selector), '', `${where}: ${selector}`);
};
// No two of these overlap.
const apart = (page, selectors, where) => page.evaluate((list) => {
	const boxes = list.map((selector) => document.querySelector(selector).getBoundingClientRect());
	const met = [];
	for (let a = 0; a < boxes.length; a++) {
		for (let b = a + 1; b < boxes.length; b++) {
			const x = Math.min(boxes[a].right, boxes[b].right) - Math.max(boxes[a].left, boxes[b].left);
			const y = Math.min(boxes[a].bottom, boxes[b].bottom) - Math.max(boxes[a].top, boxes[b].top);
			if (x > 0.5 && y > 0.5) met.push(`${list[a]} and ${list[b]}`);
		}
	}
	return met;
}, selectors).then((met) => assert.deepEqual(met, [], where));

const DIALOG = ['#settings-spread', '#settings-ceiling', '#settings-ceiling-test',
	'#settings-ceiling-field .field-word', '#settings-ceiling-note', '#settings-quiet-screens'];
const ROW = ['.person-place .person-row-label', '.person-place input', '.person-place .place-right',
	'.person-place .person-auto'];
const THEMES = ['dark', 'soft-dark', 'monokai', 'dracula', 'one-dark', 'solarized-dark',
	'solarized-light', 'synthwave', 'forest', 'ocean', 'sunset'];

for (const [width, height] of [[360, 640], [1440, 900]]) {
	scene(`at ${width}x${height} nothing new is cut off or covered, in every theme`, async () => {
		const viewport = {width, height};
		const ana = await host({viewport});
		await friend(ana.code, 'Ben', {viewport});
		await watches(ana.page, 'Ben', 'mic');
		const page = ana.page;
		await spread(page, true);
		const people = async () => {
			if (!await page.isVisible('#people')) await page.click('#room-people-toggle');
			await page.waitForSelector('.person-place input');
		};
		await people();
		await choose(page, 'Ben', 100);
		await page.waitForSelector('.person-place .person-auto:not(.unchosen)');
		for (const theme of THEMES) {
			await page.evaluate((id) => window.hywtTheme.set(id), theme);
			await people();
			await fits(page, ROW, `${theme}, room`);
			await apart(page, [...ROW, '.person-row:not(.person-place) input'], `${theme}, room`);
			await page.click('#room-settings');
			await fits(page, DIALOG, `${theme}, Settings`);
			await apart(page, DIALOG.filter((each) => !each.includes('note')), `${theme}, Settings`);
			assert.ok(await page.$eval('#settings-dialog', (node) =>
				node.scrollWidth <= node.clientWidth), `${theme}: no sideways scroll`);
			await page.click('#settings-done');
		}
		// Full screen, where the people float in from the right.
		await page.click('#tool-full');
		await page.waitForFunction(() => !!document.fullscreenElement);
		await page.mouse.move(width / 2, height / 2);
		await page.mouse.move(width - 30, height / 3, {steps: 5});
		await page.waitForFunction(() => {
			const panel = document.getElementById('people');
			return Number(getComputedStyle(panel).opacity) === 1 && panel.offsetParent !== null;
		});
		await fits(page, ROW, 'full screen');
		await apart(page, ROW, 'full screen');
	});
}

// Sound comfort (comfort.js) with the mix: its choices, set as the switches would.
const comfortable = (page, names, step = 2, on = true) => page.evaluate(async ([list, at, is]) => {
	const {comfort} = await import('/js/comfort.js');
	for (const name of list) comfort.set(name, {on: is, step: at});
}, [names, step, on]);

scene('with Even out loudness at Strong, a friend talking still turns a screen down 12 dB',
	async () => {
		const {ana, ben} = await quietRoom();
		await comfortable(ana.page, ['even']);
		await sleep(2000);
		const base = await screenLevel(ana.page);
		await say(ben.page, 0.1);
		await sleep(1500);
		const held = await screenLevel(ana.page);
		assert.ok(Math.abs(held - (base + DUCK_DB)) <= 1, `${held} against ${base}`);
	});

scene('with every preset and both kinds of cleanup, a voice stays in its place', async () => {
	const ana = await host();
	await friend(ana.code, 'Ben');
	await watches(ana.page, 'Ben', 'mic');
	await spread(ana.page, true);
	// How much lower the far ear is than the near one, at each place.
	const apart = async () => {
		const got = [];
		for (const at of [-60, 0, 100]) {
			await choose(ana.page, 'Ben', at);
			const [left, right] = await ears(ana.page);
			got.push(left - right);
		}
		return got;
	};
	const off = await apart();
	await comfortable(ana.page, ['even', 'gentle', 'clear', 'gate']);
	// Light: a steady tone is noise to the suppressor, which would otherwise take it all.
	await comfortable(ana.page, ['denoise'], 0);
	await sleep(2000);
	const on = await apart();
	near(on[0], off[0], 0.5, '60 left');
	near(on[1], off[1], 0.5, 'center');
	assert.ok(off[2] < -40 && on[2] < -40, `full right: ${off[2]}, ${on[2]}`);
});

scene('changing sound comfort sends nothing of its own, and no one else\'s page changes',
	async () => {
		const ana = await host({init: noteSends});
		const ben = await friend(ana.code, 'Ben');
		await watches(ana.page, 'Ben', 'mic');
		await sleep(3000);
		await sent(ana.page);
		await sleep(4000);
		const quiet = await sent(ana.page);
		const fetched = [];
		ana.page.on('request', (request) => fetched.push(request.url()));
		const others = () => ben.page.evaluate(() => [localStorage.getItem('hywt.people.v1'),
			localStorage.getItem('hywt.comfort'), localStorage.getItem('hywt.settings.v1')]);
		const before = await others();
		await comfortable(ana.page, ['even', 'gentle', 'clear', 'gate', 'denoise']);
		await ana.page.locator('.cleanup-button').click();
		await ana.page.getByRole('switch', {name: 'Voice gate for Ben'}).click();
		await ana.page.locator('.cleanup-usual').click();
		await sleep(4000);
		await comfortable(ana.page, ['even', 'gentle', 'clear', 'gate', 'denoise'], 1, false);
		await sleep(1000);
		const changing = await sent(ana.page);
		const fresh = [...new Set(changing)].filter((each) => !quiet.includes(each));
		assert.deepEqual(fresh, [], 'nothing of a new kind');
		assert.ok(changing.length <= quiet.length * 1.5 + 6,
			`${changing.length} sent while changing, ${quiet.length} in as long a quiet`);
		// Only what Sound comfort loads, on first use.
		for (const url of fetched) assert.match(url, /rnnoise|worklet/, url);
		assert.deepEqual(await others(), before);
	});

// Noise at -36 dBFS RMS as Ben sends it, a few dB less as it arrives: over what turns a screen
// down, and, being steady, under what opens the Automatic gate.
scene('with the gate on, a friend\'s steady noise leaves a screen as loud as with no one talking',
	async () => {
		const ana = await host();
		const ben = await visit();
		await ben.page.evaluate(() => localStorage.setItem('hywt.settings.v1',
			JSON.stringify({noiseCancel: false})));
		await ben.page.reload();
		await ben.page.evaluate(fakeNoisyMic);
		await ben.page.evaluate(fakeTabWithSound);
		assert.equal(await join(ben.page, 'Ben', {code: ana.code}), '');
		await ben.page.click('#tool-mic');
		await ben.page.waitForFunction(() => window.__hywtVoice);
		const noise = (db) => say(ben.page, db === null ? 0 : 10 ** (db / 20) * Math.sqrt(3));
		await noise(null);
		await watches(ana.page, 'Ben', 'mic');
		await shareScreen(ana, ben);
		await quietScreens(ana.page, true);
		await listen(ana.page);
		await sleep(1000);
		const base = await screenLevel(ana.page);
		await noise(-36);
		await sleep(1500);
		const off = await screenLevel(ana.page);
		assert.ok(off < base + DUCK_DB + 1, `gate off: ${off} against ${base}`);
		await comfortable(ana.page, ['gate'], 1);
		await noise(null);
		await sleep(3000);
		await noise(-36);
		await sleep(4000);
		await heardSoFar(ana.page);
		await sleep(2000);
		const on = (await heardSoFar(ana.page)).map((row) => row[1]);
		assert.ok(middle(on) > base - 1, `gate on: ${middle(on)} against ${base}`);
	});
