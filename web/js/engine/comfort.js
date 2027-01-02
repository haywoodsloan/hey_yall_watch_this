// Sound comfort: what shapes the sound this page plays, between a sound's source and its volume.
// Every sound but the two test sounds goes through a chain (`chain`), in this order:
//
//   head -> [noise] -> [gate] -> [meter] -> [Gentler sound] -> [Clearer speech] -> [Even] -> `into`
//
// Noise cancelling (denoise.js) and the gate are a friend's voice's cleanup, set by the chain's
// `set`; the rest are the presets, set for every chain at once (`setPresets`).
//
// A stage that is off is not in the path. `head` is a gain of 1, which changes no sample: it is
// there so that sounds already scheduled, and a call's source, keep their connection while stages
// come and go. A rewire reuses the chain's nodes, so nothing is learned or loaded again.

import {existingContext, gauge, output} from './audio.js';
import {canDenoise, denoiseReady, denoiser} from './denoise.js';
import {addModule} from './worklet.js';

const WORKLET = new URL('./comfort.worklet.js', import.meta.url);
// Gentler sound's and Clearer speech's figures, for Light, Medium, and Strong (dB).
const GENTLE_DB = [-6.3, -10.4, -13.5], CLEAR_DB = [3, 6, 9];
// The share of the uncleaned sound that noise cancelling leaves at Light, Medium, and Strong:
// noise is lowered by 6 dB, 12 dB, and 30 dB or more.
const MIX = [0.501, 0.251, 0];
const OFF = {on: false, step: 1};

// What is set (js/comfort.js): the presets, and which sounds they act on.
let config = {which: 'all', even: OFF, gentle: OFF, clear: OFF};

const chains = new Set();
const rooms = new WeakMap();
const loads = new WeakMap(), loaded = new WeakSet();

// Why the stages that need the comfort worklet (`worklet`) or noise cancelling (`noise`) are not
// there: '' for nothing wrong, or 'failed' where a file did not load or a processor stopped.
export const state = {worklet: '', noise: ''};
const listeners = new Set();
// `listener` runs when a load fails or succeeds, or a retry starts.
export const onChange = (listener) => listeners.add(listener);
const tell = () => {
	for (const listener of listeners) listener();
};
const say = (what, value) => {
	if (state[what] === value) return;
	state[what] = value;
	tell();
};

const able = (ctx) => !!ctx.audioWorklet && typeof AudioWorkletNode === 'function';

// A clock to ask what this browser can do: the page's where it is made, else a small one of its
// own, which plays nothing and keeps no sound device in use.
let probe = null;
const asked = () => {
	const ctx = existingContext();
	if (ctx) return ctx;
	if (!probe && typeof OfflineAudioContext === 'function') {
		probe = new OfflineAudioContext(1, 128, 48000);
	}
	return probe;
};
// Whether this browser cannot run the comfort worklet ('worklet'), or noise cancelling ('noise'),
// at all.
export const unable = (what) => {
	const ctx = asked();
	return !ctx || !(what === 'noise' ? canDenoise(ctx) : able(ctx));
};

// Loads the comfort worklet on `ctx`, once. Resolves false where it cannot be loaded.
export const loadComfort = (ctx) => {
	if (!able(ctx)) return Promise.resolve(false);
	let load = loads.get(ctx);
	if (!load) {
		load = addModule(ctx, WORKLET).then(() => {
			loaded.add(ctx);
			say('worklet', '');
			rewireAll();
			return true;
		}).catch(() => {
			loads.delete(ctx);
			say('worklet', 'failed');
			return false;
		});
		loads.set(ctx, load);
	}
	return load;
};

// Tries `what` ('worklet' or 'noise') again, after it failed: where a switch is turned on.
export const retry = (what) => {
	if (state[what] !== 'failed') return;
	say(what, '');
	rewireAll();
};

const applies = (kind) => config.which === 'all' || (config.which === 'voices' && kind === 'voice')
	|| (config.which === 'screens' && kind === 'screen');

// The chain's `key` node, the comfort worklet's `name` processor, made where it can be with
// `options`. `load` loads the worklet where it has not been.
const worklet = (chain, key, name, load, options) => {
	const {ctx} = chain;
	if (chain[key]) return chain[key];
	if (!able(ctx) || state.worklet === 'failed') return null;
	if (!loaded.has(ctx)) {
		if (load) loadComfort(ctx);
		return null;
	}
	let node;
	try {
		node = new AudioWorkletNode(ctx, name, {numberOfInputs: 1, numberOfOutputs: 1,
			processorOptions: options});
	} catch (e) {
		say('worklet', 'failed');
		return null;
	}
	// A processor that stopped takes the stage out of every chain.
	node.onprocessorerror = () => {
		if (chain[key] !== node) return;
		say('worklet', 'failed');
		for (const each of chains) drop(each);
		rewireAll();
	};
	node.setting = JSON.stringify(options);
	chain[key] = node;
	return node;
};

// Tells a worklet node its setting, where that changed.
const tune = (node, options, message) => {
	const setting = JSON.stringify(options);
	if (node.setting === setting) return;
	node.setting = setting;
	node.port.postMessage(message);
};

// Takes out and stops a chain's suppressor.
const quiet = (chain) => {
	const made = chain.noise;
	if (!made) return;
	chain.noise = null;
	made.stop();
};

// Starts a chain's suppressor. A chain has at most one start under way, and what it makes is used
// only if the chain is still live and still wants it: a node left running costs for good.
const start = (chain) => {
	const {ctx} = chain;
	if (chain.starting || state.noise === 'failed' || !canDenoise(ctx)) return;
	chain.starting = true;
	denoiser(ctx, true, 'standard', MIX[chain.clean.strength]).then((made) => {
		chain.starting = false;
		if (chain.stopped || !chain.clean?.denoise) {
			made.stop();
			return;
		}
		made.strength = chain.clean.strength;
		made.onfail = () => {
			if (chain.noise !== made) return;
			say('noise', 'failed');
			for (const each of chains) quiet(each);
			rewireAll();
		};
		chain.noise = made;
		made.mix(MIX[made.strength]);
		say('noise', '');
		// Every chain: clearing the warning also sends the ones that another's failure left
		// without a suppressor to start one again.
		rewireAll();
	}, () => {
		chain.starting = false;
		say('noise', 'failed');
		rewireAll();
	});
};

// Takes a chain's worklet nodes out, to be made anew.
const drop = (chain) => {
	for (const key of ['gate', 'even']) {
		const node = chain[key];
		if (!node) continue;
		node.port.postMessage({type: 'stop'});
		try { node.disconnect(); } catch (e) { /* already gone */ }
		chain[key] = null;
	}
};

const filter = (ctx, type, frequency, q) => {
	const node = ctx.createBiquadFilter();
	node.type = type;
	node.frequency.value = frequency;
	if (q !== undefined) node.Q.value = q;
	return node;
};

// The stages in the path of `chain` now, in order, with their settings applied.
const stages = (chain, load) => {
	const {ctx, clean} = chain, on = applies(chain.kind);
	const path = [];
	if (chain.kind === 'voice' && clean && clean.denoise) {
		const made = chain.noise;
		if (made) {
			if (made.strength !== clean.strength) {
				made.strength = clean.strength;
				made.mix(MIX[made.strength]);
			}
			path.push(made.node);
		} else start(chain);
	} else quiet(chain);
	if (chain.kind === 'voice' && clean && clean.gate) {
		const options = {strictness: clean.strictness};
		const gate = worklet(chain, 'gate', 'hywt-gate', load, options);
		if (gate) {
			tune(gate, options, {type: 'strictness', value: clean.strictness});
			path.push(gate);
		}
	}
	if (chain.meter) path.push(chain.meter);
	if (on && config.gentle.on) {
		chain.gentle = chain.gentle || filter(ctx, 'highshelf', 3500);
		chain.gentle.gain.value = GENTLE_DB[config.gentle.step];
		path.push(chain.gentle);
	}
	if (on && config.clear.on) {
		// The high-pass's Q is in decibels: -3.01 is the flattest.
		chain.rumble = chain.rumble || filter(ctx, 'highpass', 120, -3.01);
		chain.lift = chain.lift || filter(ctx, 'peaking', 2500, 1);
		chain.lift.gain.value = CLEAR_DB[config.clear.step];
		path.push(chain.rumble, chain.lift);
	}
	if (on && config.even.on) {
		const options = {step: config.even.step};
		const even = worklet(chain, 'even', 'hywt-even', load, options);
		if (even) {
			tune(even, options, {type: 'step', step: config.even.step});
			path.push(even);
		}
	}
	return path;
};

// Connects `chain` as its settings ask. Everything is disconnected first, then connected, in one
// task: the other way round would cut the new connections of a reused node.
const rewire = (chain, load = chain !== rooms.get(chain.ctx)) => {
	if (chain.stopped) return;
	const between = stages(chain, load);
	// A voice that was silent and is to be cleaned by a suppressor that is loaded already stays
	// silent until it is in. Its sounds still play, into a gain of 0: a head left unconnected
	// would not run, and would play a chunk of them late.
	if (chain.noise || state.noise === 'failed' || !chain.clean?.denoise) chain.hold = false;
	let path = [chain.head, ...between, chain.into];
	if (chain.hold) {
		if (!chain.mute) {
			chain.mute = chain.ctx.createGain();
			chain.mute.gain.value = 0;
		}
		path = [chain.head, chain.mute, chain.into];
	}
	const old = chain.path;
	if (old && old.length === path.length && old.every((node, at) => node === path[at])) return;
	if (old) for (const node of old.slice(0, -1)) node.disconnect();
	for (let at = 0; at < path.length - 1; at++) path[at].connect(path[at + 1]);
	chain.path = path;
};

const rewireAll = () => {
	for (const each of chains) rewire(each);
};

// Takes the presets and which sounds they act on, {which, even, gentle, clear}, each preset
// {on, step} with `step` 0 to 2, and rewires every live chain. It loads nothing for the chimes'
// chain (roomHead), which may have no sound for a long time.
export const setPresets = (next) => {
	config = {...config, ...next};
	rewireAll();
};

const blank = (ctx, kind, into, meter) => ({ctx, kind, into, head: ctx.createGain(), meter,
	clean: null, noise: null, starting: false, hold: false, mute: null, gate: null, even: null,
	gentle: null, rumble: null, lift: null, path: null, stopped: false});

// A new chain for a sound of `kind` ('voice', 'screen', or 'room') into `into`. With `meter`, it
// has a gauge of how loud the sound is after cleanup (`meter`, audio.js's `gauge`). `stop` takes
// its nodes out.
export const chain = (ctx, kind, into, {meter = false, clean = null} = {}) => {
	const made = blank(ctx, kind, into, meter ? gauge(ctx) : null);
	made.clean = clean;
	made.hold = kind === 'voice' && !!clean?.denoise && denoiseReady(ctx);
	chains.add(made);
	rewire(made);
	return {
		head: made.head,
		meter: made.meter,
		// Whether its suppressor is in, for the tests.
		get cancelling() {
			return !!made.noise;
		},
		// The cleanup of a friend's voice, {gate, strictness, denoise, strength}, or null for
		// none. `silent` for one that has not been heard until now: it is held until a suppressor
		// that it wants is in.
		set(next, silent = false) {
			if (JSON.stringify(next) === JSON.stringify(made.clean)) return;
			const had = !!made.clean?.denoise;
			made.clean = next;
			if (silent && !had && next?.denoise && !made.noise && denoiseReady(ctx)) made.hold = true;
			rewire(made);
		},
		stop() {
			if (made.stopped) return;
			made.stopped = true;
			chains.delete(made);
			drop(made);
			quiet(made);
			for (const node of [made.head, made.mute, made.meter, made.gentle, made.rumble, made.lift]) {
				if (node) node.disconnect();
			}
		},
	};
};

// The front of the one chain that the room's chimes go through on `ctx`, loading what it needs.
export const roomHead = (ctx) => {
	let made = rooms.get(ctx);
	if (!made) {
		made = blank(ctx, 'room', output(ctx), null);
		rooms.set(ctx, made);
		chains.add(made);
	}
	rewire(made, true);
	return made.head;
};

// How many chains are live, for the tests.
export const liveChains = () => chains.size;
