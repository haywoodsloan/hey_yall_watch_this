// Where each friend's voice sits between left and right, while voices are spread (Settings): a
// percent from -100 (left) to 100 (right), by member id, for one room. A voice has an automatic
// place, which it holds until its person leaves, and may have a chosen one, which wins
// (person-prefs.js remembers it by person).

// The automatic places, in the order they are given out.
export const SPOTS = [-60, 60, 0, -30, 30, -80, 80];

export class VoicePlaces {
	constructor() {
		// id -> {auto, chosen, slide}: `chosen` undefined until something is known of it, null
		// for none (Auto), else a percent. `slide` is whether a card moved it last.
		this.held = new Map();
	}

	entry(id) {
		let entry = this.held.get(id);
		if (!entry) {
			entry = {auto: null, chosen: undefined, slide: false};
			this.held.set(id, entry);
		}
		return entry;
	}

	// Gives member `id` an automatic place, the first that the fewest hold, unless it has one.
	take(id) {
		const entry = this.entry(id);
		if (entry.auto !== null) return;
		const used = SPOTS.map((spot) =>
			[...this.held.values()].filter((each) => each.auto === spot).length);
		entry.auto = SPOTS[used.indexOf(Math.min(...used))];
	}

	// The person moved the voice to `value`, or pressed Auto (null).
	choose(id, value) {
		const entry = this.entry(id);
		entry.chosen = value;
		entry.slide = false;
	}

	// Member `id`'s card arrived, with the place remembered for that person (null for none).
	// Takes it where nothing was chosen here first; else returns what was, to be remembered.
	known(id, stored) {
		const entry = this.entry(id);
		if (entry.chosen !== undefined) return entry.chosen;
		const before = this.at(id);
		entry.chosen = stored;
		if (this.at(id) !== before) entry.slide = true;
		return undefined;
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

	// Where member `id`'s voice is: its chosen place, else its automatic one; null for neither.
	at(id) {
		const entry = this.held.get(id);
		if (!entry) return null;
		return typeof entry.chosen === 'number' ? entry.chosen : entry.auto;
	}

	// Whether a place was chosen for it.
	chose(id) {
		const entry = this.held.get(id);
		return !!entry && typeof entry.chosen === 'number';
	}

	// Whether a card moved it last, which is slid to, not jumped to.
	slides(id) {
		const entry = this.held.get(id);
		return !!entry && entry.slide;
	}
}
