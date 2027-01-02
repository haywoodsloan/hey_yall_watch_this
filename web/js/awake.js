// Keeps the computer and its screen awake while the person is in a room. Sloan, 2026-12-18:
// "We don't want stream and screens to go to sleep while the user is connected... If they are
// in a room we can assume they want to see and hear the stream at some point. They might be
// minimized or on a different tab for a while, but we can assume that's temporary. I'm okay
// with the user needing to disconnect before their sleep timers resume."
//
// A page has no one call for that, so two things do it:
// - The screen: a screen wake lock. A browser gives one only to a page that is showing and
//   takes it back when the page is hidden, so it is asked for again each time the page is
//   shown, and every few seconds while the browser refuses (a battery saver does).
// - The computer, also while the page is minimised or behind another tab: sound going to the
//   device, which the system counts as the computer being in use (audio.js's `steady`, the
//   same silent source that keeps the sound clock in real time). It needs the click that
//   starts the page's sound, as every stream does.
// Nothing keeps the screen on for a page that is hidden: no browser lets a page do that. A
// screen popped out into a window of its own holds a lock for that window (`windowLock`).
// Leaving gives both back at once: the lock, and the sound device by stopping the sound clock
// (audio.js's `rest`), which the next join's click starts again.

import {rest, steady} from './engine/audio.js';

// How long a refused or lost lock waits to be asked for again.
export const RETRY_MS = 5000;

let wanted = false, listening = false;

// In the TV app the app holds the screen instead, and only while a screen shows (`wake` in
// ui/tv-view.js): an app store asks that of a TV app. Its WebView may grant a lock too.
const inTvApp = () => !!globalThis.HywtTV;
const locksOf = (nav) => {
	const from = nav ? nav.wakeLock : null;
	return from && typeof from.request === 'function' ? from : null;
};
const giveBack = (held) => {
	try {
		Promise.resolve(held.release()).catch(() => {});
	} catch (e) { /* gone already */ }
};

// One window's screen wake lock: asked for while `want()` and its document, `doc()`, shows.
const holder = (doc, nav, want) => {
	let lock = null, asking = false, askedAt = -Infinity;
	const ask = async (now) => {
		const from = locksOf(nav()), page = doc();
		if (!want() || lock || asking || !from || !page || page.visibilityState !== 'visible'
			|| inTvApp()) return;
		asking = true;
		askedAt = now;
		let got = null;
		try {
			got = await from.request('screen');
		} catch (e) { /* refused: asked again in a while, or when the page is next shown */ }
		asking = false;
		if (!got) return;
		// No longer wanted by the time the browser answered.
		if (!want()) return giveBack(got);
		// Hidden while it answered: the browser has taken it back already.
		if (got.released) return;
		lock = got;
		got.addEventListener('release', () => {
			if (lock === got) lock = null;
		});
	};
	return {
		ask,
		tick(now = performance.now()) {
			if (want() && !lock && now - askedAt >= RETRY_MS) ask(now);
		},
		drop() {
			const held = lock;
			lock = null;
			if (held) giveBack(held);
		},
		get held() {
			return !!lock;
		},
	};
};

const main = holder(() => (typeof document === 'object' ? document : null),
	() => (typeof navigator === 'object' ? navigator : null), () => wanted);

// From joining a room (`on`) until it ends, however it ends (main.js).
export const stayAwake = (on, now = performance.now()) => {
	wanted = !!on;
	steady(wanted, 'room');
	if (!wanted) {
		main.drop();
		// The sound device is let go at once, not when the browser next finds the page silent.
		rest();
		return;
	}
	if (!listening && typeof document === 'object') {
		listening = true;
		document.addEventListener('visibilitychange', () => main.ask(performance.now()));
	}
	main.ask(now);
};

// The room's upkeep: asks again for a lock that was refused or taken back.
export const awakeTick = (now = performance.now()) => main.tick(now);

// Whether the page wants the computer awake, and whether it holds the screen's lock now.
export const awake = () => ({wanted, screen: main.held});

// The same for a window of its own that shows a screen (ui/popouts.js): the screen it is on
// stays on while it shows, until `release`.
export const windowLock = (win, now = performance.now()) => {
	let open = true;
	const own = holder(() => win.document, () => win.navigator, () => open);
	win.document.addEventListener('visibilitychange', () => own.ask(performance.now()));
	own.ask(now);
	return {
		tick: own.tick,
		release() {
			open = false;
			own.drop();
		},
	};
};
