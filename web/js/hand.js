// The raised hand's rules: what a card says of one, the order of the speaker queue, and when the
// room's owner is told of a raise. A card carries `hand: {n, ms}`, which raise this is and how
// long it has been up, and the owner's Lower carries `lower: n`; cards.js holds the hands.

// The most `n`, `ms`, and `lower` may be.
export const MAX_HAND = 2147483647;
// A page's own raises count to here and start again: a card is padded for 8 digits (pad.js).
const MAX_RAISE = 99999999;
export const nextRaise = (n) => (n >= MAX_RAISE ? 1 : n + 1);

const whole = (value, least) => Number.isInteger(value) && value >= least && value <= MAX_HAND;

// {n, ms} as a card says it, or null for anything else, which is no hand.
export const readHand = (value) => (value && typeof value === 'object' && whole(value.n, 1)
	&& whole(value.ms, 0) ? {n: value.n, ms: value.ms} : null);

export const readLower = (value) => (whole(value, 1) ? value : null);

// The queue, longest wait first; ties go to the lower member id.
export const orderQueue = (entries) => [...entries].sort((a, b) => a.at - b.at || a.id - b.id);

// How long after a toast about someone the next one about them may come.
export const TOAST_MS = 10000;

export class HandToasts {
	constructor() {
		this.begin(0);
	}

	// This page joined, or became the owner, at `now`: a hand already up says nothing.
	begin(now) {
		this.since = now;
		this.said = new Map();
	}

	// Whether member `id`'s raise, up since `at`, is said at `now`.
	due(id, at, now) {
		const last = this.said.get(id);
		if (at <= this.since || (last !== undefined && now - last < TOAST_MS)) return false;
		this.said.set(id, now);
		return true;
	}
}
