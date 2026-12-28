// Sound comfort: what shapes the sound this page plays, between a sound's source and its volume.
// Every sound but the two test sounds goes through a chain (`chain`), in this order:
//
//   head -> [meter] -> [Gentler sound] -> [Clearer speech] -> [Even out loudness] -> `into`
//
// A stage that is off is not in the path. `head` is a gain of 1, which changes no sample: it is
// there so that sounds already scheduled, and a call's source, keep their connection while stages
// come and go. A rewire reuses the chain's nodes, so nothing is learned or loaded again.

import {existingContext, gauge, output} from './audio.js';
import {addModule} from './worklet.js';

const WORKLET = new URL('./comfort.worklet.js', import.meta.url);
// Gentler sound's and Clearer speech's figures, for Light, Medium, and Strong (dB).
const GENTLE_DB = [-6.3, -10.4, -13.5], CLEAR_DB = [3, 6, 9];
const OFF = {on: false, step: 1};

// What is set (js/comfort.js): the presets, and which sounds they act on.
let config = {which: 'all', even: OFF, gentle: OFF, clear: OFF};

const chains = new Set();
const rooms = new WeakMap();
const loads = new WeakMap(), loaded = new WeakSet();

// Why the stages that need the comfort worklet are not there: '' for nothing wrong, or 'failed'
// where it did not load or stopped.
export const state = {worklet: ''};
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
// Whether this browser cannot run the comfort worklet ('worklet') at all.
export const unable = (what) => {
	const ctx = asked();
	return !ctx || !able(ctx);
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

// Tries `what` ('worklet') again, after it failed: where a switch is turned on.
export const retry = (what) => {
	if (state[what] !== 'failed') return;
	say(what, '');
	rewireAll();
};

const applies = (kind) => config.which === 'all' || (config.which === 'voices' && kind === 'voice')
	|| (config.which === 'screens' && kind === 'screen');

// The chain's Even out node, made where it can be. `load` loads the worklet where it has not been.
const evenNode = (chain, load) => {
	const {ctx} = chain;
	if (chain.even) return chain.even;
	if (!able(ctx)) return null;
	if (state.worklet === 'failed') return null;
	if (!loaded.has(ctx)) {
		if (load) loadComfort(ctx);
		return null;
	}
	let node;
	try {
		node = new AudioWorkletNode(ctx, 'hywt-even', {numberOfInputs: 1, numberOfOutputs: 1,
			processorOptions: {step: config.even.step}});
	} catch (e) {
		say('worklet', 'failed');
		return null;
	}
	// A processor that stopped is taken out of every chain.
	node.onprocessorerror = () => {
		if (chain.even !== node) return;
		say('worklet', 'failed');
		for (const each of chains) drop(each);
		rewireAll();
	};
	chain.even = node;
	return node;
};

// Takes a chain's worklet nodes out, to be made anew.
const drop = (chain) => {
	const {even} = chain;
	if (!even) return;
	even.port.postMessage({type: 'stop'});
	try { even.disconnect(); } catch (e) { /* already gone */ }
	chain.even = null;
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
	const {ctx} = chain, on = applies(chain.kind);
	const path = chain.meter ? [chain.meter] : [];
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
		const node = evenNode(chain, load);
		if (node) {
			node.port.postMessage({type: 'step', step: config.even.step});
			path.push(node);
		}
	}
	return path;
};

// Connects `chain` as its settings ask. Everything is disconnected first, then connected, in one
// task: the other way round would cut the new connections of a reused node.
const rewire = (chain, load = chain.kind !== 'room') => {
	if (chain.stopped) return;
	const path = [chain.head, ...stages(chain, load), chain.into];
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
// {on, step} with `step` 0 to 2, and rewires every live chain. It loads nothing for the room's.
export const setPresets = (next) => {
	config = {...config, ...next};
	rewireAll();
};

// A new chain for a sound of `kind` ('voice', 'screen', or 'room') into `into`. With `meter`, it
// has a gauge of how loud the sound is after cleanup (`meter`, audio.js's `gauge`). `stop` takes
// its nodes out.
export const chain = (ctx, kind, into, {meter = false} = {}) => {
	const made = {ctx, kind, into, head: ctx.createGain(), meter: meter ? gauge(ctx) : null,
		even: null, gentle: null, rumble: null, lift: null, path: null, stopped: false};
	chains.add(made);
	rewire(made);
	return {
		head: made.head,
		meter: made.meter,
		stop() {
			if (made.stopped) return;
			made.stopped = true;
			chains.delete(made);
			drop(made);
			for (const node of [made.head, made.meter, made.gentle, made.rumble, made.lift]) {
				if (node) node.disconnect();
			}
		},
	};
};

// The front of the one chain that the room's chimes go through on `ctx`, loading what it needs.
export const roomHead = (ctx) => {
	let made = rooms.get(ctx);
	if (!made) {
		made = {ctx, kind: 'room', into: output(ctx), head: ctx.createGain(), meter: null,
			even: null, gentle: null, rumble: null, lift: null, path: null, stopped: false};
		rooms.set(ctx, made);
		chains.add(made);
	}
	rewire(made, true);
	return made.head;
};

// How many chains are live, for the tests.
export const liveChains = () => chains.size;
