// Focus mode: what this person switched on to quiet, only for themselves, kept in localStorage
// under `hywt.focus`, a key of its own, so an older tab saving settings cannot drop it. Other
// tabs follow at once. A browser that refuses storage remembers for this page load only.
// Nothing here touches the room, so nothing about it is sent or logged.

const KEY = 'hywt.focus';
export const NAMES = ['chimes', 'notices', 'ripples', 'drawings', 'reading', 'motion'];
export const MOTION = '(prefers-reduced-motion: reduce)';

// What `text`, the stored value, says. Only `true` is on.
export const read = (text) => {
	let stored = null;
	try {
		stored = JSON.parse(text);
	} catch (e) { /* none, or not ours */ }
	return Object.fromEntries(NAMES.map((name) => [name, stored?.[name] === true]));
};

// `storage` is localStorage and `events` the window, unless a test gives others; `apply` gets
// the choices, at once and on every change.
export const createFocus = ({storage, events, apply = () => {}}) => {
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
	const keep = (next) => {
		try {
			storage.setItem(KEY, JSON.stringify(next));
		} catch (e) { /* private browsing or full: this page load only */ }
		take(next);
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
		set(name, on) {
			keep(read(JSON.stringify({...value, [name]: on})));
		},
		allOff() {
			keep(read(null));
		},
		// `listener` runs on every change, also one made in another tab.
		onChange(listener) {
			listeners.add(listener);
		},
		// Whether `win`'s page is to keep still: Motion is on, or its computer asks for that.
		still(win) {
			return value.motion || win.matchMedia(MOTION).matches;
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

export const focusMode = createFocus({storage: defaultStorage(),
	events: typeof window === 'undefined' ? null : window,
	apply: (value) => {
		if (typeof document === 'undefined') return;
		document.documentElement.toggleAttribute('data-still', value.motion);
	}});

// Script asks this about motion, never the media query alone.
export const still = (win) => focusMode.still(win);
