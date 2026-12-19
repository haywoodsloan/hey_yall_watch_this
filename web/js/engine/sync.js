// Playing in step: clock offsets, steering and the shared delay. Pure; no page state.
// Ported from Untitled Friends Game (scripts/media/web_media_sync.gd).

// Samples kept, the oldest one used (ms), and the most two clocks drift apart (ms per ms).
export const SYNC_KEEP = 8, SYNC_AGE_MS = 30000, SYNC_DRIFT = 0.0001;
// Exchanges run every SYNC_FAST_MS until SYNC_KEEP samples are held, then every SYNC_SLOW_MS.
export const SYNC_FAST_MS = 250, SYNC_SLOW_MS = 2000;
// Steering, in seconds: trimmed within SYNC_TOL, moved at once past SYNC_SNAP, never started
// less than SYNC_FLOOR ahead. A viewer's need is the SYNC_RANK-th worst lag of its last
// SYNC_WINDOW seconds, so a burst after an outage or a single stall does not count. A viewer
// whose need exceeds the shared delay plays that much later on its own (its `late`), rather
// than cutting out. Sound too late even for that is skipped; after SYNC_GIVE_UP seconds of it
// the viewer plays SYNC_SLACK later than that sound needed, and half a window later its own
// need can lower that again, cutting ahead at once (dropping sound) when it falls past
// SYNC_SNAP rather than drifting back.
export const SYNC_TOL = 0.005, SYNC_SNAP = 0.08, SYNC_TRIM = 0.005, SYNC_FLOOR = 0.02;
export const SYNC_GIVE_UP = 1, SYNC_SLACK = 0.05, SYNC_WINDOW = 8, SYNC_RANK = 3;
// Being live comes first. Anything that arrives more than SYNC_STALE later than the viewer
// plays is what a stall held back: it is skipped like other late sound but does not count
// toward the need, so the viewer plays what is live as soon as that arrives instead of a
// window later. And a viewer playing later than the room moves up at once (`cut`, for the
// player to drop the sound it had scheduled) when everything has arrived SYNC_STALE sooner
// than it plays for SYNC_GIVE_UP seconds.
export const SYNC_STALE = 0.25;
// The shared delay (ms): SYNC_DELAY_MS at first, raised at once to the slowest fresh need plus
// SYNC_MARGIN_MS, lowered once SYNC_HOLD_MS have wanted less (all the way from SYNC_DELAY_MS, by
// at most SYNC_STEP_MS afterwards), and kept within SYNC_MIN_MS..SYNC_MAX_MS. A need older than
// SYNC_STALE_MS no longer counts.
export const SYNC_DELAY_MS = 400, SYNC_MIN_MS = 150, SYNC_MAX_MS = 500, SYNC_MARGIN_MS = 30;
export const SYNC_STEP_MS = 60, SYNC_HOLD_MS = 8000, SYNC_STALE_MS = 5000;
export const syncState = () => ({samples: [], offset: null, error: Infinity, sent: -Infinity});
// The best offset now: the sample with the smallest bound once its age's drift is added.
export const syncPick = (sync, now) => {
	sync.samples = sync.samples.filter((sample) => now - sample.at <= SYNC_AGE_MS);
	let best = null, error = Infinity;
	for (const sample of sync.samples) {
		const bound = sample.bound + Math.max(0, now - sample.at) * SYNC_DRIFT;
		if (bound < error) {
			best = sample;
			error = bound;
		}
	}
	sync.offset = best ? best.offset : null;
	sync.error = error;
	return sync.offset;
};
// One exchange: sent at t1 and answered at t4 on this clock, received at t2 and answered at t3
// on the source's, which reported `base`, its own offset from the sharer, within `spread`.
export const syncSample = (sync, t1, t2, t3, t4, base, spread) => {
	const rtt = (t4 - t1) - (t3 - t2);
	if (![t1, t2, t3, t4, base, spread].every(Number.isFinite) || rtt < 0 || spread < 0) {
		return false;
	}
	sync.samples.push({at: t4, offset: (t1 - t2 + t4 - t3) / 2 + base, bound: rtt / 2 + spread});
	if (sync.samples.length > SYNC_KEEP) sync.samples.shift();
	syncPick(sync, t4);
	return true;
};
// Whether this page should start an exchange at `now`.
export const syncWanted = (sync, now) =>
	now - sync.sent >= (sync.samples.length < SYNC_KEEP ? SYNC_FAST_MS : SYNC_SLOW_MS);
// This page's wall time (ms) for the sharer's `stamp` (s on the sharer's clock, whose wall time
// at stamp 0 was `epoch`); null until an offset is known.
export const syncBase = (sync, epoch, stamp) =>
	sync.offset === null || !Number.isFinite(epoch) ? null : epoch + stamp * 1000 + sync.offset;
export const steerState = () =>
	({anchor: null, late: 0, worst: [], second: null, skipping: null, skipLag: 0,
		raised: -Infinity, early: null, earlyLag: 0});
// Whether something arriving `lag` (s) after the room plays it counts toward the need.
export const syncCounts = (state, lag) => lag - state.late <= SYNC_STALE;
// The SYNC_RANK-th worst lag of the seconds seen (s), or null before half a window.
export const syncWorst = (state) => {
	const seen = state.worst.filter((value) => value !== null && value !== undefined);
	if (seen.length < SYNC_WINDOW / 2) return null;
	seen.sort((one, other) => other - one);
	return seen[Math.min(SYNC_RANK, seen.length) - 1];
};
// Counts something that arrived `arrival` (s) after the sharer's time for it plus SYNC_FLOOR,
// reading `now` (s), toward this second's worst lag.
export const syncHeard = (state, now, arrival) => {
	const second = Math.floor(now);
	if (state.second === null || second > state.second) {
		const passed = state.second === null ? SYNC_WINDOW : second - state.second;
		for (let i = 0; i < Math.min(SYNC_WINDOW, passed); i++) state.worst.unshift(null);
		state.worst.length = SYNC_WINDOW;
		state.second = second;
	}
	state.worst[0] = Math.max(state.worst[0] ?? -Infinity, arrival);
};
// Where sound at `stamp` (s) starts on the playing clock, reading `now`, when the sharer's time
// for it is `base` there and everyone plays `delay` (s) later: {at, speed}, or null to skip it.
// The anchor (the playing clock minus the stamp, which the picture follows) moves by
// `length / speed - length` as it plays.
export const syncSteer = (state, now, stamp, length, base, delay) => {
	const arrival = now + SYNC_FLOOR - base;
	const lag = arrival - delay;
	if (syncCounts(state, lag)) syncHeard(state, now, arrival);
	if (lag > state.late) {
		if (state.skipping === null) {
			state.skipping = now;
			state.skipLag = lag;
		}
		if (now - state.skipping < SYNC_GIVE_UP) return null;
		// A lag still growing (a filling queue) is met by as much again as it grew meanwhile.
		state.late = lag + Math.max(SYNC_SLACK, lag - state.skipLag);
		state.raised = now;
	}
	state.skipping = null;
	if (Math.max(0, lag) < state.late - SYNC_STALE) {
		state.earlyLag = state.early === null ? lag : Math.max(state.earlyLag, lag);
		if (state.early === null) state.early = now;
		if (now - state.early >= SYNC_GIVE_UP) {
			Object.assign(state, {late: Math.max(0, state.earlyLag + SYNC_SLACK), worst: [],
				second: null, raised: now, early: null});
		}
	} else {
		state.early = null;
	}
	const worst = syncWorst(state);
	if (worst !== null) {
		const late = Math.max(0, worst + SYNC_MARGIN_MS / 1000 - delay);
		if (late > state.late) state.late = late;
		else if (late < state.late - SYNC_TOL && now - state.raised >= SYNC_WINDOW / 2) {
			state.late = late;
		}
	}
	const want = base + delay + state.late;
	if (state.anchor === null || Math.abs(state.anchor + stamp - want) > SYNC_SNAP
		|| state.anchor + stamp < now + SYNC_FLOOR / 4) {
		state.anchor = want - stamp;
	}
	const error = state.anchor + stamp - want;
	const speed = error > SYNC_TOL ? 1 + SYNC_TRIM : error < -SYNC_TOL ? 1 - SYNC_TRIM : 1;
	const at = state.anchor + stamp;
	state.anchor += length / speed - length;
	return {at, speed};
};
// What this viewer needs the shared delay to be (ms), or null before half a window.
export const syncNeed = (state) => {
	const worst = syncWorst(state);
	return worst === null ? null : Math.ceil(worst * 1000);
};
export const delayState = () => ({delay: SYNC_DELAY_MS, needs: new Map(), low: null, most: 0,
	guess: true});
// Records viewer `id`'s need (ms) at the sharer's `now` (ms).
export const delayNeed = (state, id, need, now) => {
	if (Number.isFinite(need) && need >= 0) state.needs.set(id, {need, at: now});
};
// The slowest need (ms) still fresh at `now`, which the shared delay follows, or null when no
// viewer has said one lately. Reads only: `syncDelay` forgets the stale ones.
export const syncSlowest = (state, now) => {
	let most = null;
	for (const entry of state.needs.values()) {
		if (now - entry.at <= SYNC_STALE_MS && (most === null || entry.need > most)) most = entry.need;
	}
	return most;
};
// The delay (ms) to send at `now`.
export const syncDelay = (state, now) => {
	let most = 0;
	for (const [id, entry] of state.needs) {
		if (now - entry.at > SYNC_STALE_MS) state.needs.delete(id);
		else most = Math.max(most, entry.need);
	}
	const want = Math.min(SYNC_MAX_MS, Math.max(SYNC_MIN_MS, most + SYNC_MARGIN_MS));
	if (want > state.delay) {
		state.delay = want;
		state.low = null;
		state.guess = false;
	} else if (want < state.delay - SYNC_TOL * 1000) {
		state.most = state.low === null ? want : Math.max(state.most, want);
		if (state.low === null) state.low = now;
		if (now - state.low >= SYNC_HOLD_MS) {
			// The starting delay is only a guess: once needs have wanted less for the hold, the
			// first lowering goes all the way, rather than a new share's viewers stepping down
			// from it for half a minute.
			const guessed = state.guess && state.needs.size > 0;
			state.delay = guessed ? state.most : Math.max(state.most, state.delay - SYNC_STEP_MS);
			state.guess = state.guess && !guessed;
			state.low = null;
		}
	} else {
		state.low = null;
	}
	return state.delay;
};
