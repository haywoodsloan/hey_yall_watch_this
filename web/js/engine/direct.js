// Direct links: a viewer's data channel to the sharer or a forwarder, the relay tree's reports
// and planned moves, and the heartbeat that lets a watch move when its source goes away.
// A channel rides the one WebRTC connection its two members share (peers.js), so asking for a
// stream (`ask`) and being taken (`accept`) are all a link signals for itself.
// Ported from Untitled Friends Game (scripts/media/web_media_direct.gd), which gave every link
// a connection of its own.

import {
	NOMINAL, SHARE_STEP, TOTAL_SHARE, TOTAL_STEP, UPLOAD, bucket, eased, entryUpload, fine,
	guessing, holds, liftMove, loads, meter, overloadMove, overloaded, shed, surplusMove, uploadFor,
} from './capacity.js';
import {CALL, callTick, callTrack, hangUp, hear, quiet, speak} from './call.js';
import {AV1, H264, HEVC, STRONG_CODECS} from './codecs.js';
import {boost, boostOf, unboost} from './boost.js';
import {
	CONVERTED, absorbs, convertBits, convertTick, converted, holdsBack, offers, probe, stopConvert,
	wantsPlain,
} from './convert.js';
import {begins, isStick, planCover, strongOf, tooLarge} from './cover.js';
import {elsewhere, pack, rungWork, unpack} from './gpu.js';
import {route} from './joins.js';
import {
	attachLane, closeLane, laneCarries, laneTick, noApart, numbered, releaseLane, sent, toLane,
} from './lane.js';
import {DEFAULT, worldBits} from './ladder.js';
import {
	CAUGHT_MS, LANE_WAIT_MS, PICS, PICTURES, attachPics, closePics, freshConfig, midPicture, noOffer,
	picsBacklog, picsCarry, picsTick, picsWait, picsWay, releasePics, staleConfig, toPics, unwrap,
} from './pictures.js';
import {anyDirect, ensure, open, reachable, relayed, rtc, steadySince, voiceWith} from './peers.js';
import {
	ACCEPTED, APART, ASK_FULL, ASK_IF, ASK_PLAIN, ASK_STEPPED, ASK_TAKES, ASK_WORLD, AUDIO, CONFIG,
	CONVERTS, FORMS, FULL, KEY, KEYS, KEY_ASK, KEY_ASK_MS, LAYER, LAYERS, START, STRONG, VIDEO, WIRE,
	fail, isWord, links, running, supported,
} from './state.js';
import {rescueMove} from './rescue.js';
import {riseOf} from './rise.js';
import {
	agreed, closeScreens, crowded, crowds, settled, shared, tell as tellScreens, uploadNow, worth,
} from './screens.js';
import {
	bounce, noted, promoteMove, reliefMove, seatSurplus, swapMove, track, undoMove,
} from './seats.js';
import {planSize} from './size.js';
import {SYNC_WINDOW} from './sync.js';
import {checking} from './upload-check.js';
import {heardAbove, heardBelow, lagging, syncCaps} from './timing.js';
import {decoders, outlet, receive, receiveWhole, steppedNeed, takesNow, watcher} from './watch.js';

// A test may lower MAX_DIRECT and FAN_OUT (and with them SHARER_FAN_OUT) before this loads, so
// a third member is forwarded and a fourth forwarded again; nothing raises them.
export const DIRECT_LIMIT = Math.floor(Number(globalThis.__hywtMediaDirectLimit)) || 4;
export const MAX_DIRECT = Math.min(4, Math.max(1, DIRECT_LIMIT)), MAX_VIA = 4;
export const FAN_LIMIT = Math.floor(Number(globalThis.__hywtMediaForwardLimit)) || 2;
export const FAN_OUT = Math.min(2, Math.max(1, FAN_LIMIT)), MAX_DEPTH = 5;
// The sharer has no stream in, so it serves one more than a forwarder: its streams match a
// forwarder's one in and FAN_OUT out.
export const SHARER_FAN_OUT = Math.min(FAN_OUT + 1, MAX_DIRECT);
// A voice share (a microphone) is small enough that its sharer sends it to every listener
// itself: no forwarders, no tree, no moves.
export const VOICE_DIRECT = 64;
export const maxDirect = (link) => (link.voice ? VOICE_DIRECT : MAX_DIRECT);
export const sharerFanOut = (link) => (link.voice ? VOICE_DIRECT : SHARER_FAN_OUT);
// A tree room's subtree report: `[WIRE, TREE, 0, n]` and n TREE_ENTRY-byte entries.
export const TREE = 6, TREE_ENTRY = 10, TREE_MAX = 32, TREE_MS = 1000, TREE_GAP = 250, TREE_RATE = 8;
// An entry's flags: bit 0 (TAKES) takes more; with BALANCE, bit 1 (OWN_FULL) watches full
// screen by its own choice, bit 2 (MOVABLE) follows the sharer's planned moves, and bits 3-5
// are the bucket of what its page's measured upload leaves this stream (`bucket` of
// capacity.js's `uploadFor`, 0 unmeasured); with MOVES, bit 6 (DIRECT_MOVE)
// follows one off the sharer as its direct viewer; and with BALANCE, bit 7 (WEAK): the stream
// reaches this viewer late (its own word, `lagging`) or in fits and starts (its source's word,
// `weak`, set on the entry as the report passes up), so nobody should watch through it. A
// source offers BALANCE (4, after LAYERS and SYNC) in ACCEPTED, a sharer MOVES (8) too, and a
// report to a source that did not carries bit 0 alone, or no bit 6. A source that offers
// LAYERS offers FORMS (16, state.js) too.
export const BALANCE = 4, MOVES = 8, TAKES = 1, OWN_FULL = 2, MOVABLE = 4, DIRECT_MOVE = 64;
export const WEAK = 128, BALANCE_BITS = 0x3f | WEAK;
// A source that offers CONVERTS (state.js; every page does, the relay never) is sent the wide
// report instead: `[WIRE, TREE_WIDE, 0, n]` and n WIDE_ENTRY-byte entries, each a TREE entry and
// six more bytes. `more`: SAID, the entry is the viewer's own word (it sends wide reports);
// TOLD, its source's word instead, for a viewer that sends none: what its request for a plain
// codec said it takes; BUSY, it converts now (convert.js); STEPPED, it takes the layer only
// with pictures it may skip (watch.js's `steppedNeed`); ELSE, its page's GPU has other work that
// a conversion of this stream comes on top of (gpu.js's `elsewhere`); TURNED, this
// watch's source reaches it through a relay (peers.js's `relayed`: `heard`); QUEUED, the
// stream reaches it later than usual, a queue building on its way (rise.js: `queuedBelow`);
// GUESS, it offers to take a viewer only on a guess of what its uplink carries (capacity.js's
// `guessing`): a try for a viewer that needs a place, never for one that has a good one.
// Older pages read none of these past what they know (MORE_BITS). `codecs`: in its low two bits
// the strong codecs it takes the full layer in now (codecs.js's family bits, watch.js's
// `takesNow`: with neither it takes the layer only in H.264), in the next two those its GPU
// decodes for converting, and in the top four how much its GPU does besides this stream (gpu.js's
// `pack`; a page from before that drops them). Then the rungs its GPU would encode this stream at
// in H.264, in HEVC, and in AV1 (a byte each, bit `at` for rung `at`: convert.js's `offers`, all 0
// for a viewer that does not convert). `rate`: capacity.js's `fine` of what its page's upload
// leaves this stream, 0 unmeasured. A stored entry is [id, parent, children, flags, more, codecs,
// plain, hevc, av1, rate, sizes], the last seven 0 from a TREE report.
// A source that offers SIZES (ACCEPTED's second byte; every page that reads wide reports does) is
// sent one byte more an entry, SIZED_ENTRY in all: `sizes`, SHRINKS, its page makes a 1440p picture
// smaller for a viewer that plays nothing over 1080p (convert.js), and PLAIN_IN, its GPU decodes
// H.264 for that too.
export const TREE_WIDE = 14, WIDE_ENTRY = 16, TOLD = 1, BUSY = 2, STEPPED = 4, SAID = 8;
export const SIZED_ENTRY = 17, SHRINKS = 1, PLAIN_IN = 2;
export const ELSE = 16, TURNED = 32, QUEUED = 64, GUESS = 128;
export const MORE_BITS = TOLD | BUSY | STEPPED | SAID | ELSE | TURNED | QUEUED | GUESS;
// A stored entry's converter capabilities, as codecs.js's `pickTarget` reads them, or null.
export const entryCaps = (entry) => {
	const dec = ((entry[5] || 0) >> 2) & STRONG_CODECS, sizes = entry[10] || 0;
	return dec && (entry[6] || entry[7] || entry[8])
		? {dec: dec | (sizes & PLAIN_IN ? H264 : 0), shrinks: !!(sizes & SHRINKS),
			enc: {[H264]: entry[6] || 0, [HEVC]: entry[7] || 0, [AV1]: entry[8] || 0}} : null;
};
// What the GPU of a stored entry's viewer does besides converting this stream, in pixels a second
// (gpu.js). A page from before that number, or one behind such a page, which passes it on without,
// says only that there is something (ELSE): it counts as a 1080p60 conversion.
export const entryWork = (entry) => unpack((entry[5] || 0) >> 4)
	|| ((entry[4] || 0) & ELSE ? rungWork(DEFAULT) : 0);
// A viewer stays weak in its source's eyes for WEAK_MS after its channel last fell behind.
export const WEAK_MS = 5000;
export const weak = (peer, now) => !!peer.slow || now - (peer.behindAt || -Infinity) < WEAK_MS;
// Whether the stream reaches this watch later than usual: a queue building on its way (rise.js),
// which its report says (QUEUED) to its source.
export const rising = (link) => !!link.rise && riseOf(link.rise, performance.now()).queued;
// Whether the stream reaches this watch too late to pass on (timing.js's `lagging`) for a cause
// of its own. One the sharer sends straight to that is late as the stream queues on its way
// is late for the sharer's upload, which a viewer moved under it would relieve: everyone the
// sharer sends to is then as late, and the move that puts one under another is the cure, so
// it still takes viewers and is no weak link (Dec 21: a sharer with a 3 Mbit/s upload and two
// friends left both seconds behind, with nobody to move under). How late it was stays in that
// measure for SYNC_WINDOW seconds after the queue is gone, so the cause does too: a friend moved
// under another just as a step down let the queue drain was turned away, and went to the relay
// (Dec 22).
export const late = (link) => lagging(link) && (link.forwarded || !(rising(link)
	|| (!!link.rise && performance.now() - link.rise.at < SYNC_WINDOW * 1000)));
// A viewer's word, in a report of the last FRESH_MS, that the stream reaches it later than usual:
// what this link sends it queues on the way, so it sends more than that way carries. A forwarder
// whose own stream comes late takes none of it for its own: the queue is then on the way in,
// and its viewers' follows from that.
export const FRESH_MS = 3000;
export const queuedBelow = (link, peer, now) => !!peer.tree
	&& !!((peer.tree[0][4] || 0) & QUEUED) && now - (peer.treeAt || -Infinity) < FRESH_MS
	&& !(link.role === 'watch' && rising(link));
// Planned moves: a layer change counts once it has held SETTLE_MS, a viewer is weighed for the
// peak once reported that long, the room moves at most one viewer every MOVE_GAP_MS, and a
// moved viewer stays STAY_MS (capacity.js's OVER_MS and steps say when a move is due).
export const SETTLE_MS = 3000, MOVE_GAP_MS = 5000, STAY_MS = 30000;
// For BACK_MS after a planned move took a viewer from a source (`link.cameFrom`), no calm move (a
// peak move, a lift, or a late cover move) puts it back under that source while that source is
// still where it was: two such moves would otherwise trade one viewer back and forth for ever.
export const BACK_MS = 300000;
// The most the world layer sends a second with its sound (its 1280x720 picture's bits,
// ladder.js's `worldBits`), and the sound's, as the sharer's worker sends them.
export const SOUND_BITS = 160000, WORLD_BITS = worldBits(1280, 720) + SOUND_BITS;
// A source's control messages to the viewers it serves, `[WIRE, kind, 0, 0]`, never sealed:
// BEAT, the sharer's heartbeat every BEAT_MS, passed down by forwarders while theirs arrives;
// LEAVE, a forwarder letting go LEAVE_MS before it closes (`[WIRE, LEAVE, 0, 1]`: its stream
// ended, so theirs does too), said on the lanes too (`letGo`); HOLD, a forwarder whose own source went quiet (QUIET_MS) or away,
// so its viewers wait HOLD_MS for it to move before they move.
// A forwarded viewer that heard beats and then nothing for SILENT_MS moves. For GUARD_MS after
// a move the picture and sound skip what they already played. Older pages ignore all three.
export const BEAT = 7, LEAVE = 8, HOLD = 9, BEAT_MS = 250, QUIET_MS = 500, SILENT_MS = 1000;
export const HOLD_MS = 4000, GUARD_MS = 4000, LEAVE_MS = 250;
export const control = (kind, value) => new Uint8Array([WIRE, kind, 0, value || 0]);
export const BEAT_BYTES = control(BEAT), HOLD_BYTES = control(HOLD);
// The sharer holds an ask it could place only past SHARER_FAN_OUT or on the relay up to
// WAIT_MS while a forwarder may soon take it (`soon`); REJOIN_MS for a viewer its reports listed
// in the last STAY_MS, which is re-attaching (streams.js's REATTACH_TIMEOUT_MSEC is 3 s). A
// viewer returning from the relay is held unanswered up to RETURN_MS, past its own 30 s
// (return.js's HOLD_MS), then forgotten.
export const PENDING_MS = 3000, WAIT_MS = 3000, REJOIN_MS = 1000, RETURN_MS = 35000;
// A screen's sharer whose page is checking its uplink (upload-check.js) holds an ask until the
// check has ended, up to CHECK_MS: where the viewer goes and how large its picture is follow from
// what it finds. A check made while the sharer picked the screen holds nobody. A forwarder holds
// nobody for its own: it takes a viewer, and lets it go at once if the check then says so (`shed`).
export const CHECK_MS = 2000;
// A viewer a source accepted has CONNECT_MS to open its channel, past the time the pair's
// connection has to form (peers.js's CONNECT_MS).
export const SIGNALS = 64, CONNECT_MS = 10000, LINGER_MS = 3000;
// A source sends its opening messages once the viewer speaks on the new channel (`join`): sent
// in the `datachannel` event, Chromium can drop them without a word. A viewer's page from before
// that says nothing until it hears ACCEPTED, so one silent for ADMIT_MS after its channel opened
// is admitted anyway (`upkeep`).
export const ADMIT_MS = 250;
// ACCEPTED's second byte (after pictures.js's PICTURES): this source's uplink fell short before,
// and it takes this viewer to try whether it carries a copy more now (capacity.js's `guessing`).
// A viewer coming back from the relay then stays on it until the try has held (return.js).
export const TRIAL = 2;
// The same byte: this source reads a report whose entries carry `sizes` (SIZED_ENTRY).
export const SIZES = 4;
// the relay's CACHE_BYTES, VIEWER_DROP_BYTES and MAX_LAYER_REQUESTS_PER_SECOND.
export const CACHE = 1 << 20, DROP = 1 << 19, LAYER_RATE = 8;
// Reports, keyframe asks, and timing messages past their rates are let go, as after a network cut
// they all come at once; a viewer that sends more than FLOOD messages of any kind in a second is
// sent to the relay all the same. (Every rate together, eight times over, is under 600.)
export const FLOOD = 600;
// A direct viewer whose channel holds more than STUCK unsent, or that has been behind (below) for
// SLOW_MS, is sent to the relay (`demote`). Time behind counts only while the pair's connection
// has its route (peers.js's `steadySince`): through a network cut at either end nothing gets
// through to anyone, the relay included, and once the route is back the backlog drains within a
// few seconds, so a cut long enough for the browser to notice never sends anyone to the relay.
// The browser notices a cut five to seven seconds in, so until then a viewer that pings (`synced`,
// at least every two seconds) and has said nothing for HUSH_MS is taken to be cut off rather than
// slow, and its time behind counts again only from when it is heard again (`backAt`): a slow
// viewer's own messages still come up, a cut one's do not.
export const STUCK = 4 << 20, SLOW_MS = 4000, HUSH_MS = 3000;
// A direct viewer is behind once its channel holds more than BEHIND_S seconds of its layer
// unsent (`behindBytes`), between DROP / 2 and 4 x DROP: the relay's flat DROP is two to three
// seconds of the world layer, long after a viewer has fallen out of step, and under half a
// second of a 1440p60 full layer, which one large keyframe can pass on a link that is keeping up.
// Once behind, it is sent no more pictures until its channel is down to a LIVE_PART of that,
// and then starts again at a keyframe: it picks the stream up where it is now, rather than
// staying a second and a half back with the channel never emptying.
export const BEHIND_S = 1.5, LIVE_PART = 8, STALL_MS = 2000, STALL_BYTES = 16384;
// The most sounds a forwarder holds for a picture's last part (`sound`): seconds of them.
export const HELD_SOUNDS = 128;
export {rtc};
export const behindBytes = (link, index) => {
	const bits = link.role === 'share' ? layerBits(link)[index] * (index ? boostOf(link) : 1)
		: index === CONVERTED ? Math.max(WORLD_BITS, convertBits(link))
			: index ? Math.max(WORLD_BITS, link.inPeak || 0) : WORLD_BITS;
	return Math.min(4 * DROP, Math.max(DROP / 2, bits / 8 * BEHIND_S));
};
export const outgoing = (link, to, signal, payload) => {
	if (link.outbox.length < SIGNALS) link.outbox.push({to, signal, payload});
};
// Lets a channel go without hearing of it: the link has already moved on.
export const release = (dc) => {
	if (!dc) return;
	dc.onclose = dc.onmessage = dc.onopen = null;
	try { dc.close(); } catch (e) { /* already closed */ }
};

// A layer's configuration and cache, and whether that configuration carried STRONG.
export const layerState = () => ({config: null, cache: [], bytes: 0, keyed: false, strong: false});
export const clearLayer = (layer) => {
	layer.cache = [];
	layer.bytes = 0;
	layer.keyed = false;
};
// A layer caches from its last keyframe, up to CACHE; past that late viewers wait for the next.
export const cacheIn = (layer, bytes) => {
	if (!layer.keyed) return;
	if (layer.bytes + bytes.length > CACHE) return clearLayer(layer);
	layer.cache.push(bytes);
	layer.bytes += bytes.length;
};
export const serving = (link) => link.peers ? [...link.peers.values()].filter((peer) => peer.open) : [];
// The worker hands the page the stream only while direct viewers watch, so without any the
// caches would go stale: they clear, as the full layer's does when nobody wants it. A
// forwarder's own channel never stops, so its caches stay current. The worker hears how many
// direct viewers there are and how many ask for the full layer at all, in a plain codec, and
// stepped, whenever one of those changes. While the room's converters cover every viewer that
// does not take the layer as sent (cover.js's `absorb`), none counts as asking for a plain codec:
// the share stays as it is. Those the reports say take the layer stepped (`stepping`) count
// with those that ask so, for the layers a plan in H.264 is then encoded with.
export const refresh = (link) => {
	if (link.role !== 'share') return;
	const open = serving(link), count = (test) => open.filter((peer) => test(peer.want)).length;
	const told = [open.length, count((want) => want > 0),
		link.absorb ? 0 : count((want) => want >= ASK_PLAIN),
		count((want) => want === ASK_STEPPED) + (link.stepping || 0)];
	const [viewers, full, plain, stepped] = told;
	if (viewers === 0) clearLayer(link.layers[0]);
	if (full === 0) clearLayer(link.layers[1]);
	if (!link.worker || told.every((value, at) => value === link.told[at])) return;
	link.told = told;
	link.worker.postMessage({type: 'direct', viewers, full, plain, stepped});
};
// Whether a layer's cache may start at a keyframe that comes now: a share's only while a direct
// viewer wants that layer. The worker hears a moment late that nobody does, and what it sent
// meanwhile would wait here for the next viewer, who got it however old it was.
const kept = (link, index) => link.role !== 'share'
	|| serving(link).some((peer) => !index || peer.want > 0);
// Closes a viewer's channel now, or after `delay` ms (a LEAVE on its way). One that was being
// served stops counting in what the link needs at once (capacity.js's `eased`); one already
// closed (demoted) was taken out then.
export const dropPeer = (link, id, delay) => {
	const peer = link.peers.get(id);
	if (!peer) return;
	if (peer.open) eased(link, serving(link).length);
	link.peers.delete(id);
	peer.open = false;
	const close = () => {
		releaseLane(peer);
		releasePics(peer);
		release(peer.dc);
	};
	if (peer.call) quiet(peer.call, link.callTrack);
	refresh(link);
	if (delay) setTimeout(close, delay);
	else close();
};
// A forwarder lets `peer` go: LEAVE, then LEAVE_MS later its channels close. It goes on the
// viewer's lanes as well as the stream's channel: on an uplink short of a copy, which is why most
// are let go, that channel holds seconds of stream before it, and closing it drops what has not
// left yet, so the viewer sat on a source that was gone for up to 14 s (Dec 22). A viewer from
// before this takes no notice of it on a lane.
export const letGo = (link, peer) => {
	const bytes = control(LEAVE, 0);
	for (const lane of [peer.lane, peer.pics]) {
		try {
			if (lane && lane.readyState === 'open') lane.send(bytes);
		} catch (e) { /* closing: the stream's channel says it */ }
	}
	deliver(link, peer, bytes);
	dropPeer(link, peer.id, LEAVE_MS);
};
// A viewer this link sent to the relay is not taken back for REFUSE_MS, however often it
// happens: Sloan's rule is that a viewer on the relay tries the direct route again once a
// minute, so it is never stuck there.
export const REFUSE_MS = 60000;
export const refuse = (link, id) => {
	link.refused.set(id, {until: performance.now() + REFUSE_MS});
};
export const refusing = (link, id) => {
	const last = link.refused.get(id);
	return !!last && performance.now() < last.until;
};
// The viewer hears why before its channel closes, and stops counting in what the link needs at
// once, as when it is dropped.
export const demote = (link, peer) => {
	if (peer.demoted) return;
	peer.demoted = true;
	if (peer.open) eased(link, serving(link).length);
	peer.open = false;
	refuse(link, peer.id);
	outgoing(link, peer.id, 'relay', {});
	refresh(link);
	setTimeout(() => { if (link.peers.get(peer.id) === peer) dropPeer(link, peer.id); }, LINGER_MS);
};
// A message to a viewer: a picture's on its picture lane once that carries them, a
// configuration there and on the stream's channel, numbered the same on both (pictures.js's
// `picsWay`), the rest on the stream's channel. A viewer with more than STUCK unsent goes to the
// relay.
export const deliver = (link, peer, bytes) => {
	if (!peer.open) return false;
	const way = picsWay(peer, bytes);
	if (way !== 'channel') {
		if (picsBacklog(peer) > STUCK) {
			demote(link, peer);
			return false;
		}
		const sent = toPics(peer, bytes);
		if (sent) {
			link.directBytes += sent.length;
			if (way === 'lane') return true;
			bytes = sent;
		}
	}
	if (peer.dc.bufferedAmount > STUCK) {
		demote(link, peer);
		return false;
	}
	try {
		peer.dc.send(bytes);
		link.directBytes += bytes.length;
		return true;
	} catch (e) {
		dropPeer(link, peer.id);
		return false;
	}
};
// A voice's listener whose pair connection carries call audio (call.js) hears the voice there
// from now on: the pair's sender gets the share's track, and the listener is told before the
// cached sound, which it then ignores. Null where the call cannot carry it, or the listener
// said it heard nothing there (`callOff`).
const CALL_ON = control(CALL, 1), CALL_OFF = control(CALL, 0);
const callOn = (link, peer) => {
	if (link.role !== 'share' || !link.voice || peer.noCall) return null;
	const voice = voiceWith(peer.id), track = voice && callTrack(link);
	if (!track) return null;
	peer.call = voice;
	peer.rtp = voice.sender;
	peer.called = true;
	speak(voice, track);
	return CALL_ON;
};
// The listener goes back to the voice on its stream's channel.
const callOff = (link, peer) => {
	quiet(peer.call, link.callTrack);
	peer.call = peer.rtp = null;
	peer.noCall = true;
};
export const admit = (link, peer) => {
	peer.open = true;
	const sharing = link.role === 'share', index = sharing ? 0 : link.upstream;
	const world = link.layers[index];
	peer.layer = peer.want = index;
	let burst = 0;
	const caps = (sharing || link.tree ? LAYERS | FORMS | BALANCE | CONVERTS | KEYS
		| (noApart() ? 0 : APART) : 0) | (sharing ? MOVES : 0) | syncCaps(link);
	peer.caps = caps;
	// ACCEPTED's second byte, which an older page never reads: the picture lane (pictures.js),
	// for a stream with pictures (a voice has none, and a voice's watch never forwards),
	// whether a forwarder takes this viewer on a guess (TRIAL), and the longer report (SIZES).
	const caps2 = (((sharing && !link.voice) || link.tree) && !noOffer() ? PICTURES : 0)
		| (!sharing && guessing(link) ? TRIAL : 0) | (caps & CONVERTS ? SIZES : 0);
	for (const bytes of [new Uint8Array([WIRE, ACCEPTED, 0, caps, caps2]), callOn(link, peer),
		world.config, ...(world.keyed ? world.cache : [])]) {
		if (!bytes) continue;
		if (!deliver(link, peer, bytes)) return;
		burst += bytes.length;
	}
	peer.waitingKey = peer.skip = !world.keyed;
	peer.burst = burst;
	refresh(link);
};
// Whether a share's direct viewer asks for a plain codec only for a viewer below it: its own
// report says it takes the share's strong codec itself.
export const passing = (link, peer) => !!peer.tree && !!(peer.tree[0][4] & SAID)
	&& !!(peer.tree[0][5] & strongOf(link));
// Whether a share turns a viewer away from its full layer as it is: one that asked for a plain
// codec, while that layer is strong. While the room's converters cover such viewers (`absorb`)
// only one that itself does not take the layer as sent is turned away, to wait on the world
// layer for its move under a converter; one `passing` a request on keeps the layer as sent,
// for everyone else in its branch. One that plays nothing over 1080p is turned away from a larger
// picture, whatever it asked for. A forwarder's viewers follow the layer it receives.
export const refuses = (link, peer) => link.role === 'share' && ((peer.want >= ASK_PLAIN
	&& link.layers[1].strong && !(link.absorb && passing(link, peer)))
	|| (isStick(link, peer.id) && tooLarge(link)));
// The layer a viewer's request puts it on, as the relay's `_target`; on a converter, the
// converted layer for one that does not take the full layer as sent (convert.js's `converted`).
export const targetLayer = (link, peer) => (link.role !== 'share' && converted(link, peer)
	? CONVERTED : refuses(link, peer) ? 0 : peer.want ? 1 : 0);
// Moves a viewer to the layer its request puts it on, between chunks, once that layer's cache
// starts at a keyframe: one whose cache outgrew CACHE asks for a new keyframe (`keyFor`). The
// world cache's sound already reached it.
export const switchPeer = (link, peer) => {
	const index = targetLayer(link, peer);
	if (index === peer.layer) return;
	const layer = link.layers[index];
	if (!layer.config) return;
	if (!layer.keyed) return keyFor(link, index);
	const sent = [layer.config, ...layer.cache.filter((bytes) => bytes[1] === VIDEO)];
	for (const bytes of sent) if (!deliver(link, peer, bytes)) return;
	peer.layer = index;
	peer.waitingKey = peer.skip = false;
	peer.burst = sent.reduce((total, bytes) => total + bytes.length, 0);
};
// A watch that lost its place in what its source sends (a picture it could not open or decode,
// or a stretch its source skipped) waits for a keyframe, and asks for one while it does, as a
// WebRTC receiver sends a picture loss indication: over its own channel or relay socket, to a
// source that offers KEYS (any page since Dec 21, the relay since Dec 21 too), at most once a
// KEY_ASK_MS.
export const askKey = (link) => {
	const now = performance.now();
	const out = link.ws ? (link.ws.readyState === 1 ? link.ws : null)
		: link.direct && link.dc && link.dc.readyState === 'open' ? link.dc : null;
	if (!out || !(link.caps & KEYS) || now - (link.keyAskedAt ?? -Infinity) < KEY_ASK_MS) return;
	link.keyAskedAt = now;
	try {
		out.send(new Uint8Array([WIRE, KEY_ASK, 0, 0]));
		link.keysAsked = (link.keysAsked || 0) + 1;
	} catch (e) { /* closing: the link settles */ }
};
// A keyframe of a link's layer `index` for one of its viewers, at most once a KEY_ASK_MS a
// layer: the sharer's worker makes the layer's next picture one (and makes it now, from the
// picture it holds), a converter its converted layer's, and a forwarder asks its own source.
export const keyFor = (link, index) => {
	const now = performance.now(), asked = link.keysAt || (link.keysAt = []);
	if (now - (asked[index] ?? -Infinity) < KEY_ASK_MS) return;
	asked[index] = now;
	if (link.role === 'share') {
		if (link.worker) link.worker.postMessage({type: 'key', full: index === 1});
	} else if (index === CONVERTED) {
		if (link.conv) link.conv.wantKey = true;
	} else askKey(link);
};
// A sound message on the stream's channel of each of `peers` (ids), and into the cache a late
// viewer starts from.
const mainSound = (link, bytes, peers) => {
	cacheIn(link.layers[link.upstream || 0], bytes);
	for (const id of peers) {
		const peer = link.peers.get(id);
		if (peer && peer.open) deliver(link, peer, bytes);
	}
};
// A sound message to every direct viewer that does not hear it on call audio (`callOn`): on its
// lane where it has one (lane.js), else on the stream's channel. A forwarder whose source is
// partway through a picture sent in parts has passed those parts on as they came, so a sound
// that came on the lane meanwhile waits for the picture's last part before it goes on a
// stream's channel or into the cache (`flushSounds`): between two parts it would cost the
// viewer the picture. `lost` sounds the forwarder never had leave a gap in its count, so that
// its own lane viewers hide them too.
export const sound = (link, bytes, lost = 0) => {
	const number = numbered(link, lost), now = performance.now();
	const peers = serving(link).filter((peer) => !peer.call
		&& !toLane(link, peer, number, bytes, now)).map((peer) => peer.id);
	sent(link, number, bytes);
	if (!midPicture(link)) return mainSound(link, bytes, peers);
	const held = link.heldSounds || (link.heldSounds = []);
	if (held.length < HELD_SOUNDS) held.push([bytes, peers]);
};
// The sounds held for the end of a picture sent in parts, once it ended.
export const flushSounds = (link) => {
	const held = link.heldSounds;
	if (midPicture(link) || !held || !held.length) return;
	link.heldSounds = [];
	for (const [bytes, peers] of held) mainSound(link, bytes, peers);
};
// One relay-wire message from the worker or a watch's source, to every direct viewer that
// should have it; with `slot`, one this watch made itself for that layer (convert.js's
// CONVERTED), which changes nothing about the layer its source sends; with `lost`, a sound that
// came on the lane after that many were lost (`sound`).
export const fanout = (link, bytes, slot, lost = 0) => {
	if (bytes.length < 3 || bytes[0] !== WIRE) return;
	const kind = bytes[1], flags = bytes[2], made = slot !== undefined;
	const index = made ? slot : flags & FULL ? 1 : 0;
	const layer = link.layers[index];
	if (!layer) return;
	if (kind === CONFIG) {
		layer.config = bytes;
		layer.strong = !!(flags & STRONG);
		clearLayer(layer);
		for (const peer of serving(link)) {
			if (peer.layer !== index) continue;
			peer.waitingKey = peer.skip = true;
			// One that asked for a plain codec leaves at the next chunk instead.
			if (!index || !(refuses(link, peer) || (index === 1 && holdsBack(link, peer)))) {
				deliver(link, peer, bytes);
			}
		}
		return;
	}
	if (kind === AUDIO) return sound(link, bytes, lost);
	if (kind !== VIDEO) return;
	const start = !!(flags & START), key = start && !!(flags & KEY), now = performance.now();
	if (key) {
		clearLayer(layer);
		layer.keyed = kept(link, index);
	}
	// A forwarder's viewers follow the layer it receives, from that layer's first keyframe.
	if (key && !made && link.role === 'watch' && index !== link.upstream) {
		link.upstream = index;
		clearLayer(link.layers[1 - index]);
		for (const peer of link.peers.values()) peer.want = index;
	}
	if (start) for (const peer of serving(link)) switchPeer(link, peer);
	cacheIn(layer, bytes);
	const most = start ? behindBytes(link, index) : 0, open = start ? serving(link) : [];
	// Every direct viewer weak at once is this page's own upload short: the relay would carry the
	// same bytes over the same upload, later, so none is sent there for falling behind (a narrow
	// upload sent both friends there for good, 6 to 10 s behind, Dec 21).
	const short = open.length > 1 && open.every((peer) => weak(peer, now));
	for (const peer of serving(link)) {
		if (peer.layer !== index) continue;
		if (index && (refuses(link, peer) || (index === 1 && holdsBack(link, peer)))) {
			// Still on a full layer that turned strong, until it moves at a chunk's start.
			peer.waitingKey = peer.skip = true;
			continue;
		}
		if (start) {
			const backlog = picsBacklog(peer), wait = picsWait(peer, now);
			if (backlog <= most) peer.burst = 0;
			// A channel that stops draining (its connection's resends stalled after a link
			// overflowed) is behind too, however little it holds: STALL_MS with its backlog
			// never STALL_BYTES lower and still over the LIVE_PART it drains to, or the viewer
			// waits for it with no picture for minutes. A picture lane is behind once what
			// waits on it has waited LANE_WAIT_MS (pictures.js), before its connection gives any up.
			if (!peer.draining || backlog < peer.drainLow - STALL_BYTES) {
				peer.drainLow = backlog;
				peer.drainAt = now;
			}
			const stalled = peer.draining && backlog > most / LIVE_PART
				&& now - peer.drainAt > STALL_MS;
			const behind = backlog > most + peer.burst || stalled || wait > LANE_WAIT_MS;
			if (behind) peer.behindAt = now;
			peer.slow = behind ? peer.slow || now : 0;
			const hushed = peer.synced && now - peer.heardAt > HUSH_MS;
			if (peer.slow && !hushed && !short
				&& now - Math.max(peer.slow, steadySince(peer.id), peer.backAt) > SLOW_MS) {
				demote(link, peer);
				continue;
			}
			if (behind) peer.draining = true;
			else if (backlog <= most / LIVE_PART && wait <= CAUGHT_MS) peer.draining = false;
			peer.skip = peer.draining || (peer.waitingKey && !key);
			peer.waitingKey = peer.skip;
			// Drained, or new: it waits for a keyframe, which a still screen may not make for
			// many seconds, so the source asks for one.
			if (peer.skip && !peer.draining) keyFor(link, index);
		}
		if (!peer.skip) deliver(link, peer, bytes);
	}
};
// A tree room's viewer and its subtree: entry 0 is itself (id and parent 0), then its viewers'
// reports in turn, each entry the id and parent (u32 LE) of a viewer, how many it serves and
// its flags: bit 0 alone, or BALANCE_BITS from a viewer this link offered BALANCE; a wide report
// (TREE_WIDE, only from a viewer this link offered CONVERTS) adds each entry's six bytes, or seven
// from a viewer that read its SIZES. Stored with the viewer's own id in place of 0. Viewers move
// while reports travel, so an entry repeating an id or naming an unknown parent is dropped with its
// subtree; a malformed report returns null.
export const readTree = (peer, bytes) => {
	const n = bytes[3], wide = bytes[1] === TREE_WIDE;
	const size = !wide ? TREE_ENTRY : bytes.length === 4 + SIZED_ENTRY * n ? SIZED_ENTRY : WIDE_ENTRY;
	if (bytes[2] !== 0 || n < 1 || n > TREE_MAX || bytes.length !== 4 + size * n
		|| (wide && !(peer.caps & CONVERTS))) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tree = [], seen = new Set([0]), known = (peer.caps & BALANCE ? BALANCE_BITS : TAKES)
		| (peer.caps & MOVES ? DIRECT_MOVE : 0);
	for (let i = 0; i < n; i++) {
		const at = 4 + size * i, children = bytes[at + 8], flags = bytes[at + 9];
		const id = view.getUint32(at, true), parent = view.getUint32(at + 4, true);
		const more = wide ? [bytes[at + 10] & MORE_BITS, bytes[at + 11], bytes[at + 12],
			bytes[at + 13], bytes[at + 14], bytes[at + 15],
			size === SIZED_ENTRY ? bytes[at + 16] & (SHRINKS | PLAIN_IN) : 0] : [0, 0, 0, 0, 0, 0, 0];
		if (flags & ~known || (i === 0 && (id !== 0 || parent !== 0))) return null;
		if (i === 0) tree.push([peer.id, 0, children, flags, ...more]);
		else if (id !== 0 && id !== peer.id && !seen.has(id) && seen.has(parent)) {
			seen.add(id);
			tree.push([id, parent || peer.id, children, flags, ...more]);
		}
	}
	return tree;
};
// A viewer whose own stream reaches it through the TURN server, from a source whose own does
// not, is costly to put anyone under: every stream it passed on would cross the server too,
// where the viewers it would serve could have the stream from someone else for nothing. So the
// sharer's page keeps its report without TAKES, and nobody is named it nor moved under it but
// as the last thing before the relay (joins.js's `forwarders` with `last`); the viewers it
// already has stay, since a move is an interruption that would buy the room nothing. A direct
// viewer is costly by the sharer's own look at their connection (`turned`), which counts only
// while the sharer reaches some member without a relay (`anyDirect`): a sharer that reaches
// everyone through TURN is itself the one behind the strict network, and then the route says
// nothing of the viewer. A viewer further down is costly by its own word (TURNED), unless its
// source is reached through TURN too: then the route may be the source's doing. The viewer
// itself still says it takes more (`accepting`): only the sharer's page decides when to use it.
export const turned = (link, peer) => link.role === 'share' && !link.voice
	&& relayed(peer.id) === true && anyDirect();
// A direct viewer's report as its source keeps it: the entries of costly viewers without TAKES,
// in a copy (the array given is never changed). `peer.costly` keeps their ids for joins.js's
// last resort before the relay. A watch's own source and a voice keep every report as it came.
export const heard = (link, peer, tree) => {
	peer.costly = null;
	if (link.role !== 'share' || link.voice) return tree;
	const through = new Map();
	let out = tree;
	for (let at = 0; at < tree.length; at++) {
		const entry = tree[at], [id, parent, , flags] = entry;
		const here = at ? !!((entry[4] || 0) & TURNED) : relayed(peer.id) === true;
		through.set(id, here);
		const costly = at ? here && through.get(parent) === false : turned(link, peer);
		if (!costly || !(flags & TAKES)) continue;
		if (out === tree) out = [...tree];
		out[at] = [...entry];
		out[at][3] &= ~TAKES;
		(peer.costly || (peer.costly = new Set())).add(id);
	}
	return out;
};
// A forwarder takes another viewer while it is live, below FAN_OUT, hearing its own source,
// keeping up with those it has and, once its page's upload is measured, holding what it sends
// them and one more (`sendsAll`, `sendsEach`) within SAFE of what that leaves this stream (`uploadFor`),
// so a weak uplink, or one busy with other streams, forwards to fewer; one falling behind, or
// whose viewers' stream queues on the way (`queuedBelow`), takes none until they catch up, one
// moving or held none until its stream returns, one the stream reaches late (`lagging`) none,
// and the leaf (a watch that takes no viewers) none.
export const accepting = (link) => !link.leaf && link.reached && link.state === 'live'
	&& link.peers.size < FAN_OUT && !link.holdSince && !late(link)
	&& !(link.beats && performance.now() - link.heardAt > QUIET_MS)
	&& !serving(link).some((peer) => peer.slow
		|| picsBacklog(peer) > behindBytes(link, peer.layer || 0)
		|| queuedBelow(link, peer, performance.now()))
	&& holds(uploadFor(link), sendsAll(link) + sendsEach(link));
// What a watch's stream was planned to take, in bits a second, for PLAN_MS after it started or
// changed (another layer, size or plan): its first seconds, or a picture that has just begun to
// move, say less than it will (`inBits`), and a page whose uplink is measured before then would
// take a viewer it cannot carry. 0 after that, or where its source did not say.
export const PLAN_MS = 3000;
const plannedIn = (link) => (performance.now() - link.lookAt < PLAN_MS
	? Math.max(WORLD_BITS, link.planIn ? link.planIn + SOUND_BITS : 0) : 0);
// What a watch's source sends it, in bits a second, as a place under it is weighed: no more than
// PAST_PLAN times what its stream was planned at, about the most an encoder runs over. A share is
// given more than its plan (boost.js) only where everyone's uploads carry that, and the sharer's
// page takes it back as soon as anyone passes the stream on to one viewer more, so what it is
// given now says nothing of who has room. `pastPlan` is how many times that a link sends now.
export const PAST_PLAN = 1.2;
const comesIn = (link) => Math.min(link.inBits || 0,
	link.planIn ? (link.planIn + SOUND_BITS) * PAST_PLAN : Infinity);
export const pastPlan = (link) => (link.role === 'share' ? boostOf(link)
	: link.inBits > 0 ? link.inBits / comesIn(link) : 1);
// The most a watch sends any one viewer, in bits a second: what its source sends it, or what
// it converts that to where that is more.
export const sendsEach = (link) => Math.max(comesIn(link), plannedIn(link), convertBits(link));
// What a watch sends `peers`, all of its viewers unless given: what its source sends it to each,
// and what it converts that to, twice as much in H.264, only to those it converts for.
export const sendsAll = (link, peers = link.peers.values()) => {
	const each = Math.max(comesIn(link), plannedIn(link));
	return [...peers].reduce((sum, peer) =>
		sum + (converted(link, peer) ? convertBits(link) : each), 0);
};
// This viewer's report: itself, then its viewers' subtrees, up to TREE_MAX entries, with the
// flags its source reads (`link.caps`, from ACCEPTED), wide for a source that offers CONVERTS, with
// the sizes too for one that offers SIZES.
// `fullScreen` is the viewer's own choice; streams.js follows a planned move (`_on_move`), a
// direct watch's too, so every page viewer is MOVABLE and DIRECT_MOVE.
export const treeBytes = (link) => {
	// Full screen counts only while the watch takes the full layer (watch.js's forms).
	const full = link.fullScreen && link.form > 0 && !link.fullRefused;
	const now = performance.now(), wide = !!(link.caps & CONVERTS);
	const sized = wide && !!((link.caps2 || 0) & SIZES), takes = accepting(link);
	const own = (takes ? TAKES : 0) | (full ? OWN_FULL : 0) | MOVABLE
		| DIRECT_MOVE | bucket(uploadFor(link)) << UPLOAD | (late(link) ? WEAK : 0);
	const bits = (link.caps & BALANCE ? BALANCE_BITS : TAKES)
		| (link.caps & MOVES ? DIRECT_MOVE : 0);
	const other = elsewhere(link, now);
	const more = SAID | (link.conv ? BUSY : 0) | (steppedNeed(link) ? STEPPED : 0)
		| (other ? ELSE : 0) | (relayed(link.sharer) === true ? TURNED : 0)
		| (rising(link) ? QUEUED : 0) | (takes && guessing(link, true) ? GUESS : 0);
	const caps = offers(link, now), enc = caps ? caps.enc : {};
	const entries = [[0, 0, link.peers.size, own, more,
		takesNow(link) | (caps ? (caps.dec & STRONG_CODECS) << 2 : 0) | pack(other) << 4,
		enc[H264] || 0, enc[HEVC] || 0, enc[AV1] || 0, fine(uploadFor(link)),
		caps ? (caps.shrinks ? SHRINKS : 0) | (caps.dec & H264 ? PLAIN_IN : 0) : 0]];
	const seen = new Set([0]);
	for (const peer of serving(link)) {
		for (const entry of peer.tree || [[peer.id, 0, 0, 0]]) {
			if (entries.length >= TREE_MAX || seen.has(entry[0]) || !seen.has(entry[1])) continue;
			seen.add(entry[0]);
			if (entry[0] !== peer.id) {
				entries.push(entry);
				continue;
			}
			// This source's word on its own viewer: its channel fell behind lately, and, for
			// one that sends no wide report of its own and asks for the layer in a plain codec,
			// what its request says it takes.
			const told = !(entry[4] & SAID) && wantsPlain(peer);
			entries.push([entry[0], entry[1], entry[2], entry[3] | (weak(peer, now) ? WEAK : 0),
				(entry[4] || 0) | (told ? TOLD : 0), told ? peer.takes || 0 : entry[5] || 0,
				entry[6] || 0, entry[7] || 0, entry[8] || 0, entry[9] || 0, entry[10] || 0]);
		}
	}
	const size = sized ? SIZED_ENTRY : wide ? WIDE_ENTRY : TREE_ENTRY;
	const bytes = new Uint8Array(4 + size * entries.length);
	const view = new DataView(bytes.buffer);
	bytes.set([WIRE, wide ? TREE_WIDE : TREE, 0, entries.length]);
	entries.forEach(([id, parent, children, flags, ...extra], i) => {
		const at = 4 + size * i;
		view.setUint32(at, id, true);
		view.setUint32(at + 4, parent, true);
		bytes[at + 8] = Math.min(255, children);
		bytes[at + 9] = flags & bits;
		if (!wide) return;
		const [said = 0, codecs = 0, plain = 0, hevc = 0, av1 = 0, rate = 0, sizes = 0] = extra;
		bytes.set([said & MORE_BITS, codecs & 0xff, plain & 0xff, hevc & 0xff, av1 & 0xff,
			rate & 0xff], at + 10);
		if (sized) bytes[at + 16] = sizes;
	});
	return bytes;
};
// A tree room's direct viewer tells its source about its subtree when that changes and every
// TREE_MS, never twice within TREE_GAP.
export const report = (link) => {
	if (!link.tree || !link.direct || !link.reached || link.state !== 'live' || !link.dc
		|| link.dc.readyState !== 'open') return;
	const now = performance.now();
	if (now - link.reportedAt < TREE_GAP) return;
	const bytes = treeBytes(link), key = bytes.join(',');
	if (key === link.reported && now - link.reportedAt < TREE_MS) return;
	try {
		link.dc.send(bytes);
	} catch (e) {
		return;
	}
	link.reported = key;
	link.reportedAt = now;
};
// The highest request among the viewers a tree room's watch serves that ask for the full layer
// (0 with none): a forwarder asks its own source for at least that, so a request climbs the
// tree; its viewers follow the layer it receives.
// A converter answers requests for a plain codec itself (convert.js's `absorbs`), so the most
// it passes up for its viewers is the full layer as sent.
const passedUp = (link) => (absorbs(link) ? ASK_FULL : ASK_STEPPED);
export const wantsFull = (link) => (link.tree ? Math.min(passedUp(link),
	serving(link).reduce((most, peer) => Math.max(most, peer.asked), 0)) : 0);
// The highest form any of those viewers named, asking for the layer or not (ASK_IF): what the
// forwarder's own request is raised to while something wants the layer.
export const namedBelow = (link) => (link.tree ? Math.min(passedUp(link),
	serving(link).reduce((most, peer) => Math.max(most, peer.named), 0)) : 0);
// The strong codecs every viewer this watch serves takes (their requests' ASK_AV1 and ASK_HEVC):
// they are sent whatever it receives, so its own request says no more than these. A converter
// answers for its viewers itself, and passes none of that up.
export const takenBelow = (link) => (!link.tree || absorbs(link) ? STRONG_CODECS
	: serving(link).reduce((set, peer) => set & (peer.takes || 0), STRONG_CODECS));
// A viewer's messages: `[WIRE, LAYER, 0, request]` (state.js's ASK_*; with ASK_IF it names a
// form and asks for nothing; from a viewer this link offered CONVERTS, with the strong codecs it
// takes, ASK_AV1 and ASK_HEVC, kept as `peer.takes`) and, from one this link offered KEYS, its
// ask for a keyframe of the layer it is sent (`askKey`), each at most LAYER_RATE a second,
// and its subtree report at most TREE_RATE a second. Anything else sends it to the relay, and so
// do layer requests past their rate. Reports and keyframe asks past theirs are let go: a viewer
// sends a report every second, and after a network cut everything its channel held back arrives
// at once (eight seconds' reports sent a viewer to the relay the moment its route came back).
const REQUESTS = [0, 1, ASK_PLAIN, ASK_STEPPED, ASK_IF | ASK_PLAIN, ASK_IF | ASK_STEPPED];
export const fromViewer = (link, peer, data) => {
	if (!peer.open) return;
	const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : null;
	const now = performance.now();
	if (now - peer.heardAt > HUSH_MS) peer.backAt = now;
	peer.heardAt = now;
	if (now - peer.window >= 1000) {
		peer.window = now;
		peer.asks = peer.keyAsks = peer.reports = peer.said = 0;
	}
	if (++peer.said > FLOOD) return demote(link, peer);
	if (bytes && heardBelow(link, peer, bytes)) return;
	if (bytes && bytes.length >= 4 && bytes[0] === WIRE
		&& (bytes[1] === TREE || bytes[1] === TREE_WIDE)) {
		if (++peer.reports > TREE_RATE) return;
		const tree = readTree(peer, bytes);
		if (!tree) return demote(link, peer);
		peer.tree = heard(link, peer, tree);
		peer.treeAt = now;
		// When each reported viewer last took more, for `soon`: a costly one never does.
		if (link.role !== 'share') return;
		const took = link.took || (link.took = new Map());
		for (const [id, , , flags] of peer.tree) if (flags & TAKES) took.set(id, now);
		return;
	}
	if (bytes && bytes.length === 4 && bytes[0] === WIRE && bytes[1] === CALL && peer.called
		&& !bytes[2] && !bytes[3]) {
		if (peer.call) callOff(link, peer);
		return;
	}
	if (bytes && bytes.length === 4 && bytes[0] === WIRE && bytes[1] === KEY_ASK
		&& peer.caps & KEYS && !bytes[2] && !bytes[3]) {
		if (++peer.keyAsks <= LAYER_RATE) keyFor(link, peer.layer);
		return;
	}
	if (!bytes || bytes.length !== 4 || bytes[0] !== WIRE || bytes[1] !== LAYER || bytes[2] !== 0
		|| ++peer.asks > LAYER_RATE) return demote(link, peer);
	const takes = bytes[3] >> ASK_TAKES, form = bytes[3] & ((1 << ASK_TAKES) - 1);
	if (!REQUESTS.includes(form) || takes & ~STRONG_CODECS || (takes && !(peer.caps & CONVERTS))) {
		return demote(link, peer);
	}
	peer.takes = takes;
	peer.named = form & ~ASK_IF;
	peer.asked = form & ASK_IF ? 0 : peer.named;
	if (peer.asked === peer.want || link.role !== 'share') return;
	if (!peer.want) unboost(link);
	peer.want = peer.asked;
	refresh(link);
};
// The world layer's and the full layer's bits a second, sound included, as the sharer's worker
// sends them (the worker's `rates`): the world layer's for the size its worker last said
// (WORLD_BITS before it says), the full layer's at its plan's bitrate (half its rung's on the
// strong plan), or its rung's from a plan that does not say, or the world layer's while it
// repeats that layer or has no plan yet.
export const layerBits = (link) => {
	const plan = link.plan, rungs = link.ladder ? link.ladder.rungs : null;
	const world = link.width > 0 && link.height > 0
		? worldBits(link.width, link.height) + SOUND_BITS : WORLD_BITS;
	const rung = plan && !plan.alias && rungs ? rungs[plan.rung] : null;
	if (!rung) return [world, world];
	const bits = plan.bitrate > 0 ? plan.bitrate : rung.bitrate;
	return [world, bits + SOUND_BITS];
};
// Who the sharer named lately, by forwarder: each viewer on its way to it, for PENDING_MS or
// until a report (parents, each reported viewer's source) shows it there, and the order the
// forwarder was last named in, so namings go round-robin.
export const pendingAt = (link, id, now, parents) => {
	const named = link.named ? link.named.get(id) : null;
	if (!named) return 0;
	let count = 0;
	for (const [viewer, until] of named.viewers) {
		if (now < until && parents.get(viewer) !== id) count++;
	}
	return count;
};
export const claim = (link, id, viewer, now) => {
	unboost(link);
	const named = link.named.get(id) || {viewers: new Map()};
	for (const [old, until] of [...named.viewers]) if (now >= until) named.viewers.delete(old);
	named.viewers.set(viewer, now + PENDING_MS);
	named.order = ++link.namings;
	link.named.set(id, named);
};
// Planned moves (the balance spec's Moves and When), each TREE_MS on the sharer's page. First the
// seats' bookkeeping (seats.js's `track`), and a swap seat that has gone on past SWAP_MS ends
// (`bounce`: no move that tick). A viewer left without a codec it takes moves first (cover.js's
// `planCover`, on a gap of its own); of the rest at most one every MOVE_GAP_MS, none that would
// leave a viewer without a codec it takes or put one that takes the stream as sent into a
// conversion (`veto`): an overload move (`overloadMove`) once the sharer is `overloaded`; else a
// rescue (rescue.js's `rescueMove`: a viewer leaves a weak source); else a surplus move, an idle
// seat-holder first (seats.js's `seatSurplus`, then `surplusMove`), even while a choice settles
// or within MOVE_GAP_MS of another move, so the sharer returns to SHARER_FAN_OUT as soon as a
// forwarder has room; else a late viewer's one move (`reliefMove`), or the undoing of one that
// took a viewer a level further, did not help, and left the room worse (`undoMove`); else, while
// the full layer has chunks of its own, none while any viewer's full-screen choice changed in the last
// SETTLE_MS; else a layer move (`layerMove`), a promotion to a free seat (`promoteMove`), an idle
// seat-holder making way for a forwarder (`swapMove`), a peak move (`peakMove`), a lift
// (`liftMove`) or a late cover move (cover.js's `late`, then size.js's), in that order. A layer
// move, a peak move, and a lift never put a viewer that does not take the stream as sent under one
// that does and is fed a conversion (cover.js's `pins`: the late cover move would only take it out
// again), and the last three never put a viewer back under the source a planned move took it from
// within BACK_MS, unless that source has itself moved since (`cameFrom`).
// While other screens are shared too, this one is planned with them (screens.js): the plan is said
// to the other sharers' pages at the end of each tick; no move but an overload, a rescue or a
// cover move puts a viewer under someone whom that takes past one upload over every screen
// (`light`, while nobody waits for a place); a peak move and a lift must pay over every screen
// (`worth`); and a move that can wait (`waits`) gives way to another page's (`agreed`).
// A move with a `kind` is noted (seats.js's `noted`), so a viewer moved off a seat is not
// promoted straight back. The sharer sends the viewer `forward` via its new source then its
// current one, which keeps that pair signaling; via its current one alone to mean the sharer (a
// `via` cannot name it); or, to one of its own direct viewers, via its new source alone.
export const balance = (link) => {
	const now = performance.now();
	if (!link.peers || link.voice || now - (link.balancedAt || -Infinity) < TREE_MS) return;
	link.balancedAt = now;
	// The strong codec the share is in, or held from, for cover.js's `strongOf` to remember.
	if (link.plan && !link.plan.alias && (link.plan.strong || link.plan.plain)) {
		link.strongWas = {codec: strongOf(link, now), at: now};
	}
	settled(link, now);
	const {nodes, branches, deepest} = survey(link, now);
	const seen = link.layerSeen || (link.layerSeen = new Map());
	const moved = link.moved || (link.moved = new Map());
	for (const [id, node] of nodes) {
		const own = node.flags & OWN_FULL ? 1 : 0, last = seen.get(id);
		if (!last) seen.set(id, {own, at: -Infinity, since: now});
		else if (last.own !== own) Object.assign(last, {own, at: now});
	}
	for (const id of [...seen.keys()]) if (!nodes.has(id)) seen.delete(id);
	for (const [id, at] of [...moved]) if (now - at >= STAY_MS) moved.delete(id);
	const cameFrom = link.cameFrom || (link.cameFrom = new Map());
	for (const [id, {at}] of [...cameFrom]) if (now - at >= BACK_MS) cameFrom.delete(id);
	// Who the reports listed lately (one offering again is re-attaching), and which strong
	// codecs each took (cover.js), for `route`.
	const known = link.known || (link.known = new Map());
	const tookSeen = link.tookSeen || (link.tookSeen = new Map());
	for (const [id, node] of nodes) {
		known.set(id, now);
		tookSeen.set(id, {takes: node.takes, at: now});
	}
	for (const [id, at] of [...known]) if (now - at >= STAY_MS) known.delete(id);
	for (const [id, last] of [...tookSeen]) if (now - last.at >= STAY_MS) tookSeen.delete(id);
	for (const id of [...(link.took || new Map()).keys()]) {
		if (!nodes.has(id)) link.took.delete(id);
	}
	for (const [id, until] of [...(link.invited || [])]) if (now >= until) link.invited.delete(id);
	const bits = layerBits(link), layers = !(link.plan && link.plan.alias);
	let sharer = 0;
	for (const branch of branches) sharer += bits[branchNeeds(branch)];
	for (const peer of link.peers.values()) if (!peer.open) sharer += bits[peer.want ? 1 : 0];
	const over = overloaded(link, sharer, now, !shared(link));
	if (!link.named) {
		link.named = new Map();
		link.namings = 0;
	}
	const parents = new Map([...nodes.values()].map((node) => [node.id, node.parent]));
	const room = {link, nodes, branches, deepest, bits, sharer, seen, moved, now, parents};
	boost(link, nodes, now);
	// Who holds a seat idle, who is late, and whether a swap seat has gone on too long: one that
	// has goes to the relay, and the tick plans no move on reports that still show it.
	track(room);
	const bounced = bounce(room);
	// Cover comes first, every tick: whether the room's converters cover everyone that needs
	// H.264 decides what the share's worker hears (`refresh`), and a viewer left without it
	// moves ahead of any other move, with a gap of its own.
	const cover = planCover(room);
	// The sharer's direct viewers that wait on the world layer for a converter (cover.js's
	// SPARE_MS): no surplus to move off (capacity.js's `leaving`), and none that keeps a viewer
	// coming back from the relay waiting (joins.js's `route`), which may be that converter.
	room.waiting = link.sparing = cover.waiting;
	// Whether a picture too large for a stick stays so, or the whole room's shrinks (size.js).
	const sizes = planSize(room, cover);
	// Those the reports say take the layer only with pictures they may skip, in a branch that
	// carries it: a converter above one answers its request itself, so the sharer hears of it
	// here, for the layers of a plan in H.264.
	const stepping = [...nodes.values()].filter((node) => node.more & STEPPED
		&& branchNeeds(node.branch)).length;
	link.covered = cover.covered;
	if (cover.absorb !== !!link.absorb || stepping !== (link.stepping || 0)) {
		link.absorb = cover.absorb;
		link.stepping = stepping;
		refresh(link);
	}
	const say = () => tellScreens(link, nodes, now);
	if (bounced || cover.move) link.next = null;
	if (bounced) return say();
	if (cover.move) {
		issue(room, cover.move);
		return say();
	}
	room.veto = cover.veto;
	// Only a surplus move goes within MOVE_GAP_MS of another (`surplusMove` waits for its own).
	const gap = now - (link.movedAt || -Infinity) < MOVE_GAP_MS;
	if (gap && link.peers.size <= sharerFanOut(link)) return say();
	// A change still settling may bring a better move, which another move first could block.
	const settling = layers && [...seen.values()].some((last) => now - last.at < SETTLE_MS);
	Object.assign(room, loads(room));
	// The calm moves' rooms: a place where the viewer would keep its new source in a conversion
	// (`pins`) counts as vetoed for a layer move, a peak move, and a lift (`kept`), and so does
	// the place a planned move took the viewer from within BACK_MS, while that source is still
	// under the one it was under then, for the last two (`calm`); they go on to their next choice.
	const back = (node, target) => {
		const came = cameFrom.get(node.id), to = target ? target.id : 0;
		return !!came && came.from === to && (!to || (parents.get(to) || 0) === came.above);
	};
	// Only an overload move, a rescue and a cover move, each of a viewer whose picture is bad where
	// it is, put one under a forwarder that takes it on a guess, or a surplus move while the sharer
	// serves past MAX_DIRECT: for the rest (`sure`) that place counts as vetoed, and so does a
	// promotion of one that serves nobody and only guesses it could. Trying a small uplink again
	// and again had moved friends off good places every few minutes (Dec 22).
	const strict = link.peers.size <= maxDirect(link);
	const guess = (node, target) => strict && !!((target ? target.more
		: node.kids.length ? 0 : node.more) & GUESS);
	const sure = {...room, veto: (node, target) => !!(room.veto && room.veto(node, target))
		|| guess(node, target)};
	const light = {...room, veto: (node, target) => sure.veto(node, target)
		|| (strict && !(link.waiting && link.waiting.size) && crowds(room, target))};
	const kept = {...room, veto: (node, target) => light.veto(node, target)
		|| !!(cover.pins && cover.pins(node, target))};
	const calm = {...room, veto: (node, target) => kept.veto(node, target) || back(node, target)
		|| !worth(room, node, target)};
	const late = () => {
		const bars = (node, target) => back(node, target) || crowds(room, target);
		const found = cover.late(bars) || (sizes && sizes(bars));
		return found && !bars(found.node, found.target) ? found : null;
	};
	const soon = gap ? seatSurplus(light) || surplusMove(light)
		: (over ? overloadMove(room) : null) || rescueMove(room) || seatSurplus(light)
			|| surplusMove(light);
	const waits = soon || gap ? null : reliefMove(light) || undoMove(light)
		|| (settling ? null : (layers ? layerMove(kept) : null) || promoteMove(sure)
			|| swapMove(light) || peakMove(calm) || liftMove(calm) || late());
	if (!waits) link.next = null;
	const best = soon || (waits && agreed(link, waits, now) ? waits : null);
	// A late cover move marks its viewer as tried when it is found (cover.js's `send`). One that
	// waits its turn was not: it must come again on the next tick, or it would never be made.
	if (waits && !best && link.coverAt && link.coverAt.get(waits.node.id) === now) {
		link.coverAt.delete(waits.node.id);
	}
	if (best) {
		issue(room, best);
		noted(room, best);
	}
	say();
};
// The reports as the sharer's page reads them: every viewer a node {id, parent, children,
// flags, branch, level, kids, weak, shaky, more, takes, caps, stick, upload} by id, parents before
// their viewers, each direct viewer's `branch` ({want, size, full, slow, peer}) and the deepest
// level. A node is `weak` where nobody should watch through it and `shaky` where it is weak or
// watches through one that is, so nobody is moved under it either. `takes` is the strong codecs
// it takes the full layer in (codecs.js's family bits): its own word (SAID) or its source's
// (TOLD); for a viewer nothing is said of, what its request said if it asks the sharer itself
// for a plain codec, else every strong codec but those the room's list says its browser cannot
// decode (`link.cannot`, by id). `caps` is what its GPU would convert (`entryCaps`), or null, and
// `stick` whether it plays nothing over 1080p.
export const survey = (link, now) => {
	const nodes = new Map(), branches = [], cannot = link.cannot;
	// Every direct viewer weak at once is the sharer's own upload short (as capacity.js's
	// `limited` reads it): then that says nothing of any one of them, and moving one under
	// another is what helps.
	const open = serving(link), all = open.length > 1 && open.every((peer) => weak(peer, now));
	let deepest = 0;
	for (const peer of open) {
		const branch = {want: peer.want ? 1 : 0, size: 0, full: 0, slow: weak(peer, now) && !all,
			peer};
		branches.push(branch);
		for (const entry of peer.tree || [[peer.id, 0, 0, 0]]) {
			const [id, parent, children, flags] = entry, more = entry[4] || 0;
			const up = parent ? nodes.get(parent) : null;
			if (nodes.has(id) || (parent && (!up || up.branch !== branch))) continue;
			const level = up ? up.level + 1 : 1;
			const frail = !!(flags & WEAK) || (!up && branch.slow);
			const takes = more & (SAID | TOLD) ? (entry[5] || 0) & STRONG_CODECS
				: !up && peer.want >= ASK_PLAIN ? peer.takes || 0
					: STRONG_CODECS & ~((cannot && cannot.get(id)) || 0);
			const node = {id, parent, children, flags, branch, level, kids: [], weak: frail,
				shaky: frail || (!!up && up.shaky), more, takes, caps: entryCaps(entry),
				stick: isStick(link, id), work: entryWork(entry),
				upload: uploadNow(link, id, entryUpload(entry), now)};
			nodes.set(id, node);
			if (up) up.kids.push(node);
			branch.size++;
			if (flags & OWN_FULL) branch.full++;
			deepest = Math.max(deepest, level);
		}
	}
	return {nodes, branches, deepest};
};
// Sends a planned move: the viewer hears `forward` via its new source then its current one, via
// its current one alone to mean the sharer, or, a direct viewer, via its new source alone. One
// the sharer `invite`s is taken when it asks, up to MAX_DIRECT (`asked`). Where it took the
// viewer from is kept for BACK_MS (`cameFrom`: its old source's id, 0 for the sharer, and the
// id of the one that source was under, `above`). A cover move says too which conversion it brings
// the viewer to (`place`, cover.js's `begins`).
const issue = (room, {node, target, invite, place}) => {
	const {link, moved, now, parents} = room;
	if (place) begins(room, place);
	const from = node.parent || 0;
	(link.cameFrom || (link.cameFrom = new Map())).set(node.id,
		{from, above: (from && parents.get(from)) || 0, at: now});
	if (target) claim(link, target.id, node.id, now);
	else if (invite) (link.invited || (link.invited = new Map())).set(node.id, now + PENDING_MS);
	link.movedAt = now;
	moved.set(node.id, now);
	const via = target ? [target.id, ...(node.parent ? [node.parent] : [])] : [node.parent];
	outgoing(link, node.id, 'forward', {via});
};
// A branch carries the full layer while its direct viewer gets it or a report in it sets
// OWN_FULL.
export const branchNeeds = (branch) => branch.want || branch.full > 0 ? 1 : 0;
// What a move takes along (a viewer's own viewers): their ids, levels and OWN_FULL flags, and
// the deepest level the rest of the room keeps.
export const subtree = (node, nodes) => {
	const inside = new Set(), stack = [node];
	let height = 0, full = 0, rest = 0;
	while (stack.length) {
		const next = stack.pop();
		inside.add(next.id);
		height = Math.max(height, next.level - node.level + 1);
		if (next.flags & OWN_FULL) full++;
		stack.push(...next.kids);
	}
	for (const other of nodes.values()) {
		if (!inside.has(other.id)) rest = Math.max(rest, other.level);
	}
	return {inside, height, full, rest, size: inside.size};
};
// A layer move: a viewer below the sharer's direct viewers whose report sets MOVABLE, reported
// for SETTLE_MS with its full-screen choice held that long, moves where the room's links
// carrying the full layer fall most, by at least one and, once the plan gives the full layer a
// rate of its own, the room's total by TOTAL_STEP or TOTAL_SHARE of it, without adding a level:
// to a forwarder with room in another branch (one that would start carrying the full layer
// only while its report's bucket holds it), or to a free direct slot below SHARER_FAN_OUT as a
// branch of its own while the sharer's measured upload holds it; never past SHARER_FAN_OUT (the
// sharer's MAX_DIRECT slot is a last resort), so a layer finds its branch
// within the sharer's three. Ties go to the fewest levels, a source watching the viewer's own
// layer (so one left in the wrong branch finds its own), the lower of the sharer's and the new
// source's uploads after it (the higher one first), the shallowest place, the fewest viewers,
// then round-robin. None while the full layer repeats the world layer's chunks (`balance`): a
// move would save nothing.
export const layerMove = (room) => {
	const {link, nodes, deepest, bits, sharer, seen, moved, now, parents, total, veto} = room;
	const rank = (one, other) => other.saves - one.saves || one.levels - other.levels
		|| one.misfit - other.misfit || one.high - other.high || one.low - other.low
		|| one.level - other.level || one.load - other.load || one.order - other.order;
	const gain = bits[1] - bits[0];
	const least = gain > 0 ? Math.max(1, Math.min(TOTAL_STEP, total * TOTAL_SHARE) / gain) : 1;
	let best = null;
	for (const node of nodes.values()) {
		const {at, since} = seen.get(node.id);
		if (node.level < 2 || !(node.flags & MOVABLE) || now - since < SETTLE_MS
			|| now - at < SETTLE_MS || moved.has(node.id)) continue;
		const {height, full, rest, size} = subtree(node, nodes), from = node.branch;
		const stays = (from.want && !from.full) || from.full > full ? 1 : 0;
		const saved = branchNeeds(from) * from.size - stays * (from.size - size);
		const left = sharer + bits[stays] - bits[branchNeeds(from)], own = full ? 1 : 0;
		const places = link.peers.size < sharerFanOut(link) && holds(uploadFor(link), left + bits[own])
			? [{target: null, level: 0, load: 0, order: 0, saves: saved - (full ? size : 0),
				misfit: 0, up: left + bits[own], to: 0}] : [];
		for (const target of nodes.values()) {
			const to = target.branch;
			const load = target.children + pendingAt(link, target.id, now, parents);
			if (to === from || target.shaky || !(target.flags & TAKES) || load >= FAN_OUT
				|| Math.max(rest, target.level + height) > deepest) continue;
			const named = link.named.get(target.id), needs = branchNeeds(to);
			const carries = needs || full ? 1 : 0;
			if (carries > needs && !holds(target.upload, (load + 1) * bits[1])) continue;
			places.push({target, level: target.level, load, order: named ? named.order : 0,
				saves: saved + needs * to.size - carries * (to.size + size),
				misfit: !(target.flags & OWN_FULL) === !full ? 0 : 1,
				up: left + bits[carries] - bits[needs], to: (load + 1) * bits[carries]});
		}
		for (const place of places) {
			place.node = node;
			place.levels = Math.max(rest, place.level + height);
			place.high = Math.max(place.up, place.to);
			place.low = Math.min(place.up, place.to);
			if (place.saves >= least && (!best || rank(place, best) < 0)
				&& !(veto && veto(node, place.target))) best = place;
		}
	}
	return best;
};
// A peak move, once no layer move is due: a viewer reported for SETTLE_MS whose source has the
// room's highest share of its capacity (`loads`), more than one upload is taken to carry
// (NOMINAL: below it nobody is short of anything), moves to a forwarder with room, or one below
// the direct viewers to a free direct slot below SHARER_FAN_OUT the sharer's measured upload
// holds, taking its own viewers along, where every link it moves keeps its bits a second and
// the room's peak share falls by SHARE_STEP or more without adding a level. A direct viewer
// moves only when its report sets DIRECT_MOVE and the sharer serves more than SHARER_FAN_OUT
// (its own slots come first), a deeper one when it sets MOVABLE. Direct viewers that wait for a
// converter (`waiting`) do not count towards that while the sharer's upload carries them: they go
// under one again within SPARE_MS, and a move away for their sake would be undone just after.
// Ties go to the lowest peak after it, the new source's lowest share after it (so forwarders
// fill evenly), the shallowest, the fewest viewers, then round-robin.
export const peakMove = (room) => {
	const {link, nodes, deepest, bits, sharer, seen, moved, now, parents, up, weight, veto,
		waiting} = room;
	const share = (id, value) => value * weight.get(id);
	const top = [...up].map(([id, value]) => [id, share(id, value)])
		.sort((one, other) => other[1] - one[1]).slice(0, 3), peak = top[0][1];
	if (peak <= NOMINAL) return null;
	const rank = (one, other) => one.peak - other.peak || one.to - other.to
		|| one.level - other.level || one.load - other.load || one.order - other.order;
	const passing = waiting && holds(uploadFor(link), sharer) && !crowded(link, 0, sharer)
		? waiting.size : 0;
	let best = null;
	for (const node of nodes.values()) {
		const from = node.branch, rate = bits[branchNeeds(from)];
		if (!(node.flags & (node.level < 2 ? DIRECT_MOVE : MOVABLE)) || moved.has(node.id)
			|| (node.level < 2 && link.peers.size - passing <= sharerFanOut(link))
			|| now - seen.get(node.id).since < SETTLE_MS
			|| share(node.parent, up.get(node.parent)) !== peak) continue;
		const {inside, height, full, rest} = subtree(node, nodes);
		const stays = (from.want && !from.full) || from.full > full ? 1 : 0;
		if (node.level > 1 && bits[stays] !== rate) continue;
		const places = node.level > 1 && link.peers.size < sharerFanOut(link)
			&& holds(uploadFor(link), sharer + rate)
			? [{target: null, id: 0, level: 0, load: 0, order: 0, carries: full ? 1 : 0}] : [];
		for (const target of nodes.values()) {
			const load = target.children + pendingAt(link, target.id, now, parents);
			const needs = branchNeeds(target.branch);
			if (inside.has(target.id) || target.id === node.parent || target.shaky
				|| !(target.flags & TAKES) || load >= FAN_OUT || bits[needs] !== rate) continue;
			const named = link.named.get(target.id);
			places.push({target, id: target.id, level: target.level, load,
				order: named ? named.order : 0, carries: needs || full ? 1 : 0});
		}
		for (const place of places) {
			if (bits[place.carries] !== rate || Math.max(rest, place.level + height) > deepest
				|| (veto && veto(node, place.target))) continue;
			const other = top.find(([id]) => id !== node.parent && id !== place.id);
			place.node = node;
			place.to = share(place.id, up.get(place.id) + rate);
			place.peak = Math.max(share(node.parent, up.get(node.parent) - rate), place.to,
				other ? other[1] : 0);
			if (place.peak <= peak - SHARE_STEP * NOMINAL && (!best || rank(place, best) < 0)) {
				best = place;
			}
		}
	}
	return best;
};
// Whether the sharer takes a viewer without weighing it (`route`), up to MAX_DIRECT: one a
// planned move sent here (`issue`), or one a move sent away less than MOVE_GAP_MS ago that comes
// back, as its new source did not take it. Its copy went out until a moment ago, and a sharer
// moving viewers off is one whose upload `route` finds too small for that copy: it answered the
// relay, which takes the same copy over the same upload, later (Dec 22).
export const expected = (link, from) => {
	const invited = !!link.invited && link.invited.delete(from);
	const left = link.cameFrom ? link.cameFrom.get(from) : null;
	const back = !!left && !left.from && performance.now() - left.at < MOVE_GAP_MS;
	return (invited || back) && link.peers.size < maxDirect(link);
};
// A source's answer to a viewer's ask: a sharer accepts one it expects (`expected`) or `route`
// sends direct, holding one it says to wait (`waiting`) and routing it again each tick
// (`upkeep`); a forwarder accepts while `accepting`; a direct viewer, once its own stream is
// live. A `blind` viewer cannot reach this source and is only told where else to go. An accepted
// viewer opens the stream's channel on the connection the two share (`attach`), which this side
// starts meanwhile.
export const asked = (link, from, blind, held) => {
	// A repeat ask replaces the viewer's old channel, or its held ask.
	dropPeer(link, from);
	if (link.waiting) link.waiting.delete(from);
	const sharing = link.role === 'share';
	const able = sharing ? !!link.worker : link.reached && link.state === 'live';
	if (!rtc || !able || refusing(link, from)
		|| (link.state !== 'connecting' && link.state !== 'live')) {
		return outgoing(link, from, 'relay', {});
	}
	// A pair this side knows cannot connect is as far away as one the viewer says so of.
	const far = !!blind || !reachable(from);
	if (sharing) {
		unboost(link);
		const back = !!(link.returning && link.returning.has(from));
		const waited = held ? performance.now() - held.at : 0;
		const way = !link.voice && checking() && waited < CHECK_MS ? 'wait'
			: !far && expected(link, from) ? 'direct' : route(link, from, waited, back, far);
		if (way !== 'wait' && back) link.returning.delete(from);
		if (way === 'wait') {
			const waiting = link.waiting || (link.waiting = new Map());
			waiting.set(from, held || {at: performance.now(), blind: !!blind});
			return;
		}
		if (way === 'relay') return outgoing(link, from, 'relay', {});
		if (way !== 'direct') return outgoing(link, from, 'forward', {via: way});
	} else if (far || !accepting(link)) {
		return outgoing(link, from, 'relay', {});
	}
	link.peers.set(from, {id: from, dc: null, open: false, demoted: false, want: 0, layer: 0,
		waitingKey: true, skip: true, draining: false, burst: 0, slow: 0, window: 0, asks: 0,
		keyAsks: 0, reports: 0, said: 0, heardAt: -Infinity, backAt: -Infinity, asked: 0, named: 0,
		tree: null, since: performance.now(), ready: 0});
	ensure(from);
	outgoing(link, from, 'accept', {});
};
// The channel a viewer this link accepted opened for the stream; false for anyone else's. It
// says `open` in the `datachannel` event before it can carry anything, and Chromium drops sends
// made then without a word: so nothing is sent until the viewer speaks (its hello, `join`), which
// admits it, or, from a page that says nothing first, until `upkeep` admits it ADMIT_MS after
// the channel opened (`ready`).
export const attach = (id, from, dc) => {
	const link = links.get(id), peer = link && link.peers ? link.peers.get(from) : null;
	if (!peer || peer.dc || peer.demoted) return false;
	const current = () => link.peers.get(from) === peer;
	peer.dc = dc;
	dc.binaryType = 'arraybuffer';
	dc.onopen = () => {
		if (current() && !peer.demoted && !peer.open && !peer.ready) peer.ready = performance.now();
	};
	dc.onmessage = (message) => {
		if (!current()) return;
		if (!peer.demoted && !peer.open) admit(link, peer);
		if (current() && peer.open) fromViewer(link, peer, message.data);
	};
	dc.onclose = () => { if (current()) dropPeer(link, from); };
	if (dc.readyState === 'open') dc.onopen();
	return true;
};
// The sound lane a viewer of this link opened beside its stream's channel (lane.js); false for
// anyone this link does not serve.
export const attachSound = (id, from, dc) => {
	const link = links.get(id), peer = link && link.peers ? link.peers.get(from) : null;
	return !!peer && !!peer.dc && attachLane(link, peer, dc);
};
// The picture lane a viewer of this link opened beside its stream's channel (pictures.js); false
// for anyone this link does not serve.
export const attachPictures = (id, from, dc) => {
	const link = links.get(id), peer = link && link.peers ? link.peers.get(from) : null;
	return !!peer && !!peer.dc && attachPics(link, peer, dc);
};
// Each tick: a viewer whose channel opened ADMIT_MS ago and said nothing (a page from before
// the hello) is admitted, viewers whose channel never opened are let go (their own side gives up
// sooner), held asks are routed again (`asked`), a returning viewer's only once no joiner's is
// held, the upload is measured (`meter`), and a forwarder past SAFE sheds a viewer (`shed`).
export const upkeep = (link) => {
	if (!link.peers) return;
	const now = performance.now();
	for (const peer of [...link.peers.values()]) {
		if (peer.open || peer.demoted) continue;
		if (peer.ready && peer.dc && peer.dc.readyState === 'open' && now - peer.ready >= ADMIT_MS) {
			admit(link, peer);
		} else if (now - peer.since > CONNECT_MS) dropPeer(link, peer.id);
	}
	const back = link.returning || new Map(), held = [...(link.waiting || [])];
	const joining = held.some(([id]) => !back.has(id));
	for (const [id, offer] of held) {
		if (back.has(id) && now - offer.at > RETURN_MS) {
			link.waiting.delete(id);
			back.delete(id);
		} else if (!joining || !back.has(id)) {
			asked(link, id, offer.blind, offer);
		}
	}
	meter(link);
	shed(link);
};
// A watch's viewers hear why before their channels close: its stream `ended`, or it let them
// go and they move.
export const closeDirect = (link, ended) => {
	if (link.waiting) link.waiting.clear();
	if (link.returning) link.returning.clear();
	if (link.peers) {
		const watching = link.role === 'watch';
		for (const id of [...link.peers.keys()]) {
			const peer = link.peers.get(id);
			if (watching && peer && peer.open) {
				// A stream that ended ends behind its last pictures.
				if (!ended) letGo(link, peer);
				else deliver(link, peer, control(LEAVE, 1));
			}
			dropPeer(link, id, watching ? LEAVE_MS : 0);
		}
	}
	closeScreens(link);
	stopConvert(link);
	release(link.dc);
	link.dc = null;
	link.attempt = 0;
	if (link.role === 'watch') {
		closeLane(link);
		closePics(link);
		hangUp(link);
	}
};

// Whether a watch takes no viewers of its own (`accepting`). One that becomes a leaf (the
// bandwidth saver) while it passes the stream on lets every viewer it serves go at once, as
// `shed` lets one go: LEAVE, then its channel closes, and each moves to another source keeping
// its picture, rather than waiting for the sharer to move them. One accepted whose channel has
// not opened yet is told `relay`, which sends it on to its next forwarder at once. Its own
// stream carries on.
export const becomeLeaf = (link, leaf) => {
	const was = !!link.leaf;
	link.leaf = leaf;
	if (!leaf || was || link.role !== 'watch' || !link.peers) return;
	for (const peer of [...link.peers.values()]) {
		if (peer.open) {
			letGo(link, peer);
			continue;
		}
		if (!peer.demoted) outgoing(link, peer.id, 'relay', {});
		dropPeer(link, peer.id);
	}
};
// The sharer closing a channel that formed ends its stream; a route that never formed is
// `unreachable`, and a sharer that turned the viewer away says `relay`.
export const settle = (link, outcome) => {
	if (links.get(link.id) !== link || (link.state !== 'connecting' && link.state !== 'live')) return;
	if (outcome === 'ended') link.state = 'ended';
	else fail(link, outcome);
	decoders(link);
	closeDirect(link, outcome === 'ended');
};
// A live watch's source went away: a forwarder (`left`), or the source it was moving to
// (`relay` or `unreachable`). The watch keeps its picture, sound and viewers (`orphan`) while
// streams.js finds it another source (`reattach`); a sharer's direct viewer settles. `attempt`
// names the ask it is about: one the link has since replaced is ignored.
export const lost = (link, attempt, outcome) => {
	if (!attempt || link.attempt !== attempt || links.get(link.id) !== link) return;
	if (link.state === 'live' && (link.forwarded || !link.reached || link.orphan)) {
		orphan(link, outcome === 'relay' ? 'relay' : link.reached ? 'left' : 'unreachable');
	} else settle(link, outcome);
};
// `reason`: left, stall, hold, relay or unreachable.
export const orphan = (link, reason) => {
	const dc = link.dc;
	Object.assign(link, {orphan: reason, dc: null, attempt: 0, reached: false, parts: null});
	release(dc);
	closeLane(link);
	closePics(link);
	hangUp(link);
	flushSounds(link);
	guard(link);
};
let attempts = 0;
// Asks the link's source (`sharer`) for the stream; its `accept` opens the channel (`join`).
// Where the pair's connection cannot be tried now the ask is `blind`: a sharer may still name
// forwarders, but there is nothing to ask of a forwarder, and the call is false.
export const request = (link) => {
	const to = link.sharer, blind = !reachable(to);
	if (blind && link.forwarded) return false;
	Object.assign(link, {attempt: ++attempts, answered: false, reached: false, blind});
	outgoing(link, to, 'ask', blind ? {blind: true} : {});
	return true;
};
// Opens the stream's ordered channel to the source that accepted this link; false where the
// pair's connection cannot be tried after all.
export const join = (link) => {
	const dc = open(link.sharer, link.stream), attempt = link.attempt;
	if (!dc) return false;
	const current = () => link.dc === dc && links.get(link.id) === link;
	link.dc = dc;
	// The viewer speaks first: the source sends nothing on a new channel until it hears this
	// (`attach`). It is a request for the world layer, which a source from before it takes as one
	// (any other message there would send this viewer to the relay); `ask` still sends the real
	// request once accepted, so `link.asked` stays 0.
	dc.onopen = () => {
		if (!current()) return;
		link.reached = true;
		try {
			dc.send(new Uint8Array([WIRE, LAYER, 0, ASK_WORLD]));
		} catch (e) { /* closing: the link settles */ }
	};
	dc.onmessage = (event) => {
		if (current() && event.data instanceof ArrayBuffer) arrived(link, new Uint8Array(event.data));
	};
	dc.onclose = () => {
		if (current()) lost(link, attempt, link.reached ? 'ended' : 'unreachable');
	};
	if (dc.readyState === 'open') dc.onopen();
	return true;
};
// A direct watch of `sharer`, or of a viewer it named (`forwarded`). `options.stream` names
// the stream, as its channel's label.
export const direct = (sharer, forwarded, options) => {
	const link = watcher(options), now = performance.now();
	Object.assign(link, {direct: true, sharer, stream: String((options && options.stream) || ''),
		outbox: [], dc: null, attempt: 0, blind: false, answered: false, reached: false,
		peers: new Map(), refused: new Map(),
		layers: [layerState(), layerState(), layerState()], told: [0, 0, 0, 0], directBytes: 0,
		upstream: 0, conv: null,
		tree: false, leaf: false, reported: '', reportedAt: -Infinity, forwarded: !!forwarded,
		orphan: '', heardAt: now, tickedAt: now, holdSince: 0, heldAt: -Infinity, beats: false,
		heard: -Infinity, shownStamp: -Infinity, replay: null});
	if (!supported || !rtc) fail(link, 'unsupported');
	else if (!request(link)) fail(link, 'unreachable');
	// What this page's GPU could convert for the viewers it comes to serve, asked once.
	if (!link.voice) probe();
	return link.id;
};
export const tell = (link, bytes) => {
	for (const peer of serving(link)) deliver(link, peer, bytes);
};
// The sharer's heartbeat to its direct viewers, with each status report from its worker.
export const beat = (link) => tell(link, BEAT_BYTES);
// A message from this watch's source: a control message, or the stream, which it opens and
// passes on to the viewers it serves. The first from a source it moved to ends the move; its
// viewers hear HOLD before that source's replay from its keyframe, so they skip it too. Timing
// messages never count as hearing the stream.
export const arrived = (link, bytes) => {
	if (heardAbove(link, bytes)) return;
	const now = performance.now();
	link.heardAt = now;
	if (bytes.length === 4 && bytes[0] === WIRE && bytes[1] >= BEAT && bytes[1] <= HOLD) {
		return signalled(link, bytes[1], bytes[3]);
	}
	if (bytes.length === 4 && bytes[0] === WIRE && bytes[1] === CALL) return called(link, bytes[3]);
	if (link.orphan === 'moving') {
		link.orphan = '';
		guard(link);
		tell(link, HOLD_BYTES);
		link.heldAt = now;
	}
	if (bytes.length >= 3 && bytes[0] === WIRE && bytes[1] >= CONFIG && bytes[1] <= AUDIO) {
		link.holdSince = 0;
	}
	// Sound sent on the stream's channel before the lane opened, coming after the lane's own, or
	// before the voice came on call audio; pictures sent on it before the picture lane carried
	// them; a configuration sent on it before one numbered for both channels (pictures.js), and
	// one of those that came on the picture lane first.
	if (bytes.length >= 3 && bytes[1] === AUDIO && (laneCarries(link) || link.call)) return;
	if (bytes.length >= 3 && bytes[1] === VIDEO && picsCarry(link)) return;
	if (bytes.length >= 3 && bytes[1] === CONFIG && staleConfig(link)) return;
	if (bytes.length >= 3 && bytes[1] === PICS) {
		const entry = unwrap(bytes);
		if (!entry || entry[1][1] !== CONFIG || !freshConfig(link, entry[0])) return;
		bytes = entry[1];
	}
	receive(link, bytes);
	fanout(link, bytes);
	flushSounds(link);
};
// A word that came on a lane: LEAVE, ahead of what waits on the stream's channel (`letGo`).
const onLane = (link, bytes) => {
	if (bytes[1] === LEAVE) signalled(link, LEAVE, bytes[3]);
};
// A message that came on the picture lane (pictures.js), after `lost` the source gave up: as one
// that came on the stream's channel, put together apart from it. A message given up leaves this
// watch's picture broken: it drops what it has of it and waits for a keyframe, asking for one,
// and a forwarder's own viewers of that layer wait for the keyframe too, rather than decoding
// pictures that refer to the one lost.
export const picsArrived = (link, bytes, now, lost, number) => {
	if (links.get(link.id) !== link) return;
	link.heardAt = now;
	if (isWord(bytes)) return onLane(link, bytes);
	link.holdSince = 0;
	if (lost > 0) {
		link.picsHold.parts = null;
		link.needKey = true;
		link.picsLost = (link.picsLost || 0) + lost;
		const layer = link.layers && link.layers[link.upstream || 0];
		if (layer) clearLayer(layer);
		for (const peer of serving(link)) {
			if (peer.layer === (link.upstream || 0)) peer.waitingKey = peer.skip = true;
		}
		askKey(link);
	}
	if (bytes[1] === CONFIG && !freshConfig(link, number)) return;
	receive(link, bytes, link.picsHold);
	fanout(link, bytes);
	flushSounds(link);
};
// A sound that came on the lane (lane.js), after `lost` that never came: as one that came on
// the stream's channel, opened in turn and passed on.
export const laneArrived = (link, bytes, now, lost) => {
	if (links.get(link.id) !== link) return;
	link.heardAt = now;
	if (isWord(bytes)) return onLane(link, bytes);
	link.holdSince = 0;
	if (link.call) return;
	receiveWhole(link, bytes, lost);
	fanout(link, bytes, undefined, lost);
};
// The voice this watch hears now comes on call audio (1), or no longer does (0). One it cannot
// hear there, from a call that opened nothing within CALL_WAIT_MS (`watchDirect`), goes back to
// the stream's channel and stays there: the source hears CALL 0. A call that comes before the
// page's sound clock runs waits for it (`callWaiting`, taken up by `watchDirect`), since nothing
// plays without the clock on the stream either: Firefox starts it a moment after the click that
// joined, and a join straight from a link has none before its first click. A voice already
// talking has called by then.
const called = (link, on) => {
	link.callWaiting = false;
	if (!on) return hangUp(link);
	if (!link.voice || link.call || link.callRefused) return;
	if (!running()) {
		link.callWaiting = true;
		return;
	}
	if (!hear(link, voiceWith(link.sharer), outlet)) refuseCall(link);
};
const refuseCall = (link) => {
	hangUp(link);
	link.callRefused = true;
	try {
		if (link.dc && link.dc.readyState === 'open') link.dc.send(CALL_OFF);
	} catch (e) { /* closing: the link settles */ }
};
// BEAT reaches the viewers this watch serves while its own stream is whole; HOLD makes them
// wait with it; LEAVE moves a forwarded watch, or ends it with its source's stream. A forwarded
// watch still connecting tries its next forwarder at once.
export const signalled = (link, kind, value) => {
	const now = performance.now();
	if (kind === BEAT) {
		link.beats = true;
		link.holdSince = 0;
		if (!link.orphan) tell(link, BEAT_BYTES);
	} else if (kind === HOLD) {
		if (!link.holdSince) link.holdSince = now;
		guard(link);
		tell(link, HOLD_BYTES);
		link.heldAt = now;
	} else if (value === 1) {
		settle(link, 'ended');
	} else if (link.forwarded && link.state === 'live') {
		orphan(link, 'left');
	} else if (link.forwarded) {
		settle(link, 'unreachable');
	}
};
// Each tick: a forwarded watch whose stream went silent after beats (SILENT_MS), or that its
// source held past HOLD_MS, moves (`stall`, `hold`), and the viewers of a watch that is moving,
// held or quiet hear HOLD every BEAT_MS. A page that stopped ticking (a hidden tab) counts none
// of the gap as silence.
export const watchDirect = (link) => {
	const now = performance.now();
	if (now - link.tickedAt > QUIET_MS) link.heardAt = Math.max(link.heardAt, now);
	link.tickedAt = now;
	if (link.state === 'live' && link.forwarded && link.reached && !link.orphan) {
		if (link.holdSince && now - link.holdSince > HOLD_MS) orphan(link, 'hold');
		else if (link.beats && now - link.heardAt > SILENT_MS) orphan(link, 'stall');
	}
	const quiet = link.beats && now - link.heardAt > QUIET_MS;
	if (serving(link).length && now - link.heldAt >= BEAT_MS
		&& (link.orphan || link.holdSince || quiet)) {
		link.heldAt = now;
		tell(link, HOLD_BYTES);
	}
	laneTick(link, !!(link.caps & APART), now, laneArrived);
	picsTick(link, !!(link.caps2 & PICTURES), now, picsArrived);
	if (link.callWaiting && running()) called(link, 1);
	if (callTick(link, now)) refuseCall(link);
	convertTick(link, now);
};
// Moves a live direct watch to `peer`, the sharer or a forwarder, keeping its picture, sound and
// viewers: `orphan` is `moving` until the new source's first message. False for a peer this
// watch serves, directly or below, which would make a loop.
export const reattach = (id, peer, forwarded) => {
	const link = links.get(id);
	if (!link || !link.direct || link.state !== 'live' || !rtc) return false;
	for (const served of link.peers.values()) {
		if (served.id === peer || (served.tree || []).some((entry) => entry[0] === peer)) {
			return false;
		}
	}
	const dc = link.dc;
	Object.assign(link, {dc: null, sharer: peer, forwarded: !!forwarded, reached: false,
		parts: null, accepted: false, caps: 0, asked: 0, askedAt: -1e9, holdSince: 0, beats: false,
		strongIn: false, plainIn: false, plainAt: 0,
		reported: '', reportedAt: -Infinity, heardAt: performance.now(), orphan: 'moving'});
	release(dc);
	closeLane(link);
	closePics(link);
	flushSounds(link);
	guard(link);
	if (!request(link)) orphan(link, 'unreachable');
	return true;
};
// For GUARD_MS after a move, the sound and pictures the new source replays from its keyframe
// are skipped up to where this watch had got, so nothing plays twice or steps back.
export const guard = (link) => {
	const old = link.replay || {heard: -Infinity, shown: -Infinity};
	link.replay = {heard: Math.max(old.heard, link.heard), until: performance.now() + GUARD_MS,
		shown: Math.max(old.shown, link.shownStamp)};
};
// Whether `stamp` (seconds, on the sharer's clock) was already played (`heard`) or `shown`;
// the first past it ends that side's guard.
export const replayed = (link, name, stamp) => {
	if (!link.replay) return false;
	if (performance.now() > link.replay.until) {
		link.replay = null;
		return false;
	}
	if (stamp <= link.replay[name] + 1e-3) return true;
	link.replay[name] = -Infinity;
	return false;
};
// A viewer's signal to this link as its source: a share's, or a forwarder's. A held ask ends
// with `end`. A share's viewer says `relay` before it asks to come back from the relay
// (return.js), for `route`.
export const serve = (link, from, kind, payload) => {
	if (kind === 'ask') asked(link, from, payload.blind === true);
	else if (kind === 'relay' && link.role === 'share') {
		const back = link.returning || (link.returning = new Map());
		if (back.size < SIGNALS) back.set(from, performance.now());
	} else if (kind === 'end') {
		dropPeer(link, from);
		if (link.waiting) link.waiting.delete(from);
		if (link.returning) link.returning.delete(from);
	}
};
export const inbound = (id, from, kind, body) => {
	const link = links.get(id);
	if (!link || !link.outbox) return;
	const payload = body && typeof body === 'object' ? body : {};
	if (link.role === 'share') return serve(link, from, kind, payload);
	if (!link.direct) return;
	if (from !== link.sharer) return serve(link, from, kind, payload);
	const attempt = link.attempt;
	if (!attempt) return;
	if (kind === 'accept' && !link.answered) {
		link.answered = true;
		if (!join(link)) lost(link, attempt, 'unreachable');
	} else if (kind === 'relay' || kind === 'end') {
		lost(link, attempt, kind === 'relay' ? 'relay' : 'ended');
	}
};
export const signals = (id) => {
	const link = links.get(id);
	if (!link || !link.outbox || !link.outbox.length) return [];
	const out = link.outbox;
	link.outbox = [];
	return out;
};
