// The picture lane: a stream's pictures on a data channel of their own that gives up resending
// a message LIFE_MS after it was sent, as WebRTC resends a lost video packet only while it can
// still be shown and then asks for a keyframe. On the stream's one reliable channel a lost
// message is sent again until it arrives, and everything after it waits: when an upload that
// carries two friends' connections overflows its queue, one connection's resends are lost
// again and again and it starves, sound and all, for half a minute (measured Dec 21 on a bare
// connection: 2 x 3.1 Mbit/s into 5 Mbit/s, one starved 25 s; with a 1 s limit both shared the
// link evenly and the sound never stopped). The lane is unordered, as RTP is, and the viewer puts
// what comes back in turn by its number (`picsIn`): an ordered one makes everything behind a
// resent message wait for it, and on a narrow link one held a friend's pictures 20 s (Dec 21).
// A message the ones after it waited HOLE_MS for counts as given up.
//
// A page source offers PICTURES in ACCEPTED's second caps byte (an older page reads one byte and
// never sees it). A viewer that hears it opens the lane on the pair's connection, labelled as
// the stream with LABEL after it, and speaks first on it, as on the sound lane: `[WIRE, PICS, 0,
// 0]` every SAY_MS. The source sends nothing on the lane before it hears that; then each message
// of the viewer's pictures from the next keyframe on goes there and nowhere else, and each
// configuration both there and on the stream's channel (a configuration given up would leave
// the viewer's decoder set for another picture, and one on the channel alone could come after
// its keyframe): `[WIRE, PICS, 0, 0]`, a u32 LE number (the source's count of what it sent that
// viewer on the lane) and the message as the stream's channel would carry it, the same message on
// both. A gap in the numbers is a message given up: the viewer drops the picture it was part of
// and waits for a keyframe, asking for one (direct.js's `askKey`), and a forwarder lets its own
// viewers wait for that keyframe too. Once the lane carries pictures the viewer drops pictures
// that still come on the stream's channel (sent before the switch). It takes a configuration
// numbered past the last it took, from whichever channel brings it first (`freshConfig`), and
// once it took one so, none unnumbered from the stream's channel while the lane is open: those
// were sent before. A viewer or source from before the lane keeps the pictures on the stream's
// channel, as does a lane that closes, from the next keyframe.

import {open} from './peers.js';
import {CONFIG, KEY, START, VIDEO, WIRE, isWord} from './state.js';

export const LABEL = ':pictures';
export const PICS = 18, PICTURES = 1, LIFE_MS = 1500;
// A lane whose oldest message still waiting to leave has waited LANE_WAIT_MS is behind (direct.js's
// `fanout` sends its viewer no more pictures), well within LIFE_MS: past that the connection
// gives up parts of pictures, which costs every picture to the next keyframe, where a source
// that skips whole pictures early costs only those. It is caught up once nothing has waited
// CAUGHT_MS. A keyframe takes a while to leave a narrow link, and the pictures after it wait
// that long, so LANE_WAIT_MS leaves room for one.
export const LANE_WAIT_MS = 800, CAUGHT_MS = 100;
export const OPTIONS = {ordered: false, maxPacketLifeTime: LIFE_MS};
// A viewer waits HOLE_MS for a message that later ones came before, holding at most HELD_MOST.
export const HOLE_MS = 500, HELD_MOST = 512;
// A viewer speaks every SAY_MS, and may say RATE things a second on the lane; more are let go.
export const SAY_MS = 1000, RATE = 8;
// For the tests: a viewer that never opens a picture lane (a page from before it), a source that
// never offers one, and a share of the lane's messages a viewer drops as they arrive.
export const noPics = () => !!globalThis.__hywtMediaNoPics;
export const noOffer = () => !!globalThis.__hywtMediaNoPicsOffer;
const dropped = () => Number(globalThis.__hywtMediaPicsDrop) || 0;

// A lane message: message `bytes`, numbered `number`.
export const wrap = (number, bytes) => {
	const out = new Uint8Array(8 + bytes.length);
	out.set([WIRE, PICS, 0, 0]);
	new DataView(out.buffer).setUint32(4, number >>> 0, true);
	out.set(bytes, 8);
	return out;
};
// A lane message's number and message, or null where it is not one: a picture's message or a
// configuration.
export const unwrap = (bytes) => {
	if (bytes.length < 11 || bytes[0] !== WIRE || bytes[1] !== PICS || bytes[2] || bytes[3]
		|| bytes[8] !== WIRE || (bytes[9] !== VIDEO && bytes[9] !== CONFIG)) return null;
	return [new DataView(bytes.buffer, bytes.byteOffset, 8).getUint32(4, true), bytes.subarray(8)];
};

// Viewer side --------------------------------------------------------------------------------

// A picture whole in parts on the lane is put together apart from one on the stream's channel.
const hold = () => ({parts: null, partBytes: 0, partKind: 0, partFlags: 0});
const reset = (link) => Object.assign(link, {pics: null, picsFor: null, picsSeq: -1,
	picsVideo: false, picsSaidAt: -Infinity, picsHold: hold(), picsConfig: -1,
	picsHeld: new Map()});
// What a watch's picture lanes carried: messages, and messages given up (lost).
export const picsStats = (link) => link.picsStats
	|| (link.picsStats = {messages: 0, lost: 0, open: false});
// Whether the watch's current lane carries its pictures (one came on it): pictures on the
// stream's channel are old.
export const picsCarry = (link) => !!link.pics && link.picsVideo;
// Whether the watch is partway through a picture sent in parts, on either channel.
export const midPicture = (link) => !!link.parts || !!(link.picsHold && link.picsHold.parts);
// Whether a configuration numbered `number` is one the watch has not had: past the last it took
// from either channel (both carry it). Notes it as taken.
export const freshConfig = (link, number) => {
	if (number <= link.picsConfig) return false;
	link.picsConfig = number;
	return true;
};
// Whether an unnumbered configuration on the stream's channel was sent before the lane's: the
// lane is open and a numbered one was taken.
export const staleConfig = (link) => !!link.pics && link.picsConfig >= 0;
export const closePics = (link) => {
	const dc = link.pics;
	reset(link);
	picsStats(link).open = false;
	if (!dc) return;
	dc.onopen = dc.onmessage = dc.onclose = null;
	try { dc.close(); } catch (e) { /* already closed */ }
};
const say = (link, now) => {
	const dc = link.pics;
	if (!dc || dc.readyState !== 'open') return;
	link.picsSaidAt = now;
	try { dc.send(new Uint8Array([WIRE, PICS, 0, 0])); } catch (e) { /* the next tick */ }
};
// Each tick of a direct watch: a lane is opened once its source offered one (`offered`, its
// ACCEPTED's PICTURES) and the stream's channel is open, let go with the channel it belonged
// to, and spoken on every SAY_MS. `deliver(link, message, now, lost, number)` takes each message
// that comes on it, in order, with how many were given up just before it and its number.
export const picsTick = (link, offered, now, deliver) => {
	if (link.pics && link.picsFor !== link.dc) closePics(link);
	const dc = link.dc;
	if (!link.pics && offered && dc && dc.readyState === 'open' && link.picsFor !== dc
		&& !noPics()) {
		const lane = open(link.sharer, `${link.stream}${LABEL}`, OPTIONS);
		reset(link);
		link.picsFor = dc;
		if (!lane) return;
		link.pics = lane;
		lane.onopen = () => {
			if (link.pics !== lane) return;
			picsStats(link).open = true;
			say(link, performance.now());
		};
		lane.onmessage = (event) => {
			if (link.pics === lane && event.data instanceof ArrayBuffer) {
				picsIn(link, new Uint8Array(event.data), performance.now(), deliver);
			}
		};
		// A lane the source let go stays gone until the stream's channel changes (`picsFor`),
		// and the pictures come on the stream's channel again.
		lane.onclose = () => {
			if (link.pics !== lane) return;
			link.pics = null;
			picsStats(link).open = false;
		};
		if (lane.readyState === 'open') lane.onopen();
		return;
	}
	if (link.pics && now - link.picsSaidAt >= SAY_MS) say(link, now);
	if (link.pics) picsFlush(link, now, deliver);
};
// A message on the lane: taken at once when it is the next in turn, else held until the ones
// before it come (`picsFlush`). Its number counts from 0, so a first message numbered past that
// came after some. A word of the source's own (`isWord`) is out of turn: `deliver` has it now.
export const picsIn = (link, bytes, now, deliver) => {
	if (dropped() && Math.random() < dropped()) return;
	const entry = unwrap(bytes);
	if (!entry) return isWord(bytes) ? deliver(link, bytes, now, 0, -1) : undefined;
	const [number, message] = entry, held = link.picsHeld || (link.picsHeld = new Map());
	if (number <= link.picsSeq || held.has(number)) return;
	if (number === link.picsSeq + 1 && !held.size) return take(link, number, message, now, deliver);
	held.set(number, [message, now]);
	picsFlush(link, now, deliver);
};
// Takes the held messages that follow on in turn; once a gap has been waited for HOLE_MS (since
// the first held message came), or with HELD_MOST held, what is missing before the first held
// counts as given up.
export const picsFlush = (link, now, deliver) => {
	const held = link.picsHeld;
	while (held && held.size) {
		const next = held.get(link.picsSeq + 1);
		if (next) {
			held.delete(link.picsSeq + 1);
			take(link, link.picsSeq + 1, next[0], now, deliver);
			continue;
		}
		const since = Math.min(...[...held.values()].map(([, at]) => at));
		if (now - since < HOLE_MS && held.size < HELD_MOST) return;
		const first = Math.min(...held.keys()), [message] = held.get(first);
		held.delete(first);
		take(link, first, message, now, deliver);
	}
};
// Message `number` taken in turn, with how many before it were given up.
const take = (link, number, message, now, deliver) => {
	const lost = number - link.picsSeq - 1, stats = picsStats(link);
	// From the lane's first picture on, what is half put together from the stream's channel is
	// an older picture, whose rest is dropped there.
	if (message[1] === VIDEO && !link.picsVideo) {
		link.picsVideo = true;
		link.parts = null;
	}
	link.picsSeq = number;
	stats.messages++;
	stats.lost += lost;
	deliver(link, message, now, lost, number);
};

// Source side --------------------------------------------------------------------------------

// The lane viewer `peer` opened for the stream `link` serves it: kept, and used once the viewer
// speaks on it. False where there is no such viewer, or it has one already.
export const attachPics = (link, peer, dc) => {
	if (!peer || peer.pics || peer.demoted || noOffer()) return false;
	Object.assign(peer, {pics: dc, picsOn: false, picsLive: false, picsSeq: 0, picsWindow: -Infinity,
		picsSaid: 0, picsBytes: 0, picsLog: []});
	dc.binaryType = 'arraybuffer';
	dc.onmessage = (event) => {
		if (peer.pics !== dc || link.peers.get(peer.id) !== peer
			|| !(event.data instanceof ArrayBuffer)) return;
		const now = performance.now(), bytes = new Uint8Array(event.data);
		if (now - peer.picsWindow >= 1000) {
			peer.picsWindow = now;
			peer.picsSaid = 0;
		}
		if (++peer.picsSaid > RATE || bytes.length !== 4 || bytes[0] !== WIRE || bytes[1] !== PICS
			|| bytes[2] || bytes[3]) return;
		peer.picsOn = true;
	};
	dc.onclose = () => { if (peer.pics === dc) letGo(peer); };
	return true;
};
// A lane that carried pictures leaves the viewer partway through them: the stream's channel
// takes them up again from the next keyframe (direct.js's `fanout`).
const letGo = (peer) => {
	if (peer.picsLive) peer.waitingKey = peer.skip = true;
	Object.assign(peer, {pics: null, picsOn: false, picsLive: false});
};
export const releasePics = (peer) => {
	const dc = peer.pics;
	if (!dc) return;
	letGo(peer);
	dc.onmessage = dc.onclose = null;
	try { dc.close(); } catch (e) { /* already closed */ }
};
// Where `peer` takes message `bytes`: 'lane' for a picture's message once its lane carries
// pictures (from the first keyframe after the viewer spoke on it), 'both' for a configuration
// while the viewer speaks on a lane, else 'channel'.
export const picsWay = (peer, bytes) => {
	const dc = peer.pics;
	if (!peer.picsOn || !dc || dc.readyState !== 'open' || bytes[0] !== WIRE) return 'channel';
	if (bytes[1] === CONFIG) return 'both';
	if (bytes[1] !== VIDEO) return 'channel';
	if (!peer.picsLive && (bytes[2] & (START | KEY)) === (START | KEY)) peer.picsLive = true;
	return peer.picsLive ? 'lane' : 'channel';
};
// Sends message `bytes` to `peer` on its lane, numbered, and returns what it sent; null where that
// failed (the lane is let go, and the stream's channel carries what follows).
export const toPics = (peer, bytes) => {
	const message = wrap(peer.picsSeq, bytes);
	try {
		peer.pics.send(message);
	} catch (e) {
		releasePics(peer);
		return null;
	}
	peer.picsSeq++;
	peer.picsBytes += message.length;
	peer.picsLog.push([performance.now(), peer.picsBytes]);
	return message;
};
// How long the oldest message still waiting on `peer`'s lane has waited to leave (ms): what was
// sent on it less what still waits is what left, in the order it was sent.
export const picsWait = (peer, now) => {
	const dc = peer.pics, log = peer.picsLog;
	if (!dc || !peer.picsLive || !log) return 0;
	const left = peer.picsBytes - dc.bufferedAmount;
	while (log.length && log[0][1] <= left) log.shift();
	return log.length ? now - log[0][0] : 0;
};
// What waits unsent for `peer`'s pictures: on its lane once that carries them, else on the
// stream's channel.
export const picsBacklog = (peer) => (peer.picsLive && peer.pics ? peer.pics.bufferedAmount
	: peer.dc ? peer.dc.bufferedAmount : 0);
