// Sound comfort: the presets and the cleanup of friends' voices (engine/comfort.js), their
// controls, and loading what they need. "Offline" tests render in an OfflineAudioContext through
// the page's own stages; the others run real rooms. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeMic, fakeNoisyMic, join, launch, meterStage, person, sleep, stagePeak,
	startServer, watches,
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

// Makes the worklet module `name` fail to load until `window.__hywtBroken` is cleared, and, as
// Chromium does, a URL that failed once fail for good. (No route or DevTools block reaches a
// worklet's request.)
const breakModule = (page, name) => page.evaluate((file) => {
	const real = AudioWorklet.prototype.addModule, failed = new Set();
	window.__hywtBroken = true;
	window.__hywtModules = [];
	AudioWorklet.prototype.addModule = function addModule(url, options) {
		const href = String(url);
		if (href.includes(file)) {
			window.__hywtModules.push(href.split('/').pop());
			if (window.__hywtBroken) failed.add(href);
		}
		return failed.has(href) ? Promise.reject(new DOMException('no network', 'AbortError'))
			: real.call(this, url, options);
	};
}, name);

// What suppresses this page's microphone now.
const suppressedBy = (page, by) => page.waitForFunction((wanted) => {
	const capture = window.__hywtTest.room().captures.get('mic');
	return !!capture && capture.suppression === wanted;
}, by);

scene('a noise cancelling worklet that failed to load is loaded by switching it off and on', async () => {
	const ben = await visit({init: fakeNoisyMic});
	await breakModule(ben.page, 'denoise.worklet.js');
	await create(ben.page, 'Ben');
	await ben.page.click('#tool-mic');
	await suppressedBy(ben.page, 'browser');
	await ben.page.click('#tool-noise');
	await suppressedBy(ben.page, 'off');
	await ben.page.evaluate(() => { window.__hywtBroken = false; });
	await ben.page.click('#tool-noise');
	await ben.page.waitForSelector('#noise-menu:not([hidden])');
	await ben.page.click('#noise-menu [data-level="standard"]');
	await suppressedBy(ben.page, 'standard');
	assert.deepEqual(await ben.page.evaluate(() => window.__hywtModules),
		['denoise.worklet.js', 'denoise.worklet.js?retry=1']);
});

// A page to render in: the lobby, with the engine imported and `__rig` to build a sound's way
// through the page's own stages in an OfflineAudioContext.
let visitor = null;
after(() => visitor && visitor.close());
const renderer = async () => {
	if (visitor) return visitor.page;
	visitor = await person(browser, server.url);
	await visitor.page.evaluate(rigging);
	return visitor.page;
};
const rigging = async () => {
	const audio = await import('/js/engine/audio.js');
	const comfort = await import('/js/engine/comfort.js');
	const {outlet} = await import('/js/engine/watch.js');
	const RATE = 48000;
	const OFF = {on: false, step: 1};
	const rig = {
		audio, comfort, outlet, RATE,
		// The presets (and which sounds), the rest off.
		set: (config = {}) => comfort.setPresets({which: 'all', even: OFF, gentle: OFF, clear: OFF,
			...config}),
		amp: (db) => 10 ** (db / 20),
		dB: (level) => 20 * Math.log10(level),
		// Renders `seconds` of what `build(ctx)` connects; returns both channels. `step` is the
		// ceiling (dBFS, 0 for No limit); `at` maps a time (s) to what runs there.
		async render(seconds, build, {step = 0, at = {}} = {}) {
			audio.setCeiling(rig.amp(step));
			const ctx = new OfflineAudioContext(2, Math.round(seconds * RATE), RATE);
			await comfort.loadComfort(ctx);
			await audio.loadCeiling(ctx);
			await build(ctx);
			for (const [time, run] of Object.entries(at)) {
				ctx.suspend(Number(time)).then(async () => {
					await run(ctx);
					ctx.resume();
				});
			}
			const out = await ctx.startRendering();
			return [out.getChannelData(0), out.getChannelData(1)];
		},
		// A tone at `db` (its peak) into `into`, from `from` seconds.
		tone(ctx, into, db, {hz = 440, from = 0, shape = 'sine'} = {}) {
			const source = ctx.createOscillator(), level = ctx.createGain();
			source.type = shape;
			source.frequency.value = hz;
			level.gain.value = rig.amp(db);
			source.connect(level).connect(into);
			source.start(from);
			return level.gain;
		},
		// The front of a chain of `kind` with a volume of `level`, into the page's limiter.
		front(ctx, kind, level = 1, into = audio.output(ctx)) {
			const gain = ctx.createGain();
			gain.gain.value = level;
			gain.connect(into);
			return comfort.chain(ctx, kind, gain, {meter: kind === 'voice'}).head;
		},
		peak(channel, from = 0, to = Infinity) {
			let most = 0;
			const end = Math.min(channel.length, Math.round(to * RATE));
			for (let i = Math.round(from * RATE); i < end; i++) most = Math.max(most, Math.abs(channel[i]));
			return most;
		},
		// The peak (dB) from `from` seconds of a tone at `db` and `hz` through a `kind` chain
		// with `config`.
		async level(config, db, {hz = 440, kind = 'voice', from = 1, seconds = 1.5} = {}) {
			rig.set(config);
			const [left] = await rig.render(seconds, (ctx) => rig.tone(ctx, rig.front(ctx, kind),
				db, {hz}));
			return rig.dB(rig.peak(left, from));
		},
		// The robot voice's sound for `text`, as {samples, rate}.
		speech(text) {
			return new Promise((resolve) => {
				const worker = new Worker('/js/ui/robot/voice.worker.js', {type: 'module'});
				worker.onmessage = ({data}) => {
					worker.terminate();
					resolve(data);
				};
				worker.postMessage({id: 1, text, pitch: 1, rate: 1});
			});
		},
		play(ctx, into, {samples, rate}, {from = 0, level = 1} = {}) {
			const buffer = ctx.createBuffer(1, samples.length, rate);
			buffer.copyToChannel(samples, 0);
			const source = ctx.createBufferSource(), gain = ctx.createGain();
			source.buffer = buffer;
			gain.gain.value = level;
			source.connect(gain).connect(into);
			source.start(from);
		},
	};
	window.__rig = rig;
};
const rigged = async (run, arg) => (await renderer()).evaluate(run, arg);
const near = (value, wanted, how, what) => assert.ok(Math.abs(value - wanted) <= how,
	`${what}: ${value.toFixed(2)} is not ${wanted}`);

test('offline: with everything off, every sound comes out as before', async () => {
	const worst = await rigged(async () => {
		const rig = window.__rig, {audio, comfort, outlet} = rig;
		const {schedule, SOUNDS} = await import('/js/chimes.js');
		const speech = await rig.speech('Hey y\'all, watch this.');
		rig.set();
		const link = (voice) => ({voice, level: 1, place: null, spot: undefined});
		const kinds = {
			voice: [(ctx) => {
				const gauge = audio.gauge(ctx), gain = ctx.createGain();
				gauge.connect(gain).connect(audio.output(ctx));
				rig.tone(ctx, gauge, -12);
			}, (ctx) => rig.tone(ctx, outlet(link(true), ctx), -12)],
			screen: [(ctx) => {
				const gain = ctx.createGain();
				gain.connect(audio.screens(ctx));
				rig.tone(ctx, gain, -12);
			}, (ctx) => rig.tone(ctx, outlet(link(false), ctx), -12)],
			robot: [(ctx) => rig.play(ctx, audio.output(ctx), speech), (ctx) => {
				const level = ctx.createGain();
				level.connect(audio.output(ctx));
				rig.play(ctx, comfort.chain(ctx, 'room', level).head, speech);
			}],
		};
		for (const sound of Object.keys(SOUNDS)) {
			kinds[sound] = [(ctx) => schedule(ctx, sound, audio.output(ctx), 0.05),
				(ctx) => schedule(ctx, sound, comfort.roomHead(ctx), 0.05)];
		}
		const out = {};
		for (const [name, [before, now]] of Object.entries(kinds)) {
			const was = await rig.render(1.5, before), is = await rig.render(1.5, now);
			let most = 0, loudest = 0;
			for (let c = 0; c < 2; c++) {
				for (let i = 0; i < was[c].length; i++) {
					most = Math.max(most, Math.abs(was[c][i] - is[c][i]));
					loudest = Math.max(loudest, Math.abs(was[c][i]));
				}
			}
			out[name] = {most, loudest};
		}
		return out;
	});
	for (const [name, {most, loudest}] of Object.entries(worst)) {
		assert.ok(loudest > 0.01 && most < 1e-6, `${name}: ${most} off, at ${loudest}`);
	}
});

test('offline: Even out loudness follows its table at each strength', async () => {
	const table = [[-12, [-16, -18, -21]], [-24, [-24, -24, -24]], [-36, [-32, -30, -27]],
		[-60, [-60, -60, -60]]];
	for (const [db, outs] of table) {
		const got = await rigged(async (level) => {
			const off = await window.__rig.level({}, level);
			const all = [];
			for (const step of [0, 1, 2]) {
				all.push(await window.__rig.level({even: {on: true, step}}, level) - off);
			}
			return all;
		}, db);
		for (const [step, change] of got.entries()) near(change, outs[step] - db, 1.5, `${db} at ${step}`);
	}
});

test('offline: a sudden loud tone is turned down from its first sample, on either ear', async () => {
	const over = await rigged(async () => {
		const rig = window.__rig;
		rig.set({even: {on: true, step: 2}});
		const channels = await rig.render(4, (ctx) => {
			const merger = ctx.createChannelMerger(2);
			merger.connect(rig.front(ctx, 'screen'));
			for (const ear of [0, 1]) {
				const gain = ctx.createGain();
				gain.connect(merger, 0, ear);
				const level = rig.tone(ctx, gain, -36);
				level.setValueAtTime(rig.amp(-12), 2);
			}
		});
		return channels.map((each) => rig.dB(rig.peak(each, 2)) - rig.dB(rig.peak(each, 3)));
	});
	for (const by of over) assert.ok(by <= 0.5 && by > -3, `${over}`);
});

test('offline: each sound is evened by itself, and volume and balance stay', async () => {
	const got = await rigged(async () => {
		const rig = window.__rig;
		// Two voices, each into an ear of its own.
		const both = async (on, {loud = -12, soft = -36, volume = 1} = {}) => {
			rig.set(on ? {even: {on: true, step: 1}} : {});
			const channels = await rig.render(2, (ctx) => {
				const merger = ctx.createChannelMerger(2);
				merger.connect(rig.audio.output(ctx));
				for (const [ear, db] of [loud, soft].entries()) {
					const gain = ctx.createGain();
					gain.connect(merger, 0, ear);
					if (db !== null) rig.tone(ctx, rig.front(ctx, 'voice', volume, gain), db,
						{hz: ear ? 660 : 440});
				}
			});
			return channels.map((each) => rig.dB(rig.peak(each, 1)));
		};
		const offs = await both(false), together = await both(true);
		const alone = [(await both(true, {soft: null}))[0], (await both(true, {loud: null}))[1]];
		const halved = await both(true, {volume: 0.5});
		// A screen's two ears.
		rig.set({even: {on: true, step: 2}});
		const screen = await rig.render(2, (ctx) => {
			const merger = ctx.createChannelMerger(2);
			merger.connect(rig.front(ctx, 'screen'));
			for (const [ear, db] of [-12, -24].entries()) {
				const gain = ctx.createGain();
				gain.connect(merger, 0, ear);
				rig.tone(ctx, gain, db);
			}
		});
		return {together: together.map((db, i) => db - offs[i]), alone: alone.map((db, i) => db - offs[i]),
			halved: halved.map((db, i) => db - together[i]),
			ears: rig.dB(rig.peak(screen[0], 1)) - rig.dB(rig.peak(screen[1], 1))};
	});
	for (const i of [0, 1]) {
		near(got.together[i], got.alone[i], 1, 'together and alone');
		near(got.halved[i], -6, 1, 'half the volume');
	}
	near(got.ears, 12, 0.1, 'the ears keep their difference');
});

test('offline: Gentler sound and Clearer speech change what their tables say', async () => {
	const got = await rigged(async () => {
		const rig = window.__rig;
		const out = [];
		for (const step of [0, 1, 2]) {
			const change = async (which, hz) => await rig.level({[which]: {on: true, step}}, -24, {hz})
				- await rig.level({}, -24, {hz});
			out.push({high: await change('gentle', 8000), low: await change('gentle', 500),
				lift: await change('clear', 2500), rumble: await change('clear', 100),
				middle: await change('clear', 500)});
		}
		return out;
	});
	for (const [step, one] of got.entries()) {
		near(one.high, [-6, -10, -13][step], 1.5, `gentle at 8 kHz, ${step}`);
		near(one.low, 0, 0.5, `gentle at 500 Hz, ${step}`);
		near(one.lift, [3, 6, 9][step], 1, `clear at 2.5 kHz, ${step}`);
		near(one.rumble, -5, 1.5, `clear at 100 Hz, ${step}`);
		near(one.middle, 0, 1.5, `clear at 500 Hz, ${step}`);
	}
});

test('offline: with every preset at Strong, nothing passes the ceiling', async () => {
	const got = await rigged(async () => {
		const rig = window.__rig;
		const sounds = {
			sine: (ctx, into) => rig.tone(ctx, into, rig.dB(5)),
			square: (ctx, into) => rig.tone(ctx, into, rig.dB(5), {shape: 'square'}),
			burst: (ctx, into) => rig.tone(ctx, into, rig.dB(5), {shape: 'square', from: 0.5}),
			four: (ctx, into) => {
				for (const [shape, hz] of [['sine', 440], ['square', 300], ['square', 997],
					['sawtooth', 120]]) rig.tone(ctx, into, rig.dB(5), {shape, hz});
			},
		};
		const on = {on: true, step: 2};
		rig.set({even: on, gentle: on, clear: on});
		const out = [];
		for (const step of [-24, -18, -12, -6, 0]) {
			for (const [name, make] of Object.entries(sounds)) {
				const channels = await rig.render(1, (ctx) => make(ctx, rig.front(ctx, 'voice', 5)),
					{step});
				out.push({name, step, db: rig.dB(Math.max(...channels.map((c) => rig.peak(c))))});
			}
		}
		rig.audio.setCeiling(1);
		return out;
	});
	for (const {name, step, db} of got) assert.ok(db <= step + 0.01, `${name}: ${db} under ${step}`);
});

test('offline: switching a preset during a tone leaves no gap', async () => {
	const longest = await rigged(async () => {
		const rig = window.__rig;
		const on = {on: true, step: 2};
		rig.set();
		const at = {};
		for (const [i, config] of [{even: on}, {even: on, gentle: on}, {even: on, gentle: on,
			clear: on}, {clear: on}, {}].entries()) at[0.3 * (i + 1)] = () => rig.set(config);
		const [left] = await rig.render(2, (ctx) => rig.tone(ctx, rig.front(ctx, 'voice'), -20), {at});
		let quiet = 0, most = 0;
		for (let i = 480; i < left.length; i++) {
			quiet = Math.abs(left[i]) < rig.amp(-45) ? quiet + 1 : 0;
			most = Math.max(most, quiet);
		}
		return most / rig.RATE;
	});
	assert.ok(longest < 0.05, `silent for ${longest} s`);
});

test('a reading that is cut off leaves no chain', async () => {
	const counts = await rigged(async () => {
		const {comfort} = window.__rig;
		const {speakRobot} = await import('/js/ui/robot/voice.js');
		const waited = (wanted) => new Promise((resolve) => {
			const timer = setInterval(() => {
				if (comfort.liveChains() !== wanted) return;
				clearInterval(timer);
				resolve();
			}, 20);
		});
		const before = comfort.liveChains();
		const cut = speakRobot([{text: 'A long sentence, to be cut off before it ends.', volume: 1}],
			() => {}, 1);
		await waited(before + 1);
		cut();
		const after = comfort.liveChains();
		let done = false;
		speakRobot([{text: 'Hi.', volume: 1}], () => { done = true; }, 1);
		await waited(before + 1);
		await waited(before);
		return {before, after, done};
	});
	assert.equal(counts.after, counts.before);
});

// Sets what Sound comfort holds, as a click in Settings would.
const choose = (page, name, change) => page.evaluate(async ([which, value]) => {
	(await import('/js/comfort.js')).comfort.set(which, value);
}, [name, change]);
const ALL = ['even', 'gentle', 'clear'];

// Notes in `__hywtFiles` each file a page asks for that Sound comfort loads: the worklets' modules,
// which no request event or resource timing reports, and RNNoise's module.
const noteFiles = () => {
	window.__hywtFiles = [];
	const note = (url) => {
		const file = String(url).split('/').pop();
		if (/^(comfort\.worklet|denoise\.worklet|rnnoise\.wasm)/.test(file)) window.__hywtFiles.push(file);
	};
	const add = AudioWorklet.prototype.addModule, get = window.fetch;
	AudioWorklet.prototype.addModule = function addModule(url, options) {
		note(url);
		return add.call(this, url, options);
	};
	window.fetch = (url, options) => {
		note(url);
		return get.call(window, url, options);
	};
};
const files = (page) => page.evaluate(() => window.__hywtFiles);

test('offline: Which sounds picks what the presets change, sound by sound', async () => {
	const got = await rigged(async () => {
		const rig = window.__rig, {audio, comfort, outlet} = rig;
		const {schedule, SOUNDS} = await import('/js/chimes.js');
		const link = (voice) => ({voice, level: 1, place: null, spot: undefined});
		// A tone at 8 kHz, which Gentler sound turns down.
		const tone = (ctx, into) => rig.tone(ctx, into, -24, {hz: 8000});
		const kinds = {
			voice: (ctx) => tone(ctx, outlet(link(true), ctx)),
			screen: (ctx) => tone(ctx, outlet(link(false), ctx)),
			robot: (ctx) => {
				const level = ctx.createGain();
				level.connect(audio.output(ctx));
				tone(ctx, comfort.chain(ctx, 'room', level).head);
			},
		};
		for (const sound of Object.keys(SOUNDS)) {
			kinds[`${sound} chime`] = (ctx) => schedule(ctx, sound, comfort.roomHead(ctx), 0.05);
		}
		const energy = async (build) => {
			const [left] = await rig.render(0.6, build);
			return rig.dB(Math.sqrt(left.reduce((sum, sample) => sum + sample * sample, 0) / left.length));
		};
		const out = {};
		for (const which of ['all', 'voices', 'screens']) {
			for (const [name, build] of Object.entries(kinds)) {
				rig.set();
				const off = await energy(build);
				rig.set({which, gentle: {on: true, step: 2}, even: {on: true, step: 2}});
				out[`${which}|${name}`] = await energy(build) - off;
			}
		}
		return out;
	});
	for (const [key, change] of Object.entries(got)) {
		const [which, name] = key.split('|');
		const shaped = which === 'all' || (which === 'voices' && name === 'voice')
			|| (which === 'screens' && name === 'screen');
		if (shaped) assert.ok(Math.abs(change) > 0.5, `${key} did not change: ${change}`);
		else assert.ok(Math.abs(change) <= 0.1, `${key} changed by ${change}`);
	}
});

scene('entering a room with everything off loads nothing new; a chime loads what it needs', async () => {
	const ana = await visit({init: noteFiles});
	const code = await create(ana.page, 'Ana');
	const ben = await visit();
	await ben.page.evaluate(fakeMic);
	assert.equal(await join(ben.page, 'Ben', {code}), '');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	await sleep(500);
	assert.deepEqual(await files(ana.page), []);
	// A preset on with no sound to shape: nothing is loaded until one plays.
	const cat = await visit({init: noteFiles});
	await choose(cat.page, 'even', {on: true});
	await cat.page.click('#lobby-settings');
	await cat.page.click('#settings-done');
	await cat.page.evaluate(async () => (await import('/js/engine/audio.js')).resumeAudio());
	await sleep(500);
	assert.deepEqual(await files(cat.page), [], 'no sound yet');
	await cat.page.evaluate(async () => (await import('/js/chimes.js')).chime('join'));
	assert.deepEqual(await files(cat.page), ['comfort.worklet.js']);
});

scene('a reading that is the first sound is shaped, also where the preset comes on in the middle',
	async () => {
		for (const late of [false, true]) {
			const page = (await visit({init: () => {
				window.__hywtShaped = 0;
				const Node = window.AudioWorkletNode;
				window.AudioWorkletNode = class extends Node {
					constructor(...args) {
						super(...args);
						if (args[1] === 'hywt-even') window.__hywtShaped++;
					}
				};
			}})).page;
			await page.click('#lobby-settings');
			await page.click('#settings-done');
			if (!late) await choose(page, 'even', {on: true});
			await page.evaluate(async () => {
				await (await import('/js/engine/audio.js')).resumeAudio();
				const {speakRobot} = await import('/js/ui/robot/voice.js');
				speakRobot([{text: 'A long sentence, which goes on for a while, and then for a while '
					+ 'longer, so that there is time to change a setting.', volume: 1}], () => {}, 1);
			});
			if (late) {
					await sleep(1500);
				await choose(page, 'even', {on: true});
			}
			await page.waitForFunction(() => window.__hywtShaped > 0, null, {timeout: 8000});
		}
	});

scene('the speaker test and the ceiling\'s test are never shaped', async () => {
	const ana = await visit();
	await ana.page.click('#lobby-settings');
	await meterStage(ana.page);
	const loudest = async (button, ms) => {
		await stagePeak(ana.page);
		await ana.page.click(button);
		await sleep(ms);
		return 20 * Math.log10(await stagePeak(ana.page));
	};
	const before = [await loudest('#settings-speaker-test', 900),
		await loudest('#settings-ceiling-test', 1800)];
	for (const name of ALL) await choose(ana.page, name, {on: true, step: 2});
	await ana.page.evaluate(async () => (await import('/js/engine/comfort.js')).loadComfort(
		(await import('/js/engine/audio.js')).audioContext()));
	const after = [await loudest('#settings-speaker-test', 900),
		await loudest('#settings-ceiling-test', 1800)];
	for (const [at, db] of after.entries()) near(db, before[at], 0.5, `test ${at}`);
});

scene('Settings shows Sound comfort, in the lobby and in a room, with a slider only while on',
	async () => {
		const ana = await visit();
		const words = () => ana.page.$eval('#settings-comfort', (part) => part.innerText
			.split('\n').map((line) => line.trim()).filter(Boolean));
		const sliders = () => ana.page.$$eval('#settings-comfort input[type="range"]',
			(all) => all.filter((each) => each.offsetParent !== null).map((each) => each.id));
		await ana.page.click('#lobby-settings');
		assert.ok(await ana.page.isVisible('#settings-comfort'));
		const shown = await words();
		for (const line of ['Sound comfort', 'Changes only what you hear.', 'How things sound',
			'Which sounds', 'All sound', 'Friends\' voices', 'Shared audio',
			'Your computer\'s voices can\'t be shaped.', 'Even out loudness',
			'Brings loud and quiet closer together.', 'Gentler sound', 'Softens sharp, high sounds.',
			'Clearer speech', 'Brings out the parts of speech that carry words.']) {
			assert.ok(shown.includes(line), line);
		}
		assert.deepEqual(await sliders(), []);
		const name = (id) => ana.page.$eval(id, (each) => [each.getAttribute('aria-label'),
			each.getAttribute('aria-valuetext')]);
		await ana.page.click('#settings-comfort-gentle');
		assert.deepEqual(await sliders(), ['settings-comfort-gentle-step']);
		assert.deepEqual(await name('#settings-comfort-gentle-step'),
			['Gentler sound strength', 'Medium']);
		await ana.page.focus('#settings-comfort-gentle-step');
		await ana.page.keyboard.press('End');
		assert.deepEqual(await name('#settings-comfort-gentle-step'),
			['Gentler sound strength', 'Strong']);
		await ana.page.keyboard.press('Home');
		assert.deepEqual(await name('#settings-comfort-gentle-step'),
			['Gentler sound strength', 'Light']);
		// Off keeps the step.
		await ana.page.click('#settings-comfort-gentle');
		assert.deepEqual(await sliders(), []);
		await ana.page.click('#settings-comfort-gentle');
		assert.equal(await ana.page.inputValue('#settings-comfort-gentle-step'), '0');
		// The radios move with the arrows.
		await ana.page.focus('#settings-which-all');
		await ana.page.keyboard.press('ArrowRight');
		assert.equal(await ana.page.isChecked('#settings-which-voices'), true);
		assert.equal((await ana.page.evaluate(() => JSON.parse(localStorage.getItem('hywt.comfort'))))
			.which, 'voices');
		await ana.page.click('#settings-done');
		await create(ana.page, 'Ana');
		await ana.page.click('#room-settings');
		assert.ok(await ana.page.isVisible('#settings-comfort'));
		assert.equal(await ana.page.getAttribute('#settings-comfort-gentle', 'aria-checked'), 'true');
	});

scene('the choices are kept over a reload, follow in another tab, and survive other settings',
	async () => {
		const ana = await visit();
		const other = await ana.context.newPage();
		await other.goto(server.url);
		await other.click('#lobby-settings');
		await ana.page.click('#lobby-settings');
		await ana.page.click('#settings-comfort-clear');
		await other.waitForSelector('#settings-comfort-clear[aria-checked="true"]');
		await other.click('#settings-sounds');
		const kept = () => ana.page.evaluate(() => localStorage.getItem('hywt.comfort'));
		const value = await kept();
		await ana.page.click('#settings-chat-sound');
		assert.equal(await kept(), value);
		await ana.page.reload();
		await ana.page.click('#lobby-settings');
		assert.equal(await ana.page.getAttribute('#settings-comfort-clear', 'aria-checked'), 'true');
		await other.close();
	});

// The voice gate's inputs, built in the page: 48 kHz samples of speech at `db` (RMS) and noise.
const gateRig = async () => {
	const rig = window.__rig, RATE = 48000;
	if (rig.speechAt) return;
	const said = await rig.speech('Hey y\'all, watch this. The quick brown fox jumps over the lazy '
		+ 'dog, and then it sleeps for a while.');
	const off = new OfflineAudioContext(1, Math.ceil(said.samples.length * RATE / said.rate), RATE);
	rig.play(off, off.destination, said);
	const speech = (await off.startRendering()).getChannelData(0);
	const rms = Math.sqrt(speech.reduce((sum, each) => sum + each * each, 0) / speech.length);
	rig.speechAt = (db) => speech.map((each) => each * rig.amp(db) / rms);
	let state = 1;
	// Seeded white noise at `db` RMS.
	rig.noise = (db, seconds, seed) => {
		if (seed) state = seed;
		return Float32Array.from({length: Math.round(seconds * RATE)}, () => {
			state = (state * 48271) % 2147483647;
			return (state / 2147483647 * 2 - 1) * rig.amp(db) * Math.sqrt(3);
		});
	};
	// What a voice's chain with cleanup `clean` (null for none) makes of `samples`.
	rig.cleaned = async (samples, clean, kind = 'voice', at = {}) => {
		rig.set();
		let chain;
		const [left] = await rig.render(samples.length / RATE + 0.02, (ctx) => {
			const gain = ctx.createGain();
			gain.connect(rig.audio.output(ctx));
			chain = rig.comfort.chain(ctx, kind, gain, {meter: kind === 'voice', clean});
			const buffer = ctx.createBuffer(1, samples.length, RATE);
			buffer.copyToChannel(samples, 0);
			const source = ctx.createBufferSource();
			source.buffer = buffer;
			source.connect(chain.head);
			source.start();
			rig.chain = chain;
		}, {at});
		return left;
	};
	// The mean square of 10 ms from sample `at`.
	rig.power = (samples, at) => {
		let sum = 0;
		for (let i = at; i < at + 480; i++) sum += samples[i] * samples[i];
		return sum / 480;
	};
};
const gateRigged = async (run, arg) => {
	await (await renderer()).evaluate(gateRig);
	return rigged(run, arg);
};

test('offline: the automatic gate keeps speech whole and shuts what lies between it', async () => {
	const runs = await gateRigged(async () => {
		const rig = window.__rig, out = [];
		for (const [level, noise] of [[-24, null], [-36, null], [-24, -55], [-36, -55], [-24, -45]]) {
			const speech = rig.speechAt(level);
			const second = 48000;
			// Noise, speech, noise, 7 s of digital silence, noise, speech, noise.
			const parts = [[3, false], [speech.length / second, true], [3, false], [7, 'silence'],
				[3, false], [speech.length / second, true], [2, false]];
			const lengths = parts.map(([seconds]) => Math.round(seconds * second / 480) * 480);
			const total = lengths.reduce((a, b) => a + b, 0);
			const alone = new Float32Array(total), into = new Float32Array(total);
			let at = 0;
			const starts = [0];
			for (const [i, [, what]] of parts.entries()) {
				if (what === 'silence') starts.push(at + lengths[i]);
				else {
					if (what === true) alone.set(speech.subarray(0, lengths[i]), at);
					const hiss = noise === null ? null : rig.noise(noise, lengths[i] / second, 7 + i);
					for (let s = 0; s < lengths[i]; s++) {
						into[at + s] = alone[at + s] + (hiss ? hiss[s] : 0);
					}
				}
				at += lengths[i];
			}
			const gated = await rig.cleaned(into, {gate: true, strictness: 1});
			const plain = await rig.cleaned(into, null);
			const speechLevel = rig.amp(level) ** 2;
			const talking = [];
			for (let s = 0; s + 480 <= total; s += 480) {
				talking.push(rig.power(alone, s) >= speechLevel / 100);
			}
			let wanted = 0, kept = 0, shutBad = 0, shut = 0;
			for (let i = 0; i < talking.length; i++) {
				const s = i * 480, went = rig.power(plain, s), came = rig.power(gated, s + 480);
				if (talking[i]) {
					wanted++;
					if (Math.abs(10 * Math.log10(came / went)) < 1) kept++;
					continue;
				}
				// More than 0.5 s from any speech, 2 s after the sound starts or returns.
				const near = talking.slice(Math.max(0, i - 50), i + 51).some(Boolean);
				const since = s - Math.max(...starts.filter((start) => start <= s));
				const silent = rig.power(into, s) === 0;
				if (near || since < 2 * second || silent) continue;
				shut++;
				if (!(came <= went / 1e4 || came <= rig.amp(-80) ** 2)) shutBad++;
			}
			out.push({level, noise, kept: kept / wanted, wanted, shut, shutBad});
		}
		return out;
	});
	for (const run of runs) {
		const what = `speech ${run.level}, noise ${run.noise}`;
		assert.ok(run.wanted > 200 && run.kept >= 0.98, `${what}: ${run.kept} of ${run.wanted} kept`);
		if (run.noise !== null) assert.ok(run.shut > 100, `${what}: ${run.shut} stretches checked`);
		assert.equal(run.shutBad, 0, `${what}: ${run.shutBad} of ${run.shut} left open`);
	}
});

test('offline: noise alone passes Gentle, and Automatic and Strict shut it; a tone passes all three',
	async () => {
		const got = await gateRigged(async () => {
			const rig = window.__rig, second = 48000;
			const db = (power) => 10 * Math.log10(power || 1e-20);
			const change = async (samples, strictness, from) => {
				const gated = await rig.cleaned(samples, {gate: true, strictness});
				const plain = await rig.cleaned(samples, null);
				let went = 0, came = 0;
				for (let s = from; s + 960 <= samples.length; s += 480) {
					went += rig.power(plain, s);
					came += rig.power(gated, s + 480);
				}
				return db(came / went);
			};
			const noise = rig.noise(-45, 4, 3);
			const tone = Float32Array.from({length: 2 * second},
				(_, i) => rig.amp(-20) * Math.sin(2 * Math.PI * 440 * i / second));
			const out = {noise: [], tone: [], returns: []};
			for (const strictness of [0, 1, 2]) {
				out.noise.push(await change(noise, strictness, 2 * second));
				out.tone.push(await change(tone, strictness, second / 2));
			}
			for (const offset of [0, 1, 127, 240, 479]) {
				for (const fade of [0, 2400]) {
					const into = new Float32Array(3 * second + 7 * second + offset + 4 * second);
					into.set(rig.noise(-45, 3, 5), 0);
					const back = rig.noise(-45, 4, 9);
					for (let i = 0; i < fade; i++) back[i] *= i / fade;
					into.set(back, 10 * second + offset);
					out.returns.push(await change(into, 1, 12 * second + offset));
				}
			}
			return out;
		});
		assert.ok(Math.abs(got.noise[0]) < 1, `Gentle: ${got.noise[0]}`);
		for (const strictness of [1, 2]) assert.ok(got.noise[strictness] <= -40, `${got.noise}`);
		for (const each of got.tone) assert.ok(Math.abs(each) < 0.5, `tone: ${got.tone}`);
		for (const each of got.returns) assert.ok(each <= -40, `after silence: ${got.returns}`);
	});

test('offline: the gate leaves screens and room sounds alone, delays by 11 ms at most, and switches '
	+ 'without a gap', async () => {
	const got = await gateRigged(async () => {
		const rig = window.__rig, second = 48000;
		const noise = rig.noise(-45, 3, 3);
		const clean = {gate: true, strictness: 2};
		const same = {};
		for (const kind of ['screen', 'room']) {
			const was = await rig.cleaned(noise, null, kind);
			const is = await rig.cleaned(noise, clean, kind);
			same[kind] = was.reduce((most, each, i) => Math.max(most, Math.abs(each - is[i])), 0);
		}
		const click = new Float32Array(second);
		for (let i = 0; i < 4800; i++) click[9600 + i] = 0.3 * Math.sin(2 * Math.PI * 440 * i / second);
		const onset = (channel) => channel.findIndex((each) => Math.abs(each) > 0.001);
		const delay = (onset(await rig.cleaned(click, clean))
			- onset(await rig.cleaned(click, null))) / second;
		const tone = Float32Array.from({length: 2 * second},
			(_, i) => rig.amp(-20) * Math.sin(2 * Math.PI * 440 * i / second));
		const at = {};
		for (const [i, next] of [clean, null, clean, {gate: true, strictness: 0}].entries()) {
			at[0.3 * (i + 1)] = () => rig.chain.set(next);
		}
		const out = await rig.cleaned(tone, null, 'voice', at);
		let quiet = 0, most = 0;
		for (let i = 480; i < tone.length; i++) {
			quiet = Math.abs(out[i]) < rig.amp(-45) ? quiet + 1 : 0;
			most = Math.max(most, quiet);
		}
		return {same, delay, gap: most / second};
	});
	assert.ok(got.same.screen < 1e-6 && got.same.room < 1e-6, JSON.stringify(got.same));
	assert.ok(got.delay >= 0.009 && got.delay <= 0.011, `delayed ${got.delay} s`);
	assert.ok(got.gap < 0.05, `silent for ${got.gap} s`);
});

// How loud the first friend's voice is on this page, after cleanup (dBFS).
const voiceLevel = (page) => page.evaluate(() => {
	const watcher = [...window.__hywtTest.room().streams.watchers.values()]
		.find((each) => each.voice);
	return 20 * Math.log10(watcher.loudness || 1e-9);
});

// Ben's noisy microphone, its noise cancelling off, and Ana watching him.
const noisyRoom = async (options = {}) => {
	const ana = await visit(options);
	const code = await create(ana.page, 'Ana');
	const ben = await visit();
	await ben.page.evaluate(() => localStorage.setItem('hywt.settings.v1',
		JSON.stringify({noiseCancel: false})));
	await ben.page.reload();
	await ben.page.evaluate(fakeNoisyMic);
	assert.equal(await join(ben.page, 'Ben', {code}), '');
	await ben.page.click('#tool-mic');
	await ben.page.waitForFunction(() => window.__hywtVoice);
	const say = (db) => ben.page.evaluate((amplitude) => {
		window.__hywtVoice.value = amplitude;
	}, db === null ? 0 : 10 ** (db / 20) * Math.sqrt(3));
	await say(null);
	await watches(ana.page, 'Ben', 'mic');
	return {ana, ben, say};
};

scene('a gate on a friend\'s noise keeps it from turning screens down, also while hidden',
	async () => {
		const {ana, say} = await noisyRoom();
		await ana.page.evaluate(() => {
			Object.defineProperty(document, 'hidden', {configurable: true, get: () => true});
			Object.defineProperty(document, 'visibilityState', {configurable: true,
				get: () => 'hidden'});
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await say(-38);
		await sleep(1500);
		assert.ok(await voiceLevel(ana.page) > -48, 'heard with the gate off');
		await choose(ana.page, 'gate', {on: true});
		await sleep(4500);
		assert.ok(await voiceLevel(ana.page) < -55, `${await voiceLevel(ana.page)} through the gate`);
	});

// The noise reaches the page a few dB under what Ben's page makes, so "heard" is above -48: the
// gate shuts below -55.
scene('a comfort worklet that fails to load, or stops, says so, and switching off and on tries again',
	async () => {
		const {ana, say} = await noisyRoom({init: () => {
			window.__hywtNodes = [];
			const Node = window.AudioWorkletNode;
			window.AudioWorkletNode = class extends Node {
				constructor(...args) {
					super(...args);
					window.__hywtNodes.push(Object.assign(this, {processorName: args[1]}));
				}
			};
		}});
		const {page} = ana;
		await breakModule(page, 'comfort.worklet.js');
		const gates = () => page.evaluate(() => window.__hywtNodes
			.filter((node) => node.processorName === 'hywt-gate').length);
		await say(-38);
		await page.click('#room-settings');
		await page.click('#settings-comfort-gate');
		await page.waitForSelector('#settings-comfort-gate-warning >> text=Couldn\'t start.');
		assert.equal(await gates(), 0);
		await sleep(1000);
		assert.ok(await voiceLevel(page) > -48, 'it plays as it came');
		await page.evaluate(() => { window.__hywtBroken = false; });
		await page.click('#settings-comfort-gate');
		await page.click('#settings-comfort-gate');
		await page.waitForFunction(() => window.__hywtNodes
			.some((node) => node.processorName === 'hywt-gate'));
		assert.deepEqual(await page.evaluate(() => window.__hywtModules),
			['comfort.worklet.js', 'comfort.worklet.js?retry=1']);
		assert.ok(await page.isHidden('#settings-comfort-gate-warning'));
		await page.evaluate(() => window.__hywtNodes.at(-1)
			.dispatchEvent(new Event('processorerror')));
		await page.waitForSelector('#settings-comfort-gate-warning >> text=Couldn\'t start.');
		await sleep(1000);
		assert.ok(await voiceLevel(page) > -48, 'it plays without the gate');
		await page.click('#settings-comfort-gate');
		await page.click('#settings-comfort-gate');
		await page.waitForFunction(() => window.__hywtNodes
			.filter((node) => node.processorName === 'hywt-gate').length === 2);
		// Only new nodes are made: the module stays loaded.
		assert.equal((await page.evaluate(() => window.__hywtModules)).length, 2);
	});

// What a voice's chain with cleanup `clean` makes of `samples`, its suppressor in from the start.
const denoiseRig = () => {
	const rig = window.__rig;
	if (rig.denoised) return;
	rig.denoised = async (samples, clean) => {
		rig.set();
		let chain;
		const [left] = await rig.render(samples.length / rig.RATE + 0.05, async (ctx) => {
			const gain = ctx.createGain();
			gain.connect(rig.audio.output(ctx));
			chain = rig.comfort.chain(ctx, 'voice', gain, {meter: true, clean});
			while (clean?.denoise && !chain.cancelling) await new Promise((r) => setTimeout(r, 20));
			const buffer = ctx.createBuffer(1, samples.length, rig.RATE);
			buffer.copyToChannel(samples, 0);
			const source = ctx.createBufferSource();
			source.buffer = buffer;
			source.connect(chain.head);
			source.start();
		});
		chain.stop();
		return left;
	};
	// Which lag (samples) lines `out` up best with `into`, from sample `from` on.
	rig.lag = (into, out, from = 0) => {
		let best = 0, most = -Infinity;
		for (let lag = 0; lag < 2600; lag++) {
			let sum = 0;
			for (let i = from; i < into.length - 2600; i++) sum += into[i] * out[i + lag];
			if (sum > most) {
				most = sum;
				best = lag;
			}
		}
		return best;
	};
};
const denoiseRigged = async (run, arg) => {
	await (await renderer()).evaluate(gateRig);
	await (await renderer()).evaluate(denoiseRig);
	return rigged(run, arg);
};

test('offline: noise cancelling lowers noise by its strength, keeps speech, and lines up both parts',
	async () => {
		const got = await denoiseRigged(async () => {
			const rig = window.__rig, second = 48000;
			const clean = (strength) => ({gate: false, strictness: 1, denoise: true, strength});
			const change = (was, is, from, shift = 1440) => {
				let went = 0, came = 0;
				for (let i = from; i + shift < was.length; i++) {
					went += was[i] ** 2;
					came += is[i + shift] ** 2;
				}
				return 10 * Math.log10(came / went);
			};
			const noise = rig.noise(-30, 3, 11);
			const speech = rig.speechAt(-24);
			const noiseOff = await rig.denoised(noise, null), speechOff = await rig.denoised(speech, null);
			const out = {noise: [], speech: [], lags: {}};
			for (const strength of [0, 1, 2]) {
				out.noise.push(change(noiseOff, await rig.denoised(noise, clean(strength)), second));
				const said = await rig.denoised(speech, clean(strength));
				out.speech.push(change(speechOff, said, 0));
				// Against the render with nothing on: the page's limiter has a delay of its own.
				if (strength === 2) out.lags.strong = rig.lag(speechOff, said);
			}
			// At Medium only the uncleaned part of noise is left.
			out.lags.medium = rig.lag(noiseOff.subarray(0, second), (await rig.denoised(noise, clean(1)))
				.subarray(0, second + 2600), 4800);
			out.lags.both = rig.lag(speechOff, await rig.denoised(speech, {...clean(2), gate: true,
				strictness: 0}));
			return out;
		});
		near(got.noise[0], -6, 1.5, 'Light');
		near(got.noise[1], -12, 2, 'Medium');
		assert.ok(got.noise[2] <= -30, `Strong: ${got.noise[2]}`);
		for (const each of got.speech) near(each, 0, 2, 'speech');
		for (const name of ['strong', 'medium']) near(got.lags[name], 1440, 48, name);
		assert.ok(got.lags.strong <= 1488, `${got.lags.strong}`);
		assert.ok(got.lags.both <= 2016, `both: ${got.lags.both}`);
	});

// Counts the suppressors a page has made and not stopped.
const countSuppressors = () => {
	window.__hywtSuppressors = [];
	const Node = window.AudioWorkletNode;
	window.AudioWorkletNode = class extends Node {
		constructor(...args) {
			super(...args);
			if (args[1] !== 'hywt-denoise') return;
			const entry = {stopped: false};
			window.__hywtSuppressors.push(entry);
			const post = this.port.postMessage.bind(this.port);
			this.port.postMessage = (message, ...rest) => {
				if (message.type === 'stop') entry.stopped = true;
				post(message, ...rest);
			};
		}
	};
};
const running = (page) => page.evaluate(() => window.__hywtSuppressors
	.filter((each) => !each.stopped).length);
// Who this page noise cancels, and who the limit leaves out.
const cleanedOf = (page) => page.evaluate(() => {
	const room = window.__hywtTest.room();
	const voices = [...room.streams.watchers.values()].filter((each) => each.voice);
	const names = (list) => list.map((each) => room.members.get(each.sharer).name).sort();
	return {cancelled: names(voices.filter((each) => each.clean?.denoise)),
		limited: names(voices.filter((each) => each.limited))};
});

scene('with six friends\' microphones on, four are noise cancelled, in join order', async () => {
	const ana = await visit({init: countSuppressors});
	const code = await create(ana.page, 'Ana');
	const names = ['Ben', 'Cat', 'Dan', 'Eve', 'Fay', 'Gil'];
	const friends = {};
	for (const name of names) {
		const each = await visit();
		await each.page.evaluate(fakeMic);
		assert.equal(await join(each.page, name, {code}), '');
		await each.page.click('#tool-mic');
		await watches(ana.page, name, 'mic');
		friends[name] = each;
	}
	await choose(ana.page, 'denoise', {on: true});
	await ana.page.waitForFunction(() => window.__hywtSuppressors.filter((s) => !s.stopped).length === 4);
	assert.deepEqual(await cleanedOf(ana.page),
		{cancelled: ['Ben', 'Cat', 'Dan', 'Eve'], limited: ['Fay', 'Gil']});
	// A microphone goes off: the next takes its place.
	await friends.Ben.page.click('#tool-mic');
	await ana.page.waitForFunction(() => {
		const room = window.__hywtTest.room();
		return [...room.streams.watchers.values()]
			.some((each) => room.members.get(each.sharer).name === 'Fay' && each.clean?.denoise);
	});
	await sleep(500);
	assert.equal(await running(ana.page), 4);
	assert.deepEqual((await cleanedOf(ana.page)).limited, ['Gil']);
	await friends.Ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	await ana.page.waitForFunction(() => [...window.__hywtTest.room().streams.watchers.values()]
		.filter((each) => each.limited).length === 2);
	const why = 'Noise not cancelled: 4 voices at a time.';
	for (const name of names) {
		await openCleanup(ana.page, name);
		assert.equal((await lines(ana.page, name)).includes(why), ['Fay', 'Gil'].includes(name), name);
	}
	// Own settings come first: Gil's ask for it, so Gil is in and the last by join order is out.
	await switchOf(ana.page, 'Gil', 'Voice gate for Gil').click();
	await sleep(700);
	assert.deepEqual(await cleanedOf(ana.page),
		{cancelled: ['Ben', 'Cat', 'Dan', 'Gil'], limited: ['Eve', 'Fay']});
	assert.equal(await running(ana.page), 4);
	// Own settings would keep Gil's on.
	await rowOf(ana.page, 'Gil').locator('.cleanup-usual').click();
	await choose(ana.page, 'denoise', {on: false});
	await ana.page.waitForFunction(() => window.__hywtSuppressors.every((s) => s.stopped));
});

scene('a suppressor\'s file that fails to load says so, and switching off and on tries again',
	async () => {
		const {ana, say} = await noisyRoom({rough: ['files']});
		const {page} = ana;
		let broken = true;
		await page.route('**/rnnoise.wasm', (route) => (broken ? route.fulfill({status: 404})
			: route.fallback()));
		await say(-30);
		await page.click('#room-settings');
		await page.click('#settings-comfort-denoise');
		await page.waitForSelector(
			'#settings-comfort-denoise-warning >> text=Noise cancelling couldn\'t start.');
		await sleep(500);
		assert.ok(await voiceLevel(page) > -40, 'it plays as it came');
		broken = false;
		await page.click('#settings-comfort-denoise');
		await page.click('#settings-comfort-denoise');
		await page.waitForFunction(() => document.getElementById('settings-comfort-denoise-warning')
			.closest('.switch-warning').hidden);
		await sleep(1500);
		assert.ok(await voiceLevel(page) < -40, `${await voiceLevel(page)} cancelled`);
	});

// Ana watching friends who have their microphones on.
const friendsRoom = async (names, options = {}) => {
	const ana = await visit(options);
	const code = await create(ana.page, 'Ana');
	const friends = {};
	for (const name of names) {
		const each = await visit();
		await each.page.evaluate(fakeMic);
		assert.equal(await join(each.page, name, {code}), '');
		await each.page.click('#tool-mic');
		await watches(ana.page, name, 'mic');
		friends[name] = each;
	}
	return {ana, code, friends};
};
const rowOf = (page, name) => page.locator('.person', {has: page.locator(
	`.person-name:text-is("${name}")`)});
const cleanupButton = (page, name) => rowOf(page, name).locator('.cleanup-button');
const openCleanup = (page, name) => cleanupButton(page, name).click();
const switchOf = (page, name, which) => rowOf(page, name).getByRole('switch', {name: which});
const lines = (page, name) => rowOf(page, name).locator('.person-cleanup').innerText();
const storedOwn = (page) => page.evaluate(() => Object.values(
	JSON.parse(localStorage.getItem('hywt.people.v1') || '{}')).map((entry) => entry.mic?.own));

scene('a friend\'s row has Cleanup while their mic is on, with their own settings apart', async () => {
	const {ana, friends} = await friendsRoom(['Ben', 'Cat']);
	const {page} = ana;
	assert.equal(await rowOf(page, 'Ana (you)').locator('.cleanup-button').count(), 0);
	const button = cleanupButton(page, 'Ben');
	assert.equal(await button.getAttribute('aria-label'), 'Cleanup for Ben\'s mic');
	assert.equal(await button.getAttribute('aria-expanded'), 'false');
	assert.ok((await button.boundingBox()).height >= 24);
	await button.focus();
	await page.keyboard.press('Enter');
	assert.equal(await button.getAttribute('aria-expanded'), 'true');
	await openCleanup(page, 'Cat');
	const gate = switchOf(page, 'Ben', 'Voice gate for Ben');
	const denoise = switchOf(page, 'Ben', 'Extra noise cancelling for Ben');
	assert.equal(await gate.getAttribute('aria-checked'), 'false');
	assert.ok(await rowOf(page, 'Ben').locator('.cleanup-usual').isHidden());
	// By keyboard: Tab from the button to the switches, each with a focus ring.
	await button.focus();
	// Past the mic's mute and volume.
	const focused = () => page.evaluate(() => document.activeElement.getAttribute('aria-label'));
	for (let i = 0; i < 5 && await focused() !== 'Voice gate for Ben'; i++) {
		await page.keyboard.press('Tab');
	}
	assert.equal(await focused(), 'Voice gate for Ben');
	assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle),
		'none');
	await page.keyboard.press('Space');
	assert.equal(await gate.getAttribute('aria-checked'), 'true');
	assert.equal(await denoise.getAttribute('aria-checked'), 'false');
	assert.equal(await button.getAttribute('aria-label'), 'Cleanup for Ben\'s mic, own settings');
	assert.ok(await button.evaluate((each) => each.classList.contains('own')
		&& getComputedStyle(each.querySelector('.cleanup-dot')).display !== 'none'));
	assert.ok(await cleanupButton(page, 'Cat').evaluate((each) => !each.classList.contains('own')));
	// The usual switches no longer move Ben's, and do move Cat's.
	await choose(page, 'denoise', {on: true});
	await choose(page, 'gate', {on: false});
	await page.waitForFunction(() => window.__hywtTest.room().streams.watchers.size === 2);
	await sleep(700);
	assert.equal(await gate.getAttribute('aria-checked'), 'true');
	assert.equal(await denoise.getAttribute('aria-checked'), 'false');
	assert.equal(await switchOf(page, 'Cat', 'Extra noise cancelling for Cat')
		.getAttribute('aria-checked'), 'true');
	const link = rowOf(page, 'Ben').locator('.cleanup-usual');
	assert.equal(await link.getAttribute('aria-label'), 'Use my usual settings for Ben');
	await link.focus();
	await page.keyboard.press('Enter');
	assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
		'Cleanup for Ben\'s mic');
	assert.equal(await denoise.getAttribute('aria-checked'), 'true');
	// Both off is still settings of their own.
	await denoise.click();
	assert.deepEqual(await storedOwn(page), [{gate: false, denoise: false}]);
	assert.equal(await button.getAttribute('aria-label'), 'Cleanup for Ben\'s mic, own settings');
	// Mic off takes the button and the block away, and the focus is not left in them.
	await denoise.focus();
	await friends.Ben.page.click('#tool-mic');
	await page.waitForFunction(() => !document.querySelector('.person-cleanup [aria-label*="Ben"]'));
	assert.equal(await cleanupButton(page, 'Ben').count(), 0);
	assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
	await friends.Ben.page.click('#tool-mic');
	await cleanupButton(page, 'Ben').waitFor();
	assert.equal(await cleanupButton(page, 'Ben').getAttribute('aria-expanded'), 'false');
});

scene('own settings survive a reload, a rejoin under another name, and a volume change', async () => {
	const {ana, code, friends} = await friendsRoom(['Ben']);
	const {page} = ana;
	await openCleanup(page, 'Ben');
	await switchOf(page, 'Ben', 'Voice gate for Ben').click();
	await switchOf(page, 'Ben', 'Voice gate for Ben').click();
	await page.waitForFunction(() => localStorage.getItem('hywt.people.v1'));
	await rowOf(page, 'Ben').getByRole('button', {name: /Mute Ben/}).click();
	await sleep(1500);
	assert.deepEqual(await storedOwn(page), [{gate: false, denoise: false}]);
	await rowOf(page, 'Ben').getByRole('button', {name: /Unmute Ben/}).click();
	// Saved with the room's tick.
	await sleep(1500);
	await friends.Ben.page.click('#room-leave');
	assert.equal(await join(friends.Ben.page, 'Benjamin', {code}), '');
	await friends.Ben.page.click('#tool-mic');
	await watches(page, 'Benjamin', 'mic');
	await page.waitForFunction(() => document.querySelector('.cleanup-button.own'));
	await page.reload();
	await page.waitForSelector('#room:not([hidden])');
	await watches(page, 'Benjamin', 'mic');
	await page.waitForFunction(() => document.querySelector('.cleanup-button.own'));
});

scene('a friend\'s settings change no one else, but the limit of 4 moves a place, and says so', async () => {
	const {ana} = await friendsRoom(['Ben', 'Cat', 'Dan', 'Eve', 'Fay'], {init: countSuppressors});
	const {page} = ana;
	await choose(page, 'denoise', {on: true});
	await page.waitForFunction(() => window.__hywtSuppressors.filter((s) => !s.stopped).length === 4);
	await openCleanup(page, 'Fay');
	await page.waitForFunction(() => document.body.textContent
		.includes('Noise not cancelled: 4 voices at a time.'));
	assert.ok((await lines(page, 'Fay')).includes('Noise not cancelled: 4 voices at a time.'));
	// Own settings come first: Fay gets a place, and Eve none.
	await switchOf(page, 'Fay', 'Voice gate for Fay').click();
	await sleep(1000);
	assert.deepEqual((await cleanedOf(page)).limited, ['Eve']);
	assert.ok(!(await lines(page, 'Fay')).includes('4 voices'));
});

// Settings, and each friend's row with its block open, at this window.
const fits = async (page, where) => page.evaluate((selector) => {
	const problems = [];
	for (const root of document.querySelectorAll(selector)) {
		const box = root.getBoundingClientRect();
		const shown = [...root.querySelectorAll('button, input, label, .cleanup-line, .settings-note, '
			+ '.switch-note, .person-name')].filter((each) => each.offsetParent !== null);
		for (const each of shown) {
			const b = each.getBoundingClientRect();
			if (b.right > box.right + 0.5 || b.left < box.left - 0.5) {
				problems.push(`${each.className || each.id} sticks out`);
			}
			for (const other of shown) {
				if (other === each || each.contains(other) || other.contains(each)) continue;
				const o = other.getBoundingClientRect();
				if (b.left < o.right - 1 && o.left < b.right - 1 && b.top < o.bottom - 1
					&& o.top < b.bottom - 1) problems.push(`${each.textContent} covers ${other.textContent}`);
			}
		}
	}
	return problems;
}, where);

for (const [label, viewport] of [['360 pixels', {width: 360, height: 800}],
	['1440x900', {width: 1440, height: 900}]]) {
	scene(`nothing new is clipped or covered at ${label}, in any theme`, async () => {
		const {ana} = await friendsRoom(['Bartholomew', 'Cat'], {viewport});
		const {page} = ana;
		await choose(page, 'even', {on: true});
		await choose(page, 'gate', {on: true});
		await choose(page, 'denoise', {on: true});
		if (!await page.isVisible('#people')) await page.click('#room-people-toggle');
		await openCleanup(page, 'Bartholomew');
		await switchOf(page, 'Bartholomew', 'Voice gate for Bartholomew').click();
		const names = async () => page.$$eval('.person-name', (all) => all.map((each) =>
			[each.textContent, each.getBoundingClientRect().width, each.scrollWidth]));
		for (const [name, width, whole] of await names()) {
			assert.ok(width >= Math.min(100, whole) - 1, `${name}: ${width} of ${whole}`);
		}
		const themes = await page.evaluate(async () => [...document.querySelectorAll('.theme-choice')]
			.map((each) => each.dataset.theme));
		assert.equal(themes.length, 11);
		for (const theme of themes) {
			await page.evaluate((id) => window.hywtTheme.set(id), theme);
			assert.deepEqual(await fits(page, '.person'), [], theme);
		}
		await page.click('#room-settings');
		await page.locator('#settings-comfort').scrollIntoViewIfNeeded();
		for (const theme of themes) {
			await page.evaluate((id) => window.hywtTheme.set(id), theme);
			assert.deepEqual(await fits(page, '#settings-comfort'), [], theme);
		}
		await page.click('#settings-done');
		// In full screen the panel is held out by the focus in it.
		if (await page.isVisible('#tool-full')) {
			await page.click('#tool-full');
			await page.waitForSelector('.room.immersive');
			await page.keyboard.press('Shift');
			await cleanupButton(page, 'Bartholomew').focus();
			await page.waitForSelector('.room.show-people');
			assert.ok(await switchOf(page, 'Bartholomew', 'Voice gate for Bartholomew').isVisible());
			assert.deepEqual(await fits(page, '.person'), [], 'full screen');
		}
	});
}

// Each ear's level at the end of this page's sound (dBFS RMS), the middle of `ms` of readings.
const heardAt = (page, ms = 1000) => page.evaluate(async (span) => {
	const {audioContext, stageEnd} = await import('/js/engine/audio.js');
	const context = audioContext(), meter = context.createAnalyser();
	meter.fftSize = 2048;
	stageEnd(context).connect(meter);
	const samples = new Float32Array(meter.fftSize), readings = [];
	for (const end = performance.now() + span; performance.now() < end;) {
		await new Promise((resolve) => setTimeout(resolve, 40));
		meter.getFloatTimeDomainData(samples);
		readings.push(Math.sqrt(samples.reduce((sum, each) => sum + each * each, 0) / samples.length));
	}
	stageEnd(context).disconnect(meter);
	readings.sort((a, b) => a - b);
	return 20 * Math.log10(readings[Math.floor(readings.length / 2)] || 1e-9);
}, ms);

for (const [route, init] of [['call audio', undefined],
	['streamed', () => { window.__hywtMediaNoCall = true; }]]) {
	scene(`on a ${route} voice, the gate, evening, and noise cancelling act as offline`, async () => {
		const ana = await visit({init});
		const code = await create(ana.page, 'Ana');
		const ben = await visit({init});
		await ben.page.evaluate(() => localStorage.setItem('hywt.settings.v1',
			JSON.stringify({noiseCancel: false})));
		await ben.page.reload();
		await ben.page.evaluate(fakeNoisyMic);
		assert.equal(await join(ben.page, 'Ben', {code}), '');
		await ben.page.click('#tool-mic');
		await ben.page.waitForFunction(() => window.__hywtVoice);
		const say = (db) => ben.page.evaluate((amplitude) => {
			window.__hywtVoice.value = amplitude;
		}, 10 ** (db / 20) * Math.sqrt(3));
		const {page} = ana;
		await say(-45);
		await watches(page, 'Ben', 'mic');
		await sleep(1500);
		const settled = async () => {
			await sleep(3000);
			return heardAt(page);
		};
		const open = await settled();
		assert.ok(open > -52 && open < -38, `${open}`);
		await choose(page, 'gate', {on: true});
		assert.ok(await settled() < -70, 'the gate shuts on noise');
		await choose(page, 'gate', {on: false});
		await say(-30);
		const loud = await settled();
		await choose(page, 'denoise', {on: true, step: 2});
		assert.ok(await settled() < loud - 20, 'noise cancelling lowers noise');
		await choose(page, 'denoise', {on: false});
		// Evening goes by a sound's peak, so this part is a tone's: Ben leaves, and Cat talks.
		await ben.page.click('#room-leave');
		const cat = await visit({init});
		await cat.page.evaluate(() => localStorage.setItem('hywt.settings.v1',
			JSON.stringify({noiseCancel: false})));
		await cat.page.reload();
		await cat.page.evaluate(fakeMic);
		assert.equal(await join(cat.page, 'Cat', {code}), '');
		await cat.page.click('#tool-mic');
		await watches(page, 'Cat', 'mic');
		await cat.page.evaluate(() => { window.__hywtVoice.value = 10 ** (-12 / 20); });
		const whole = await settled();
		await choose(page, 'even', {on: true, step: 2});
		const evened = await settled();
		near(evened - whole, -9, 2, 'Even out at Strong');
		if (route === 'streamed') return;
		// The call goes back to the stream on the same watch: evened still, and heard once.
		await page.evaluate(async () => {
			const {links} = await import('/js/engine/state.js');
			const {hangUp} = await import('/js/engine/call.js');
			const {WIRE, CALL} = await import('/js/net/protocol.js');
			const link = [...links.values()].find((each) => each.voice && each.call);
			hangUp(link);
			link.dc.send(new Uint8Array([WIRE, CALL, 0, 0]));
		});
		await sleep(2000);
		near(await settled(), evened, 1.5, 'streamed again');
	});
}
