// When screen sound is turned down because a friend is talking (engine/audio.js's `duck`), from
// how loud each friend's voice arrives on each upkeep tick.

import {SOUND_DB} from './muted-talk.js';

const LOUD = 10 ** (SOUND_DB / 20);
// Talking is this many loud ticks of one voice within this long, each at least SPACING_MS after
// the one before it: queued ticks can come in a bunch, and one short click can show on two.
const TICKS = 3, WINDOW_MS = 300, SPACING_MS = 40;
// Screens stay down until this long with no one talking.
const HOLD_MS = 1000;

export class Duck {
	constructor() {
		this.reset();
	}

	reset() {
		// id -> when each recent loud tick of that voice came.
		this.loud = new Map();
		this.until = -Infinity;
	}

	// One tick at `now` (ms): `voices` are the friends' voices this page plays, as [{id,
	// loudness}], `loudness` the RMS as it arrives, 0 to 1 of full scale. Whether screens are to
	// be down.
	hear(voices, now) {
		const here = new Set();
		for (const {id, loudness} of voices) {
			here.add(id);
			const ticks = (this.loud.get(id) || []).filter((at) => now - at < WINDOW_MS);
			this.loud.set(id, ticks);
			if (!(loudness >= LOUD)) continue;
			if (ticks.length && now - ticks.at(-1) < SPACING_MS) continue;
			ticks.push(now);
			if (ticks.length >= TICKS) this.until = now + HOLD_MS;
		}
		for (const id of this.loud.keys()) if (!here.has(id)) this.loud.delete(id);
		return now < this.until;
	}
}
