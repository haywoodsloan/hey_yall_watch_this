// Steps a share's full layer down the quality ladder while the sharer's upload or encoder
// cannot keep up with its large-tile viewers, and back toward the sharer's choice once it can.
// `tick` takes each update's choice and the share's stats and returns the rung for the link:
// never above the choice, never below its floor (`atFloor`).
//
// The share's link counts the full-layer pictures it lost (`quality.lost`): pictures its
// encoding worker had no room for, with the encoder's queue full or the relay socket backed
// up, and pictures every direct large-tile viewer fell behind for. Each LOOK_SECONDS look is
// strained when at least MIN_PICTURES were made or lost and more than LOST_SHARE of them were
// lost. STRAIN_LOOKS strained looks in a row drop a rung (one bad second spans at most two
// looks, so it never drops one), and `onLowered` tells the sharer the rung and the cause:
// 'computer' when more than half the pictures lost over those looks were ones the encoder was
// too slow to take (`quality.slow`), else 'connection'. A new rung is left alone
// for SETTLE_SECONDS while its encoder starts. CALM_SECONDS of looks unstrained climb a rung
// back; a drop before a climb has stayed calm that long doubles the wait, up to
// CALM_MOST_SECONDS. A look with fewer pictures (a still screen, nobody watching large) says
// nothing, and a full layer already at its floor never drops.
// Ported from Untitled Friends Game (scripts/media/media_auto_quality.gd).

import {LAST, RUNGS, WORLD_TOP} from './engine/ladder.js';

export const LOOK_SECONDS = 1, MIN_PICTURES = 10, LOST_SHARE = 0.1, STRAIN_LOOKS = 3;
export const SETTLE_SECONDS = 2, CALM_SECONDS = 10, CALM_MOST_SECONDS = 80;

// Whether the share's full layer is as low as it goes: at the last rung, repeating the world
// layer's pictures (`alias`), or no larger and no faster than the world layer's largest
// picture, 720p30. A rung below that would cost no less: at a 1080p choice the 720p30 rung
// repeats the world layer (or is its AV1 plan), and the 540p60 rung below it would be a
// second encode again.
export const atFloor = (rung, stats) => {
	if (rung >= LAST) return true;
	const quality = stats.quality || {}, world = RUNGS[WORLD_TOP];
	if (quality.alias) return true;
	if (!(quality.width > 0)) return false;
	return quality.width <= world.width && quality.height <= world.height
		&& quality.rate <= world.framerate;
};

export class AutoQuality {
	constructor() {
		// The rung below the choice this share stepped down to, or -1 at the choice.
		this.cap = -1;
		this.choice = -1;
		this.onLowered = () => {};
		this.reset();
	}

	reset() {
		this.cap = -1;
		this.settle = SETTLE_SECONDS;
		this.look = 0;
		this.from = {lost: 0, frames: 0, slow: 0};
		this.streak = 0;
		// The pictures lost over the strained looks in a row, and how many of them were slow.
		this.strained = {lost: 0, slow: 0};
		this.quiet = 0;
		this.calm = CALM_SECONDS;
		this.climbed = false;
	}

	// The rung for the share's link after `delta` seconds: `choice`, or below it while the
	// share steps down. `stats` is the share link's stats, or null while nothing is shared.
	tick(delta, choice, stats) {
		if (!stats || choice !== this.choice) {
			this.reset();
			this.choice = choice;
		}
		if (!stats) return choice;
		const rung = Math.max(choice, this.cap);
		this.settle -= delta;
		if (this.settle > 0) {
			this.startLook(stats);
			return rung;
		}
		this.look += delta;
		if (this.look < LOOK_SECONDS) return rung;
		return this.judge(rung, stats);
	}

	// Ends a look at `rung`: STRAIN_LOOKS strained looks in a row drop a rung, and a calm wait
	// climbs one back toward the choice.
	judge(rung, stats) {
		const lost = Math.max(stats.quality.lost - this.from.lost, 0);
		const slow = Math.max((stats.quality.slow || 0) - this.from.slow, 0);
		const made = Math.max(stats.fullFrames - this.from.frames, 0);
		const looked = this.look;
		this.startLook(stats);
		if (made + lost < MIN_PICTURES) {
			this.calmed();
			return rung;
		}
		if (lost > (made + lost) * LOST_SHARE) {
			this.quiet = 0;
			this.streak++;
			this.strained.lost += lost;
			this.strained.slow += Math.min(slow, lost);
			if (this.streak < STRAIN_LOOKS) return rung;
			const cause = this.strained.slow * 2 > this.strained.lost ? 'computer' : 'connection';
			this.calmed();
			return this.drop(rung, stats, cause);
		}
		this.calmed();
		this.quiet += looked;
		if (this.quiet < this.calm) return rung;
		if (this.cap <= this.choice) {
			this.climbed = false;
			return rung;
		}
		this.quiet = 0;
		this.climbed = true;
		this.cap = this.cap - 1 > this.choice ? this.cap - 1 : -1;
		this.settle = SETTLE_SECONDS;
		return Math.max(this.choice, this.cap);
	}

	// Ends a run of strained looks.
	calmed() {
		this.streak = 0;
		this.strained = {lost: 0, slow: 0};
	}

	drop(rung, stats, cause) {
		if (this.climbed) {
			this.climbed = false;
			this.calm = Math.min(this.calm * 2, CALM_MOST_SECONDS);
		}
		if (atFloor(rung, stats)) return rung;
		this.cap = rung + 1;
		this.settle = SETTLE_SECONDS;
		this.onLowered(this.cap, cause);
		return this.cap;
	}

	startLook(stats) {
		this.look = 0;
		this.from = {lost: stats.quality.lost, frames: stats.fullFrames,
			slow: stats.quality.slow || 0};
	}
}
