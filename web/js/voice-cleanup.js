// Cleanup of friends' voices (engine/comfort.js): who has the voice gate, and who the extra noise
// cancelling, which at most `MOST` voices get at once. A voice follows the usual switches in
// Settings unless it has settings of its own, set on its row and kept by member id for one room
// (person-prefs.js remembers them by person).

// How many voices are noise cancelled at once: each costs the audio thread about 4% of a core.
export const MOST = 4;

export class VoiceCleanup {
	constructor() {
		// id -> own: undefined until something is known of it, null for the usual switches, else
		// {gate, denoise}.
		this.held = new Map();
	}

	// The person set member `id`'s switches ({gate, denoise}), or went back to the usual (null).
	choose(id, own) {
		this.held.set(id, own);
	}

	// Member `id`'s card arrived, with the settings remembered for that person (null for none).
	// Takes them where nothing was chosen here first; else returns what was, to be remembered.
	known(id, stored) {
		const own = this.held.get(id);
		if (own !== undefined) return own;
		this.held.set(id, stored);
		return undefined;
	}

	own(id) {
		return this.held.get(id) || null;
	}

	drop(id) {
		this.held.delete(id);
	}

	// Forgets everyone but these, after a welcome that resumed this member's place.
	keep(ids) {
		const kept = new Set(ids);
		for (const id of [...this.held.keys()]) if (!kept.has(id)) this.drop(id);
	}

	clear() {
		this.held.clear();
	}
}

// What each of `voices`, the watched voices with a microphone on ([{id, muted, level, own}]),
// gets, with `usual` the switches in Settings ({gate, denoise}): id -> {gate, denoise, limited}.
// Noise cancelling goes to the voices with settings of their own first, then the rest, each in
// join order (by id); a muted voice, or one at 0%, takes no place. `limited` is one that asked
// and has none.
export const plan = (voices, usual) => {
	const out = new Map();
	const asking = [];
	for (const voice of voices) {
		const wants = voice.own || usual;
		out.set(voice.id, {gate: !!wants.gate, denoise: false, limited: false});
		if (wants.denoise && !voice.muted && voice.level > 0) asking.push(voice);
	}
	asking.sort((a, b) => (a.own ? 0 : 1) - (b.own ? 0 : 1) || a.id - b.id);
	for (const [at, voice] of asking.entries()) {
		out.get(voice.id)[at < MOST ? 'denoise' : 'limited'] = true;
	}
	return out;
};
