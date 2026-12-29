// The loudness ceiling (engine/audio.js, ceiling.js): nothing the page plays is louder than the
// step chosen. What leaves the page's last sound stage is measured: rendered in an
// OfflineAudioContext, or read on the running page from that stage. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeMic, fakeTabWithSound, firefoxSpeakers, join, launch, meterStage, person,
	sleep, stagePeak, startServer, watches,
} = require('./helpers.cjs');

// The levels of the five steps, quietest first (ceiling.js's STEPS): dBFS.
const STEPS = [-24, -18, -12, -6, 0];

let server, browser, visitor;
before(async () => {
	server = await startServer();
	browser = await launch();
});
after(() => closeAll(visitor, browser, server));

const pages = [];
// A test of a running page or room: its pages are closed after it, and none may have thrown.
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

// A page to render in: the lobby, with the engine imported, and every AudioWorkletNode made
// listed in `__hywtNodes`.
const renderer = async () => {
	if (visitor) return visitor.page;
	visitor = await person(browser, server.url, {init: () => {
		window.__hywtNodes = [];
		const Node = window.AudioWorkletNode;
		window.AudioWorkletNode = class extends Node {
			constructor(...args) {
				super(...args);
				window.__hywtNodes.push(this);
			}
		};
	}});
	await visitor.page.evaluate(renderHelpers);
	return visitor.page;
};

// In the page: `__render(made, options)` renders what `made(ctx)` connects into the stage and
// returns the two channels. `options.step` is the ceiling in dBFS (0 is No limit); `load` when
// the worklet is loaded against making the stage: 'before' (the default), 'after', or 'never';
// `error` sends the worklet's node a processorerror; `bare` renders today's limiter alone,
// without the stage.
const renderHelpers = async () => {
	const audio = await import('/js/engine/audio.js');
	window.__render = async (made, {step = 0, seconds = 1, load = 'before', error = false,
		bare = false} = {}) => {
		audio.setCeiling(10 ** (step / 20));
		const ctx = new OfflineAudioContext(2, Math.round(seconds * 48000), 48000);
		let into;
		if (bare) {
			into = ctx.createDynamicsCompressor();
			Object.assign(into.threshold, {value: -3});
			Object.assign(into.knee, {value: 0});
			Object.assign(into.ratio, {value: 20});
			Object.assign(into.attack, {value: 0.003});
			Object.assign(into.release, {value: 0.15});
			into.connect(ctx.destination);
		} else {
			if (load === 'before') await audio.loadCeiling(ctx);
			into = audio.output(ctx);
			if (load === 'after') await audio.loadCeiling(ctx);
		}
		const nodes = window.__hywtNodes.length;
		made(ctx, into);
		if (error) window.__hywtNodes.at(-1).dispatchEvent(new Event('processorerror'));
		const out = await ctx.startRendering();
		return {left: out.getChannelData(0), right: out.getChannelData(1), nodes};
	};
	// An oscillator of `shape` at `amp`, then `level` times that (a watch's volume), from `from`.
	window.__tone = (ctx, into, {shape = 'sine', hz = 440, amp = 1, level = 1, from = 0} = {}) => {
		const tone = ctx.createOscillator(), a = ctx.createGain(), b = ctx.createGain();
		tone.type = shape;
		tone.frequency.value = hz;
		a.gain.value = amp;
		b.gain.value = level;
		tone.connect(a).connect(b).connect(into);
		tone.start(from);
	};
};

// The loud sounds of AC 1, by name, and each one's peak on both channels.
const loudSounds = (options) => visitor.page.evaluate(async (given) => {
	const made = {
		sine: (ctx, into) => window.__tone(ctx, into, {level: 5}),
		square: (ctx, into) => window.__tone(ctx, into, {shape: 'square', level: 5}),
		burst: (ctx, into) => window.__tone(ctx, into, {shape: 'square', level: 5, from: 0.5}),
		four: (ctx, into) => {
			for (const [shape, hz] of [['sine', 440], ['square', 300], ['square', 997],
				['sawtooth', 120]]) window.__tone(ctx, into, {shape, hz, level: 5});
		},
	};
	const peaks = {};
	for (const [name, make] of Object.entries(made)) {
		const {left, right} = await window.__render(make, given);
		let most = 0;
		for (const channel of [left, right]) {
			for (const sample of channel) most = Math.max(most, Math.abs(sample));
		}
		peaks[name] = most;
	}
	return peaks;
}, options);

// Above `step` by no more than 0.01 dB.
const held = (peaks, step, how) => {
	for (const [name, peak] of Object.entries(peaks)) {
		assert.ok(peak > 0 && 20 * Math.log10(peak) <= step + 0.01,
			`${name} ${how} peaks at ${20 * Math.log10(peak)} dBFS under ${step}`);
	}
};

test('no sample is above the step, with the worklet, without it, or before it runs', async () => {
	await renderer();
	for (const step of STEPS) {
		held(await loudSounds({step, seconds: 1}), step, 'with the worklet');
		held(await loudSounds({step, seconds: 1, load: 'never'}), step, 'on the clamp alone');
		held(await loudSounds({step, seconds: 1, load: 'after'}), step, 'loaded after');
	}
});

// A steady full-scale tone at 500% from 0.2 s on: its peak, and the share of samples at the step.
const steady = (options) => visitor.page.evaluate(async (given) => {
	const {left, nodes} = await window.__render((ctx, into) => window.__tone(ctx, into, {level: 5}),
		given);
	const level = 10 ** (given.step / 20);
	let most = 0, at = 0;
	for (let i = 9600; i < left.length; i++) {
		most = Math.max(most, Math.abs(left[i]));
		if (Math.abs(left[i]) > level * 0.9999) at++;
	}
	return {db: 20 * Math.log10(most), at: at / (left.length - 9600), nodes};
}, options);

test('below No limit a long loud sound is turned down, not chopped, whichever loads first',
	async () => {
		await renderer();
		for (const load of ['before', 'after']) {
			for (const step of STEPS.slice(0, -1)) {
				const got = await steady({step, load});
				assert.ok(got.db <= step + 0.01 && got.db >= step - 3,
					`${load}: peak ${got.db} under ${step}`);
				assert.ok(got.at < 0.01, `${load}: ${got.at * 100}% of samples at the level`);
			}
		}
	});

test('a worklet that stops leaves the clamp holding the step', async () => {
	await renderer();
	const got = await steady({step: -12, error: true});
	assert.ok(got.db <= -12 + 0.01 && got.db > -12.1, `peak ${got.db}`);
	assert.ok(got.at > 0.1, 'chopped by the clamp alone, so the worklet is gone');
});

test('a quiet sound comes out as at No limit, and No limit is today\'s sound, clipped at 0',
	async () => {
		await renderer();
		const quiet = await visitor.page.evaluate(async (steps) => {
			const peaks = [];
			for (const step of steps) {
				const {left} = await window.__render((ctx, into) => window.__tone(ctx, into,
					{amp: 10 ** (-36 / 20)}), {step});
				peaks.push(20 * Math.log10(Math.max(...left.slice(9600))));
			}
			return peaks;
		}, STEPS);
		for (const [at, peak] of quiet.entries()) {
			assert.ok(Math.abs(peak - quiet.at(-1)) <= 0.5, `${STEPS[at]}: ${peak}, ${quiet}`);
		}
		const off = await visitor.page.evaluate(async () => {
			const made = (ctx, into) => {
				window.__tone(ctx, into, {level: 0.01});
				window.__tone(ctx, into, {hz: 997, level: 0.6, from: 0.3});
				window.__tone(ctx, into, {shape: 'square', hz: 301, level: 5, from: 0.6});
			};
			const today = await window.__render(made, {bare: true});
			const now = await window.__render(made, {step: 0});
			let worst = 0, small = 0;
			for (const channel of ['left', 'right']) {
				for (let i = 0; i < today[channel].length; i++) {
					const was = Math.max(-1, Math.min(1, today[channel][i]));
					const is = now[channel][i];
					if (Math.abs(was) > 0.001) worst = Math.max(worst, Math.abs(20 * Math.log10(is / was)));
					else small = Math.max(small, Math.abs(is - was));
				}
			}
			return {worst, small};
		});
		assert.ok(off.worst <= 0.1 && off.small < 1e-5, JSON.stringify(off));
	});

test('the stage adds no more than 10 ms of delay', async () => {
	await renderer();
	const delay = await visitor.page.evaluate(async () => {
		const onset = (channel) => channel.findIndex((sample) => Math.abs(sample) > 0.001);
		const made = (ctx, into) => window.__tone(ctx, into, {shape: 'square', amp: 0.5, from: 0.25});
		const bare = await window.__render(made, {bare: true});
		const all = [];
		for (const step of [0, -12]) {
			all.push(onset((await window.__render(made, {step})).left) - onset(bare.left));
		}
		return all;
	});
	for (const samples of delay) assert.ok(samples >= 0 && samples <= 480, `${delay} samples`);
});

const db = (peak) => 20 * Math.log10(peak);
const setStep = (page, index) => page.evaluate(async (at) => {
	(await import('/js/ceiling.js')).ceiling.set(at);
}, index);
const stepOf = (page) => page.evaluate(async () => (await import('/js/ceiling.js')).ceiling.step.id);

// Runs `play`, listens for `ms`, and holds what left the page to the step: heard, and not above.
const heldWhile = async (page, ms, step, what, play = () => {}) => {
	await stagePeak(page);
	await play();
	await sleep(ms);
	const peak = db(await stagePeak(page));
	assert.ok(peak > step - 6 && peak <= step + 0.01, `${what}: ${peak} dBFS under ${step}`);
};

// The volume of Ana's watch of Ben's `kind`, at its most.
const loudest = (page, kind) => page.evaluate((what) => {
	const room = window.__hywtTest.room();
	for (const watcher of room.streams.watchers.values()) {
		if (watcher.kind === what) watcher.level = 5;
	}
}, kind);

for (const [route, init] of [['streamed', () => { window.__hywtMediaNoCall = true; }],
	['call audio', undefined]]) {
	scene(`a friend's voice (${route}) and their screen's sound stay under the step`, async () => {
		const ana = await visit({init});
		const ben = await visit({init});
		const code = await create(ana.page, 'Ana');
		await ben.page.evaluate(fakeMic);
		await ben.page.evaluate(fakeTabWithSound);
		assert.equal(await join(ben.page, 'Ben', {code}), '');
		await setStep(ana.page, 0);
		await meterStage(ana.page);
		await ben.page.click('#tool-mic');
		await watches(ana.page, 'Ben', 'mic');
		await loudest(ana.page, 'mic');
		await sleep(500);
		const call = await ana.page.evaluate(async () => {
			const {links} = await import('/js/engine/state.js');
			return [...links.values()].some((link) => link.voice && !!link.call);
		});
		assert.equal(call, route === 'call audio');
		await heldWhile(ana.page, 1000, -24, `a voice on ${route}`);
		// The screen's alone: the voice muted.
		await ben.page.click('#tool-mic');
		await ben.page.click('#tool-screen');
		await watches(ana.page, 'Ben');
		await loudest(ana.page, 'screen');
		await sleep(500);
		await heldWhile(ana.page, 1000, -24, 'a screen\'s sound');
	});
}

scene('the robot voice, the chimes, and both tests stay under the step', async () => {
	const ana = await visit();
	await ana.page.click('#lobby-settings');
	await setStep(ana.page, 0);
	await meterStage(ana.page);
	await heldWhile(ana.page, 2500, -24, 'the robot voice',
		() => ana.page.click('#settings-voice-test'));
	for (const name of await ana.page.evaluate(async () =>
		Object.keys((await import('/js/chimes.js')).SOUNDS))) {
		await heldWhile(ana.page, 900, -24, `the ${name} chime`, () => ana.page.evaluate(
			async (sound) => (await import('/js/chimes.js')).chime(sound), name));
	}
	await heldWhile(ana.page, 900, -24, 'the speaker test',
		() => ana.page.click('#settings-speaker-test'));
	await heldWhile(ana.page, 1800, -24, 'the ceiling\'s test',
		() => ana.page.click('#settings-ceiling-test'));
});

// A tone at 500% straight into the page's limiter, until `__hywtDrone` is stopped.
const drone = (page) => page.evaluate(async () => {
	const {output, resumeAudio, audioContext} = await import('/js/engine/audio.js');
	await resumeAudio();
	const ctx = audioContext(), tone = ctx.createOscillator(), level = ctx.createGain();
	tone.frequency.value = 440;
	level.gain.value = 5;
	tone.connect(level).connect(output(ctx));
	tone.start();
	window.__hywtDrone = tone;
});

scene('a new step holds within 0.1 s, on sound already playing', async () => {
	const ana = await visit();
	await ana.page.click('#lobby-settings');
	await drone(ana.page);
	await meterStage(ana.page);
	await sleep(500);
	assert.ok(db(await stagePeak(ana.page)) > -3, 'loud before');
	for (const [index, step] of [[0, -24], [2, -12], [1, -18]]) {
		const peak = await ana.page.evaluate(async (at) => {
			const {audioContext, stageEnd} = await import('/js/engine/audio.js');
			const {ceiling} = await import('/js/ceiling.js');
			const ctx = audioContext(), meter = ctx.createAnalyser();
			meter.fftSize = 2048;
			stageEnd(ctx).connect(meter);
			const from = ctx.currentTime;
			ceiling.set(at);
			// Until all of the 43 ms read is later than 0.1 s after the change.
			while (ctx.currentTime < from + 0.1 + 2048 / ctx.sampleRate) {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			const samples = new Float32Array(2048);
			meter.getFloatTimeDomainData(samples);
			stageEnd(ctx).disconnect(meter);
			return Math.max(...samples.map(Math.abs));
		}, index);
		assert.ok(db(peak) <= step + 0.01 && db(peak) > step - 3, `${db(peak)} under ${step}`);
	}
});

scene('the step survives a reload, follows in another tab, and outlasts other settings',
	async () => {
		const ana = await visit();
		const other = await ana.context.newPage();
		await other.goto(server.url);
		await other.click('#lobby-settings');
		await ana.page.click('#lobby-settings');
		await ana.page.fill('#settings-ceiling', '2');
		assert.equal(await ana.page.getAttribute('#settings-ceiling', 'aria-valuetext'), 'Medium');
		await other.waitForFunction(() =>
			document.getElementById('settings-ceiling').value === '2');
		assert.equal(await other.textContent('#settings-ceiling-field .field-word'), 'Medium');
		// Another setting saved from the other tab, which holds its own copy of them.
		await other.click('#settings-sounds');
		await ana.page.reload();
		assert.equal(await stepOf(ana.page), 'medium');
		await ana.page.evaluate(() => localStorage.setItem('hywt.ceiling', 'ear-splitting'));
		await ana.page.reload();
		assert.equal(await stepOf(ana.page), 'none');
		await ana.page.click('#lobby-settings');
		assert.equal(await ana.page.inputValue('#settings-ceiling'), '4');
		assert.equal(await ana.page.textContent('#settings-ceiling-field .field-word'),
			'No limit');
	});

scene('the step holds after the speakers change, also through an <audio> element', async () => {
	const ana = await visit({init: firefoxSpeakers});
	await setStep(ana.page, 1);
	await drone(ana.page);
	const speakers = await ana.page.evaluate(async () =>
		(await (await import('/js/devices.js')).listDevices()).speakers.map((each) => each.id));
	for (const id of [speakers[1], speakers[0], '']) {
		assert.equal(await ana.page.evaluate(async (which) =>
			(await import('/js/devices.js')).setSpeaker(which), id), true);
		await sleep(300);
		if (id) {
			// What reaches the element that plays on the chosen speakers.
			const peak = await ana.page.evaluate(async () => {
				const {audioContext} = await import('/js/engine/audio.js');
				const ctx = audioContext(), meter = ctx.createAnalyser();
				meter.fftSize = 2048;
				ctx.createMediaStreamSource(window.__hywtPlayer.srcObject).connect(meter);
				await new Promise((resolve) => setTimeout(resolve, 500));
				const samples = new Float32Array(2048);
				meter.getFloatTimeDomainData(samples);
				return Math.max(...samples.map(Math.abs));
			});
			assert.ok(db(peak) > -21 && db(peak) <= -18 + 0.05, `${db(peak)} in the element`);
		} else {
			await meterStage(ana.page);
			await heldWhile(ana.page, 500, -18, 'on the default speakers');
		}
	}
});

// Records what leaves the page from now on: [seconds on the clock, peak] every 20 ms.
const record = (page) => page.evaluate(async () => {
	const {audioContext, resumeAudio, stageEnd} = await import('/js/engine/audio.js');
	await resumeAudio();
	const ctx = audioContext(), meter = ctx.createAnalyser();
	meter.fftSize = 1024;
	stageEnd(ctx).connect(meter);
	const samples = new Float32Array(1024);
	window.__hywtRecord = [];
	clearInterval(window.__hywtRecorder);
	window.__hywtRecorder = setInterval(() => {
		meter.getFloatTimeDomainData(samples);
		window.__hywtRecord.push([ctx.currentTime, Math.max(...samples.map(Math.abs))]);
	}, 20);
});
const recorded = (page) => page.evaluate(() => window.__hywtRecord.splice(0));
const heard = (rows) => rows.filter(([, peak]) => peak > 0.001);
const testButton = (page) => page.textContent('#settings-ceiling-test');

scene('the test rises from silence for 1.5 s to the step, and stops when asked', async () => {
	const ana = await visit();
	await ana.page.click('#lobby-settings');
	await record(ana.page);
	for (const [index, step] of [[0, -24], [2, -12], [4, -6]]) {
		await ana.page.fill('#settings-ceiling', String(index));
		await sleep(300);
		assert.deepEqual(heard(await recorded(ana.page)), [], 'a slider moved plays nothing');
		await ana.page.click('#settings-ceiling-test');
		assert.equal(await testButton(ana.page), 'Stop the test');
		assert.equal(await ana.page.getAttribute('#settings-ceiling-test', 'aria-label'),
			'Stop the test');
		await ana.page.waitForFunction(() => document.getElementById('settings-ceiling-test')
			.textContent === 'Test', null, {timeout: 5000});
		await sleep(200);
		assert.equal(await ana.page.getAttribute('#settings-ceiling-test', 'aria-label'),
			'Test the loudness ceiling');
		const rows = heard(await recorded(ana.page));
		const peak = Math.max(...rows.map((row) => row[1]));
		assert.ok(Math.abs(db(peak) - step) <= 1, `peaks at ${db(peak)}, not ${step}`);
		const lasted = rows.at(-1)[0] - rows[0][0];
		assert.ok(lasted > 1.3 && lasted < 1.75, `lasted ${lasted} s`);
		assert.ok(rows[0][1] < peak / 5, 'it rises from silence');
		const early = rows.filter((row) => row[0] < rows[0][0] + 0.5);
		assert.ok(Math.max(...early.map((row) => row[1])) < peak * 0.7, 'still rising at half');
	}
	// A second press, the slider, and closing Settings each stop it.
	const stops = [
		() => ana.page.click('#settings-ceiling-test'),
		() => ana.page.fill('#settings-ceiling', '3'),
		() => ana.page.click('#settings-done'),
	];
	for (const stop of stops) {
		await ana.page.click('#settings-ceiling-test');
		await sleep(600);
		await stop();
		await sleep(150);
		// Closing Settings in the lobby rests the sound clock, and a resting clock's meter holds its
		// last sound: start it again, to hear that nothing still plays.
		await ana.page.evaluate(async () => (await import('/js/engine/audio.js')).resumeAudio());
		await sleep(150);
		await recorded(ana.page);
		await sleep(400);
		assert.deepEqual(heard(await recorded(ana.page)), [], 'silent once stopped');
	}
	await ana.page.click('#lobby-settings');
	assert.equal(await testButton(ana.page), 'Test');
});

scene('a test stopped before the clock runs plays nothing, and one that cannot start resets',
	async () => {
		const ana = await visit();
		await ana.page.click('#lobby-settings');
		await record(ana.page);
		await ana.page.evaluate(async () => {
			const ctx = (await import('/js/engine/audio.js')).audioContext();
			await ctx.suspend();
			const resume = ctx.resume.bind(ctx);
			ctx.resume = () => new Promise((resolve) => {
				window.__hywtResume = () => resume().then(resolve);
			});
		});
		await ana.page.click('#settings-ceiling-test');
		await ana.page.click('#settings-ceiling-test');
		assert.equal(await testButton(ana.page), 'Test');
		await ana.page.evaluate(() => window.__hywtResume());
		await recorded(ana.page);
		await sleep(600);
		assert.deepEqual(heard(await recorded(ana.page)), []);
		// A browser that will not start the clock: the button is Test again.
		await ana.page.evaluate(async () => {
			const ctx = (await import('/js/engine/audio.js')).audioContext();
			await ctx.suspend();
			ctx.resume = () => Promise.resolve();
		});
		await ana.page.click('#settings-ceiling-test');
		await ana.page.waitForFunction(() => document.getElementById('settings-ceiling-test')
			.textContent === 'Test', null, {timeout: 5000});
	});

scene('Settings says what the ceiling covers, in the lobby and in a room, and keeps the voice',
	async () => {
		const ana = await visit();
		const lines = ['Nothing the site\'s own sound plays is louder than the level you pick.',
			'Doesn\'t cover your computer\'s voices. Use Reading volume.'];
		const said = () => ana.page.$$eval('#settings-ceiling-note span',
			(spans) => spans.map((span) => span.textContent));
		await ana.page.click('#lobby-settings');
		assert.deepEqual(await said(), lines);
		const voice = () => ana.page.inputValue('#settings-voice');
		const before = await voice();
		for (const index of ['0', '3', '4']) await ana.page.fill('#settings-ceiling', index);
		assert.equal(await voice(), before);
		await ana.page.click('#settings-done');
		await create(ana.page, 'Ana');
		await ana.page.click('#room-settings');
		assert.deepEqual(await said(), lines);
		assert.equal(await voice(), before);
	});
