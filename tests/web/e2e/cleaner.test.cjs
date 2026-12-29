// Cleaner mic: Only send my voice (engine/mic-chain.js and the comfort worklet's own rule), Mute
// coughs (engine/cough.worklet.js), noise cancelling and the self-check in Settings. "Offline" tests render the page's own stages in an
// OfflineAudioContext; the others run real rooms. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeMic, fakeNoisyMic, fakeTabWithSound, join, launch, loudness,
	person, pickLevel, sleep, startServer, watches,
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
	const made = await person(browser,
		options?.hash ? `${server.url}#${options.hash}` : server.url, options);
	pages.push(made);
	return made;
};

// A page to render in: the lobby, with `__mic` to run sound through the page's own stages.
let visitor = null;
after(() => visitor && visitor.close());
const renderer = async () => {
	if (visitor) return visitor.page;
	visitor = await person(browser, server.url);
	await visitor.page.evaluate(rigging);
	return visitor.page;
};

// Phrases for the robot voice, many starting with "f", "s", "h", or "th".
const PHRASES = ['Friday the fifth is fine', 'Six small ships sail south', 'Hello, how have you been',
	'Think about these three things', 'Follow the frog past the fence', 'Sam said some soup is hot',
	'Harry has a heavy hat', 'They thought the thread was thin', 'Five fish swam very fast',
	'Some socks should stay dry', 'Her house has a high hedge', 'This thing thumps the floor',
	'Feel free to phone me', 'Set the seven seats here', 'Hope is how we hold on',
	'Thank you for the thirty pounds', 'First find the fallen flag', 'Snow settles on the slope',
	'He hurried home at half past', 'Throw the three thick books'];

const rigging = async () => {
	const {micChain} = await import('/js/engine/mic-chain.js');
	const {denoiser} = await import('/js/engine/denoise.js');
	const RATE = 48000, STRETCH = 480, GATE = 480;
	const amp = (db) => 10 ** (db / 20);
	const rms = (samples, from, to = from + STRETCH) => {
		let sum = 0;
		for (let i = from; i < to; i++) sum += (samples[i] || 0) ** 2;
		return Math.sqrt(sum / (to - from));
	};
	const dB = (level) => 20 * Math.log10(level);
	// What comes out of the microphone's path: `level` noise cancelling ('off' or 'standard'),
	// the gate at `step` (null for off), and Mute coughs. `at` maps a time (s) to what runs then.
	const render = async (input, {level = 'off', step = null, cough = false, at = {}} = {}) => {
		const ctx = new OfflineAudioContext(1, input.length, RATE);
		const buffer = ctx.createBuffer(1, input.length, RATE);
		buffer.copyToChannel(input, 0);
		const source = ctx.createBufferSource(), head = ctx.createGain();
		source.buffer = buffer;
		let suppressor = null;
		if (level === 'standard') {
			suppressor = await denoiser(ctx, true, 'standard');
			source.connect(suppressor.node).connect(head);
		} else source.connect(head);
		const chain = micChain(ctx, head, ctx.destination);
		chain.raw(source);
		chain.set({gate: {on: step !== null, step: step === null ? 1 : step}, cough: {on: cough}});
		await chain.ready();
		for (const [time, run] of Object.entries(at)) {
			ctx.suspend(Number(time)).then(async () => {
				await run(chain);
				await chain.ready();
				// A message to a worklet is taken before the rendering goes on.
				await new Promise((done) => setTimeout(done, 100));
				ctx.resume();
			});
		}
		source.start();
		const out = (await ctx.startRendering()).getChannelData(0);
		chain.stop();
		if (suppressor) suppressor.stop();
		return out;
	};
	// Seeded white noise of RMS `db`.
	const noise = (db, length, seed = 7) => {
		let state = seed;
		return Float32Array.from({length}, () => {
			state = (state * 48271) % 2147483647;
			return (state / 2147483647 * 2 - 1) * amp(db) * Math.sqrt(3);
		});
	};
	// The robot voice's phrases, each cut to its sound, at 48 kHz.
	let said = null;
	const speech = async (phrases) => {
		if (said) return said;
		const worker = new Worker('/js/ui/robot/voice.worker.js', {type: 'module'});
		const make = (text, id) => new Promise((resolve) => {
			worker.onmessage = ({data}) => resolve(data);
			worker.postMessage({id, text, pitch: 1, rate: 1});
		});
		said = [];
		for (const [at, text] of phrases.entries()) {
			const {samples, rate} = await make(text, at + 1);
			const ctx = new OfflineAudioContext(1, Math.ceil(samples.length * RATE / rate), RATE);
			const buffer = ctx.createBuffer(1, samples.length, rate);
			buffer.copyToChannel(samples, 0);
			const source = ctx.createBufferSource();
			source.buffer = buffer;
			source.connect(ctx.destination);
			source.start();
			const all = (await ctx.startRendering()).getChannelData(0);
			const most = all.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0);
			let from = 0, to = all.length;
			while (from < to && Math.abs(all[from]) < most / 100) from++;
			while (to > from && Math.abs(all[to - 1]) < most / 100) to--;
			said.push(all.slice(from, to));
		}
		worker.terminate();
		return said;
	};
	// `times` runs of the phrases, 0.8 s apart after 2 s of nothing, with the loud stretches'
	// RMS at `db`. Returns the sound and where each phrase starts and ends.
	const track = (phrases, db, times = 1) => {
		const all = [];
		for (let i = 0; i < times; i++) all.push(...phrases);
		const gap = Math.round(0.8 * RATE), lead = 2 * RATE;
		const length = lead + all.reduce((sum, each) => sum + each.length + gap, 0);
		const sound = new Float32Array(length), marks = [];
		let at = lead;
		for (const each of all) {
			let most = 0;
			for (let i = 0; i < each.length; i += STRETCH) most = Math.max(most, rms(each, i));
			let sum = 0, count = 0;
			for (let i = 0; i + STRETCH <= each.length; i += STRETCH) {
				const level = rms(each, i);
				if (level < most / 10) continue;
				sum += level ** 2;
				count++;
			}
			const scale = amp(db) / Math.sqrt(sum / count);
			for (let i = 0; i < each.length; i++) sound[at + i] = each[i] * scale;
			marks.push([at, at + each.length]);
			at += each.length + gap;
		}
		return {sound, marks};
	};
	window.__mic = {render, noise, speech, track, rms, dB, amp, RATE, STRETCH, GATE};
};

test('speech keeps at least 98% of its stretches, and the starts of phrases 95%, and the gaps are '
	+ 'silent', async () => {
	const page = await renderer();
	const conditions = [];
	for (const level of ['off', 'standard']) {
		for (const speech of [-24, -36]) {
			for (const noise of [null, -55, -45]) conditions.push({level, speech, noise});
		}
	}
	const rows = [];
	for (const condition of conditions) {
		rows.push(...await page.evaluate(async ({level, speech, noise, phrases}) => {
			const m = window.__mic;
			const said = await m.speech(phrases);
			// Quiet speech starts under the loudest noise, so that run needs more phrases to have its
			// 100 starts.
			const {sound, marks} = m.track(said, speech, speech === -36 && noise === -45 ? 7 : 3);
			const hiss = noise === null ? new Float32Array(sound.length) : m.noise(noise, sound.length);
			const input = Float32Array.from(sound, (value, i) => value + hiss[i]);
			const D = level === 'standard' ? 1440 : 0;
			const arrival = await m.render(input, {level});
			const found = [];
			for (const step of [0, 1, 2]) {
				const out = await m.render(input, {level, step});
				let counted = 0, kept = 0, starts = 0, startsKept = 0, loud = -Infinity;
				for (const [from, to] of marks) {
					const first = Math.ceil(from / m.STRETCH);
					for (let at = first; at * m.STRETCH < to; at++) {
						const clean = m.dB(m.rms(sound, at * m.STRETCH));
						const came = m.dB(m.rms(arrival, at * m.STRETCH + D));
						if (clean < speech - 20 || (noise !== null && clean <= noise)
							|| came < clean - 6) continue;
						const sent = m.dB(m.rms(out, at * m.STRETCH + D + m.GATE));
						const ok = Math.abs(sent - came) < 1;
						counted++;
						if (ok) kept++;
						if (at - first < 5) {
							starts++;
							if (ok) startsKept++;
						}
					}
				}
				if (level === 'standard') {
					for (let n = 0; n + 1 < marks.length; n++) {
						const from = marks[n][1] + 0.6 * m.RATE + D + m.GATE;
						const to = marks[n + 1][0] - 0.03 * m.RATE + D + m.GATE;
						for (let at = from; at + m.STRETCH <= to; at += m.STRETCH) {
							loud = Math.max(loud, m.dB(m.rms(out, at)));
						}
					}
				}
				found.push({level, speech, noise, step, kept: kept / counted, counted,
					starts, startsKept: startsKept / starts, gap: loud});
			}
			return found;
		}, {...condition, phrases: PHRASES}));
	}
	const failed = rows.filter((row) => row.kept < 0.98 || row.startsKept < 0.95 || row.starts < 100
		|| (row.level === 'standard' && row.gap >= -80));
	assert.deepEqual(failed, []);
});

test('noise alone is shut out, a tone passes, 10 ms are added, and switching leaves no gap', async () => {
	const page = await renderer();
	const got = await page.evaluate(async () => {
		const m = window.__mic, RATE = m.RATE;
		const quiet = [];
		const hiss = m.noise(-45, 6 * RATE);
		for (const level of ['off', 'standard']) {
			for (const step of [1, 2]) {
				const out = await m.render(hiss, {level, step});
				quiet.push(m.dB(m.rms(out, 2 * RATE, out.length)));
			}
		}
		const tone = Float32Array.from({length: 5 * RATE},
			(_, at) => m.amp(-20) * Math.sin(2 * Math.PI * 440 * at / RATE));
		const bare = await m.render(tone);
		const passed = [], delays = [];
		for (const step of [0, 1, 2]) {
			const out = await m.render(tone, {step});
			passed.push(m.dB(m.rms(out, RATE, 4 * RATE)) - m.dB(m.rms(bare, RATE, 4 * RATE)));
			delays.push(out.findIndex((value) => Math.abs(value) > 0.01)
				- bare.findIndex((value) => Math.abs(value) > 0.01));
		}
		// Switched on, off, and on again while the tone goes on.
		const switched = await m.render(tone, {at: {
			2: (chain) => chain.set({gate: {on: true, step: 1}, cough: {on: false}}),
			3: (chain) => chain.set({gate: {on: false, step: 1}, cough: {on: false}}),
			4: (chain) => chain.set({gate: {on: true, step: 1}, cough: {on: false}})}});
		let gap = 0, longest = 0;
		for (let at = RATE / 10; at + 480 <= switched.length; at += 480) {
			gap = m.dB(m.rms(switched, at)) < -40 ? gap + 1 : 0;
			longest = Math.max(longest, gap);
		}
		return {quiet, passed, delays, longest};
	});
	for (const db of got.quiet) assert.ok(db <= -85, `noise comes out at ${db}`);
	for (const change of got.passed) assert.ok(Math.abs(change) < 0.1, `the tone changes ${change}`);
	for (const delay of got.delays) assert.ok(delay >= 0 && delay <= 528, `delay ${delay}`);
	assert.ok(got.longest <= 5, `a gap of ${got.longest * 10} ms`);
});

// Advanced's worker keeps to the real clock, so this one plays in real time.
test('after Advanced the gate keeps the speech and shuts the gaps', async () => {
	const page = await renderer();
	const got = await page.evaluate(async (phrases) => {
		const m = window.__mic;
		const {micChain} = await import('/js/engine/mic-chain.js');
		const {denoiser} = await import('/js/engine/denoise.js');
		const {loadAdvanced} = await import('/js/engine/deepfilter.js');
		const {addModule} = await import('/js/engine/worklet.js');
		await loadAdvanced();
		const said = (await m.speech(phrases)).slice(0, 8);
		const {sound, marks} = m.track(said, -24);
		const ctx = new AudioContext({sampleRate: m.RATE});
		await ctx.resume();
		await addModule(ctx, new URL('/js/engine/record.worklet.js', location.href));
		const suppressor = await denoiser(ctx, true, 'advanced');
		const buffer = ctx.createBuffer(1, sound.length, m.RATE);
		buffer.copyToChannel(sound, 0);
		const source = ctx.createBufferSource(), head = ctx.createGain(), into = ctx.createGain();
		source.buffer = buffer;
		source.connect(suppressor.node).connect(head);
		const chain = micChain(ctx, head, into);
		chain.set({gate: {on: true, step: 1}, cough: {on: false}});
		await chain.ready();
		const record = (from) => new Promise((resolve) => {
			const node = new AudioWorkletNode(ctx, 'hywt-record', {channelCount: 1,
				channelCountMode: 'explicit',
				processorOptions: {skip: 0, keep: sound.length + m.RATE / 2}});
			node.port.onmessage = ({data}) => data.type === 'done' && resolve(data.samples);
			from.connect(node);
			node.connect(ctx.destination);
		});
		const both = Promise.all([record(suppressor.node), record(into)]);
		source.start();
		const [arrival, out] = await both;
		chain.stop();
		suppressor.stop();
		await ctx.close();
		let counted = 0, kept = 0, loud = -Infinity;
		for (let at = 0; at + 480 <= sound.length; at += 480) {
			const came = m.dB(m.rms(arrival, at));
			if (came < -24 - 20) continue;
			counted++;
			if (Math.abs(m.dB(m.rms(out, at + m.GATE)) - came) < 1) kept++;
		}
		// The gaps, as the gate hears them: where what arrives has been quiet for 0.6 s.
		for (let n = 0; n + 1 < marks.length; n++) {
			for (let at = marks[n][1] + 0.65 * m.RATE; at + 480 <= marks[n + 1][0]; at += 480) {
				loud = Math.max(loud, m.dB(m.rms(out, at + m.GATE)));
			}
		}
		return {kept: kept / counted, counted, loud};
	}, PHRASES);
	assert.ok(got.counted > 200, `${got.counted} stretches`);
	assert.ok(got.kept >= 0.98, `${got.kept} kept`);
	assert.ok(got.loud < -80, `a gap at ${got.loud}`);
});

// How loud a fakeNoisyMic's hiss is at `db` dBFS RMS.
const hissGain = (db) => 10 ** (db / 20) * Math.sqrt(3);
const setVoice = (page, gain) => page.evaluate((value) => { window.__hywtVoice.value = value; }, gain);
test('with nothing detected Mute coughs changes no sample, and the robot voice is never muted',
	async () => {
		const page = await renderer();
		const got = await page.evaluate(async (phrases) => {
			const {render, speech, track, RATE} = window.__mic;
			const said = await speech(phrases);
			let times = 1;
			while (track(said, -25, times).sound.length < 60 * RATE) times++;
			const {sound} = track(said, -25, times);
			const out = await render(sound, {cough: true});
			let differ = 0;
			for (let i = 0; i < sound.length; i++) if (Math.abs(out[i] - sound[i]) > 1e-6) differ++;
			return {seconds: sound.length / RATE, differ};
		}, PHRASES);
		assert.ok(got.seconds >= 60);
		assert.equal(got.differ, 0, 'samples changed');
	});

test('a marked cough is down within 10 ms and back within 0.3 s, with no click at either edge',
	async () => {
		const page = await renderer();
		const got = await page.evaluate(async () => {
			const {render, rms, dB, RATE} = window.__mic;
			const sound = Float32Array.from({length: 4 * RATE},
				(_, i) => 0.2 * Math.sin(2 * Math.PI * 300 * i / RATE));
			const out = await render(sound, {cough: true, at: {
				1: (chain) => chain.mark(true), 2: (chain) => chain.mark(false)}});
			let step = 0;
			for (let i = 1; i < out.length; i++) step = Math.max(step, Math.abs(out[i] - out[i - 1]));
			const own = 0.2 * 2 * Math.PI * 300 / RATE;
			const at = (seconds) => dB(rms(out, Math.round(seconds * RATE)) / rms(sound, RATE));
			return {before: at(0.98), down: at(1.01), held: at(2.1), back: at(2.3), step: step / own};
		});
		assert.ok(got.before > -0.1 && got.down <= -20 && got.held <= -20 && got.back > -0.1,
			JSON.stringify(got));
		assert.ok(got.step < 1.5, `an edge steps ${got.step} times the sound's own`);
	});

test('the page scores a sound as Node does', async () => {
	const page = await renderer();
	const RATE = 48000;
	let seed = 5;
	const sound = Float32Array.from({length: RATE}, (_, i) => {
		seed = (seed * 48271) % 2147483647;
		return (seed / 2147483647 - 0.5) * (i % 12000 < 4000 ? 0.6 : 0.01);
	});
	const inPage = await page.evaluate(async (values) => {
		const {addModule} = await import('/js/engine/worklet.js');
		const ctx = new OfflineAudioContext(1, values.length, 48000);
		await addModule(ctx, new URL('/js/engine/cough.worklet.js', location.href));
		const model = await (await fetch('/js/engine/cough.bin')).arrayBuffer();
		const node = new AudioWorkletNode(ctx, 'hywt-cough', {numberOfInputs: 2,
			outputChannelCount: [2], processorOptions: {model, path: {}, report: true}});
		const scores = [];
		node.port.onmessage = ({data}) => scores.push(data.score);
		const buffer = ctx.createBuffer(1, values.length, 48000);
		buffer.copyToChannel(Float32Array.from(values), 0);
		const source = ctx.createBufferSource();
		source.buffer = buffer;
		source.connect(node, 0, 1);
		node.connect(ctx.destination);
		source.start();
		await ctx.startRendering();
		await new Promise((done) => setTimeout(done, 200));
		return scores;
	}, Array.from(sound));
	globalThis.sampleRate = RATE;
	globalThis.AudioWorkletProcessor = class {
		constructor() { this.port = {postMessage() {}}; }
	};
	globalThis.registerProcessor = () => {};
	const {Frames, Net, parseModel} = await import('../../../web/js/engine/cough.worklet.js');
	const bytes = fs.readFileSync(path.join(__dirname, '../../../web/js/engine/cough.bin'));
	const model = parseModel(Uint8Array.from(bytes).buffer);
	const frames = new Frames(RATE, model.header.mel), net = new Net(model);
	const inNode = [];
	for (const sample of sound) if (frames.push(sample)) inNode.push(net.score(frames.features));
	assert.ok(inPage.length >= 99);
	for (const [i, score] of inPage.entries()) {
		assert.ok(Math.abs(score - inNode[i]) < 1e-6, `frame ${i}: ${score} and ${inNode[i]}`);
	}
});

const gatedMic = (page) => page.evaluate(() => !!window.__hywtTest.room().mic?.chain.gated);
const onlyVoice = async (page) => {
	await page.click('#room-settings');
	await page.click('#settings-only-voice');
	await page.click('#settings-done');
};
const store = (gate, step = 1) => `if (!localStorage.getItem('hywt.mic-cleanup')) `
	+ `localStorage.setItem('hywt.mic-cleanup', '{"gate":{"on":${gate},"step":${step}}}');`;
const toasted = (page, text) => page.waitForFunction((wanted) =>
	document.body.textContent.includes(wanted), text);
// The loudest this page plays from now, for a while.
const heard = async (page) => { await sleep(300); return loudness(page); };

scene('both kinds of listener get the gated sound, from the first sample, also after a reload',
	async () => {
		const ana = await visit();
		const code = await create(ana.page, 'Ana');
		const cy = await visit({hash: code, init: 'window.__hywtMediaNoCall = true;'});
		await join(cy.page, 'Cy');
		const ben = await visit({hash: code,
			init: `(${fakeNoisyMic})();${store(true)}`});
		await join(ben.page, 'Ben');
		await pickLevel(ben.page, 'off');
		await ben.page.evaluate(() => {
			const room = window.__hywtTest.room(), real = room.shareCapture.bind(room);
			room.shareCapture = (kind, capture) => {
				window.__shared = capture.chain.gated;
				real(kind, capture);
			};
		});
		await ben.page.click('#tool-mic');
		await ben.page.waitForFunction(() => window.__shared !== undefined);
		assert.equal(await ben.page.evaluate(() => window.__shared), true);
		await setVoice(ben.page, hissGain(-45));
		await watches(ana.page, 'Ben', 'mic');
		await watches(cy.page, 'Ben', 'mic');
		// The sharer is usually looking at another window, so this goes on while hidden.
		await ben.page.evaluate(() => {
			Object.defineProperty(document, 'hidden', {configurable: true, get: () => true});
			Object.defineProperty(document, 'visibilityState', {configurable: true,
				get: () => 'hidden'});
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await sleep(3000);
		for (const [who, listener] of [['call', ana], ['stream', cy]]) {
			const level = await heard(listener.page);
			assert.ok(level < hissGain(-45) / 100, `${who}: the hiss comes at ${level}`);
		}
		await setVoice(ben.page, 0.25);
		for (const [who, listener] of [['call', ana], ['stream', cy]]) {
			assert.ok(await heard(listener.page) > 0.1, `${who} hears the voice`);
		}
		// Off, the hiss goes out.
		await onlyVoice(ben.page);
		await setVoice(ben.page, hissGain(-45));
		await sleep(1000);
		assert.ok(await heard(ana.page) > hissGain(-45) / 2);
		await onlyVoice(ben.page);
		await ben.page.reload();
		await ben.page.waitForSelector('#tool-mic[aria-pressed="true"]');
		assert.equal(await gatedMic(ben.page), true);
	});

scene('with both switches off nothing new is loaded, and a screen\'s sound is as it was', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: `(${fakeTabWithSound})();(${fakeMic})();`});
	await join(ben.page, 'Ben');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	const loaded = () => ben.page.evaluate(() => performance.getEntriesByType('resource')
		.map((entry) => entry.name.split('/').pop())
		.filter((name) => /comfort\.worklet|record\.worklet/.test(name)));
	assert.deepEqual(await loaded(), []);
	await ben.page.click('#tool-mic');
	await ben.page.click('#tool-screen');
	await watches(ana.page, 'Ben');
	await sleep(2000);
	const before = await heard(ana.page);
	await onlyVoice(ben.page);
	await pickLevel(ben.page, 'off');
	await sleep(2000);
	const after_ = await heard(ana.page);
	assert.ok(before > 0.01 && Math.abs(20 * Math.log10(after_ / before)) < 0.5,
		`${before} then ${after_}`);
});

scene('a gate that cannot load leaves the mic sending, says so, and is tried again', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: `(${fakeMic})();${store(true)}`});
	await ben.page.evaluate(() => {
		const real = AudioWorklet.prototype.addModule;
		window.__broken = true;
		AudioWorklet.prototype.addModule = function addModule(url, options) {
			return window.__broken && String(url).includes('comfort.worklet')
				? Promise.reject(new DOMException('no network', 'AbortError'))
				: real.call(this, url, options);
		};
	});
	await join(ben.page, 'Ben');
	await pickLevel(ben.page, 'off');
	await ben.page.click('#tool-mic');
	await toasted(ben.page, 'Only send my voice couldn\'t start, so your mic sends everything.');
	await watches(ana.page, 'Ben', 'mic');
	assert.equal(await gatedMic(ben.page), false);
	assert.ok(await heard(ana.page) > 0.1, 'the voice goes out');
	await ben.page.click('#room-settings');
	await ben.page.waitForFunction(() => document.getElementById('settings-only-voice-warning')
		?.textContent === 'Couldn\'t start.');
	await ben.page.evaluate(() => { window.__broken = false; });
	await ben.page.click('#settings-only-voice');
	await ben.page.click('#settings-only-voice');
	await ben.page.waitForFunction(() => window.__hywtTest.room().mic.chain.gated);
	assert.equal(await ben.page.isVisible('#settings-only-voice-warning'), false);
});

scene('Mute coughs loads nothing until it is used, silences a marked cough for friends, and says '
	+ 'where it cannot start', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: `(${fakeMic})();`});
	await ben.page.evaluate(() => {
		const real = window.fetch;
		window.__broken = true;
		window.fetch = (url, options) => (window.__broken && String(url).includes('cough.bin')
			? Promise.reject(new TypeError('no network')) : real(url, options));
	});
	await join(ben.page, 'Ben');
	await pickLevel(ben.page, 'off');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	const asked = () => ben.page.evaluate(() => performance.getEntriesByType('resource')
		.filter((entry) => /cough\./.test(entry.name)).length);
	assert.equal(await asked(), 0, 'nothing before the switch is used');
	await ben.page.click('#room-settings');
	await ben.page.click('#settings-mute-coughs');
	await toasted(ben.page, 'Mute coughs couldn\'t start, so your coughs aren\'t muted.');
	await ben.page.waitForFunction(() => document.getElementById('settings-mute-coughs-warning')
		?.textContent === 'Couldn\'t start.');
	assert.ok(await heard(ana.page) > 0.1, 'the voice goes on');
	await ben.page.evaluate(() => { window.__broken = false; });
	await ben.page.click('#settings-mute-coughs');
	await ben.page.click('#settings-mute-coughs');
	await ben.page.click('#settings-done');
	await ben.page.waitForFunction(() => window.__hywtTest.room().mic.chain.muting);
	assert.ok(await asked() > 0);
	await ben.page.evaluate(() => window.__hywtTest.room().mic.chain.mark(true));
	await sleep(1000);
	assert.ok(await heard(ana.page) < 0.01, 'a cough is silence');
	await ben.page.evaluate(() => window.__hywtTest.room().mic.chain.mark(false));
	await sleep(1000);
	assert.ok(await heard(ana.page) > 0.1, 'and then the voice is back');
	// Noise cancelling changed under it, and another microphone, keep it in the path and working.
	for (const level of ['standard', 'off']) {
		await pickLevel(ben.page, level);
		await ben.page.evaluate(() => window.__hywtTest.room().mic.chain.mark(true));
		await sleep(1000);
		assert.ok(await heard(ana.page) < 0.01, `muted with noise cancelling ${level}`);
		await ben.page.evaluate(() => window.__hywtTest.room().mic.chain.mark(false));
		await sleep(1000);
	}
	await ben.page.reload();
	await ben.page.waitForSelector('#tool-mic[aria-pressed="true"]');
	await ben.page.waitForFunction(() => window.__hywtTest.room().mic.chain.muting);
});

scene('the mic off notice goes by what friends would have heard', async () => {
	const ben = await visit({init: `(${fakeNoisyMic})();${store(true, 2)}`});
	await create(ben.page, 'Ben');
	await pickLevel(ben.page, 'off');
	await ben.page.click('#tool-mic');
	await setVoice(ben.page, hissGain(-39));
	await sleep(3000);
	await ben.page.click('#tool-mic');
	await sleep(4500);
	const notices = () => ben.page.evaluate(() => document.getElementById('toasts').textContent
		.includes('Your mic is off, so nobody can hear you.'));
	assert.equal(await notices(), false, 'noise the gate closes on');
	await setVoice(ben.page, 0.25);
	await ben.page.waitForFunction(() => document.getElementById('toasts').textContent
		.includes('Your mic is off, so nobody can hear you.'));
});

// The self-check's phase, and how many seconds its recording has.
const phase = (page) => page.evaluate(() => window.__hywtTest.selfCheck().phase);
const inPhase = (page, wanted) => page.waitForFunction((name) =>
	window.__hywtTest.selfCheck().phase === name, wanted);
const recorded = (page) => page.evaluate(async () => {
	const {audioContext} = await import('/js/engine/audio.js');
	const samples = window.__hywtTest.selfCheck().samples;
	return {seconds: samples.length / audioContext().sampleRate,
		peak: samples.reduce((most, value) => Math.max(most, Math.abs(value)), 0)};
});
const main = (page) => page.click('#settings-self-main');
// Notes every microphone track the page opens, in `__tracks`.
const trackSpy = `(() => {
	const real = navigator.mediaDevices.getUserMedia;
	window.__tracks = [];
	navigator.mediaDevices.getUserMedia = async (constraints) => {
		const stream = await real(constraints);
		window.__tracks.push(...stream.getTracks());
		return stream;
	};
})();`;
const openTracks = (page) => page.evaluate(() =>
	window.__tracks.filter((track) => track.readyState === 'live').length);

scene('with the mic on, friends hear while it records and silence while it plays, and nothing '
	+ 'new is sent anywhere', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeMic});
	await join(ben.page, 'Ben');
	await pickLevel(ben.page, 'off');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	await ben.page.click('#room-settings');
	await sleep(500);
	const asked = [];
	ben.page.on('request', (request) => asked.push(request.url().split('/').pop()));
	ben.page.on('websocket', (socket) => asked.push(socket.url()));
	await main(ben.page);
	await inPhase(ben.page, 'recording');
	assert.ok((await ben.page.textContent('#settings-self-lines'))
		.includes('Your friends hear you while this records.'));
	assert.ok(await heard(ana.page) > 0.1, 'heard while it records');
	await inPhase(ben.page, 'recorded');
	const {seconds, peak} = await recorded(ben.page);
	assert.ok(Math.abs(seconds - 5) <= 0.1, `${seconds} s`);
	await main(ben.page);
	await inPhase(ben.page, 'playing');
	assert.ok((await ben.page.textContent('#settings-self-lines'))
		.includes('Your mic is paused while this plays.'));
	const [there, here] = await Promise.all([heard(ana.page), loudness(ben.page)]);
	assert.ok(there < 0.005, `friends hear ${there} while it plays`);
	assert.ok(Math.abs(20 * Math.log10(here / peak)) < 0.2, `recorded ${peak}, played ${here}`);
	// Play, Stop, Play: the mic stays silent until the second is over.
	await main(ben.page);
	assert.equal(await phase(ben.page), 'recorded');
	await main(ben.page);
	await sleep(1000);
	assert.ok(await heard(ana.page) < 0.005, 'silent in the second playback');
	await inPhase(ben.page, 'recorded');
	await sleep(1000);
	assert.ok(await heard(ana.page) > 0.1, 'back afterwards');
	assert.deepEqual(asked.filter((name) => name !== 'record.worklet.js'), []);
	// Closing Settings drops the recording, and a playback with it.
	await main(ben.page);
	await ben.page.click('#settings-done');
	await ben.page.click('#room-settings');
	assert.equal(await phase(ben.page), 'ready');
	assert.equal(await ben.page.evaluate(() => window.__hywtTest.selfCheck().samples), null);
	await ben.page.click('#settings-done');
	await sleep(1000);
	assert.ok(await heard(ana.page) > 0.1, 'the mic is back after closing during a playback');
});

scene('with the mic off, or never on, a self-check sends nothing', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: `(${fakeMic})();${trackSpy}`});
	await join(ben.page, 'Ben');
	await ben.page.click('#room-settings');
	// Past the chime of his joining.
	await sleep(2000);
	// Never on: open only while it records.
	await main(ben.page);
	await inPhase(ben.page, 'recording');
	assert.equal(await openTracks(ben.page), 1);
	assert.ok(await heard(ana.page) < 0.001);
	await main(ben.page);
	await inPhase(ben.page, 'recorded');
	assert.equal(await openTracks(ben.page), 0);
	// The Mic button pressed while it records takes the microphone over, and it stays open.
	await ben.page.click('#settings-self-again');
	await inPhase(ben.page, 'recording');
	await ben.page.evaluate(() => { document.getElementById('tool-mic').click(); });
	await watches(ana.page, 'Ben', 'mic');
	await inPhase(ben.page, 'recorded');
	assert.equal(await openTracks(ben.page), 1);
	assert.ok(await heard(ana.page) > 0.1);
	// Off: it stays open, sends nothing, and says nothing of the mic being off.
	await ben.page.evaluate(() => { document.getElementById('tool-mic').click(); });
	await ben.page.click('#settings-self-again');
	await inPhase(ben.page, 'recording');
	await sleep(3000);
	assert.ok(await heard(ana.page) < 0.001);
	await inPhase(ben.page, 'recorded');
	assert.equal(await openTracks(ben.page), 1);
	await sleep(1500);
	assert.ok(!(await ben.page.textContent('body')).includes('Your mic is off, so nobody'));
});

scene('in the lobby the microphone is open only while it records, and Stop returns everything',
	async () => {
		const ben = await visit({init: `(${fakeMic})();${trackSpy}`});
		const {page} = ben;
		const clock = () => page.evaluate(async () =>
			(await import('/js/engine/audio.js')).audioContext().state);
		await page.click('#lobby-settings');
		await main(page);
		await inPhase(page, 'recording');
		await sleep(1000);
		await main(page);
		await inPhase(page, 'recorded');
		const {seconds} = await recorded(page);
		assert.ok(seconds > 0.5 && seconds < 2.5, `${seconds} s`);
		assert.equal(await openTracks(page), 0);
		await sleep(300);
		assert.equal(await clock(), 'suspended');
		await main(page);
		await inPhase(page, 'playing');
		assert.ok(await loudness(page) > 0.1);
		// Record again during playback: the clock runs until the recording ends.
		await page.click('#settings-self-again');
		await inPhase(page, 'recording');
		assert.equal(await clock(), 'running');
		await inPhase(page, 'recorded');
		await sleep(300);
		assert.equal(await clock(), 'suspended');
		assert.equal(await openTracks(page), 0);
		// A speaker test stops it, and it stops a speaker test.
		await main(page);
		await inPhase(page, 'playing');
		await page.click('#settings-speaker-test');
		await inPhase(page, 'recorded');
		// Cancelled while the microphone is still opening: it is closed when it comes.
		await page.evaluate(() => {
			const real = navigator.mediaDevices.getUserMedia;
			navigator.mediaDevices.getUserMedia = async (constraints) => {
				await new Promise((resolve) => setTimeout(resolve, 1000));
				return real(constraints);
			};
		});
		await page.click('#settings-self-again');
		await page.click('#settings-done');
		await sleep(2000);
		assert.equal(await openTracks(page), 0);
		await page.reload();
		await sleep(500);
		assert.equal(await page.evaluate(() => window.__tracks.length), 0);
	});

// What sticks out of the noise cancelling part, or covers something else in it.
const misfits = (page) => page.evaluate(() => {
	const root = document.getElementById('settings-noise'), box = root.getBoundingClientRect();
	const shown = [...root.querySelectorAll('button, input:not([type=radio]), label, p, progress, '
		+ '.self-title')].filter((each) => each.offsetParent !== null
		&& !each.classList.contains('visually-hidden'));
	const problems = [];
	for (const each of shown) {
		const b = each.getBoundingClientRect();
		if (b.right > box.right + 0.5 || b.left < box.left - 0.5) problems.push(`${each.id} sticks out`);
		if (each.scrollWidth > each.clientWidth + 1 && each.tagName === 'BUTTON') {
			problems.push(`${each.id} is clipped`);
		}
		for (const other of shown) {
			if (other === each || each.contains(other) || other.contains(each)) continue;
			const o = other.getBoundingClientRect();
			if (b.left < o.right - 1 && o.left < b.right - 1 && b.top < o.bottom - 1
				&& o.top < b.bottom - 1) problems.push(`${each.textContent} covers ${other.textContent}`);
		}
	}
	return problems;
});
const partWords = (page) => page.$eval('#settings-noise', (part) => part.innerText
	.split('\n').map((line) => line.trim()).filter(Boolean));

scene('Settings holds it all, in the lobby and in a room, and the choices are kept', async () => {
	const ben = await visit({init: fakeMic});
	const {page} = ben;
	const words = ['Noise cancelling', 'Standard', 'Advanced', 'Off',
		'Removes background noise like fans and typing from your mic. Turn it off for music.'];
	await page.click('#lobby-settings');
	const lobby = await partWords(page);
	for (const line of words) assert.ok(lobby.includes(line), line);
	assert.equal(await page.isVisible('#settings-strictness'), false);
	assert.equal(await page.isVisible('#settings-works-best'), false);
	await page.click('#settings-only-voice');
	assert.equal(await page.isVisible('#settings-strictness'), true);
	await page.click('#settings-level-off + span');
	assert.ok((await partWords(page)).includes('Works best with noise cancelling on'));
	await page.fill('#settings-strictness', '2');
	await page.click('#settings-done');
	// A second tab follows, and so does this one after a reload.
	const other = await page.context().newPage();
	await other.goto(server.url);
	await other.click('#lobby-settings');
	const shows = (tab) => tab.evaluate(() => [
		document.querySelector('#settings-levels input:checked').value,
		document.getElementById('settings-only-voice').getAttribute('aria-checked'),
		document.getElementById('settings-strictness').value]);
	assert.deepEqual(await shows(other), ['off', 'true', '2']);
	await page.click('#lobby-settings');
	await page.click('#settings-level-standard + span');
	await page.fill('#settings-strictness', '0');
	await other.waitForFunction(() => document.getElementById('settings-strictness').value === '0');
	await other.close();
	await page.reload();
	await page.click('#lobby-settings');
	assert.deepEqual(await shows(page), ['standard', 'true', '0']);
	await page.click('#settings-done');
	await create(page, 'Ben');
	assert.equal(await page.$('#tool-noise'), null);
	await page.click('#room-settings');
	for (const line of words) assert.ok((await partWords(page)).includes(line), line);
	// By the keys alone, with the focus kept as the words change.
	await page.focus('#settings-level-standard');
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	assert.equal(await page.evaluate(() => document.activeElement.value), 'off');
	const focused = () => page.evaluate(() => document.activeElement.id);
	await page.keyboard.press('Tab');
	assert.equal(await focused(), 'settings-only-voice');
	await page.keyboard.press('Tab');
	assert.equal(await focused(), 'settings-strictness');
	await page.keyboard.press('Tab');
	assert.equal(await focused(), 'settings-mute-coughs');
	await page.keyboard.press('Tab');
	assert.equal(await focused(), 'settings-self-main');
	assert.ok(await page.$eval('#settings-self-main',
		(button) => getComputedStyle(button).outlineStyle !== 'none'), 'a ring shows');
	await page.keyboard.press('Enter');
	await inPhase(page, 'recording');
	assert.equal(await focused(), 'settings-self-main');
	await page.keyboard.press('Enter');
	await inPhase(page, 'recorded');
	assert.equal(await focused(), 'settings-self-main');
	await page.keyboard.press('Tab');
	assert.equal(await focused(), 'settings-self-again');
	await page.keyboard.press('Enter');
	await inPhase(page, 'recording');
	assert.equal(await focused(), 'settings-self-main');
});

for (const [label, viewport] of [['360 pixels', {width: 360, height: 800}],
	['1440x900', {width: 1440, height: 900}]]) {
	scene(`nothing is clipped or covered at ${label}, in any theme`, async () => {
		const ben = await visit({init: fakeMic, viewport});
		const {page} = ben;
		const themes = async (where) => {
			const ids = await page.evaluate(() => [...document.querySelectorAll('.theme-choice')]
				.map((each) => each.dataset.theme));
			assert.equal(ids.length, 11);
			for (const theme of ids) {
				await page.evaluate((id) => window.hywtTheme.set(id), theme);
				assert.deepEqual(await misfits(page), [], `${where} ${theme}`);
			}
		};
		await page.click('#lobby-settings');
		await page.click('#settings-only-voice');
		await page.click('#settings-level-off + span');
		await themes('lobby');
		await page.click('#settings-done');
		await create(page, 'Ben');
		await page.click('#tool-mic');
		await page.click('#room-settings');
		await main(page);
		await inPhase(page, 'recording');
		await themes('recording');
		await main(page);
		await inPhase(page, 'recorded');
		await themes('recorded');
	});
}

scene('a room left under an open Settings takes the recording with it', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeMic});
	await join(ben.page, 'Ben');
	await ben.page.click('#tool-mic');
	await ben.page.click('#room-settings');
	await main(ben.page);
	await inPhase(ben.page, 'recording');
	await sleep(500);
	await ben.page.evaluate(() => window.__hywtTest.room().leave());
	await ben.page.waitForSelector('#room', {state: 'hidden'});
	await sleep(500);
	assert.equal(await phase(ben.page), 'ready');
	assert.equal(await ben.page.evaluate(() => window.__hywtTest.selfCheck().samples), null);
});
