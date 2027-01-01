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
// Nothing keeps the screen on for a page that is hidden: no browser lets a page do that.
// Leaving gives both back at once: the lock, and the sound device by stopping the sound clock
// (audio.js's `rest`), which the next join's click starts again.

import {rest, steady} from './engine/audio.js';

// How long a refused or lost lock waits to be asked for again.
export const RETRY_MS = 5000;

let wanted = false, lock = null, asking = false, askedAt = -Infinity, listening = false;

const shown = () => typeof document === 'object' && document.visibilityState === 'visible';
// In the TV app the app holds the screen instead, and only while a screen shows (`wake` in
// ui/tv-view.js): an app store asks that of a TV app. Its WebView may grant a lock too.
const inTvApp = () => !!globalThis.HywtTV;
const wakeLocks = () => {
	const from = typeof navigator === 'object' && navigator ? navigator.wakeLock : null;
	return from && typeof from.request === 'function' ? from : null;
};
const giveBack = (held) => {
	try {
		Promise.resolve(held.release()).catch(() => {});
	} catch (e) { /* gone already */ }
};

const ask = async (now) => {
	const from = wakeLocks();
	if (!wanted || lock || asking || !from || !shown() || inTvApp()) return;
	asking = true;
	askedAt = now;
	let got = null;
	try {
		got = await from.request('screen');
	} catch (e) { /* refused: asked again in a while, or when the page is next shown */ }
	asking = false;
	if (!got) return;
	// The person left while the browser answered.
	if (!wanted) return giveBack(got);
	// Hidden while it answered: the browser has taken it back already.
	if (got.released) return;
	lock = got;
	got.addEventListener('release', () => {
		if (lock === got) lock = null;
	});
};

// From joining a room (`on`) until it ends, however it ends (main.js).
export const stayAwake = (on, now = performance.now()) => {
	wanted = !!on;
	steady(wanted, 'room');
	if (!wanted) {
		const held = lock;
		lock = null;
		if (held) giveBack(held);
		// The sound device is let go at once, not when the browser next finds the page silent.
		rest();
		return;
	}
	if (!listening && typeof document === 'object') {
		listening = true;
		document.addEventListener('visibilitychange', () => ask(performance.now()));
	}
	ask(now);
};

// The room's upkeep: asks again for a lock that was refused or taken back.
export const awakeTick = (now = performance.now()) => {
	if (wanted && !lock && now - askedAt >= RETRY_MS) ask(now);
};

// Whether the page wants the computer awake, and whether it holds the screen's lock now.
export const awake = () => ({wanted, screen: !!lock});
