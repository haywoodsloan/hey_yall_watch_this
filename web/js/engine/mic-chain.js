// What your own microphone goes through after noise cancelling, before anything takes it:
//
//   head -> [gate] -> [cough mute] -> into
//   input ---------------> (the cough detector's second input)
//
// The gate is **Only send my voice**, the comfort worklet's `hywt-gate` with its `own` rule, and
// the cough stage is **Mute coughs** (cough.worklet.js), which listens to the microphone before
// noise cancelling. A stage that is off is not in the path. A stage that is wanted and not yet in
// leaves a newly made chain unconnected until it loads or fails, so nothing is sent without it;
// one turned on while the microphone is open keeps the old path until the stage is made. A stage
// that fails to load, or stops, is taken out, so the sound goes on without it. Runs in an
// OfflineAudioContext too.

import {loadComfort} from './comfort.js';
import {addModule} from './worklet.js';

// How long a stage has to come in.
export const STAGE_MS = 5000;
// What is said where a stage cannot start, or stops.
export const STAGE_FAILED = {
	gate: 'Only send my voice couldn\'t start, so your mic sends everything.',
	cough: 'Mute coughs couldn\'t start, so your coughs aren\'t muted.',
};

const COUGH = new URL('./cough.worklet.js', import.meta.url);
const FIGURES = new URL('./cough.bin', import.meta.url);
let figures = null;
const worklets = new WeakMap();
// The detector's worklet on `ctx`, and its figures, which every microphone shares. Asked for the
// first time the switch is used, and again after a failure.
const loadCough = async (ctx) => {
	figures = figures || fetch(FIGURES).then((answer) => {
		if (!answer.ok) throw new Error('no detector');
		return answer.arrayBuffer();
	}).catch((error) => {
		figures = null;
		throw error;
	});
	let module = worklets.get(ctx);
	if (!module) {
		module = addModule(ctx, COUGH);
		module.catch(() => worklets.delete(ctx));
		worklets.set(ctx, module);
	}
	const [model] = await Promise.all([figures, module]);
	return {model};
};

const LOADS = {gate: loadComfort, cough: loadCough};
const load = (ctx, stage) => LOADS[stage](ctx);

// Why a stage is not there, for Settings to say: '' for nothing wrong, or 'failed'.
export const stages = {gate: '', cough: ''};
const listeners = new Set();
// `listener` runs when that changes.
export const onStages = (listener) => listeners.add(listener);
const say = (stage, value) => {
	if (stages[stage] === value) return;
	stages[stage] = value;
	for (const listener of listeners) listener();
};
// Forgets a failure, where a switch is turned on again (mic-cleanup.js).
export const retryStages = (stage) => say(stage, '');

// A chain from `head` to `into`, which are nodes of `ctx`. `onFail(stage)` runs when a stage
// fails. `load` and `wait` are for the tests.
export const micChain = (ctx, head, into, {onFail = () => {}, load: loads = load,
	wait = STAGE_MS} = {}) => {
	const stage = (name) => ({name, wanted: {on: false}, node: null, loading: null,
		generation: 0, broken: false});
	const gate = stage('gate'), cough = stage('cough'), all = [gate, cough];
	// The microphone itself, and the suppressor in front of `head`, as the detector is told.
	let input = null, suppressor = 'none', path = null, stopped = false;

	const tell = () => cough.node?.port.postMessage({type: 'path', suppressor, gate: !!gate.node});

	// Everything is disconnected first, then connected, in one task (comfort.js's rule).
	const connect = () => {
		// A newly made chain stays open until everything wanted is in.
		if (stopped || (!path && all.some((each) => each.loading))) return;
		const next = [head, ...all.filter((each) => each.node).map((each) => each.node), into];
		if (path && path.length === next.length && path.every((each, at) => each === next[at])) return;
		if (path) for (const each of path.slice(0, -1)) each.disconnect();
		for (let at = 0; at < next.length - 1; at++) next[at].connect(next[at + 1]);
		path = next;
		tell();
	};

	// The detector's own edge from the microphone.
	const hear = () => {
		if (input && cough.node) input.connect(cough.node, 0, 1);
	};
	const unhear = () => {
		if (!input || !cough.node) return;
		try { input.disconnect(cough.node); } catch (e) { /* already gone */ }
	};

	const remove = (which) => {
		const made = which.node;
		if (!made) return;
		if (which === cough) unhear();
		which.node = null;
		// Out of the path before it is stopped.
		connect();
		made.port.postMessage({type: 'stop'});
		made.disconnect();
	};

	const fail = (which) => {
		which.broken = true;
		remove(which);
		say(which.name, 'failed');
		onFail(which.name);
		connect();
	};

	const make = (which, loaded) => {
		if (which === gate) {
			return new AudioWorkletNode(ctx, 'hywt-gate', {numberOfInputs: 1, numberOfOutputs: 1,
				processorOptions: {own: true, strictness: gate.wanted.step}});
		}
		return new AudioWorkletNode(ctx, 'hywt-cough', {numberOfInputs: 2, numberOfOutputs: 1,
			outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
			processorOptions: {model: loaded.model, path: {suppressor, gate: !!gate.node}}});
	};

	const start = (which) => {
		const mine = ++which.generation;
		let timer = 0;
		const late = new Promise((resolve) => { timer = setTimeout(resolve, wait, false); });
		which.loading = Promise.race([loads(ctx, which.name), late]).catch(() => false)
			.then((loaded) => {
				clearTimeout(timer);
				if (mine !== which.generation || stopped) return;
				which.loading = null;
				if (!loaded) return fail(which);
				let made;
				try {
					made = make(which, loaded);
				} catch (e) {
					return fail(which);
				}
				made.onprocessorerror = () => {
					if (which.node === made) fail(which);
				};
				which.node = made;
				if (which === cough) hear();
				say(which.name, '');
				connect();
			});
	};

	const choose = (which, wanted) => {
		const before = which.wanted;
		which.wanted = wanted;
		if (!wanted.on) {
			which.generation++;
			which.loading = null;
			which.broken = false;
			remove(which);
			say(which.name, '');
		} else if (which.node) {
			if (which === gate && before.step !== wanted.step) {
				which.node.port.postMessage({type: 'strictness', value: wanted.step});
			}
		} else if (!which.loading && !which.broken) start(which);
	};

	return {
		// The choices of mic-cleanup.js, {gate: {on, step}, cough: {on}}.
		set(value) {
			// Both are asked before the path is made, so a new one waits for both.
			const off = all.filter((each) => !value[each.name].on);
			for (const each of all) if (value[each.name].on) choose(each, value[each.name]);
			for (const each of off) choose(each, value[each.name]);
			connect();
		},
		// The microphone as it was just opened.
		raw(node) {
			unhear();
			input = node;
			hear();
		},
		// What suppresses the noise in front of `head` now: 'none', 'standard', or 'advanced',
		// with '-passing' while it is switched off.
		path(now) {
			suppressor = now.suppressor;
			tell();
		},
		// Resolves once what is wanted is in, or has failed.
		async ready() {
			for (;;) {
				const loading = all.find((each) => each.loading);
				if (!loading) return;
				await loading.loading;
			}
		},
		// Which stages are in the path, for the tests.
		get gated() {
			return !!gate.node;
		},
		get muting() {
			return !!cough.node;
		},
		// For the tests: a cough starts or ends.
		mark(on) {
			cough.node?.port.postMessage({type: 'mark', on});
		},
		stop() {
			if (stopped) return;
			for (const each of all) remove(each);
			stopped = true;
			for (const each of all) each.generation++;
			head.disconnect();
		},
	};
};
