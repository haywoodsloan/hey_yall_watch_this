// Sound comfort: what this person chose, kept in localStorage under `hywt.comfort`, a key of its
// own, so an older tab saving settings cannot drop it. Other tabs follow at once. The engine
// shapes the sound by the presets (engine/comfort.js) and the room cleans up friends' voices by
// the rest. A browser that refuses storage remembers for this page load only.

import {retry, setPresets} from './engine/comfort.js';

const KEY = 'hywt.comfort';
export const WHICH = ['all', 'voices', 'screens'];
export const PRESETS = ['even', 'gentle', 'clear'];
export const CLEANUP = ['gate', 'denoise'];
// A step is Light, Medium, or Strong (the gate's: Gentle, Automatic, or Strict).
export const STEP_MOST = 2;
const START = {on: false, step: 1};

const one = (stored) => ({
	on: !!stored && stored.on === true,
	step: stored && Number.isInteger(stored.step) && stored.step >= 0 && stored.step <= STEP_MOST
		? stored.step : START.step,
});

// What `text`, the stored value, says, with the start value for anything unknown.
export const read = (text) => {
	let stored = null;
	try {
		stored = JSON.parse(text);
	} catch (e) { /* none, or not ours */ }
	const from = stored && typeof stored === 'object' ? stored : {};
	const value = {which: WHICH.includes(from.which) ? from.which : WHICH[0]};
	for (const name of [...PRESETS, ...CLEANUP]) value[name] = one(from[name]);
	return value;
};

// `storage` is localStorage and `events` the window, unless a test gives others; `apply` gets
// the choices, at once and on every change, and `tryAgain` what to try where a switch that
// loads something is turned on.
export const createComfort = ({storage, events, apply, tryAgain = () => {}}) => {
	let value = read(null);
	const listeners = new Set();
	const stored = () => {
		try {
			return read(storage.getItem(KEY));
		} catch (e) {
			return value;
		}
	};
	const take = (next) => {
		if (JSON.stringify(next) === JSON.stringify(value)) return;
		value = next;
		apply(value);
		for (const listener of listeners) listener();
	};
	value = stored();
	apply(value);
	if (events) {
		events.addEventListener('storage', (event) => {
			if (event.key === KEY || event.key === null) take(stored());
		});
	}
	return {
		get value() {
			return value;
		},
		// Sets `which`, or some of `name`'s {on, step}.
		set(name, change) {
			const next = name === 'which' ? {...value, which: change}
				: {...value, [name]: {...value[name], ...change}};
			const checked = read(JSON.stringify(next));
			const turnedOn = name !== 'which' && checked[name].on && !value[name].on;
			try {
				storage.setItem(KEY, JSON.stringify(checked));
			} catch (e) { /* private browsing or full: this page load only */ }
			if (turnedOn) tryAgain(name);
			take(checked);
		},
		// `listener` runs on every change, also one made in another tab.
		onChange(listener) {
			listeners.add(listener);
		},
	};
};

const defaultStorage = () => {
	try {
		return localStorage;
	} catch (e) {
		return null;
	}
};

// Tries again what `name`'s switch needs, where it failed to load.
export const tryAgain = (name) => {
	if (name === 'even' || name === 'gate') retry('worklet');
	else if (name === 'denoise') retry('noise');
};

export const comfort = createComfort({storage: defaultStorage(),
	events: typeof window === 'undefined' ? null : window, tryAgain,
	apply: (value) => setPresets({which: value.which, even: value.even, gentle: value.gentle,
		clear: value.clear})});
