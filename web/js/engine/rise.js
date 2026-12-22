// How much later than usual a stream reaches this watch: the queue building on its way, which
// rises as soon as something sends more than a link carries, long before a channel's backlog
// grows or anything is lost (WebRTC's delay-based estimate watches the same thing). Pure; the
// watch keeps the state (`link.rise`).
//
// Every sound and whole picture opened counts: its arrival on this page's clock less the
// sharer's stamp for it, `delay` (ms). That holds a constant (the two clocks' offset, the path's
// own time, the encoding) and the time the message waited in queues on its way. The least delay
// of each second is kept for BASE_S seconds, and their least is the base: the path with nothing
// queued. The queue now is the least delay of the last RECENT_MS less that base: the least, so
// one late message (a keyframe's own time on a narrow link, a burst of jitter) is no queue; only
// a time when everything waits is. It counts once the base has MIN_S seconds behind it.
// `queued` turns on at QUEUED_MS and off under CLEAR_MS, so a queue near the line does not
// flicker. A queue that lasts past BASE_S becomes the base, so one standing for good (sent
// exactly what the link carries) stops counting: by then whatever acts on it has acted. `at` is
// when it last counted.
export const BASE_S = 30, MIN_S = 2, RECENT_MS = 500, QUEUED_MS = 150, CLEAR_MS = 75;

export const riseState = () => ({seconds: [], second: null, recent: [], queue: 0,
	queued: false, at: -Infinity});
// Counts a message that arrived at `at` (ms, this page's clock) with `delay` (ms).
export const riseHeard = (state, at, delay) => {
	if (!Number.isFinite(at) || !Number.isFinite(delay)) return;
	const second = Math.floor(at / 1000);
	if (state.second === null || second > state.second) {
		const passed = state.second === null ? 1 : Math.min(BASE_S, second - state.second);
		for (let i = 0; i < passed; i++) state.seconds.push(null);
		while (state.seconds.length > BASE_S) state.seconds.shift();
		state.second = second;
	}
	const last = state.seconds.length - 1;
	state.seconds[last] = Math.min(state.seconds[last] ?? Infinity, delay);
	while (state.recent.length && at - state.recent[0][0] > RECENT_MS) state.recent.shift();
	state.recent.push([at, delay]);
};
// The queue (ms) at `now`, and whether it counts as queued; the state keeps both.
export const riseOf = (state, now) => {
	while (state.recent.length && now - state.recent[0][0] > RECENT_MS) state.recent.shift();
	const seen = state.seconds.filter((value) => value !== null);
	if (seen.length < MIN_S || !state.recent.length) return {queue: state.queue, queued: state.queued};
	const base = Math.min(...seen);
	const least = Math.min(...state.recent.map(([, delay]) => delay));
	state.queue = Math.max(0, Math.round(least - base));
	state.queued = state.queued ? state.queue >= CLEAR_MS : state.queue >= QUEUED_MS;
	if (state.queued) state.at = now;
	return {queue: state.queue, queued: state.queued};
};
