// Sound comfort: the presets and the cleanup of friends' voices (engine/comfort.js), their
// controls, and loading what they need. "Offline" tests render in an OfflineAudioContext through
// the page's own stages; the others run real rooms. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeNoisyMic, launch, person, startServer,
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
