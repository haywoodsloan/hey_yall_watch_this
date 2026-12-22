// The sound lane: a stream's sound on a data channel of its own beside the channel its pictures
// take, as WebRTC sends a call's sound as a stream of its own beside its video. On the stream's
// one ordered, reliable channel a sound waits behind every picture queued before it, and for any
// message the network lost to be sent again: a keyframe, a link falling behind or a lossy stretch
// held the sound up with the pictures, and the watch's lead rose to cover it. The lane is
// unordered and never sends a message again (`maxRetransmits: 0`), as WebRTC never resends a
// call's sound: what arrives plays at once in its place, and what is lost is lost. It covers that
// as WebRTC does: the source sends each packet with the one before it (RED, as Chromium does for
// Opus) to a viewer that says it lost some, as WebRTC turns Opus's own redundancy on when the
// other side reports loss, and the viewer hides what both copies lost (watch.js's `conceal`, a
// plain stand-in for WebRTC's NetEQ) rather than splicing the sound around the gap.
//
// A page source offers APART (state.js) in ACCEPTED. A viewer that hears it opens the lane on
// the pair's connection, labelled as the stream with LABEL after it, and speaks first on it, as
// on the stream's own channel: `[WIRE, SOUNDS, 0, lossy]` every SAY_MS, lossy 1 while it lost
// sound in the last LOSS_MS. The source sends nothing on the lane before it hears that, then
// sends that viewer's sound there and nowhere else: `[WIRE, SOUNDS, 0, n]` and n entries (at most
// MOST), oldest first, each a u32 LE number (the source's count of the sound messages it sent),
// a u16 LE length, and the sound message as the stream's channel would carry it. A source numbers
// its own sound: a forwarder numbers what it passes on afresh, leaving out a number for each one
// it lost itself so that its viewers hide that too, and a viewer that moves starts its count
// over with the new lane. Once the lane carries sound the viewer drops sound that still comes on
// the stream's channel (sent before the lane opened): it would play out of turn. A viewer or
// source from before the lane keeps the sound on the stream's channel, as does a lane that
// closes.

import {open} from './peers.js';
import {AUDIO, END, START, WIRE, isWord} from './state.js';

export const LABEL = ':sound';
export const SOUNDS = 16;
export const OPTIONS = {ordered: false, maxRetransmits: 0};
// A viewer speaks every SAY_MS: its first word opens the lane at the source, and later ones say
// whether it lost sound in the last LOSS_MS. The source sends a lossy viewer each packet with the
// one before it for RED_MS after it last said so.
export const SAY_MS = 1000, LOSS_MS = 10000, RED_MS = 15000;
// A lane holding more than QUEUED bytes unsent (most of a second of sound) skips sound: it would
// be stale by the time it went. A viewer may say RATE things a second on its lane; more are let
// go. A lane message carries at most MOST sounds.
export const QUEUED = 16 << 10, RATE = 8, MOST = 2;
// The second copy goes only while the link to the viewer has room: its lane holds under RED_ROOM
// unsent and its stream's channel is not behind (`draining`, `slow` in direct.js). Loss that
// comes from a link too narrow for the stream is only made worse by sending more, as WebRTC
// turns its redundancy down when bandwidth is short.
export const RED_ROOM = 4 << 10;
// For the tests: a viewer that never opens a lane (a page from before it), a source that never
// offers one, and a share of the lane's messages a viewer drops as they arrive.
export const noLane = () => !!globalThis.__hywtMediaNoLane;
export const noApart = () => !!globalThis.__hywtMediaNoApart;
const dropped = () => Number(globalThis.__hywtMediaLaneDrop) || 0;

const whole = START | END;
// A lane message of `entries` ([number, sound message] pairs, oldest first).
export const pack = (entries) => {
	const size = entries.reduce((total, [, bytes]) => total + 6 + bytes.length, 4);
	const out = new Uint8Array(size), view = new DataView(out.buffer);
	out.set([WIRE, SOUNDS, 0, entries.length]);
	let at = 4;
	for (const [number, bytes] of entries) {
		view.setUint32(at, number >>> 0, true);
		view.setUint16(at + 4, bytes.length, true);
		out.set(bytes, at + 6);
		at += 6 + bytes.length;
	}
	return out;
};
// A lane message's entries, oldest first, or null where it is not one: each a whole sound
// message.
export const unpack = (bytes) => {
	if (bytes.length < 4 || bytes[0] !== WIRE || bytes[1] !== SOUNDS || bytes[2] || !bytes[3]
		|| bytes[3] > MOST) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), entries = [];
	let at = 4;
	for (let index = 0; index < bytes[3]; index++) {
		if (at + 6 > bytes.length) return null;
		const number = view.getUint32(at, true), length = view.getUint16(at + 4, true);
		const sound = bytes.subarray(at + 6, at + 6 + length);
		if (sound.length !== length || length < 4 || sound[0] !== WIRE || sound[1] !== AUDIO
			|| (sound[2] & whole) !== whole) return null;
		if (entries.length && number <= entries[entries.length - 1][0]) return null;
		entries.push([number, sound]);
		at += 6 + length;
	}
	return at === bytes.length ? entries : null;
};

// Viewer side --------------------------------------------------------------------------------

// A fresh lane for `link`'s current channel, not yet open.
const reset = (link) => Object.assign(link, {lane: null, laneFor: null, laneSeq: -1,
	laneSaidAt: -Infinity, laneLostAt: -Infinity});
// What a watch's lanes carried: sounds played from them, lost (neither copy came), and saved (a
// lost one its second copy brought).
export const laneStats = (link) => link.laneStats
	|| (link.laneStats = {sounds: 0, lost: 0, saved: 0, open: false});
// Whether the watch's current lane carries its sound: sound on the stream's channel is old.
export const laneCarries = (link) => !!link.lane && link.laneSeq >= 0;
// Lets the lane go, as when the stream's channel goes.
export const closeLane = (link) => {
	const dc = link.lane;
	reset(link);
	laneStats(link).open = false;
	if (!dc) return;
	dc.onopen = dc.onmessage = dc.onclose = null;
	try { dc.close(); } catch (e) { /* already closed */ }
};
const say = (link, now) => {
	const dc = link.lane;
	if (!dc || dc.readyState !== 'open') return;
	link.laneSaidAt = now;
	try {
		dc.send(new Uint8Array([WIRE, SOUNDS, 0, now - link.laneLostAt < LOSS_MS ? 1 : 0]));
	} catch (e) { /* closing: the next tick lets it go */ }
};
// Each tick of a direct watch: a lane is opened once its source offered one (`apart`, its
// ACCEPTED's APART) and the stream's channel is open, let go with the channel it belonged to,
// and spoken on every SAY_MS. `deliver(link, sound, now, lost)` takes each sound message that
// comes on it, once and in order, with how many were lost just before it.
export const laneTick = (link, apart, now, deliver) => {
	if (link.lane && link.laneFor !== link.dc) closeLane(link);
	const dc = link.dc;
	if (!link.lane && apart && dc && dc.readyState === 'open' && link.laneFor !== dc
		&& !noLane()) {
		const lane = open(link.sharer, `${link.stream}${LABEL}`, OPTIONS);
		reset(link);
		link.laneFor = dc;
		if (!lane) return;
		link.lane = lane;
		lane.onopen = () => {
			if (link.lane !== lane) return;
			laneStats(link).open = true;
			say(link, performance.now());
		};
		lane.onmessage = (event) => {
			if (link.lane === lane && event.data instanceof ArrayBuffer) {
				laneIn(link, new Uint8Array(event.data), performance.now(), deliver);
			}
		};
		// A lane the source let go stays gone until the stream's channel changes (`laneFor`), and
		// the sound comes on the stream's channel again.
		lane.onclose = () => {
			if (link.lane !== lane) return;
			link.lane = null;
			laneStats(link).open = false;
		};
		if (lane.readyState === 'open') lane.onopen();
		return;
	}
	if (link.lane && now - link.laneSaidAt >= SAY_MS) say(link, now);
};
// A message on the lane: each sound in it not already had, oldest first. A gap in the numbers
// that neither copy filled is sound lost, which `deliver` hears of with the next. A sound older
// than one already had came too late, and is let go as a lost one. A word of the source's own
// (`isWord`) goes to `deliver` as it is.
export const laneIn = (link, bytes, now, deliver) => {
	if (dropped() && Math.random() < dropped()) return;
	const entries = unpack(bytes);
	if (!entries) return isWord(bytes) ? deliver(link, bytes, now, 0) : undefined;
	link.bytes = (link.bytes || 0) + bytes.length;
	const stats = laneStats(link), newest = entries[entries.length - 1][0];
	for (const [number, sound] of entries) {
		if (link.laneSeq >= 0 && number <= link.laneSeq) continue;
		const lost = link.laneSeq >= 0 ? number - link.laneSeq - 1 : 0;
		if (lost > 0) {
			stats.lost += lost;
			link.laneLostAt = now;
		}
		if (number !== newest) stats.saved++;
		link.laneSeq = number;
		stats.sounds++;
		deliver(link, sound, now, lost);
	}
};

// Source side --------------------------------------------------------------------------------

// The lane viewer `peer` opened for the stream `link` serves it: kept, and used once the viewer
// speaks on it. False where there is no such viewer, or it has one already.
export const attachLane = (link, peer, dc) => {
	if (!peer || peer.lane || peer.demoted || noApart()) return false;
	Object.assign(peer, {lane: dc, laneOn: false, laneFrom: -1, redUntil: -Infinity,
		laneWindow: -Infinity, laneSaid: 0});
	dc.binaryType = 'arraybuffer';
	dc.onmessage = (event) => {
		if (peer.lane !== dc || link.peers.get(peer.id) !== peer
			|| !(event.data instanceof ArrayBuffer)) return;
		const now = performance.now(), bytes = new Uint8Array(event.data);
		if (now - peer.laneWindow >= 1000) {
			peer.laneWindow = now;
			peer.laneSaid = 0;
		}
		if (++peer.laneSaid > RATE || bytes.length !== 4 || bytes[0] !== WIRE
			|| bytes[1] !== SOUNDS || bytes[2]) return;
		peer.laneOn = true;
		if (bytes[3] & 1) peer.redUntil = now + RED_MS;
	};
	dc.onclose = () => {
		if (peer.lane === dc) Object.assign(peer, {lane: null, laneOn: false});
	};
	return true;
};
export const releaseLane = (peer) => {
	const dc = peer.lane;
	if (!dc) return;
	Object.assign(peer, {lane: null, laneOn: false});
	dc.onmessage = dc.onclose = null;
	try { dc.close(); } catch (e) { /* already closed */ }
};
// Numbers the next sound message `link` sends, past `skip` it lost itself; `sent` notes it as
// the one before the next.
export const numbered = (link, skip = 0) => (link.soundSeq = (link.soundSeq || 0) + 1 + skip);
export const sent = (link, number, bytes) => { link.soundBack = [number, bytes]; };
// Sends sound message `bytes`, numbered `number`, to `peer` on its lane: false where the peer
// has no lane it spoke on, so the stream's channel carries it. With RED on, the message before
// goes with it while the link has room (RED_ROOM), unless the peer had that one on its stream's
// channel.
export const toLane = (link, peer, number, bytes, now) => {
	const dc = peer.lane;
	if (!peer.laneOn || !dc || dc.readyState !== 'open') return false;
	if (peer.laneFrom < 0) peer.laneFrom = number;
	if (dc.bufferedAmount > QUEUED) return true;
	const entries = [[number, bytes]], back = link.soundBack;
	if (now < peer.redUntil && back && back[0] === number - 1 && back[0] >= peer.laneFrom
		&& dc.bufferedAmount < RED_ROOM && !peer.draining && !peer.slow) entries.unshift(back);
	const message = pack(entries);
	try {
		dc.send(message);
	} catch (e) {
		releaseLane(peer);
		return false;
	}
	link.directBytes = (link.directBytes || 0) + message.length;
	return true;
};
// How many of a share's or forwarder's viewers take their sound on a lane, and with RED.
export const lanesOf = (peers, now) => {
	let lanes = 0, red = 0;
	for (const peer of peers) {
		if (!peer.laneOn) continue;
		lanes++;
		if (now < peer.redUntil) red++;
	}
	return {lanes, red};
};
