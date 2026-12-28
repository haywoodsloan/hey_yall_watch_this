// The loudness ceiling (engine/audio.js, ceiling.js): nothing the page plays is louder than the
// step chosen. What leaves the page's last sound stage is measured: rendered in an
// OfflineAudioContext, or read on the running page from that stage. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {closeAll, launch, person, startServer} = require('./helpers.cjs');

// The levels of the five steps, quietest first (ceiling.js's STEPS): dBFS.
const STEPS = [-24, -18, -12, -6, 0];

let server, browser, visitor;
before(async () => {
	server = await startServer();
	browser = await launch();
});
after(() => closeAll(visitor, browser, server));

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
