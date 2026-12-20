// Whether this person is talking with their microphone off, and when to tell them. A microphone
// turned off stays open and sends nothing (room.js's `micOff`), so the page still hears how
// loud it would have been: talking, or noise loud enough to notice, says so once. The next time
// waits for a few minutes of quiet, or for the sound to have gone on for five minutes since
// (Sloan, 2026-12-20).

// A tick at least this loud counts as sound: its RMS, in decibels below full scale. That is a
// quarter of the way up the microphone's icon (ui/level.js): over a quiet room's hiss, and under
// any voice. Noise cancelling has already taken out what it takes out, so with it on (as it
// starts) what counts is what the room would have heard.
export const SOUND_DB = -40;
const SOUND = 10 ** (SOUND_DB / 20);
// This much sound within the last WINDOW_MS is someone talking, or noise loud enough to notice:
// a few words. A cough, a click, a laugh or one word is less.
export const HEARD_MS = 600, WINDOW_MS = 2000;
// Sound in the first moment after the microphone goes off is the end of what was being said.
export const GRACE_MS = 1500;
// After telling, the next time waits for this long with no talking ...
export const QUIET_MS = 3 * 60 * 1000;
// ... or for talking still going on this long after.
export const AGAIN_MS = 5 * 60 * 1000;
// The longest one tick stands for: a page that stalled heard nothing meanwhile.
const TICK_MS = 100;

export class MutedTalk {
	constructor() {
		// The sound heard in the last WINDOW_MS, as [when, how long] in ms.
		this.spans = [];
		this.at = -Infinity;
		this.off = false;
		this.offAt = -Infinity;
		// When talking was last heard, and when this person was last told.
		this.talked = -Infinity;
		this.told = -Infinity;
		// Whether the next talking with the microphone off tells them: at first, and after quiet.
		this.armed = true;
	}

	// One tick at `now` (ms): `loudness` is the open microphone's RMS, 0 to 1 of full scale, `off`
	// whether it is off, and `seen` whether a toast would be seen now: one that would not (a
	// hidden page) waits for the next talking that would. True when this is the time to tell.
	hear(loudness, now, off, seen = true) {
		const lasted = Math.max(0, Math.min(now - this.at, TICK_MS));
		this.at = now;
		if (off && !this.off) {
			this.offAt = now;
			this.spans = [];
		}
		this.off = off;
		const settling = off && now - this.offAt < GRACE_MS;
		if (loudness >= SOUND && !settling && lasted > 0) this.spans.push([now, lasted]);
		while (this.spans.length && this.spans[0][0] <= now - WINDOW_MS) this.spans.shift();
		let heard = 0;
		for (const span of this.spans) heard += span[1];
		if (heard < HEARD_MS) return false;
		if (now - this.talked >= QUIET_MS) this.armed = true;
		this.talked = now;
		if (!off || !seen || !(this.armed || now - this.told >= AGAIN_MS)) return false;
		this.armed = false;
		this.told = now;
		return true;
	}
}
