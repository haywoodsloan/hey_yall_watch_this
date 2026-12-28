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
