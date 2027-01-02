// The loudness ceiling: the step this person chose, kept in localStorage under `hywt.ceiling`, a
// key of its own, so an older tab saving settings cannot raise it. Other tabs follow at once. The
// engine holds the sound to it (engine/audio.js). A browser that refuses storage remembers for
// this page load only.

import {setCeiling} from './engine/audio.js';

const KEY = 'hywt.ceiling';
// Each step, quietest first: what Settings calls it, and the level no sample goes above (dBFS).
export const STEPS = [
	{id: 'quietest', word: 'Quietest', db: -24},
	{id: 'quiet', word: 'Quiet', db: -18},
	{id: 'medium', word: 'Medium', db: -12},
	{id: 'loud', word: 'Loud', db: -6},
	{id: 'none', word: 'No limit', db: 0},
];
const NONE = STEPS.length - 1;

export const amplitudeOf = (db) => 10 ** (db / 20);
const indexOf = (id) => {
	const at = STEPS.findIndex((step) => step.id === id);
	return at < 0 ? NONE : at;
};

// `storage` is localStorage and `events` the window, unless a test gives others; `apply` gets
// the chosen step's amplitude, at once and on every change.
export const createCeiling = ({storage, events, apply}) => {
	let index = NONE;
	const listeners = new Set();
	const stored = () => {
		try {
			return indexOf(storage.getItem(KEY));
		} catch (e) {
			return index;
		}
	};
	const take = (next) => {
		if (next === index) return;
		index = next;
		apply(amplitudeOf(STEPS[index].db));
		for (const listener of listeners) listener();
	};
	index = stored();
	apply(amplitudeOf(STEPS[index].db));
	if (events) {
		events.addEventListener('storage', (event) => {
			if (event.key === KEY || event.key === null) take(stored());
		});
	}
	return {
		// The chosen step, as its place in STEPS.
		get index() {
			return index;
		},
		get step() {
			return STEPS[index];
		},
		set(next) {
			const chosen = Number.isInteger(next) && STEPS[next] ? next : NONE;
			try {
				storage.setItem(KEY, STEPS[chosen].id);
			} catch (e) { /* private browsing or full: this page load only */ }
			take(chosen);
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

export const ceiling = createCeiling({storage: defaultStorage(),
	events: typeof window === 'undefined' ? null : window, apply: setCeiling});
