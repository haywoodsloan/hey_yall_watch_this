// When a share asks its capture for more pictures than it sends. Pure: the share's worker reads the
// capture's rate (`Pace`), and its page decides by it (`steer`, from share.js).
//
// Windows 11 stops keeping precise time for a program none of whose windows is in sight, and
// Chromium times its captures from the program that owns its windows. So once the browser is
// minimised or covered and its "is sharing your screen" bar hidden, each wait of the capture runs
// on to one of Windows' slow ticks (15.6 ms): asked for 60 it gave 32 pictures a second, and asked
// for 30, 21, on a computer that otherwise gave 48 to 57 and 29 (Chrome and Edge 159, 2026-12-22).
// Asked for twice the rate, the waits are shorter: 48, and more than the 30 needed. In sight, asking
// for more gained nothing. So a capture asks for the rate it sends first, and one that falls short
// for two readings in a row is asked for twice that, which it keeps only where more pictures come.
//
// A screen sends a picture only when something changes, so few pictures alone say nothing: a
// still desktop has none. A reading needs RUN_MS without a gap of HOLE_MS, which only steady
// movement gives, and SHORT says between which rates it is one the slow ticks give: a film's 24,
// 25 or 30 is outside, and so is what Windows gives a browser in sight. Between them only the try
// tells a capture that falls short from a game that runs at 40. It costs about 0.2 s without new
// pictures each way, so a try that brings nothing is made again only after REST_MS, then twice
// that, and so on.
export const RUN_MS = 3000, SETTLE_MS = 500, HOLE_MS = 100, REST_MS = 300000;
export const SHORT = {30: [18, 23], 60: [31, 45]}, GAIN = 1.1;

// The rate a capture's pictures come at. `heard` takes the time each was captured (ms) and says
// whether that made a new reading: `rate`, the `runs`th of track `track`. A track's first
// SETTLE_MS, while the browser starts its capture, are not counted.
export class Pace {
	constructor() {
		this.start(0);
	}

	start(track) {
		Object.assign(this, {track, runs: 0, rate: 0, last: null, settled: 0, from: 0, count: 0});
	}

	heard(at) {
		if (this.last === null || at < this.last) this.settled = at + SETTLE_MS;
		const broken = this.last === null || at < this.last || at - this.last > HOLE_MS;
		this.last = at;
		if (broken || at < this.settled) {
			this.from = at;
			this.count = 0;
			return false;
		}
		this.count++;
		if (at - this.from < RUN_MS) return false;
		this.rate = this.count * 1000 / (at - this.from);
		this.runs++;
		this.from = at;
		this.count = 0;
		return true;
	}
}

// What a capture's tries found: the rates (30, 60) it is asked for more at for good (`kept`), and
// at the rate it is held to now, `fps`: whether it is on a try (`trying`), the newest reading
// heard, how many short ones came in a row and the best of them, and when the next try may be.
const fresh = (fps) => ({fps, trying: false, track: 0, runs: 0, short: 0, before: 0,
	after: -Infinity, rest: REST_MS});
export const trial = () => ({kept: [], ...fresh(0)});
// Whether a capture held to `fps` is asked for more, as things stand.
export const pushed = (state, fps) => state.kept.includes(fps) || (state.fps === fps && state.trying);
// The same once `pace`, the capture's newest reading ({track, runs, rate} or null), is heard.
// `sending` is whether someone gets the pictures at that rate: else nobody would see the gain.
export const steer = (state, pace, {fps, sending, now}) => {
	if (state.fps !== fps) Object.assign(state, fresh(fps));
	if (state.kept.includes(fps)) return true;
	if (!pace || !pace.runs || (pace.track === state.track && (state.trying
		|| pace.runs === state.runs))) return state.trying;
	Object.assign(state, {track: pace.track, runs: pace.runs});
	if (state.trying) {
		state.trying = false;
		if (pace.rate >= state.before * GAIN) state.kept.push(fps);
		else Object.assign(state, {after: now + state.rest, rest: state.rest * 2});
		return pushed(state, fps);
	}
	const [low, high] = SHORT[fps] || [0, 0];
	if (!sending || now < state.after || pace.rate < low || pace.rate >= high) {
		state.short = 0;
		return false;
	}
	state.before = state.short ? Math.max(state.before, pace.rate) : pace.rate;
	state.short++;
	if (state.short < 2) return false;
	Object.assign(state, {short: 0, trying: true});
	return true;
};
