// Voices on the browser's own call audio. A microphone's share goes straight to each listener
// (direct.js's VOICE_DIRECT), and where both pages can, it rides WebRTC's audio path (RTP) on
// the pair's connection rather than a data channel: the browser encodes it as Opus with its own
// loss cover (in-band FEC), sends it unreliably, and plays it through a jitter buffer that
// conceals what is lost. A data channel resends what is lost, and after a cut its sends wait on
// SCTP's resend timer: a voice came back up to 3 s after the network did, where call audio
// comes back at once (measured Dec 21, /mnt/project-files/voice-cutouts/).
//
// Every pair connection offers one audio transceiver, sending and receiving, in its first offer
// (peers.js): it carries this page's voice to that member on its sender and theirs to this page
// on its receiver. Only a page that can seal and open what it carries offers or accepts one
// (`able`); a page from before it answers receive-only, so the pair is `callable` only where
// both pages are new. Every packet is sealed in `call.worker.js` with the talker's share keys,
// as everything on the stream is: the server that passes the handshake never hears a voice.
//
// The talker's share still runs its own encoder, for the relay and for listeners the call does
// not reach; a listener on the call hears that voice only from its receiver (direct.js's
// `callOn`, `hear`).

import {links, running} from './state.js';

// The relay wire's kind for the call, between a voice's source and its listener:
// `[WIRE, CALL, 0, 1]` from the source, after ACCEPTED, says the voice now comes on call audio;
// `[WIRE, CALL, 0, 0]` from the listener says it heard nothing there and wants it back on the
// stream, and from the source that the call ended. Only ever sent where the pair is callable.
export const CALL = 17;
// A listener that opened nothing from the call this long after it was told of it goes back to
// the stream.
export const CALL_WAIT_MS = 3000;
// The bitrate a call's Opus is held to, as a voice's own encoder (share.js's VOICE_BITRATE):
// Chromium's own choice is 32 kbps, and the browser still lowers it when the route is short.
export const CALL_BITS = 64000;
// The sender's tag (one voice per member) and each receiver's (whose voice it is).
export const SAY = 'say';
export const heardFrom = (id) => `from:${id}`;

// Whether this page can carry a voice on call audio: it seals each packet in a worker
// (RTCRtpScriptTransform). For the tests, `window.__hywtMediaNoCall` makes a page as one from
// before it.
export const able = () => typeof RTCRtpScriptTransform === 'function'
	&& typeof RTCRtpSender === 'function' && 'transform' in RTCRtpSender.prototype
	&& !globalThis.__hywtMediaNoCall;

let worker = null;
const keys = new Map(), counts = new Map(), saying = new WeakMap();
const sealer = () => {
	if (worker) return worker;
	worker = new Worker(new URL('./call.worker.js', import.meta.url), {type: 'module'});
	worker.onmessage = (event) => {
		const data = event.data || {};
		if (data.type === 'count') counts.set(data.tag, {opened: data.opened, unopened: data.unopened});
	};
	for (const [tag, held] of keys) worker.postMessage({type: 'keys', tag, ...held});
	return worker;
};
// Seals what the sender sends and opens what the receiver gets, from member `id`.
const fit = (transceiver, id) => {
	const sealing = sealer();
	transceiver.sender.transform = new RTCRtpScriptTransform(sealing, {side: 'send', tag: SAY});
	transceiver.receiver.transform = new RTCRtpScriptTransform(sealing,
		{side: 'receive', tag: heardFrom(id)});
};
// The offerer's transceiver for member `id`, made before its first offer; null where this page
// cannot carry a call.
export const offerVoice = (pc, id) => {
	if (!able()) return null;
	try {
		const transceiver = pc.addTransceiver('audio', {direction: 'sendrecv'});
		fit(transceiver, id);
		return transceiver;
	} catch (e) {
		return null;
	}
};
// The answerer's: the offer's audio transceiver, made to send too, before the answer; null where
// the offer had none (a page from before it) or this page cannot carry a call.
export const answerVoice = (pc, id) => {
	if (!able()) return null;
	const transceiver = pc.getTransceivers().find((each) => each.receiver.track
		&& each.receiver.track.kind === 'audio' && each.currentDirection !== 'stopped');
	if (!transceiver) return null;
	try {
		transceiver.direction = 'sendrecv';
		fit(transceiver, id);
		return transceiver;
	} catch (e) {
		return null;
	}
};
// Whether a negotiated transceiver carries a voice both ways: both pages offered or accepted it.
export const callable = (transceiver) => !!transceiver
	&& transceiver.currentDirection === 'sendrecv';
// The keys a voice is sealed with (`SAY`, with the newest one's id, and whether that is `fresh`)
// or opened with.
export const callKeys = (tag, list, current, fresh, cut) => {
	const held = {list: Array.isArray(list) ? list : [], current, fresh};
	if (cut !== undefined) held.cut = cut;
	keys.set(tag, held);
	if (worker) worker.postMessage({type: 'keys', tag, ...held});
};
// A new list of secrets (`cut`): every voice's keys go at once, until its own come.
export const dropCallKeys = (cut) => {
	for (const tag of [...keys.keys()]) {
		if (tag === SAY) callKeys(tag, [], 0, false, cut);
		else callKeys(tag, [], undefined, undefined, cut);
	}
};
// How many packets of member `id`'s voice this page opened and could not open, so far.
export const callCount = (id) => counts.get(heardFrom(id)) || {opened: 0, unopened: 0};
// Puts `track` on a pair's sender, or takes `track` off it (`quiet`) unless another was put on
// since: the sender is the pair's, so a share that ended never silences the one after it.
export const speak = (transceiver, track) => {
	if (saying.get(transceiver) === track) return;
	saying.set(transceiver, track);
	const sender = transceiver.sender;
	sender.replaceTrack(track).catch(() => { /* the connection closed */ });
	if (!track) return;
	try {
		const wanted = sender.getParameters();
		const [first] = wanted.encodings || [];
		if (!first || first.maxBitrate === CALL_BITS) return;
		first.maxBitrate = CALL_BITS;
		sender.setParameters(wanted).catch(() => { /* the browser's own rate stays */ });
	} catch (e) { /* the browser's own rate stays */ }
};
export const quiet = (transceiver, track) => {
	if (transceiver && saying.get(transceiver) === track) speak(transceiver, null);
};

// A voice share's sound as a track for its senders, from the same node its encoder taps
// (capture.js's `source`, which stays while the microphone or its noise cancelling changes),
// made the first time a listener is called; null where the sound clock is not running.
export const callTrack = (link) => {
	if (link.callTrack) return link.callTrack.readyState === 'live' ? link.callTrack : null;
	const ctx = running(), source = link.item && link.item.source;
	if (!ctx || !source || typeof ctx.createMediaStreamDestination !== 'function') return null;
	try {
		const out = ctx.createMediaStreamDestination();
		out.channelCount = 1;
		source.connect(out);
		link.callOut = out;
		link.callTrack = out.stream.getAudioTracks()[0] || null;
	} catch (e) {
		return null;
	}
	if (link.callTrack) link.callTrack.enabled = !link.muted;
	return link.callTrack;
};
// A share that ended lets its track go.
export const endTrack = (link) => {
	if (link.callOut) {
		try { link.item.source.disconnect(link.callOut); } catch (e) { /* already gone */ }
	}
	if (link.callTrack) link.callTrack.stop();
	link.callOut = null;
};

// A listener starts hearing member `link.sharer`'s voice from the pair's receiver: through a
// muted element, which Chromium needs before Web Audio hears a remote track, into the same
// measure and volume the stream's sound goes through. Another watch of the same voice (one
// being replaced) stops hearing it there first, so it is never heard twice.
export const hear = (link, transceiver, outlet) => {
	const ctx = running();
	if (!ctx || !callable(transceiver) || !transceiver.receiver.track) return false;
	for (const other of links.values()) {
		if (other !== link && other.call && other.sharer === link.sharer) hangUp(other);
	}
	let source, el;
	try {
		const stream = new MediaStream([transceiver.receiver.track]);
		el = new Audio();
		el.muted = true;
		el.srcObject = stream;
		el.play().catch(() => { /* muted: the page may play it */ });
		source = ctx.createMediaStreamSource(stream);
		source.connect(outlet(link, ctx));
	} catch (e) {
		if (el) el.srcObject = null;
		return false;
	}
	const count = callCount(link.sharer);
	link.call = {transceiver, el, source, since: performance.now(), opened: count.opened,
		unopened: count.unopened, flowing: false};
	link.rtp = transceiver.receiver;
	return true;
};
// Each tick: what the call opened counts as the watch's sound (and what it could not, as the
// stream's unopened bodies do, so a missing key is asked for again). True when a call that
// opened nothing within CALL_WAIT_MS should go back to the stream.
export const callTick = (link, now) => {
	const call = link.call;
	if (!call) return false;
	const count = callCount(link.sharer);
	const opened = count.opened - call.opened, unopened = count.unopened - call.unopened;
	call.opened = count.opened;
	call.unopened = count.unopened;
	if (opened > 0) {
		link.audio += opened;
		call.flowing = true;
	}
	if (unopened > 0) link.unopened += unopened;
	return !call.flowing && now - call.since > CALL_WAIT_MS;
};
// A listener stops hearing the call.
export const hangUp = (link) => {
	const call = link.call;
	if (!call) return;
	link.call = null;
	link.rtp = null;
	try { call.source.disconnect(); } catch (e) { /* already gone */ }
	call.el.pause();
	call.el.srcObject = null;
};
