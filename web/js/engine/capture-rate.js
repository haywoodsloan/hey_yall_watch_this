// When a 60 frames a second share asks its capture for more than 60. Pure: the share's worker
// reads the capture's rate (`Pace`), and its page decides by it (`steer`, from share.js).
//
// Windows hands a browser a new picture at most every 1/60 s unless the browser asks for more. A
// screen's own refresh rarely meets that limit exactly, so on a 143 Hz screen a whole screen
// asked for 60 gave 32 pictures a second, and 56 asked for 120 (Chrome 159, 2026-12-22). A
// capture asks for the 60 it sends first. One that falls short for two readings in a row is
// asked for more, and keeps it only where that brings more pictures.
//
// A screen sends a picture only when something changes, so few pictures alone say nothing: a
// still desktop has none. A reading needs RUN_MS without a gap of HOLE_MS, which only steady
// movement gives. A film's 24, 25 or 30 is under LOW_FPS, and what Windows usually gives a 60, 48
// or more, is over SHORT_FPS: asking for more gained nothing there. Between them only the try
// tells a capture that falls short from a game that runs at 40. It costs about 0.2 s without new
// pictures each way, so a try that brings nothing is made again only after REST_MS, then twice
// that, and so on.
export const RUN_MS = 3000, SETTLE_MS = 500, HOLE_MS = 100, REST_MS = 300000;
export const LOW_FPS = 31, SHORT_FPS = 45, GAIN = 1.1;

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

// What a capture's tries found: whether it is asked for more now (`pushed`) and for good
// (`kept`), the track and rate a try began from, and when the next may be.
export const trial = () => ({pushed: false, kept: false, track: 0, runs: 0, short: 0, before: 0,
	after: -Infinity, rest: REST_MS});
// Whether the capture should be asked for more, by its newest reading `pace` ({track, runs,
// rate} or null). `at60` is whether it is held to a 60 at all, and `sending` whether pictures go
// out at 60 now, without which nobody would see the gain.
export const steer = (state, pace, {at60, sending, now}) => {
	if (state.kept) return true;
	if (!at60) {
		state.pushed = false;
		state.short = 0;
		return false;
	}
	if (!pace || !pace.runs || (pace.track === state.track && pace.runs === state.runs)) {
		return state.pushed;
	}
	if (state.pushed && pace.track === state.track) return true;
	Object.assign(state, {track: pace.track, runs: pace.runs});
	if (state.pushed) {
		state.kept = pace.rate >= state.before * GAIN;
		if (state.kept) return true;
		state.pushed = false;
		state.after = now + state.rest;
		state.rest *= 2;
		return false;
	}
	if (!sending || now < state.after || pace.rate < LOW_FPS || pace.rate >= SHORT_FPS) {
		state.short = 0;
		return false;
	}
	state.before = state.short ? Math.max(state.before, pace.rate) : pace.rate;
	if (++state.short < 2) return false;
	state.short = 0;
	state.pushed = true;
	return true;
};
