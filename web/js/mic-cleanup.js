// What this person chose for their own microphone, beside noise cancelling (settings.js): kept in
// localStorage under `hywt.mic-cleanup`, a key of its own, so an older tab saving settings cannot
// drop it. Other tabs follow at once. Each open microphone follows it (capture.js). A browser that
// refuses storage remembers for this page load only.

import {retryStages} from './engine/mic-chain.js';

const KEY = 'hywt.mic-cleanup';
// Only send my voice: its strictness is Gentle, Automatic, or Strict.
const START = {on: false, step: 1};
// Mute coughs is a switch alone.

const one = (stored) => ({
	on: !!stored && stored.on === true,
	step: stored && [0, 1, 2].includes(stored.step) ? stored.step : START.step,
});

// What `text`, the stored value, says, with the start value for anything unknown.
export const read = (text) => {
	let stored = null;
	try {
		stored = JSON.parse(text);
	} catch (e) { /* none, or not ours */ }
	const given = stored && typeof stored === 'object' ? stored : {};
	return {gate: one(given.gate), cough: {on: !!given.cough && given.cough.on === true}};
};

// `storage` is localStorage and `events` the window, unless a test gives others.
export const createMicCleanup = ({storage, events}) => {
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
		for (const listener of [...listeners]) listener(value);
	};
	value = stored();
	if (events) {
		events.addEventListener('storage', (event) => {
			if (event.key === KEY || event.key === null) take(stored());
		});
	}
	return {
		get value() {
			return value;
		},
		// Sets some of what `name` ('gate' or 'cough') holds.
		set(name, change) {
			const next = read(JSON.stringify({...value, [name]: {...value[name], ...change}}));
			try {
				storage.setItem(KEY, JSON.stringify(next));
			} catch (e) { /* private browsing or full: this page load only */ }
			// Turning a switch on tries again what failed to load.
			if (next[name].on && !value[name].on) retryStages(name);
			take(next);
		},
		// `listener` runs on every change, also one made in another tab; returns what stops it.
		onChange(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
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

export const micCleanup = createMicCleanup({storage: defaultStorage(),
	events: typeof window === 'undefined' ? null : window});
