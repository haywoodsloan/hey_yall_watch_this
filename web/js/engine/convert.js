// Converting: a watch that re-encodes the strong full layer it is sent (AV1 or HEVC) for the
// viewers it serves that cannot take it so: in H.264, which every browser decodes, or in the
// other strong codec where every one of them takes that. They pass it on to their own viewers
// like any stream, so a room with browsers that cannot decode the share's codec, or computers
// that cannot keep up with it, keeps that codec for everyone else: without a converter, one
// such viewer makes the sharer send H.264 to the whole room at about twice the bits
// (encoder.worker.js's holds), which is still what happens when no converter is there.
//
// It makes a 1440p full layer smaller too, whatever its codec, for a streaming stick that plays
// nothing over 1080p (`link.no1440`; Sloan, 2027-01-01): without a converter, one such stick
// holds the whole room's picture to 1080p (size.js).
//
// Only a GPU converts. A page offers to (`offers`, in its reports: direct.js's wide entries)
// what the browser lists its GPU for (`probe`, asked once with `prefer-hardware`): the strong
// families it decodes, and for each family the rungs it encodes. The converter's encoder is
// configured with `prefer-hardware` too: it then fails rather than fall back to the browser's
// software encoder, so nobody's CPU is put to work for someone else's picture. (A share's own
// encoders are never given a preference: there the software fallback is wanted.) A page
// converts up to two streams at a time (MAX_CONVERTS: a viewer in two sharers' trees may
// convert for both), and only one for a while after one of two it converted could not keep up
// (`pairBroken`); never as a leaf (the bandwidth saver), and only while its own watch decodes
// the stream at its best form.
//
// A conversion decodes the stream itself (`convertChunk`: watch.js hands it every full-layer
// chunk as it arrives), on the GPU like its encoder, and gives each picture back as soon as the
// encoder has it. The watch's own decoder is no source for it: that one's pictures wait on the
// page for their time to play, and a GPU's decoder lends out only a few at a time and stops
// until one comes back (watch.js's HELD_FREE), so it runs as late as the room's delay, and not
// at all on a page nobody shows (a hidden tab draws nothing). Only until the conversion's own
// decoder has its first keyframe (up to two seconds) are the watch's pictures what it has
// (`convertFrame`, `convertOwn`), so a viewer is not kept waiting where they do come. The
// decoder belongs to the watch, not to what is made: it outlives a change of codec or rung.
// Each picture keeps
// the stamp its sharer gave it, so the converted stream plays in step with the rest of the
// room. What is encoded is sealed under the room's key the sharer seals with now, cut into
// messages like the sharer's worker's, and handed to direct.js's `fanout` as the link's third
// layer (CONVERTED), which only the viewers that need it are moved onto (`needs`).
//
// What it makes is codecs.js's `pickTarget`: the rung the picture belongs to, or the next rung
// down the GPU is listed for, never scaling a picture up, in the codec with the fewest bits
// that every viewer it converts for says it takes (their requests' ASK_AV1 and ASK_HEVC:
// `peer.takes`), at that rung's bits for the codec. A viewer that needs pictures it may skip
// gets H.264 with two temporal layers, and so does everyone converted with it. A share nothing
// worth it can be made of is left to the sharer's own H.264. A change that costs a viewer
// nothing it has (a better codec once the one that kept it from it left) waits HOLD_MS; any
// other is made at once.
// A converter that cannot keep up (its encoder's queue backs up, its decoder falls behind, or
// the encoder fails) stops offering for a while, twice as long each time up to MAX_BROKEN_MS
// (and a page that had another conversion running then offers only one, for a wait of its own
// that grows the same way);
// its viewers' requests then climb the tree as before, and the sharer's page finds them another
// converter or sends the room H.264 (cover.js).

import {
	ANY_1080, ANY_FORM, AV1, H264, HEVC, STRONG_CODECS, familyOfBit, formOf, formsOf, largeRung,
	naturalRung, pickTarget, targetBits,
} from './codecs.js';
import {SOUND_BITS, clearLayer, entryCaps, fanout, serving} from './direct.js';
import {rested, rungWork, wore} from './gpu.js';
import {RUNGS, highOf} from './ladder.js';
import {
	AAD_BITS, ASK_PLAIN, ASK_STEPPED, CONFIG, DROPPABLE, END, FULL, KEY, START, STRONG, VIDEO, WIRE,
	fitted, links, supported,
} from './state.js';
import {lagging} from './timing.js';
import {isPlainOnly} from './watch.js';

// The slot in a watch's `layers` for what it converts, beside the world layer (0) and the full
// layer as its source sends it (1).
export const CONVERTED = 2;
// A converter runs on for HOLD_MS after its last viewer stopped asking, and encodes with two
// temporal layers that long after the last asked for the stream stepped, as the sharer's worker
// holds its plans (FORM_HOLD_MS).
export const HOLD_MS = 10000;
// SLOW_TIMES pictures within SLOW_MS that the encoder's queue had no room for, or that the
// decoder fell behind on, are a converter that cannot keep up.
export const SLOW_TIMES = 5, SLOW_MS = 10000, BROKEN_MS = 60000, MAX_BROKEN_MS = 480000;
// A page converts up to MAX_CONVERTS streams at once (a viewer in two sharers' trees converts
// for both), but only one for a while after one of a pair broke (`pairBroken`, {until, wait},
// waiting as a broken converter does): the GPU that could not carry two is not asked again at
// once, and the conversion that kept up carries on.
export const MAX_CONVERTS = 2;
let pairBroken = null;
// A coder that has made nothing yet is starting, which on a GPU takes a moment and on a busy
// one longer (seen on an RTX 5070 Ti: an encoder configured as another closed counted five
// pictures in 110 ms and broke a conversion that had done nothing wrong). What it is given
// meanwhile is not a picture it fell behind on; one that has still made nothing START_MS on
// is broken.
export const START_MS = 2000;
// A converted chunk goes out in messages of at most MAX bytes, as the sharer's worker's do.
const MAX = 16384;
// A test lets the browser's software coders convert (`__hywtMediaConvert = true`), or keeps a
// page from ever offering (`false`).
const FORCED = globalThis.__hywtMediaConvert;
const hard = FORCED === true ? {} : {hardwareAcceleration: 'prefer-hardware'};
// What this page's GPU converts (codecs.js's `caps`: {dec, enc, shrinks}): null until `probe` has
// asked, and for good where it cannot. `decoding` is the strong families its GPU decodes, whether
// or not it converts: what a watch that fell behind on one of them may still take of another
// (watch.js's `takesNow`).
let caps = null, probing = null, gens = 0, decoding = 0;

const able = async (coder, config) => {
	try {
		return !!(await coder.isConfigSupported(Object.assign({}, config, hard))).supported;
	} catch (e) {
		return false;
	}
};
// A rung's codec strings in a family, as a converter tries them. H.264: High, which a GPU keeps
// a moving picture sharper in, then the rung's own Constrained Baseline.
const codecsOf = (family, rung) => {
	if (family === AV1) return rung.av1 ? [rung.av1] : [];
	if (family === HEVC) return rung.hevc ? [rung.hevc] : [];
	const plain = rung.codecs.find((name) => name.startsWith('avc1'));
	return plain ? [highOf(plain), plain].filter(Boolean) : [];
};
// An encoder's configuration for rung `at` in a family: its parameter sets in band (annexb), so
// a viewer's decoder needs no description; two temporal layers only ever in H.264.
const encodeConfig = (family, codec, width, height, at, layers) => {
	const rung = RUNGS[at];
	const config = {codec, width, height, bitrate: targetBits({codec: family, rung: at}),
		framerate: rung.framerate, latencyMode: 'realtime'};
	if (family === H264) config.avc = {format: 'annexb'};
	if (family === HEVC) config.hevc = {format: 'annexb'};
	if (family === H264 && layers === 2) config.scalabilityMode = 'L1T2';
	return config;
};
const measure = async () => {
	if (FORCED === false || !supported || typeof VideoEncoder.isConfigSupported !== 'function'
		|| typeof VideoDecoder.isConfigSupported !== 'function') return null;
	// The largest picture a share sends: a GPU that decodes it decodes every smaller one.
	const top = RUNGS[0];
	let dec = 0;
	for (const family of [AV1, HEVC]) {
		const [codec] = codecsOf(family, top);
		if (codec && await able(VideoDecoder, {codec, codedWidth: top.width,
			codedHeight: top.height})) dec |= family;
	}
	decoding = dec;
	if (!dec) return null;
	// H.264 too, for a 1440p share in it that a viewer needs smaller.
	const [high] = codecsOf(H264, top);
	if (await able(VideoDecoder, {codec: high, codedWidth: top.width, codedHeight: top.height})) {
		dec |= H264;
	}
	const enc = {[AV1]: 0, [HEVC]: 0, [H264]: 0};
	for (const family of [H264, HEVC, AV1]) {
		for (let at = 0; at < RUNGS.length; at++) {
			const rung = RUNGS[at];
			for (const codec of codecsOf(family, rung)) {
				if (await able(VideoEncoder, encodeConfig(family, codec, rung.width, rung.height,
					at, 1))) {
					enc[family] |= 1 << at;
					break;
				}
			}
		}
	}
	return enc[AV1] || enc[HEVC] || enc[H264] ? {dec, enc, shrinks: true} : null;
};
// Asks the browser once what this page's GPU converts; the answer is `pageCaps` from then on.
export const probe = () => {
	if (!probing) {
		probing = measure().then((found) => {
			caps = found;
			return found;
		}, () => null);
	}
	return probing;
};
export const pageCaps = () => caps;
export const gpuDecodes = () => decoding;
// For tests: the page as if `probe` had answered `value` ({dec, enc}, or null for a page that
// converts nothing), its GPU decoding `decoded`.
export const setCaps = (value, decoded = value ? value.dec : 0) => {
	caps = value ? {dec: value.dec & ANY_1080, enc: Object.assign({[AV1]: 0, [HEVC]: 0,
		[H264]: 0}, value.enc), shrinks: true} : null;
	decoding = decoded & STRONG_CODECS;
	probing = Promise.resolve(caps);
	pairBroken = null;
	rested();
};
// Whether a viewer takes the full layer only in a plain codec, or in a strong one it names: its
// request (asked, or named with ASK_IF) is for one.
export const wantsPlain = (peer) => Math.max(peer.asked || 0, peer.named || 0) >= ASK_PLAIN;
const wantsStepped = (peer) => Math.max(peer.asked || 0, peer.named || 0) === ASK_STEPPED;
// What this watch offers to convert now (its report's `caps`): the page's, while the watch is
// live on a source it hears, takes viewers, decodes the stream at its best form, is not reached
// late (`lagging`) unless it converts already, has not lately failed to keep up, and fewer of
// the page's other watches convert than it may (MAX_CONVERTS, or one while `pairBroken` waits).
// null otherwise. No conversion starts on a late stream, but one that runs carries on through a
// late spell: its report says WEAK, and the sharer's page moves its viewers only once that has
// lasted LATE_MS (seats.js), where letting go at once would turn the whole room to H.264.
export const offers = (link, now = performance.now()) => {
	if (!caps || link.role !== 'watch' || !link.direct || !link.tree || link.leaf || link.voice
		|| link.state !== 'live' || link.form !== 1 || link.fullRefused || isPlainOnly()
		|| (lagging(link) && !link.conv)) return null;
	if (link.convBroken && now < link.convBroken.until) return null;
	const most = pairBroken && now < pairBroken.until ? 1 : MAX_CONVERTS;
	let others = 0;
	for (const other of links.values()) if (other !== link && other.conv) others++;
	return others < most ? caps : null;
};
// The rung a full layer's pictures belong to (`full`: watch.js's `fullVideo`), and the family it is
// in now: one held to H.264 names the strong codec it would be in.
const rungIn = (full) => naturalRung(full.width, full.height, full.framerate);
const familyIn = (full) => (full.kind === 'held' ? H264 : full.codec);
// Whether the full layer `full`, sent on to `peer`, has to be playable by someone who plays nothing
// over 1080p: the viewer itself (`link.no1440`, the members whose join said `no_1440`), or one its
// report lists under it with no viewer between them whose GPU makes that layer smaller.
const needsSmall = (link, peer, full) => {
	const {no1440} = link;
	if (!no1440 || !no1440.size) return false;
	if (no1440.has(peer.id)) return true;
	const entries = new Map((peer.tree || []).map((entry) => [entry[0], entry]));
	const rung = rungIn(full), form = formOf(familyIn(full), rung);
	const shrinks = (id) => !!pickTarget(entryCaps(entries.get(id)), form, rung, ANY_1080, full.text);
	return [...entries.keys()].some((id) => {
		if (!no1440.has(id)) return false;
		for (let at = entries.get(id)[1]; entries.has(at); at = entries.get(at)[1]) {
			if (shrinks(at)) return false;
		}
		return true;
	});
};
// Whether the full layer as this watch gets it is a larger picture than `peer` plays. One another
// viewer converted is that one's to make smaller.
const tooLarge = (link, peer) => !!link.fullVideo && link.fullVideo.kind !== 'converted'
	&& largeRung(rungIn(link.fullVideo)) && needsSmall(link, peer, link.fullVideo);
// Whether `peer` needs this watch's full layer converted: its request is for a plain codec,
// and does not say it takes the family the layer is in (watch.js's `fullVideo`), or the picture is
// larger than it plays.
export const needs = (link, peer) => (wantsPlain(peer)
	&& !((peer.takes || 0) & (link.fullVideo ? link.fullVideo.codec : 0))) || tooLarge(link, peer);
// The same of the layer as it is now: one in H.264 needs converting for its size alone.
const lacks = (link, peer) => (link.layers[1].strong ? needs(link, peer) : tooLarge(link, peer));
// The full layer this watch decodes now and could convert, as its configuration said it (watch.js's
// `fullVideo`: {width, height, framerate, kind, codec, text}, in the family it is in now): the
// sharer's strong one, or its H.264 where that is too large for a viewer; null while it gets
// anything else.
const sourceOf = (link) => {
	const full = link.fullVideo;
	if (link.layer !== 1 || link.upstream !== 1 || !full || full.kind === 'converted') return null;
	if (link.layers[1].strong) return full.kind === 'strong' ? full : null;
	if (!serving(link).some((peer) => tooLarge(link, peer))) return null;
	return Object.assign({}, full, {codec: familyIn(full)});
};
// The viewers that need `source` converted: an H.264 one only for its size.
const askingFor = (link, source) => serving(link).filter((peer) =>
	(source && source.codec === H264 ? tooLarge : needs)(link, peer));
// What this watch would make of `source` for the viewers that need it converted now: {codec,
// rung} (`pickTarget`), or null. With nobody needing it yet, what it would make for a viewer
// that takes anything.
const targetFor = (link, source, now, stepped) => {
	const rung = rungIn(source), asking = askingFor(link, source);
	const accept = asking.reduce((set, peer) => set & formsOf(peer.takes || 0,
		needsSmall(link, peer, source)), ANY_FORM);
	return pickTarget(offers(link, now), formOf(source.codec, rung), rung, accept, !!source.text,
		stepped || asking.some(wantsStepped));
};
// Whether this watch answers its viewers' requests for a plain codec itself, instead of passing
// them up the tree (direct.js's `wantsFull` and `namedBelow`): it offers, and the full layer is
// one it makes something of for them, or would once the sharer sends it strong again ('held':
// the sharer's fallback to H.264 ends only when nobody asks it for a plain codec any more), or
// is not known yet (it gets the world layer). H.264 by the sharer's own plan, or a layer
// already converted above, needs no converting: those requests pass, and cost nobody anything.
export const absorbs = (link, now = performance.now()) => {
	if (!offers(link, now)) return false;
	const full = link.fullVideo;
	if (!full) return true;
	return full.kind !== 'plain' && full.kind !== 'converted' && !!targetFor(link, full, now);
};
// Whether `peer` is served this watch's converted layer rather than what its source sends.
export const converted = (link, peer) => !!link.conv && link.conv.state === 'ready'
	&& link.upstream === 1 && lacks(link, peer);
// Whether a watch keeps the full layer it receives from a viewer that cannot take it, which waits
// for the converted layer instead (direct.js's `switchPeer`): where this watch makes one of it, and
// always from a viewer that plays nothing so large itself.
export const holdsBack = (link, peer, now = performance.now()) => {
	if (link.role !== 'watch' || !lacks(link, peer)) return false;
	if (absorbs(link, now)) return true;
	if (!tooLarge(link, peer)) return false;
	const source = sourceOf(link);
	return link.no1440.has(peer.id) || (!!source && !!targetFor(link, source, now));
};
// The converted layer's bits a second with its sound, 0 while nothing is converted.
export const convertBits = (link) => (link.conv && link.conv.state === 'ready'
	? link.conv.bitrate + SOUND_BITS : 0);
const closeCoder = (coder) => {
	if (coder && coder.state !== 'closed') {
		try { coder.close(); } catch (e) { /* already closed */ }
	}
};
// Ends a watch's conversion: its viewers go back to the layer its source sends at that layer's
// next keyframe (direct.js's `switchPeer`). Its decoder goes too, unless another conversion
// of the same stream starts at once (`keep`).
export const stopConvert = (link, keep = false) => {
	const conv = link.conv;
	if (!keep && link.convIn) {
		closeCoder(link.convIn.decoder);
		link.convIn = null;
	}
	if (!conv) return;
	link.conv = null;
	closeCoder(conv.encoder);
	if (link.layers && link.layers[CONVERTED]) {
		clearLayer(link.layers[CONVERTED]);
		link.layers[CONVERTED].config = null;
	}
};
// The converter could not keep up, or its encoder failed: it stops, and offers again only after
// a wait that doubles each time. One that broke beside another conversion of the page's leaves
// the page converting one stream at most for a wait of the same kind (`pairBroken`). Its GPU then
// counts as busier than it is for a while (gpu.js's `wore`), so another is asked first.
export const later = (last, now) => {
	const wait = last ? Math.min(last.wait * 2, MAX_BROKEN_MS) : BROKEN_MS;
	return {until: now + wait, wait};
};
const broke = (link, now = performance.now()) => {
	link.convBroken = later(link.convBroken, now);
	if (link.conv) wore(rungWork(link.conv.rung), now);
	for (const other of links.values()) {
		if (other !== link && other.conv) {
			pairBroken = later(pairBroken, now);
			break;
		}
	}
	stopConvert(link);
};
// Counts a picture the converter had no room or time for at `now`; too many stop it.
export const convertSlow = (link, now = performance.now()) => {
	const conv = link.conv;
	if (!conv) return;
	conv.slowAt = conv.slowAt.filter((at) => now - at < SLOW_MS);
	conv.slowAt.push(now);
	conv.slow++;
	if (conv.slowAt.length >= SLOW_TIMES) broke(link, now);
};
// Seals `plain` under key `id` and hands it to the viewers as one chunk of the converted layer.
const post = (link, conv, id, kind, flags, plain) => {
	const aad = new Uint8Array([WIRE, kind, flags & AAD_BITS]);
	conv.chain = conv.chain.then(() => link.kit.seal(id, aad, plain)).then((body) => {
		if (!body || link.conv !== conv || links.get(link.id) !== link) return;
		let offset = 0;
		do {
			const length = Math.min(MAX - 3, body.length - offset);
			const out = new Uint8Array(3 + length);
			out[0] = WIRE;
			out[1] = kind;
			out[2] = (flags & (FULL | STRONG | DROPPABLE))
				| (offset === 0 ? START | (flags & KEY) : 0)
				| (offset + length >= body.length ? END : 0);
			out.set(body.subarray(offset, offset + length), 3);
			fanout(link, out, CONVERTED);
			offset += length;
		} while (offset < body.length);
	}, () => { /* the next chunk */ });
};
// The converted layer's configuration: its video, marked `converted` with the family it was
// made `from` (and STRONG where it is AV1 or HEVC, so a page that cannot decode it says so as
// for a share's own), with the sound and clock of the stream it was made from, which its
// viewers keep hearing as the sharer sent it.
const announce = (link, conv, id) => {
	const video = {codec: conv.name, width: conv.width, height: conv.height,
		framerate: conv.framerate, bitrate: conv.bitrate, converted: true,
		from: familyOfBit(conv.from)};
	if (conv.layers === 2) video.layers = 2;
	let audio = null;
	try {
		audio = JSON.parse(link.audioKey || 'null');
	} catch (e) { /* no sound */ }
	const epoch = typeof link.epoch === 'number' ? link.epoch : null;
	post(link, conv, id, CONFIG, FULL | (conv.codec === H264 ? 0 : STRONG),
		new TextEncoder().encode(JSON.stringify({video, audio, epoch})));
};
const encoded = (link, conv, chunk, metadata) => {
	conv.began = true;
	if (link.conv !== conv || links.get(link.id) !== link) return;
	// The key the sharer seals with now, as the last body this watch opened says.
	const id = link.sealWith || 0;
	if (!id) return;
	const key = chunk.type === 'key';
	if (id !== conv.sealed) {
		conv.sealed = id;
		announce(link, conv, id);
		if (!key) conv.wantKey = true;
	}
	const svc = metadata && metadata.svc;
	const droppable = conv.layers === 2 && !key && !!svc && svc.temporalLayerId > 0;
	const plain = new Uint8Array(8 + chunk.byteLength);
	new DataView(plain.buffer).setFloat64(0, chunk.timestamp, true);
	chunk.copyTo(plain.subarray(8));
	conv.made++;
	post(link, conv, id, VIDEO, FULL | (key ? KEY : 0) | (droppable ? DROPPABLE : 0), plain);
};
const setup = async (link, conv) => {
	let encoder = null, name = '';
	for (const layers of conv.layers === 2 ? [2, 1] : [1]) {
		for (const codec of codecsOf(conv.codec, RUNGS[conv.rung])) {
			const config = Object.assign(encodeConfig(conv.codec, codec, conv.width, conv.height,
				conv.rung, layers), hard);
			try {
				if (!(await VideoEncoder.isConfigSupported(config)).supported) continue;
				if (link.conv !== conv) return;
				encoder = new VideoEncoder({
					output: (chunk, metadata) => encoded(link, conv, chunk, metadata),
					error: () => { if (link.conv === conv) broke(link); },
				});
				encoder.configure(config);
				name = codec;
				conv.layers = layers;
				break;
			} catch (e) {
				closeCoder(encoder);
				encoder = null;
			}
		}
		if (encoder) break;
	}
	if (link.conv !== conv) return closeCoder(encoder);
	if (!encoder) return broke(link);
	Object.assign(conv, {encoder, name, state: 'ready', readyAt: performance.now()});
};
const sourceKey = (source) => `${source.codec}:${source.width}x${source.height}@${source.framerate}`;
const start = (link, source, to, layers, now) => {
	const rung = RUNGS[to.rung];
	const [width, height] = fitted(source.width, source.height, rung.width, rung.height);
	const conv = {gen: ++gens, state: 'setting', encoder: null, name: '', codec: to.codec,
		from: source.codec, rung: to.rung, width, height, framerate: rung.framerate,
		bitrate: targetBits(to),
		layers: to.codec === H264 ? layers : 1, source: sourceKey(source),
		// A rung slower than the pictures come is paced on their stamps.
		gap: rung.framerate < source.framerate ? 1000 / rung.framerate : 0, next: -Infinity,
		wantKey: true, sinceKey: 0, keyEvery: rung.framerate * 2, sealed: 0,
		chain: Promise.resolve(), neededAt: now, viewers: 0, keyedAt: -Infinity, slowAt: [],
		slow: 0, fed: 0, made: 0, betterAt: 0, last: -Infinity, began: false, readyAt: now};
	link.conv = conv;
	setup(link, conv);
};
// Paces a rung slower than its source on the pictures' own stamps (ms), as the sharer's worker
// paces a layer: on average one picture a gap, one up to a quarter gap early still on time.
const paced = (conv, at) => {
	let next = conv.next;
	if (at < next - 2 * conv.gap) next = -Infinity;
	if (at < next - conv.gap / 4) return false;
	conv.next = (at - next > conv.gap ? at : next) + conv.gap;
	return true;
};
// A decoded full-layer picture for the conversion that runs: from its own decoder, or from
// the watch's until that one has begun. The frame is the caller's to close: an encoder keeps
// what it needs of a frame it was given. A picture already encoded (the two decoders overlap
// for a moment) is not encoded again; one more than a second back is a sharer's clock that
// started over.
export const convertFrame = (link, frame, now = performance.now()) => {
	const conv = link.conv;
	if (!conv || conv.state !== 'ready' || !conv.encoder || conv.encoder.state !== 'configured') {
		return;
	}
	if (frame.timestamp <= conv.last && conv.last - frame.timestamp < 1e6) return;
	conv.last = frame.timestamp;
	if (conv.gap && !paced(conv, frame.timestamp / 1000)) return;
	// No room: a picture the encoder fell behind on, or one left out while it starts (START_MS).
	if (conv.encoder.encodeQueueSize > 2) {
		if (conv.began) return convertSlow(link, now);
		if (now - conv.readyAt >= START_MS) broke(link, now);
		return;
	}
	const key = conv.wantKey || ++conv.sinceKey >= conv.keyEvery;
	if (key) {
		conv.sinceKey = 0;
		conv.wantKey = false;
	}
	try {
		conv.encoder.encode(frame, {keyFrame: key});
		conv.fed++;
	} catch (e) {
		broke(link, now);
	}
};
// Whether a watch converts.
export const converting = (link) => !!link.conv;
// Whether the conversion's own decoder gives it its pictures by now, so the watch's are not
// wanted.
export const convertOwn = (link) => !!link.convIn && link.convIn.live;
// Opens the conversion's decoder for the full layer as it is configured now (watch.js's
// `fullSetup`), on the GPU, or not at all: a converter's page said its GPU decodes the family.
const openDecoder = (link, now) => {
	if (link.convIn) closeCoder(link.convIn.decoder);
	const input = {decoder: null, setup: link.fullSetup, needKey: true, live: false, at: now};
	link.convIn = input;
	const decoder = new VideoDecoder({
		output: (frame) => {
			try {
				if (link.convIn === input && links.get(link.id) === link) {
					input.live = true;
					convertFrame(link, frame);
				}
			} finally {
				frame.close();
			}
		},
		error: () => { if (link.convIn === input) broke(link); },
	});
	input.decoder = decoder;
	try {
		decoder.configure(Object.assign({}, link.fullSetup, hard));
	} catch (e) {
		broke(link, now);
	}
};
// A full-layer chunk as it arrives at a watch that converts, with its stamp: decoded at once
// for the conversion, from the first keyframe after the conversion began or the layer was
// configured anew. A decoder with no room that has made pictures is a converter falling
// behind, and starts again at the next keyframe; one that has made none yet is starting.
export const convertChunk = (link, key, stamp, data, now = performance.now()) => {
	if (!link.conv || !link.fullSetup) return;
	if (key && (!link.convIn || link.convIn.setup !== link.fullSetup
		|| link.convIn.decoder.state !== 'configured')) openDecoder(link, now);
	const input = link.convIn;
	if (!input || !link.conv || input.setup !== link.fullSetup
		|| input.decoder.state !== 'configured' || (input.needKey && !key)) return;
	// No room: a decoder that fell behind, which starts again at the next keyframe. One still
	// starting (START_MS) is given its chunks all the same: they are its only way to a picture.
	if (input.decoder.decodeQueueSize > 8) {
		if (input.live) {
			input.needKey = true;
			return convertSlow(link, now);
		}
		if (now - input.at >= START_MS) return broke(link, now);
	}
	input.needKey = false;
	try {
		input.decoder.decode(new EncodedVideoChunk({type: key ? 'key' : 'delta', timestamp: stamp,
			data}));
	} catch (e) {
		broke(link, now);
	}
};
// Each tick: a watch starts converting once a viewer it serves needs the full layer it decodes
// converted, starts over when the picture, or what it should make of it (codec, rung or
// layering), changes (its decoder goes on: only the encoder is new), gives a new viewer a
// keyframe to start at (at most one a second), and stops HOLD_MS after the last such viewer,
// or at once when it may no longer convert.
export const convertTick = (link, now = performance.now()) => {
	if (link.role !== 'watch' || !link.direct || !link.peers) return;
	const conv = link.conv, source = sourceOf(link);
	const asking = askingFor(link, source);
	if (asking.some(wantsStepped)) link.steppedAt = now;
	const stepped = now - (link.steppedAt ?? -Infinity) < HOLD_MS, layers = stepped ? 2 : 1;
	const to = source ? targetFor(link, source, now, stepped) : null;
	if (!to) {
		// Moving to another source, its stream is back in a moment: the converter waits it out.
		if (conv && !(link.orphan === 'moving' && now - conv.neededAt < HOLD_MS)) stopConvert(link);
		return;
	}
	if (!asking.length) {
		if (conv && now - conv.neededAt >= HOLD_MS) stopConvert(link);
		return;
	}
	if (conv && conv.source === sourceKey(source) && (conv.codec !== to.codec
		|| conv.rung !== to.rung)) {
		// What it makes still suits every viewer it has (it is only no longer the best, since
		// the viewer that kept them from better, or from larger, left): that change waits HOLD_MS.
		const suits = conv.rung >= to.rung && (conv.codec === H264
			|| (!stepped && asking.every((peer) => (peer.takes || 0) & conv.codec)));
		conv.betterAt = suits ? conv.betterAt || now : 0;
		if (!suits || now - conv.betterAt >= HOLD_MS) stopConvert(link, true);
	} else if (conv) conv.betterAt = 0;
	if (link.conv && (conv.source !== sourceKey(source) || (conv.state === 'ready'
		&& conv.codec === H264 && conv.layers !== layers && (layers === 1 || !conv.flat)))) {
		stopConvert(link, true);
	}
	if (!link.conv) return start(link, source, to, layers, now);
	const running = link.conv;
	running.neededAt = now;
	// Layers were asked for and the GPU's encoder has none: not asked for again this run.
	if (running.state === 'ready' && layers === 2 && running.layers === 1
		&& running.codec === H264) running.flat = true;
	if (asking.length > running.viewers && now - running.keyedAt >= 1000) {
		running.wantKey = true;
		running.keyedAt = now;
	}
	running.viewers = asking.length;
};
