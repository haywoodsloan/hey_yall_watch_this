// What your own microphone goes through after noise cancelling, before anything takes it:
//
//   head -> [gate] -> into
//
// The gate is **Only send my voice**, the comfort worklet's `hywt-gate` with its `own` rule. A
// stage that is off is not in the path. A stage that is wanted and not yet in leaves a newly made
// chain unconnected until it loads or fails, so nothing is sent without it; one turned on while
// the microphone is open keeps the old path until the stage is made. A stage that fails to load,
// or stops, is taken out, so the sound goes on without it. Runs in an OfflineAudioContext too.

import {loadComfort} from './comfort.js';

// How long a stage has to come in.
export const STAGE_MS = 5000;
// What is said where the gate cannot start, or stops.
export const GATE_FAILED = 'Only send my voice couldn\'t start, so your mic sends everything.';

// Why the stage is not there, for Settings to say: '' for nothing wrong, or 'failed'.
export const stages = {gate: ''};
const listeners = new Set();
// `listener` runs when that changes.
export const onStages = (listener) => listeners.add(listener);
const say = (value) => {
	if (stages.gate === value) return;
	stages.gate = value;
	for (const listener of listeners) listener();
};
// Forgets a failure, where a switch is turned on again (mic-cleanup.js).
export const retryStages = () => say('');

// A chain from `head` to `into`, which are nodes of `ctx`. `onFail` runs when a stage fails.
// `load` and `wait` are for the tests.
export const micChain = (ctx, head, into, {onFail = () => {}, load = loadComfort,
	wait = STAGE_MS} = {}) => {
	let wanted = {on: false, step: 1}, node = null, loading = null, generation = 0;
	let path = null, broken = false, stopped = false;

	// Everything is disconnected first, then connected, in one task (comfort.js's rule).
	const connect = () => {
		if (stopped) return;
		const next = node ? [head, node, into] : [head, into];
		if (path && path.length === next.length && path.every((each, at) => each === next[at])) return;
		if (path) {
			head.disconnect();
			for (const each of path.slice(1, -1)) if (each !== head) each.disconnect();
		}
		for (let at = 0; at < next.length - 1; at++) next[at].connect(next[at + 1]);
		path = next;
	};

	const remove = () => {
		const made = node;
		node = null;
		if (!made) return;
		// Out of the path before it is stopped.
		connect();
		made.port.postMessage({type: 'stop'});
		made.disconnect();
	};

	const fail = () => {
		broken = true;
		remove();
		say('failed');
		onFail();
		connect();
	};

	const start = () => {
		const mine = ++generation;
		let timer = 0;
		const late = new Promise((resolve) => { timer = setTimeout(resolve, wait, false); });
		loading = Promise.race([load(ctx), late]).catch(() => false).then((ok) => {
			clearTimeout(timer);
			if (mine !== generation || stopped) return;
			loading = null;
			if (!ok) return fail();
			let made;
			try {
				made = new AudioWorkletNode(ctx, 'hywt-gate', {numberOfInputs: 1, numberOfOutputs: 1,
					processorOptions: {own: true, strictness: wanted.step}});
			} catch (e) {
				return fail();
			}
			made.onprocessorerror = () => {
				if (node === made) fail();
			};
			node = made;
			say('');
			connect();
		});
		return loading;
	};

	return {
		// The choices of mic-cleanup.js, {gate: {on, step}}.
		set({gate}) {
			const before = wanted;
			wanted = gate;
			if (!gate.on) {
				generation++;
				loading = null;
				broken = false;
				remove();
				say('');
				connect();
			} else if (node) {
				if (before.step !== gate.step) {
					node.port.postMessage({type: 'strictness', value: gate.step});
				}
			} else if (!loading && !broken) start();
		},
		// Resolves once what is wanted is in, or has failed.
		async ready() {
			while (loading) await loading;
		},
		// Whether the gate is in the path, for the tests.
		get gated() {
			return !!node;
		},
		stop() {
			if (stopped) return;
			remove();
			stopped = true;
			generation++;
			head.disconnect();
		},
	};
};
