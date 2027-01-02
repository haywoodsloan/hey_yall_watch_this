// When a watch that fell back to the relay tries the direct route again, and the probe it
// tries with. The watch stays on the relay for at least DWELL_MS first. A probe that fails,
// and a return that falls back to the relay within STAY_MS, double that dwell, up to
// MAX_DWELL_MS: Sloan's rule is a try at least once a minute, so nobody is left on the
// relay for good. A return that lasted starts afresh. Probes go on for as long as the share
// does: the relay is the server's bandwidth, a probe is four small signals, and the server's
// budget for a pair's signals comes back faster than the longest dwell spends it. A sharer
// that turns one away (it sent this viewer to the relay for falling behind, and takes it back
// only after a while: engine/direct.js's REFUSE_MS) is not asked again for REFUSED_MS.
//
// Once due (`check`), a live relay watch tells the sharer it is coming back (`relay`, so the
// sharer holds the ask for a slot) and asks it for the probe, a muted direct watch beside the
// relay watch, then through each forwarder the sharer names for it. A viewer whose connection
// to the sharer cannot be made asks all the same, blind (engine/direct.js's `request`), and
// is named forwarders alone. The probe becomes the watch once it shows the stream (the
// watcher's `promote`). One instance serves one share; the watcher makes a new one when that
// share changes.
// Ported from Untitled Friends Game (scripts/media/media_return.gd), which stopped after six
// probes because each one cost a whole WebRTC handshake's signals.

import {engine} from './engine/index.js';

export const DWELL_MS = 10000, STAY_MS = 60000, MAX_DWELL_MS = 60000;
export const REFUSED_MS = 60000;
// How long a probe shows the stream before it becomes the watch where its source, a viewer whose
// uplink fell short before, takes it only to try whether that carries a copy more now (the
// engine's `trial`): a try that fails ends within that, and the relay's picture stayed up. A
// probe from any other source is swapped in at once, as two copies of a stream may be more than
// this viewer's own connection carries.
export const PROVE_MS = 5000;
// How long the sharer may hold a probe's ask, unanswered, until a slot frees (the sharer's
// page forgets it after its RETURN_MS, 35 s).
export const HOLD_MS = 30000;

export class Return {
	// `watcher` is the Watcher whose relay watch returns: it makes, holds and promotes the
	// probe. `limits` are its {direct, forward} connect timeouts.
	constructor(watcher, limits) {
		this.watcher = watcher;
		this.limits = limits;
		// The probe: a muted direct watch connecting beside the relay watch, or 0.
		this.link = 0;
		this.stats = null;
		// The member the probe connects to, the sharer or a forwarder it named, and which.
		this.peer = 0;
		this.forwarded = false;
		// Whether the probe's source answered it, and since when it waits on its step.
		this.answered = false;
		this.since = 0;
		// Since when it has shown the stream, on trial without it queueing (`tend`).
		this.shownAt = 0;
		this.keysFor = '';
		// The forwarders the sharer named for the probe, still to try.
		this.via = [];
		this.refused = false;
		this.at = 0;
		this.dwell = DWELL_MS;
		this.tries = 0;
		this.returnedAt = -1;
	}

	// Whether a probe may start now.
	due(now) {
		return !this.link && !this.refused && now >= this.at;
	}

	// The watch fell back to the relay at `now`.
	fellBack(now) {
		if (this.returnedAt >= 0 && now - this.returnedAt < STAY_MS) {
			this.dwell = Math.min(this.dwell * 2, MAX_DWELL_MS);
		} else if (this.returnedAt >= 0) {
			this.dwell = DWELL_MS;
		}
		this.at = now + this.dwell;
	}

	// The probe's last route failed: the next waits twice as long.
	failed(now) {
		this.via = [];
		this.dwell = Math.min(this.dwell * 2, MAX_DWELL_MS);
		this.at = now + this.dwell;
	}

	// The probe became the watch at `now`.
	returned(now) {
		this.link = 0;
		this.stats = null;
		this.via = [];
		this.returnedAt = now;
	}

	// Tends the probe under way, else starts one where the live relay watch fell back and a
	// probe is due.
	check(now) {
		const watcher = this.watcher;
		if (this.link) return this.tend(now);
		if (!watcher.relayOnly || !watcher.stats || watcher.stats.state !== 'live'
			|| !engine.rtc || !this.due(now)) return;
		this.tries++;
		if (this.open(watcher.sharer, false, now)) watcher.signal(watcher.sharer, 'relay', {});
		else this.refused = true;
	}

	// Closes the probe; `tell` lets its source go at once.
	drop(tell = true) {
		if (!this.link) return;
		const open = this.stats && ['connecting', 'live'].includes(this.stats.state);
		if (tell && open) this.watcher.signal(this.peer, 'end', {});
		engine.stop(this.link);
		this.link = 0;
		this.stats = null;
	}

	// The probe's source signals: the sharer's `forward` names forwarders to try in turn, and
	// its `relay` turns returns away for this share; a forwarder's `relay`, or `end`, fails the
	// probe; anything else is the probe's own.
	receive(from, kind, payload) {
		const now = performance.now();
		if (kind === 'forward' && !this.forwarded) {
			this.via = [];
			for (const id of Array.isArray(payload.via) ? payload.via : []) {
				const member = Number(id);
				if (member !== this.watcher.env.me && member !== from && !this.via.includes(member)) {
					this.via.push(member);
				}
			}
			// The sharer let go of the probe when it answered.
			this.drop(false);
			this.next(now);
		} else if (kind === 'relay' || kind === 'end') {
			const turnedAway = kind === 'relay' && !this.forwarded;
			this.fail(now, false);
			if (turnedAway) this.at = Math.max(this.at, now + REFUSED_MS);
		} else {
			if (kind === 'accept' && !this.forwarded) {
				this.answered = true;
				this.since = now;
			}
			engine.inbound(this.link, from, kind, payload);
		}
	}

	// Opens a probe to `to`, a forwarder when `forwarded`; false where this page cannot.
	open(to, forwarded, now) {
		const watcher = this.watcher;
		if (!engine.supported || !engine.rtc) return false;
		this.link = engine.direct(to, forwarded, {voice: watcher.voice, place: watcher.place,
			stream: `${watcher.sharer}:${watcher.kind}`});
		this.peer = to;
		this.forwarded = forwarded;
		this.answered = forwarded;
		this.since = now;
		this.shownAt = 0;
		this.keysFor = '';
		this.stats = null;
		return true;
	}

	// Swaps in a probe that shows the stream, and on trial has for PROVE_MS without its stream
	// queueing: a source whose uplink is a copy short sends the first pictures too, each later
	// than the last. One that failed, lost its source or waited too long (HOLD_MS unanswered by
	// the sharer; once answered the direct timeout, or the forward timeout through a forwarder)
	// tries the next forwarder named for it, else the next probe waits longer.
	tend(now) {
		const stats = this.stats;
		const open = !!stats && ['connecting', 'live'].includes(stats.state);
		const queued = !!stats && stats.trial && stats.queued;
		if (queued) this.shownAt = 0;
		if (open && stats.state === 'live' && stats.orphan === '' && this.shows() && !queued) {
			this.shownAt = this.shownAt || now;
			if (stats.trial && now - this.shownAt < PROVE_MS) return;
			return this.watcher.promote(now);
		}
		const limit = this.forwarded ? this.limits.forward
			: this.answered ? this.limits.direct : HOLD_MS;
		if (stats === null || (open && stats.orphan === '' && now - this.since <= limit)) return;
		this.fail(now, open);
	}

	// Whether the probe shows the stream: a picture, or sound where the watch has no picture.
	shows() {
		if (this.stats.frames > 0) return true;
		const watched = this.watcher.stats;
		return (!watched || watched.frames === 0) && this.stats.audio > 0;
	}

	fail(now, tell) {
		this.drop(tell);
		if (this.forwarded) this.next(now);
		else this.failed(now);
	}

	// Offers a probe to the next forwarder the sharer named for it, else waits longer.
	next(now) {
		while (this.via.length) {
			if (this.open(this.via.shift(), true, now)) return;
		}
		this.failed(now);
	}
}
