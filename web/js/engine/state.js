// What every part of the streaming engine shares: the relay wire's constants, the playback
// tuning, the table of links, and the clocks.
// Ported from Untitled Friends Game (scripts/media/web_media_link.gd).

import {audioContext, steady} from './audio.js';

const subtle = typeof crypto === 'object' && crypto.subtle
	&& typeof crypto.subtle.encrypt === 'function';
// Whether this browser can share and watch at all: WebCodecs, workers and Web Audio.
export const supported = !!subtle && [
	'VideoEncoder', 'VideoDecoder', 'AudioEncoder', 'AudioDecoder', 'EncodedVideoChunk',
	'EncodedAudioChunk', 'VideoFrame', 'AudioData', 'Worker', 'WebSocket', 'createImageBitmap',
	'AudioWorkletNode', 'MessageChannel',
].every((name) => typeof globalThis[name] === 'function');
export const WIRE = 2, ACCEPTED = 0, CONFIG = 1, VIDEO = 2, AUDIO = 3, LAYER = 5;
// Whether a message is a word between two pages, `[WIRE, kind, 0, value]`: no part of a stream.
export const isWord = (bytes) => bytes.length === 4 && bytes[0] === WIRE && bytes[2] === 0;
// STRONG marks a full layer's configuration whose video not every browser decodes (AV1 or
// HEVC), and DROPPABLE every message of a full-layer picture no other refers to; neither is in a body's
// additional data, which is the KEY and FULL bits alone (`AAD_BITS`).
export const KEY = 1, START = 2, END = 4, FULL = 8, STRONG = 16, DROPPABLE = 32;
export const AAD_BITS = KEY | FULL;
// A source's capabilities in ACCEPTED: LAYERS, it sends the full layer; FORMS, it takes the
// ASK_PLAIN and ASK_STEPPED requests.
export const LAYERS = 1, FORMS = 16;
// CONVERTS: a source that reads the wide reports of direct.js (TREE_WIDE), which say which
// codecs each viewer takes the full layer in and who can convert it (convert.js), and the
// ASK_AV1 and ASK_HEVC bits of a request. Only another page offers it, never the relay.
export const CONVERTS = 32;
// KEYS: a source that takes a viewer's ask for a keyframe, `[WIRE, KEY_ASK, 0, 0]`, from one
// that lost its place in the layer it is sent (direct.js's `askKey`), and passes it on up to
// the sharer's worker, at most once a KEY_ASK_MS a layer. Every page offers it, and the relay
// since Dec 21 (media_relay.py's CAP_KEYS): a page source that did not offer it sends a viewer
// that asks to the relay, and a relay that did not closes the socket.
export const KEYS = 64, KEY_ASK = 15, KEY_ASK_MS = 1000;
// APART: a source that sends a viewer's sound on a lane of its own once the viewer opens one
// (lane.js). Only another page offers it, never the relay.
export const APART = 128;
// A viewer's LAYER requests: the world layer, the full layer as sent, the full layer only in a
// codec every browser decodes, and that with pictures it may drop. To a forwarder, whose viewers
// get whatever layer it receives, ASK_IF with ASK_PLAIN or ASK_STEPPED names the form a viewer
// takes the full layer in without asking for the layer: it is never sent to a sharer or the
// relay.
export const ASK_WORLD = 0, ASK_FULL = 1, ASK_PLAIN = 2, ASK_STEPPED = 3, ASK_IF = 4;
// To a source that offers CONVERTS, a request also says which strong codecs the viewer and
// everyone it passes the stream on to take now (decode and keep up with): ASK_AV1 and ASK_HEVC,
// codecs.js's family bits moved up ASK_TAKES. With ASK_PLAIN they are what the layer may come
// in besides H.264; a request without them means what it always did. Never sent to the relay.
export const ASK_TAKES = 3, ASK_AV1 = 8, ASK_HEVC = 16;
// Decoded frames wait out the sound's lead, or in step the room's delay of up to 0.5 s
// (sync.js's SYNC_MAX_MS): 15 frames at 30 a second, 30 at 60, so the queues hold more.
export const LEAD = 0.3, TRIM = 0.005, BAND = 0.08, QUEUE = 16, FULL_QUEUE = 32, ASK_MS = 300;
// A lead past the latency budget is skipped back to LEAD + BAND.
export const BUDGET = 0.5;
// A watch's own lead (watch.js's `ownHeard`): OWN_START at first (VOICE_START for a voice), then
// what the latest arrival of the last OWN_WINDOW seconds needs, measured from the soonest, plus
// OWN_SPARE: raised at once, lowered by at most OWN_STEP once OWN_HOLD seconds passed, within
// LEAD_MIN..LEAD. Its first OWN_WARMUP seconds (the cached burst a new watch gets) do not count.
export const OWN_START = 0.2, LEAD_MIN = 0.08, OWN_SPARE = 0.04, OWN_STEP = 0.06, OWN_HOLD = 4;
export const OWN_WINDOW = 8, OWN_WARMUP = 1, VOICE_START = 0.12;
// Close codes that end a watch; a body past MAX_BODY is dropped.
export const ENDING = [1000, 1001, 4106, 4107], MAX_BODY = 16 << 20;
export const links = new Map();
let next = 1;

// The sound clock while it runs, else null.
export const running = () => {
	const ctx = audioContext();
	return ctx && ctx.state === 'running' ? ctx : null;
};
// Seconds on the audible clock: the AudioContext's output time, or the wall clock.
export const audible = (ctx, at) => {
	if (!ctx) return at / 1000;
	const stamp = typeof ctx.getOutputTimestamp === 'function' ? ctx.getOutputTimestamp() : null;
	if (stamp && stamp.contextTime > 0) return stamp.contextTime + (at - stamp.performanceTime) / 1000;
	return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
};
export const fitted = (width, height, most, tall) => {
	const scale = Math.min(1, most / width, tall / height);
	return [Math.max(2, Math.round(width * scale / 2) * 2),
		Math.max(2, Math.round(height * scale / 2) * 2)];
};
export const create = (role) => {
	const id = next++;
	const link = {id, role, state: 'connecting', error: '', code: 0, viewers: 0, frames: 0,
		audio: 0, bytes: 0, codec: '', width: 0, height: 0, lead: 0, level: 0, accepted: false,
		layer: 0, fullFrames: 0, latency: 0, unopened: 0};
	links.set(id, link);
	// Every stream is stamped and played on the sound clock: it stays on the speakers
	// meanwhile (audio.js).
	steady(true);
	return link;
};
// Takes a link out of the table; the last one lets the sound clock go.
export const drop = (id) => {
	links.delete(id);
	if (!links.size) steady(false);
};
export const fail = (link, code) => {
	if (link.state === 'connecting' || link.state === 'live') {
		link.state = 'failed';
		link.error = code;
	}
};
