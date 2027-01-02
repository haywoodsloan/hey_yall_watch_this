// The short sounds a room makes: someone joining it, someone starting to share a screen in it,
// and (only if asked for in Settings) a message from someone else. Sloan asked (2026-12-20) for
// "a noise for when someone joins and for when someone starts a stream", the two different from
// each other and not annoying to hear; the chat sound is Claude's addition to them.
//
// Each is a few soft notes made on the page's sound clock, faded in so nothing clicks and rung
// out to silence, played through the room sounds' chain (engine/comfort.js) and the limiter every
// stream plays through: they come out of the speakers chosen in Settings, also while the page is hidden, and nothing is downloaded. A
// screen shared with its sound never carries them (capture.js's `restrictOwnAudio`).

import {audioContext} from './engine/audio.js';
import {roomHead} from './engine/comfort.js';

// Each sound: its notes as [seconds after the first, frequency in Hz], the shape of the wave,
// how loud each note peaks (0 to 1 of full scale) and how long it rings (s).
export const SOUNDS = {
	// Someone joined: two notes rising a fifth, D5 then A5, pure tones like a soft doorbell.
	join: {notes: [[0, 587.33], [0.13, 880]], wave: 'sine', peak: 0.12, ring: 0.5},
	// Someone started sharing a screen: three quicker notes up a G major chord, G4, B4 and D5,
	// lower and a little rounder, so it is not taken for a join.
	screen: {notes: [[0, 392], [0.08, 493.88], [0.16, 587.33]], wave: 'triangle', peak: 0.12,
		ring: 0.4},
	// A message from someone else (when the person asked for it in Settings): one soft, short
	// note, G5, the quietest and the briefest, so a conversation does not wear on the ear.
	chat: {notes: [[0, 783.99]], wave: 'sine', peak: 0.08, ring: 0.25},
};
// A note fades in over this long (s), and stops once it has rung down to SILENT.
const RISE = 0.01, SILENT = 0.0001;
// The same sound waits this long (ms) after it last played: five people joining at once make
// one sound.
export const GAP_MS = 2000;
// Someone back this soon (ms) after leaving under the same name (a reload, a lost connection),
// or a screen shared again this soon after it stopped (another window picked, a connection made
// again), is not someone new: no sound.
export const BACK_MS = 10000;

// Puts `sound`'s notes on `ctx`'s clock from `at` (s), into `destination`.
export const schedule = (ctx, sound, destination, at) => {
	const plan = SOUNDS[sound];
	for (const [after, frequency] of plan.notes) {
		const tone = ctx.createOscillator(), level = ctx.createGain(), start = at + after;
		tone.type = plan.wave;
		tone.frequency.value = frequency;
		level.gain.setValueAtTime(0, start);
		level.gain.linearRampToValueAtTime(plan.peak, start + RISE);
		level.gain.exponentialRampToValueAtTime(SILENT, start + plan.ring);
		tone.connect(level).connect(destination);
		tone.onended = () => level.disconnect();
		tone.start(start);
		tone.stop(start + plan.ring);
	}
};

// Plays `sound` now, if the page's sound runs: one held back until a click (a join straight
// from a link) is let go, not played late. True once it plays.
export const chime = (sound) => {
	const ctx = audioContext();
	if (!ctx || ctx.state !== 'running' || !SOUNDS[sound]) return false;
	schedule(ctx, sound, roomHead(ctx), ctx.currentTime + 0.01);
	return true;
};

// Which of a room's events make a sound (room.js).
export class Chimes {
	constructor() {
		// sound -> when it last played (ms).
		this.played = new Map();
		// sound -> who left or what stopped (a name, a stream) -> when (ms).
		this.gone = new Map();
	}

	// Whether `sound` plays now, for `key` (the name that joined, the stream that started).
	// `quiet` (Focus) says no before the wait starts, so a quieted sound holds none back.
	due(sound, key, now, quiet = false) {
		const gone = this.gone.get(sound), left = gone && gone.get(key);
		if (gone) gone.delete(key);
		if (left !== undefined && now - left < BACK_MS) return false;
		if (quiet) return false;
		const last = this.played.get(sound);
		if (last !== undefined && now - last < GAP_MS) return false;
		this.played.set(sound, now);
		return true;
	}

	// `key` went: a `due` for it within BACK_MS is its return.
	ended(sound, key, now) {
		let gone = this.gone.get(sound);
		if (!gone) this.gone.set(sound, gone = new Map());
		for (const [old, when] of gone) if (now - when >= BACK_MS) gone.delete(old);
		gone.set(key, now);
	}
}
