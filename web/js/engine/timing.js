// The timing messages that carry sync.js's exchanges over the direct channels.
// Ported from Untitled Friends Game (scripts/media/web_media_timing.gd).

import {deliver, demote, serving} from './direct.js';
import {sealKit} from './seal.js';
import {WIRE, audible, links, running} from './state.js';
import {
	SYNC_FLOOR, SYNC_MARGIN_MS, SYNC_MAX_MS, SYNC_MIN_MS, delayNeed, delayState, steerState,
	syncBase, syncCounts, syncDelay, syncHeard, syncNeed, syncPick, syncSample, syncState,
	syncSteer, syncWanted, syncWorst,
} from './sync.js';

export const TIME = 10, PING = 11, PONG = 12, NEED = 13, SYNC = 2;
export const SYNC_ON = globalThis.__hywtMediaSync !== false;
export const TIME_MS = 1000, NEED_MS = 1000, PING_RATE = 8, NEED_RATE = 40, NEEDS_MAX = 64;
export const TIME_AGE_MS = 5000, SYNC_SWITCH_MS = 1500, NEED_MOST = 60000;
export const PING_BYTES = 12, PONG_BYTES = 44, TIME_BYTES = 47, NEED_BYTES = 43;
// The sharer's epoch jitters with its sound clock's output timestamps: it follows them 1/8th at
// a time, and jumps to one more than EPOCH_JUMP_MS away (a resumed or changed clock).
export const EPOCH_SMOOTH = 8, EPOCH_JUMP_MS = 50;
export const wallNow = () => performance.timeOrigin + performance.now();
export const syncAad = (kind) => new Uint8Array([WIRE, kind, 0]);
export const syncView = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
// A link's timing, made on first use: a share's delay and sealing, or a watch's clock samples,
// the last TIME it opened and the steering its playback keeps.
export const timing = (link) => {
	if (link.timing) return link.timing;
	link.timing = link.role === 'share'
		? {delays: delayState(), sentAt: -Infinity, sealing: false, kit: null, using: 0,
			pending: 0, switchAt: 0, epoch: null}
		: {sync: syncState(), pinged: null, time: null, seq: 0, applied: 0, keyId: 0,
			needId: 1 + Math.floor(Math.random() * 0xFFFFFFFE), neededAt: -Infinity,
			needing: false, steer: null, frame: null};
	return link.timing;
};
// The SYNC capability this link offers the viewers it admits. A voice plays as soon as it can,
// never in step.
export const syncCaps = (link) =>
	SYNC_ON && !link.voice && (link.role === 'share' || (link.caps & SYNC)) ? SYNC : 0;
// Whether this watch takes time from its source.
export const syncing = (link) => SYNC_ON && link.direct && !!(link.caps & SYNC) && link.reached
	&& !link.orphan && !!link.dc && link.dc.readyState === 'open';
export const toSynced = (link, bytes) => {
	for (const peer of serving(link)) if (peer.synced) deliver(link, peer, bytes);
};
// The share's room keys, as its worker takes them: the first at once, a newer one after
// SYNC_SWITCH_MS, or at once when the one in use is gone.
export const syncKeys = (link, list, current) => {
	const state = timing(link);
	if (!state.kit) state.kit = sealKit();
	state.kit.set(list);
	if (current === state.using) {
		state.pending = 0;
		return;
	}
	if (current === state.pending || !state.kit.has(current)) return;
	if (state.using && state.kit.has(state.using)) {
		state.pending = current;
		state.switchAt = wallNow() + SYNC_SWITCH_MS;
	} else {
		state.using = current;
		state.pending = 0;
	}
};
export const shareTime = (link, state) => {
	if (state.pending && wallNow() >= state.switchAt) {
		state.using = state.pending;
		state.pending = 0;
	}
	const now = performance.now();
	if (link.state !== 'live' || !state.kit || !state.using || state.sealing
		|| now - state.sentAt < TIME_MS || !serving(link).some((peer) => peer.synced)) return;
	state.sentAt = now;
	const raw = performance.timeOrigin + now - audible(running(), now) * 1000;
	state.epoch = state.epoch === null || Math.abs(raw - state.epoch) > EPOCH_JUMP_MS ? raw
		: state.epoch + (raw - state.epoch) / EPOCH_SMOOTH;
	const plain = new Uint8Array(12), view = syncView(plain);
	view.setFloat64(0, state.epoch, true);
	view.setUint32(8, syncDelay(state.delays, wallNow()), true);
	state.sealing = true;
	state.kit.seal(state.using, syncAad(TIME), plain).then((body) => {
		state.sealing = false;
		if (!body || links.get(link.id) !== link || link.timing !== state) return;
		const bytes = new Uint8Array(3 + body.length);
		bytes.set(syncAad(TIME));
		bytes.set(body, 3);
		toSynced(link, bytes);
	}, () => { state.sealing = false; });
};
export const watchTime = (link, state) => {
	if (!syncing(link)) return;
	const now = wallNow();
	if (syncWanted(state.sync, now)) {
		const bytes = new Uint8Array(PING_BYTES);
		bytes.set([WIRE, PING, 0, 0]);
		syncView(bytes).setFloat64(4, now, true);
		try {
			link.dc.send(bytes);
		} catch (e) {
			return;
		}
		state.pinged = now;
		state.sync.sent = now;
	}
	if (!state.steer || state.needing || now - state.neededAt < NEED_MS
		|| !link.kit.has(state.keyId)) return;
	const need = syncNeed(state.steer);
	if (need === null) return;
	state.neededAt = now;
	state.needing = true;
	const plain = new Uint8Array(8), view = syncView(plain);
	view.setUint32(0, state.needId, true);
	view.setUint32(4, Math.min(NEED_MOST, Math.max(0, need)), true);
	link.kit.seal(state.keyId, syncAad(NEED), plain).then((body) => {
		state.needing = false;
		if (!body || links.get(link.id) !== link || link.timing !== state || !syncing(link)) return;
		const bytes = new Uint8Array(3 + body.length);
		bytes.set(syncAad(NEED));
		bytes.set(body, 3);
		try { link.dc.send(bytes); } catch (e) { /* closing: the link settles */ }
	}, () => { state.needing = false; });
};
// Each tick: a share sends TIME, a direct watch pings its source and reports its need.
export const syncTick = (link) => {
	if (!SYNC_ON) return;
	if (link.role === 'share') shareTime(link, timing(link));
	else if (link.direct) watchTime(link, timing(link));
};
// A timing message from this watch's source; false for anything else. TIME goes on to the
// viewers that ping this watch before it is opened, and applies in the order it arrived.
export const heardAbove = (link, bytes) => {
	if (bytes.length < 3 || bytes[0] !== WIRE || bytes[1] < TIME || bytes[1] > NEED) return false;
	if (!SYNC_ON || !(link.caps & SYNC) || bytes[2] !== 0) return true;
	const state = timing(link);
	if (bytes[1] === TIME && bytes.length === TIME_BYTES) {
		toSynced(link, bytes);
		const seq = ++state.seq, body = bytes.subarray(3), kit = link.kit;
		kit.open(body, syncAad(TIME)).then((plain) => {
			if (!plain || plain.length !== 12 || link.timing !== state || seq < state.applied) return;
			const view = syncView(plain);
			const epoch = view.getFloat64(0, true), delay = view.getUint32(8, true);
			if (!Number.isFinite(epoch) || delay < SYNC_MIN_MS || delay > SYNC_MAX_MS) return;
			state.applied = seq;
			state.time = {epoch, delay, at: wallNow()};
			state.keyId = kit.idOf(body);
		}, () => { /* the next TIME */ });
	} else if (bytes[1] === PONG && bytes.length === PONG_BYTES && bytes[3] === 0
		&& state.pinged !== null) {
		const view = syncView(bytes), t1 = view.getFloat64(4, true);
		if (t1 !== state.pinged) return true;
		state.pinged = null;
		syncSample(state.sync, t1, view.getFloat64(12, true), view.getFloat64(20, true), wallNow(),
			view.getFloat64(28, true), view.getFloat64(36, true));
	}
	return true;
};
// A timing message from a viewer this link serves; false for anything else. A PING is
// answered; a NEED is taken at the sharer and passed up by a forwarder.
export const heardBelow = (link, peer, bytes) => {
	if (bytes.length < 2 || bytes[0] !== WIRE || (bytes[1] !== PING && bytes[1] !== NEED)) {
		return false;
	}
	const now = performance.now(), ping = bytes[1] === PING;
	if (!(now - peer.syncAt < 1000)) {
		peer.syncAt = now;
		peer.pings = peer.needs = 0;
	}
	if (!(peer.caps & SYNC) || bytes[2] !== 0 || (ping ? bytes.length !== PING_BYTES
		|| bytes[3] !== 0 : bytes.length !== NEED_BYTES)) {
		demote(link, peer);
		return true;
	}
	// Past its rate a message is let go: after a network cut everything the viewer's channel held
	// back arrives at once.
	if (ping ? ++peer.pings > PING_RATE : ++peer.needs > NEED_RATE) return true;
	if (ping) {
		const t2 = wallNow();
		peer.synced = true;
		let base = 0, spread = 0;
		if (link.role !== 'share') {
			const state = timing(link);
			if (syncPick(state.sync, t2) === null) return true;
			base = state.sync.offset;
			spread = state.sync.error;
		}
		const out = new Uint8Array(PONG_BYTES), view = syncView(out);
		out.set([WIRE, PONG, 0, 0]);
		out.set(bytes.subarray(4, 12), 4);
		view.setFloat64(12, t2, true);
		view.setFloat64(28, base, true);
		view.setFloat64(36, spread, true);
		view.setFloat64(20, wallNow(), true);
		deliver(link, peer, out);
	} else if (link.role === 'share') {
		const state = timing(link);
		if (!state.kit) return true;
		state.kit.open(bytes.slice(3), syncAad(NEED)).then((plain) => {
			if (!plain || plain.length !== 8 || link.timing !== state) return;
			const view = syncView(plain), needs = state.delays.needs;
			const id = view.getUint32(0, true), need = view.getUint32(4, true);
			if (!id || need > NEED_MOST || (needs.size >= NEEDS_MAX && !needs.has(id))) return;
			delayNeed(state.delays, id, need, wallNow());
		}, () => { /* the next NEED */ });
	} else if (syncing(link)) {
		try { link.dc.send(bytes); } catch (e) { /* closing: the link settles */ }
	}
	return true;
};
// Whether the stream reaches this watch too late for it to pass on: its need (the lag its
// sharer is told of, sync.js's `syncNeed`) is past WEAK_NEED_MS while its TIME is fresh.
// Whoever watched through it would get the stream later still, past any delay the room can
// share (SYNC_MAX_MS).
export const WEAK_NEED_MS = 300;
export const lagging = (link) => {
	const state = link.timing;
	if (!SYNC_ON || !state || !state.steer || !state.time
		|| wallNow() - state.time.at > TIME_AGE_MS) return false;
	const need = syncNeed(state.steer);
	return need !== null && need > WEAK_NEED_MS;
};
// The tick's `sync_ms`: a share's delay once it sent TIME; a watch's clock error bound while
// its TIME is fresh; -1 otherwise.
export const syncStatus = (link) => {
	const state = link.timing;
	if (!state) return -1;
	if (link.role === 'share') return state.sentAt > -Infinity ? state.delays.delay : -1;
	const now = wallNow();
	if (syncPick(state.sync, now) === null || !state.time || now - state.time.at > TIME_AGE_MS) {
		return -1;
	}
	return Math.min(60000, Math.ceil(state.sync.error));
};
// A watch plays in step while its TIME is fresh and its offset known: then `zero` is the
// sharer's stamp 0 on this page's audible clock (s, `ctx`'s, or the wall's without it),
// `delay` the room's (s), and `steer` the steering it keeps. Null otherwise: it plays on its
// own lead, as a relay viewer always does.
export const syncClock = (link, ctx) => {
	const state = link.timing;
	if (!SYNC_ON || link.role === 'share' || !state || !state.time) return null;
	const at = performance.now(), wall = performance.timeOrigin + at;
	if (wall - state.time.at > TIME_AGE_MS || syncPick(state.sync, wall) === null) return null;
	const local = syncBase(state.sync, state.time.epoch, 0);
	if (!state.steer) state.steer = steerState();
	return {zero: audible(ctx, at) + (local - wall) / 1000, delay: state.time.delay / 1000,
		steer: state.steer};
};
// Where sound at `stamp` (s) lasting `length` starts on `ctx`, whose time is `now`, while the
// watch plays in step: {at, speed}, or null to skip it. Undefined when it plays on its own lead.
// The link's anchor is the steering's, so the picture follows it. A slot further ahead than any
// delay allows (a sharer's clock that moved before its TIME followed) starts the steering over
// on the watch's own lead.
export const syncSlot = (link, ctx, now, stamp, length) => {
	const clock = syncClock(link, ctx);
	if (!clock) return undefined;
	const steer = clock.steer;
	steer.anchor = link.anchor;
	const slot = syncSteer(steer, now, stamp, length, clock.zero + stamp, clock.delay);
	if (slot && slot.at - now > SYNC_MAX_MS / 1000 + 1) {
		link.timing.steer = null;
		return undefined;
	}
	link.anchor = steer.anchor;
	return slot;
};
// A picture whole at `now` on `ctx`, stamped `stamp`, while the watch's sound sets its time in
// step: its lag counts toward the watch's need as a sound's does (`syncSteer`), unless a stall
// held it back. False when the watch plays on its own lead.
export const syncArrived = (link, ctx, now, stamp) => {
	const clock = syncClock(link, ctx);
	if (!clock) return false;
	const arrival = now + SYNC_FLOOR - clock.zero - stamp;
	if (syncCounts(clock.steer, arrival - clock.delay)) syncHeard(clock.steer, now, arrival);
	return true;
};
// Keeps a watch's picture in step, reading `now` on the audible clock, with `last` the newest
// decoded frame's stamp; false when it plays on its own lead. With sound, `play` steers the
// anchor. Without, the anchor is the sharer's time plus the delay and the watch's own `late`,
// which each newest frame's lag sets as a sound chunk's would, so a picture shows no sooner
// than the room's and a viewer on a slow path still reports its need. A frame a stall held
// back does not count toward it unless `slow`: the watch found them all that late for a while.
export const syncPicture = (link, ctx, now, last, slow) => {
	const clock = syncClock(link, ctx);
	if (!clock) return false;
	if (link.audio && link.anchor !== null) return true;
	const state = link.timing, steer = clock.steer;
	if (last !== state.frame) {
		state.frame = last;
		const arrival = now + SYNC_FLOOR - clock.zero - last;
		if (slow || syncCounts(steer, arrival - clock.delay)) syncHeard(steer, now, arrival);
	}
	const worst = syncWorst(steer);
	if (worst !== null) steer.late = Math.max(0, worst + SYNC_MARGIN_MS / 1000 - clock.delay);
	link.anchor = clock.zero + clock.delay + steer.late;
	link.next = null;
	return true;
};
