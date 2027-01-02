// A share's encoder: it takes the captured pictures and sound, encodes them in two layers,
// seals every chunk under the room's key and sends it to the relay and, through the page,
// to the direct viewers. Runs as a module worker.
// Ported from Untitled Friends Game (scripts/media/web_media_worker_js.gd).

import {ContentSense, flatBlocks} from './content.js';
import {
	WORLD_CODECS, familyOf, highOf, layerable, repeatsWorld, smallSource, worldBits, worldBox,
} from './ladder.js';
import {LastPicture} from './last-picture.js';
import {keyTurn, sealKit} from './seal.js';

const kit = sealKit();
const WIRE = 2, ACCEPTED = 0, CONFIG = 1, VIDEO = 2, AUDIO = 3, VIEWERS = 4;
// The relay's ask for a keyframe for a viewer of its that lost its place, `[WIRE, KEY_ASK,
// flags, 0]` with FULL for the full layer: taken as a direct viewer's (`askedKey`).
const KEY_ASK = 15;
// STRONG goes on a strong plan's full configuration and DROPPABLE on every message of a
// full-layer picture no other refers to; the additional data sealed with a body is the KEY and
// FULL bits alone, so a viewer that knows neither still opens it.
const KEY = 1, START = 2, END = 4, FULL = 8, STRONG = 16, DROPPABLE = 32;
// A chunk goes out in messages of at most MAX bytes: small enough that a voice on the same
// connection, which takes its turn between messages, never waits long behind a big picture
// (the relay takes up to 64 KB a message).
const MAX = 16384, KEY_EVERY = 60, BACKLOG = 1 << 20, OVERFLOW = 6 << 20;
// Opus spends QUIET_BYTES on 20 ms of silence. Of a run of such packets only the first
// QUIET_KEEP, which settle a decoder, and then one in QUIET_EVERY are sent: a share with
// nothing playing sends two or three small packets a second, not fifty, and a decoder that
// never saw the rest gives the same sound when it resumes. (Opus's own `usedtx` saves as
// much, but Chromium's encoder then stamps what follows as if no time had passed.)
const QUIET_BYTES = 3, QUIET_KEEP = 2, QUIET_EVERY = 20;
const WORLD_RATE = 30;
const ENDING_CODES = [1000, 1001, 4106, 4107];
// A relay socket lost while the share runs (closed with no code the relay sends itself, 4101 to
// 4109, nor one that ends the share: the relay stopped hearing it through a network cut; or
// replaced, 4105, by the page's own newer socket) leaves the share running for its direct
// viewers. The relay holds its channel (media_relay.py's SHARE_HOLD_MS), and the page brings a
// new ticket for a new socket (`relink`), which takes the relay's viewers over. Until then
// `lostAt` says since when; one that does not come within RELINK_WAIT_MS fails the share as a
// lost socket did before. The page also relinks a share whose socket may have died unseen, after
// its room connection was cut: a socket that sends nothing (no relay viewers) never hears that
// the relay closed it. The new socket (`next`) carries nothing until the relay accepts it, and
// the old one carries on until then: a relink that fails leaves a socket that still works as it
// was, only doubted (`doubtAt`: the page asks again, and the share fails as a lost one would
// once RELINK_WAIT_MS passes with no new one).
const RELINK_WAIT_MS = 20000;
const RELAY_CODES = [4101, 4109], REPLACED = 4105;
let ws = null, state = 'connecting', error = '', code = 0, viewers = 0, live = false, lostAt = 0;
let next = null, doubtAt = 0;
// `viewers` watch through the relay, `peers` over the page's direct channels; the relay gets
// a body only while it has viewers, the page only while it has peers, and both every
// configuration. `relayCounts` and `peerCounts` are each path's requests: {full, plain,
// stepped}. `worldConfig` is the world layer's last, as sent.
let peers = 0, worldConfig = null;
let relayCounts = {full: 0, plain: 0, stepped: 0}, peerCounts = {full: 0, plain: 0, stepped: 0};
// While any viewer asks for the full layer in a plain codec (`plain`), and for FORM_HOLD_MS
// after the last stops, the full layer is planned without a strong codec, so every viewer can
// decode it; while any asks for it stepped (`stepped`), and as long after, a plan that is not
// strong is encoded with two temporal layers where it can be (`temporal`). The plan is made
// again when the first asks and when a hold runs out. `until` is when a hold ends once nobody
// asks.
const FORM_HOLD_MS = 10000;
const holds = {plain: {count: 0, until: 0, timer: 0}, stepped: {count: 0, until: 0, timer: 0}};
const holding = (name) => holds[name].count > 0 || performance.now() < holds[name].until;
const hold = (name, count) => {
	const form = holds[name], was = form.count;
	form.count = count;
	if (count > 0 && was === 0) {
		clearTimeout(form.timer);
		form.until = 0;
		choose(asked);
	} else if (count === 0 && was > 0) {
		form.until = performance.now() + FORM_HOLD_MS;
		// The timer ends the hold itself: one that fires a moment early must not find it held.
		form.timer = setTimeout(() => {
			form.until = 0;
			choose(asked);
		}, FORM_HOLD_MS);
	}
};
// The world layer's encoder and its size (`videoSetup`), set up again at a new size when the
// capture moves (`refit`); `worldGen` retires an encoder a newer one replaced.
let video = null, audio = null, videoSetup = null, audioSetup = null, codec = '', worldGen = 0;
let videoName = '', frames = 0, packets = 0, sent = 0, sinceKey = 0, wantKey = true;
let quiet = 0;
let port = null, timer = 0;
let epoch = null, accepted = false;
// A share made `onDemand` drops its pictures unencoded while nobody watches, so a screen
// shared to an empty room costs no encoding; the first viewer's arrival asks for a keyframe
// as any new viewer does. Its sound
// still encodes (Opus is cheap, and nobody watching means nothing is sent): Chromium's
// AudioEncoder stamps its output by counting samples from its first input, so a gap in what
// it is fed would put the sound behind the pictures by the gap, and a sound-led watch would
// then hold every picture back.
let onDemand = false;
const unwatched = () => onDemand && viewers === 0 && peers === 0;
// The bytes sealing now; `chain` keeps bodies in encoding order.
let sealing = 0, chain = Promise.resolve();
// The full layer's encoder runs while a viewer wants it: 'off' until then, 'setting',
// 'ready', or 'broken' once no rung can run, which leaves the world layer sharing.
// `fullSetup` is the plan `resolve` chose from the ladder (ladder.js), null
// before the page names a rung; `fullGen` retires an encoder a newer plan replaced.
let fullEncoder = null, fullSetup = null, fullName = '', fullState = 'off', fullViewers = 0;
let fullFrames = 0, fullSinceKey = 0, fullWantKey = true, fullAsked = 0, fullGen = 0;
// Full-layer pictures dropped while a viewer watched because the encoder's queue was full or
// the relay socket backed up: auto-quality.js's strain. `fullSlow` counts those the encoder's
// queue alone turned away, which say this computer is the trouble rather than its upload.
let fullLost = 0, fullSlow = 0;
// The full layer's own encoded bytes, and how many times its planned bits the page has it given
// (`boost`, boost.js), which the encoder runs at as `boosted` (`reboost`). An encoder that fails
// within BOOST_MS of a change of its bits is taken for one that cannot change them: the share
// keeps to its plans' own bits from then on (`boostBroken`).
let fullBytes = 0, fullConfig = null, boost = 1, boosted = 1, boostedAt = -Infinity;
let boostBroken = false;
const BOOST_MS = 2000;
// Stronger compression: whether the page asked for it, and whether a strong plan's encoder (AV1
// or HEVC) failed this share, which then plans in H.264 for the rest of its life. `sense` says
// whether the picture
// is a desktop or video (content.js), from a look at the held frame at most every LOOK_MS;
// a look that throws stops the looking, and the hint stays motion.
let strong = false, strongBroken = false, looking = true, lookedAt = -Infinity, lens = null;
const sense = new ContentSense();
const LOOK_MS = 1000, TILE = 256;
// An encoder that fails mid-share (a GPU's that was reset) is set up again with the same plan,
// up to BREAKS times within BREAK_MS for each of the world layer, the full layer and the sound
// (`mendable`). More than that is an encoder that cannot do the plan: the world layer and the
// sound then fail the share, and the full layer gives way (`giveWay`), as on a first failure
// before.
const BREAKS = 3, BREAK_MS = 10000;
const breaks = [[], [], []];
const mendable = (index) => {
	const now = performance.now();
	breaks[index] = breaks[index].filter((at) => now - at < BREAK_MS);
	breaks[index].push(now);
	return breaks[index].length <= BREAKS && state !== 'ended' && state !== 'failed';
};
// The ladder, the rung the page asked for (-1 before it names one), the box the capture is
// held to, and the newest `choose` running. `source` is the size the pictures come at: a
// track's own frames say it (null from a new track until its first), else the page does.
let ladder = null, asked = -1, box = null, source = null, choosing = 0;
// A captured track's frames, read here rather than on the page: its reader, the page's
// audible clock minus the wall clock in seconds, and each layer's pictures being made.
let trackReader = null, clockOffset = null;
// A still screen sends no frames, so a viewer who arrived then would wait for a picture until
// something moved: a copy of the last one is held (last-picture.js), and encoded again every
// REFRESH_MS without a new one. `heldAt` is when the last frame came.
const held = new LastPicture();
let heldAt = 0;
const REFRESH_MS = 500;
// When each layer's last keyframe was chosen. A viewer that lost its place asks for one
// (direct.js's `keyFor`, the relay's KEY_ASK, `askedKey` here): within KEY_GAP_MS of the layer's last the ask waits
// until that much has passed (`keyDue`), unless a keyframe comes meanwhile, so however many ask a
// layer makes about one a second at most, and on a moving picture, with one every two seconds
// anyway, few more. The keyframe is made at once from the held frame unless a frame came within
// KEY_SOON_MS: the next is near. (An ask let go within the gap left a viewer that came back from
// a network cut waiting for the next ask, a second later, or the next keyframe: two seconds.)
const keyAt = [-Infinity, -Infinity], keyDue = [0, 0], KEY_GAP_MS = 1000, KEY_SOON_MS = 100;
const making = [0, 0], nextAt = [-Infinity, -Infinity];
// Whether a held ask makes this layer's next picture a keyframe: one coming after the gap ends
// need not wait for `refresh` to see it.
const due = (layer) => keyDue[layer] > 0 && performance.now() >= keyDue[layer];
// The full layer's plan as the page reads it: the rung, the size sent, the frame rate now,
// and whether it repeats the world layer.
// Also its bits a second and codec (the world layer's when it repeats that layer), whether
// it is the strong plan, with that plan's content hint, and whether it would have been strong
// but for a viewer asking for a plain codec (`plain`), with the strong codec's family it would
// have been in (`instead`: 'av01' or 'hvc1').
const plan = () => (fullSetup && fullState !== 'broken' ? {rung: fullSetup.rung,
	width: fullSetup.width, height: fullSetup.height, framerate: rates(FULL)[1],
	alias: fullSetup.alias, bitrate: rates(FULL)[0],
	codec: ((fullState === 'ready' ? fullName : fullSetup.codecs[0]) || '').split('.')[0],
	strong: !!fullSetup.strong, hint: fullSetup.hint || '', plain: !!fullSetup.plain,
	instead: fullSetup.plain ? fullSetup.instead || 'av01' : '',
	layers: fullSetup.layers || 1} : null);
// `world` is the world layer's picture size, which the page grabs pictures at.
const report = () => postMessage({type: 'status', state, error, code, viewers, frames,
	lost: lostAt > 0 || doubtAt > 0, dialing: !!next,
	audio: packets, bytes: sent, codec, full: fullState === 'ready' && fullViewers > 0,
	fullFrames, fullLost, fullSlow, fullBytes, strongBroken, plan: plan(),
	world: videoSetup ? {width: videoSetup.width, height: videoSetup.height} : null});
const finish = (last, reason) => {
	if (state === 'ended' || state === 'failed') return;
	state = last;
	error = reason;
	live = false;
	clearInterval(timer);
	turn.stop();
	for (const form of Object.values(holds)) clearTimeout(form.timer);
	if (trackReader) trackReader.cancel().catch(() => {});
	held.close();
	for (const coder of [video, audio, fullEncoder]) {
		if (coder && coder.state !== 'closed') {
			try { coder.close(); } catch (e) { /* already closed */ }
		}
	}
	if (port) port.close();
	for (const socket of [ws, next]) {
		if (socket && socket.readyState < 2) {
			try { socket.close(1000); } catch (e) { /* already closing */ }
		}
	}
	report();
};
// What waits to go out: a lost socket holds nothing that will.
const backlog = () => (lostAt ? 0 : ws.bufferedAmount) + sealing;
// Seals `plain` under the current key and sends it as one chunk: every message carries the
// FULL bit of `flags`, the first START and KEY, the last END. A configuration or a sound
// packet is always one message. Sound and video nobody watches are not sealed at all. `only`
// sends it to the relay alone: a new socket's configurations, which the page's direct viewers
// already hold (each one again would make their decoders anew).
const post = (kind, flags, plain, only = false) => {
	if (kind !== CONFIG && viewers === 0 && peers === 0) return;
	const id = turn.using, aad = new Uint8Array([WIRE, kind, flags & (KEY | FULL)]);
	sealing += plain.length;
	chain = chain.then(() => kit.seal(id, aad, plain)).then((body) => {
		sealing -= plain.length;
		if (!live || !body || (kind !== VIDEO && body.length > MAX - 3)) return;
		const relay = kind === CONFIG || viewers > 0;
		const page = !only && (kind === CONFIG || peers > 0);
		let offset = 0;
		do {
			const length = Math.min(MAX - 3, body.length - offset);
			const out = new Uint8Array(3 + length);
			out[0] = WIRE;
			out[1] = kind;
			out[2] = (flags & (FULL | STRONG | DROPPABLE)) | (offset === 0 ? START | (flags & KEY) : 0)
				| (offset + length >= body.length ? END : 0);
			out.set(body.subarray(offset, offset + length), 3);
			if (kind === CONFIG && !(flags & FULL)) worldConfig = out;
			if (relay && ws.readyState === 1 && !lostAt) {
				ws.send(out);
				sent += out.byteLength;
			}
			if (page) postMessage({type: 'wire', data: out}, relay ? [] : [out.buffer]);
			offset += length;
		} while (offset < body.length);
	}, () => { sealing -= plain.length; });
};
// Who watches: `relay` viewers and `direct` peers, with each path's requests (`relayAsks` and
// `directAsks`: how many want the full layer, in a plain codec, and stepped). A new viewer on
// either path needs a keyframe, and more full-layer viewers a full one, at most once a second.
const audience = (relay, relayAsks, direct, directAsks) => {
	const wanting = relayAsks.full + directAsks.full, now = performance.now();
	if (relay > viewers || direct > peers) wantKey = true;
	if (wanting > fullViewers && (fullViewers === 0 || now - fullAsked >= 1000)) {
		fullWantKey = true;
		fullAsked = now;
	}
	// The relay keeps its world cache while nobody there watches: the configuration again
	// clears it, so its next viewer waits for a keyframe instead of old pictures.
	if (viewers > 0 && relay === 0 && live && worldConfig && ws.readyState === 1 && !lostAt) {
		ws.send(worldConfig);
		sent += worldConfig.byteLength;
	}
	viewers = relay;
	reboost();
	relayCounts = relayAsks;
	peers = direct;
	peerCounts = directAsks;
	fullViewers = wanting;
	hold('plain', relayAsks.plain + directAsks.plain);
	hold('stepped', relayAsks.stepped + directAsks.stepped);
	if (live && fullViewers > 0 && fullSetup && fullState === 'off') setupFull();
};
// `layer` is FULL for the full layer's video, else 0.
const chunk = (kind, key, stamp, encoded, layer) => {
	if (!live) return;
	if (backlog() > OVERFLOW) return finish('failed', 'overflow');
	const plain = new Uint8Array(8 + encoded.byteLength);
	new DataView(plain.buffer).setFloat64(0, stamp, true);
	encoded.copyTo(plain.subarray(8));
	post(kind, layer | (key ? KEY : 0), plain);
};
// Gives the running full-layer encoder its plan's bits times `boost`, or just its plan's while
// anyone watches through the relay. An encoder changes its bitrate in place: no keyframe, and
// nothing to tell anyone, as the configuration still says what the layer is planned at.
const reboost = () => {
	const times = viewers > 0 || boostBroken ? 1 : boost;
	if (times === boosted || !fullEncoder || fullEncoder.state !== 'configured') return;
	boosted = times;
	boostedAt = performance.now();
	try {
		fullEncoder.configure(Object.assign({}, fullConfig,
			{bitrate: Math.round(fullConfig.bitrate * times)}));
	} catch (e) { /* an encoder closed meanwhile: the next one starts at its plan's bits */ }
};
// A layer's bitrate and frame rate: the world layer's for its size (ladder.js's `worldBits`),
// or the full layer's plan's (as the world layer's when it repeats that layer). Both layers
// have a keyframe every two seconds, on every plan: a keyframe takes several times the bits of
// a picture between, which an encoder holding its bitrate takes back from those pictures. At
// one a second an H.264 full layer was about 0.7 dB softer on a moving picture and spent a
// third more on a desktop (measured on a GPU's encoder and the browser's own), and an AV1
// keyframe costs a software encoder far more work than the pictures between.
const rates = (layer) => (layer === FULL && fullSetup && !fullSetup.alias
	? [fullSetup.bitrate, fullSetup.framerate]
	: [videoSetup ? worldBits(videoSetup.width, videoSetup.height) : worldBits(0, 0), WORLD_RATE]);
const keyEvery = () => KEY_EVERY;
const fullKeyEvery = () => rates(FULL)[1] * 2;
const supports = async (config) => {
	try {
		return !!(await VideoEncoder.isConfigSupported(config)).supported;
	} catch (e) {
		return false;
	}
};
const encoderConfig = (name, setup) => {
	const config = Object.assign({codec: name, latencyMode: 'realtime'}, setup);
	if (name.startsWith('avc1')) config.avc = {format: 'annexb'};
	// HEVC's parameter sets go in the stream too, so a decoder needs no description.
	if (familyOf(name) === 'hvc1') config.hevc = {format: 'annexb'};
	return config;
};
// Whether the GPU encodes `config`, as the browser lists it. Only ever asked: an encoder is never
// configured with `hardwareAcceleration`, so the browser itself picks its GPU's encoder where
// it has one and its own software one elsewhere.
const onGpu = (config) => supports(Object.assign({}, config,
	{hardwareAcceleration: 'prefer-hardware'}));
// An H.264 High encoder failed this share: every plan after it asks for the ladder's own codecs.
let highBroken = false;
// `codecs` with H.264 High first where the GPU encodes `setup` in High (ladder.js's `highOf`):
// a GPU's High keeps a moving picture far sharper than its Constrained Baseline. Elsewhere,
// and once a High encoder failed, `codecs` as they are, so a software encoder's configuration
// and bytes stay as they were.
const withHigh = async (codecs, setup) => {
	const high = highBroken ? '' : highOf(codecs[0]);
	if (!high) return codecs;
	const config = encoderConfig(high, setup);
	return (await onGpu(config)) ? [high, ...codecs] : codecs;
};
// Whether `config` can be encoded with two temporal layers, and not at the price of a GPU
// encoder (ladder.js's `layerable`). A strong plan is never layered: AV1 so encoded overshoots
// its bitrate by a fifth to a half, and an HEVC plan is kept as simple.
const temporal = async (config) => {
	const hardware = Object.assign({}, config, {hardwareAcceleration: 'prefer-hardware'});
	return layerable(await supports(Object.assign({}, config, {scalabilityMode: 'L1T2'})),
		await supports(hardware),
		await supports(Object.assign({}, hardware, {scalabilityMode: 'L1T2'})));
};
// The strong plan's codec for `rung` at `width` by `height`, or null where the browser encodes
// none: AV1 where the GPU encodes it; else HEVC where the GPU encodes that, which keeps a moving
// picture as sharp as AV1 on the same bits and which far more GPUs have; else AV1 on the
// browser's own encoder, the CPU's work. HEVC is only ever a GPU's (`prefer-hardware`, only
// asked): no browser encodes it on the CPU. An AV1 plan is hinted with what the picture shows.
// An HEVC plan carries no hint (a GPU's encoder gave the same bytes with one), and is not made
// for a desktop. On a page of text a GPU's HEVC looks as good as its H.264 High on the same
// bits, but given half a rung's bits it spent a fifth to three quarters more than H.264 High
// did of a whole rung's, for a gain nobody sees (measured on an NVIDIA RTX 5070 Ti). So a
// picture that looks like a desktop is planned as without stronger compression, which is
// what such a computer sent before, until it moves again.
const strongPick = async (rung, width, height) => {
	const size = {width, height, bitrate: rung.strong.bitrate, framerate: rung.framerate};
	const hint = sense.hint();
	const av1 = encoderConfig(rung.strong.codec, Object.assign({}, size, {contentHint: hint}));
	if (await onGpu(av1)) return {codec: rung.strong.codec, hint};
	if (rung.strong.hevc && await onGpu(encoderConfig(rung.strong.hevc, size))) {
		return hint === 'text' ? null : {codec: rung.strong.hevc, hint: ''};
	}
	return (await supports(av1)) ? {codec: rung.strong.codec, hint} : null;
};
// The first of `codecs` the browser encodes `setup` with, configured: [encoder, codec].
const encoderFor = async (codecs, setup, output, failed) => {
	for (const name of codecs) {
		const config = encoderConfig(name, setup);
		try {
			if (!(await supports(config))) continue;
			const encoder = new VideoEncoder({output, error: failed});
			encoder.configure(config);
			return [encoder, name];
		} catch (e) { /* the next codec */ }
	}
	return [null, ''];
};
// Whether the full layer repeats the world layer's chunks now: a plan made for the world
// layer's size as it is, so a world layer set up again at another size is repeated only once
// the full layer's plan for it has sent its configuration.
const aliased = () => fullState === 'ready' && fullSetup && fullSetup.alias && fullViewers > 0
	&& !!videoSetup && fullSetup.width === videoSetup.width
	&& fullSetup.height === videoSetup.height;
// A world-layer encoder for pictures of `width` by `height`, of the first of its codecs the
// browser encodes them with: [encoder, codec], or [null, ''] once a newer one replaced it or the
// share ended while it was set up (an encoder made meanwhile is closed).
const worldEncoder = async (width, height) => {
	const gen = ++worldGen;
	const setup = {width, height, bitrate: worldBits(width, height), framerate: WORLD_RATE};
	const codecs = await withHigh(WORLD_CODECS, setup);
	let made = '';
	const [encoder, name] = await encoderFor(codecs, setup, (encoded) => {
			if (gen !== worldGen) return;
			const key = encoded.type === 'key';
			frames++;
			chunk(VIDEO, key, encoded.timestamp, encoded, 0);
			if (!aliased()) return;
			fullFrames++;
			chunk(VIDEO, key, encoded.timestamp, encoded, FULL);
		}, () => {
			if (gen !== worldGen) return;
			// A High encoder that fails gives way to the ladder's own codecs at the same size;
			// another is set up again while `mendable`.
			if (made === codecs[0] && codecs[0] !== WORLD_CODECS[0] && !highBroken) {
				highBroken = true;
				renew();
			} else if (mendable(0)) renew();
			else finish('failed', 'codec');
		});
	made = name;
	if (gen === worldGen && state !== 'ended' && state !== 'failed') return [encoder, name];
	if (encoder) encoder.close();
	return [null, ''];
};
const useWorld = (encoder, name) => {
	video = encoder;
	videoName = name;
	codec = name.split('.')[0];
	wantKey = true;
	sinceKey = 0;
};
const setupVideo = async (width, height) => {
	const [encoder, name] = await worldEncoder(width, height);
	if (encoder) useWorld(encoder, name);
	return !!encoder;
};
// Sets the world layer up again at its size once its encoder failed (`highBroken`, `mendable`):
// a new encoder whose configuration goes out before anything it encodes, and a keyframe, as
// `refit` does for a new size. Then plans the full layer again, which may repeat this one.
const renew = async () => {
	if (!videoSetup || state === 'ended' || state === 'failed') return;
	const {width, height} = videoSetup;
	if (video && video.state !== 'closed') {
		try { video.close(); } catch (e) { /* already closed */ }
	}
	video = null;
	const [encoder, name] = await worldEncoder(width, height);
	if (!videoSetup || videoSetup.width !== width || videoSetup.height !== height
		|| state === 'ended' || state === 'failed') {
		if (encoder) encoder.close();
		return;
	}
	if (!encoder) return finish('failed', 'codec');
	useWorld(encoder, name);
	if (live) sendConfig(videoName, videoSetup, 0);
	report();
	choose(asked);
};
// The world layer's picture for pictures of `size`: fitted, never scaled up, into 1280x720 or
// the box the capture is held to where that is smaller (ladder.js's `worldBox`).
const worldSize = (size) => {
	const most = worldBox(box);
	return fit(size.width, size.height, most.width, most.height);
};
// Once the capture's box or its pictures' size moves (a new choice, or a new track's first
// frame), sets the world layer up again where its picture's size changes: a new encoder at the
// new size and bits, whose configuration goes out before anything it encodes, and a keyframe.
// Pictures made for the old size are dropped (`takeVideo`). Then plans the full layer again.
const refit = async () => {
	if (videoSetup && box && source && state !== 'ended' && state !== 'failed') {
		const [width, height] = worldSize(source);
		if (width !== videoSetup.width || height !== videoSetup.height) {
			videoSetup = {width, height};
			if (video && video.state !== 'closed') {
				try { video.close(); } catch (e) { /* already closed */ }
			}
			video = null;
			const [encoder, name] = await worldEncoder(width, height);
			// A newer move took over, or the share ended.
			if (videoSetup.width !== width || videoSetup.height !== height
				|| state === 'ended' || state === 'failed') {
				if (encoder) encoder.close();
				return;
			}
			if (!encoder) return finish('failed', 'codec');
			useWorld(encoder, name);
			if (live) sendConfig(videoName, videoSetup, 0);
			report();
		}
	}
	choose(asked);
};
// A layer's configuration: its video at its nominal frame rate (and, for a full layer of its own,
// the bits a second it is planned at, so a forwarder knows at once what it takes to pass on,
// `layers: 2` when encoded with two temporal layers, and `plain: true` when the strong plan would
// have run but is held to H.264 for a viewer, so a viewer can tell it is the one paying for it),
// the sound both layers share, and the wall clock at timestamp 0. A strong plan's carries STRONG.
// `plain` is only ever set while a viewer asks for request 2 or 3 with stronger compression on,
// so with the setting off, or nobody asking, the bytes stay exactly as without it.
const sendConfig = (name, size, layer, only = false) => {
	const full = layer === FULL && !!size;
	const framerate = full && !size.alias ? size.framerate : WORLD_RATE;
	const video = size && {codec: name, width: size.width, height: size.height, framerate};
	if (video && full && !size.alias) video.bitrate = size.bitrate;
	if (video && full && size.layers === 2) video.layers = 2;
	if (video && full && size.plain) video.plain = true;
	if (video && full && size.plain && size.instead) video.instead = size.instead;
	// A strong plan says when its picture is text: a viewer that converts it for others never
	// makes HEVC of that (codecs.js's `pickTarget`).
	if (video && full && size.strong && size.hint === 'text') video.hint = 'text';
	const flags = layer | (full && size.strong ? STRONG : 0);
	post(CONFIG, flags, new TextEncoder().encode(JSON.stringify({
		video,
		audio: audioSetup && {codec: 'opus', sampleRate: audioSetup.sampleRate,
			numberOfChannels: 2},
		epoch,
	})), only);
};
// Every layer's configuration again, and a keyframe on each: to everyone after a key switch,
// to the relay alone (`only`) for a new socket.
const resend = (only = false) => {
	wantKey = fullWantKey = true;
	// A world layer being set up again sends its own once it is ready (`refit`).
	if (video || !videoSetup) sendConfig(videoName, videoSetup, 0, only);
	if (fullState === 'ready') sendConfig(fullName, fullSetup, FULL, only);
	else if (fullState === 'broken') sendConfig('', null, FULL, only);
};
// The share goes live once the relay admitted it and it holds a key to seal with.
const begin = () => {
	if (live || !accepted || !turn.using || state !== 'connecting') return;
	live = true;
	state = 'live';
	resend();
	// A direct viewer can ask for the full layer before the share is live (its request comes
	// straight from its page, the relay's word and the key by other ways): it is set up now.
	if (fullViewers > 0 && fullSetup && fullState === 'off') setupFull();
	report();
};
// Which of the room's keys seals now. After a change every layer is configured again, with a
// keyframe, so a viewer never needs a picture from before it.
const turn = keyTurn(kit, () => (live ? resend() : begin()));
// A full layer no rung can run says so with a configuration without video, so its viewers
// go back to the world layer.
const breakFull = () => {
	if (fullState === 'broken') return;
	fullState = 'broken';
	if (live) sendConfig('', null, FULL);
	report();
};
const sized = (size) => (size && size.width > 0 && size.height > 0
	? {width: size.width, height: size.height} : null);
const fit = (width, height, most, tall) => {
	const scale = Math.min(1, most / width, tall / height);
	return [Math.max(2, Math.round(width * scale / 2) * 2),
		Math.max(2, Math.round(height * scale / 2) * 2)];
};
// The full layer's plan: the first rung from `from` down the browser can encode, fitted to
// pictures of `size` and never scaled up, with its codecs from the first supported one; null
// when none can run. A rung no larger and no faster than the world layer, or any rung for a
// small source, repeats the world layer rather than encoding it twice (ladder.js's
// `repeatsWorld`): always where its picture fits 960x540 or the source is small, and for a
// larger one (the 720p30 rung) unless it is planned in a strong codec. With stronger compression
// on, a rung that would not always repeat the world layer is planned in the strong codec this
// computer has for it (`strongPick`: AV1, hinted with what the picture shows, or a GPU's HEVC
// for a moving picture) at its strong bits; otherwise as without it, and those plans never
// carry a hint (H.264 given one ignores its bitrate). While a viewer asks for a plain codec
// (`holding`) it plans as without the setting, noting `plain` where the strong plan would have
// run, and which codec that was when not AV1 (`instead`).
const resolve = async (from, size) => {
	const small = smallSource(size, videoSetup, box);
	for (let index = Math.max(0, from); index < ladder.rungs.length; index++) {
		const rung = ladder.rungs[index];
		const [width, height] = fit(size.width, size.height, rung.width, rung.height);
		const setup = {rung: index, alias: false, width, height, framerate: rung.framerate,
			bitrate: rung.bitrate, codecs: [], strong: false, hint: '', plain: false, layers: 1};
		const repeats = repeatsWorld(width, height, rung.framerate, videoSetup, small);
		const repeat = () => Object.assign(setup, {alias: true, width: videoSetup.width,
			height: videoSetup.height, framerate: WORLD_RATE, codecs: [videoName]});
		if (repeats === 'always') return repeat();
		if (strong && !strongBroken && rung.strong) {
			const pick = await strongPick(rung, width, height);
			if (pick && holding('plain')) {
				setup.plain = true;
				// Which strong codec the viewer turned away, when it is not AV1.
				if (familyOf(pick.codec) !== 'av01') setup.instead = familyOf(pick.codec);
			} else if (pick) {
				return Object.assign(setup, {bitrate: rung.strong.bitrate,
					codecs: [pick.codec], strong: true, hint: pick.hint});
			}
		}
		if (repeats) return repeat();
		for (let at = 0; at < rung.codecs.length; at++) {
			const plan = {width, height, bitrate: rung.bitrate, framerate: rung.framerate};
			if (await supports(encoderConfig(rung.codecs[at], plan))) {
				const codecs = await withHigh(rung.codecs.slice(at), plan);
				const layers = holding('stepped')
					&& await temporal(encoderConfig(codecs[0], plan)) ? 2 : 1;
				return Object.assign(setup, {codecs, layers});
			}
		}
	}
	return null;
};
// Moves the full layer to the rung the page asked for, from rung `from` down, once the
// pictures' size is known.
const choose = async (from) => {
	if (asked < 0 || !source || !ladder || !video || !videoSetup) return;
	const token = ++choosing;
	const next = await resolve(from, source);
	if (token === choosing && state !== 'ended' && state !== 'failed') requality(next);
};
// A rung whose encoder cannot start, or fails, gives way to the next one down. A strong plan's
// gives way to the same rung in H.264, and stronger compression stays off for this share.
const fallBack = () => (fullSetup ? choose(fullSetup.rung + 1) : breakFull());
// The full layer's encoder failed while it ran: the same plan again while `mendable`, else the
// plan gives way.
const broke = (setup) => {
	if (performance.now() - boostedAt < BOOST_MS) boostBroken = true;
	if (!mendable(1) || setup !== fullSetup) return giveWay(setup);
	fullSetup = null;
	requality(setup);
};
const giveWay = (setup) => {
	// A High plan's encoder gives way to the same rung in the ladder's own codecs.
	if (!setup.strong && !highBroken && highOf(setup.codecs[1] || '') === setup.codecs[0]) {
		highBroken = true;
		report();
		return choose(setup.rung);
	}
	if (!setup.strong) return fallBack();
	strongBroken = true;
	report();
	return choose(setup.rung);
};
// Moves the full layer to plan `next`: the old encoder stops, and the new one starts once a
// viewer wants it (at once when one does), sending its configuration and a keyframe, where
// the relay switches its viewers. Null stops the full layer.
const requality = (next) => {
	if (next && fullSetup && fullState !== 'broken'
		&& JSON.stringify(next) === JSON.stringify(fullSetup)) return;
	fullGen++;
	if (fullEncoder && fullEncoder.state !== 'closed') {
		try { fullEncoder.close(); } catch (e) { /* already closed */ }
	}
	fullEncoder = null;
	fullSetup = next;
	fullState = 'off';
	fullWantKey = true;
	fullSinceKey = 0;
	nextAt[1] = -Infinity;
	if (!next) breakFull();
	else if (live && fullViewers > 0) setupFull();
	report();
};
const setupFull = async () => {
	const gen = fullGen, setup = fullSetup;
	fullState = 'setting';
	if (setup.alias) {
		fullName = videoName;
		fullState = 'ready';
		wantKey = true;
		sendConfig(fullName, setup, FULL);
		return report();
	}
	const [bitrate, framerate] = rates(FULL);
	const config = {width: setup.width, height: setup.height, bitrate, framerate};
	if (setup.strong && setup.hint) config.contentHint = setup.hint;
	if (setup.layers === 2) config.scalabilityMode = 'L1T2';
	const [encoder, name] = await encoderFor(setup.codecs, config,
		(encoded, metadata) => {
			if (gen !== fullGen) return;
			fullFrames++;
			fullBytes += encoded.byteLength;
			// A layered plan's pictures above the base layer are ones no other refers to.
			const key = encoded.type === 'key', svc = metadata && metadata.svc;
			const droppable = setup.layers === 2 && !key && !!svc && svc.temporalLayerId > 0;
			chunk(VIDEO, key, encoded.timestamp, encoded, FULL | (droppable ? DROPPABLE : 0));
		}, () => {
			if (gen === fullGen) broke(setup);
		});
	if (!live || gen !== fullGen) {
		if (encoder) encoder.close();
		return;
	}
	if (!encoder) return giveWay(setup);
	fullEncoder = encoder;
	fullConfig = encoderConfig(name, config);
	fullName = name;
	fullState = 'ready';
	fullWantKey = true;
	boosted = 1;
	reboost();
	sendConfig(fullName, setup, FULL);
	report();
};
const encode = (encoder, bitmap, timestamp, key) => {
	const frame = new VideoFrame(bitmap, {timestamp});
	bitmap.close();
	encoder.encode(frame, {keyFrame: key});
	frame.close();
};
const takeVideo = (bitmap, timestamp) => {
	if (!live || !videoSetup || !video || video.state !== 'configured'
		|| video.encodeQueueSize > 2 || backlog() > BACKLOG || unwatched()
		|| bitmap.width !== videoSetup.width || bitmap.height !== videoSetup.height) {
		bitmap.close();
		wantKey = true;
		return;
	}
	// A full layer that repeats this one takes its keyframes from it.
	if (fullWantKey && aliased()) {
		wantKey = true;
		fullWantKey = false;
	}
	const key = wantKey || due(0) || ++sinceKey >= keyEvery();
	if (key) {
		sinceKey = 0;
		wantKey = false;
		keyAt[0] = performance.now();
		keyDue[0] = 0;
	}
	encode(video, bitmap, timestamp, key);
};
// The world layer's viewers come first: this layer yields at half the backlog. A picture
// made for an older plan's size is dropped. On the strong plan, a picture dropped only because
// the encoder's queue is full asks for no keyframe: a software AV1 encoder near its limit would
// otherwise be handed one after every picture it could not take, and fall further behind.
const takeFull = (bitmap, timestamp) => {
	if (!fullSetup || fullSetup.alias) return bitmap.close();
	const running = live && fullState === 'ready' && fullViewers > 0 && fullEncoder
		&& fullEncoder.state === 'configured' && bitmap.width === fullSetup.width
		&& bitmap.height === fullSetup.height;
	const slow = running && fullEncoder.encodeQueueSize > 2, backed = backlog() > BACKLOG / 2;
	if (!running || slow || backed) {
		if (running) fullLost++;
		if (slow) fullSlow++;
		bitmap.close();
		if (!slow || backed || !fullSetup.strong) fullWantKey = true;
		return;
	}
	const key = fullWantKey || due(1) || ++fullSinceKey >= fullKeyEvery();
	if (key) {
		fullSinceKey = 0;
		fullWantKey = false;
		keyAt[1] = performance.now();
		keyDue[1] = 0;
	}
	encode(fullEncoder, bitmap, timestamp, key);
};
const make = (frame, size, layer, take, stamp) => {
	making[layer]++;
	return createImageBitmap(frame, {resizeWidth: size.width, resizeHeight: size.height,
		resizeQuality: 'medium'}).then((bitmap) => {
		making[layer]--;
		take(bitmap, stamp);
	}, () => { making[layer]--; });
};
// Paces one layer on the frames' capture times: on average at most one frame a `gap`,
// with a frame up to a quarter gap early still on time, so an uneven source (a window
// drawing 45 frames a second) still gives the layer its whole rate. A clock that jumps
// back, as a new track's does, starts again.
const paced = (layer, at, gap) => {
	let next = nextAt[layer];
	if (at < next - 2 * gap) next = -Infinity;
	if (at < next - gap / 4) return false;
	nextAt[layer] = (at - next > gap ? at : next) + gap;
	return true;
};
// Each layer's picture again from the held frame, stamped now, while someone watches.
const refresh = () => {
	const now = performance.now();
	for (const layer of [0, 1]) {
		if (!keyDue[layer] || now < keyDue[layer]) continue;
		keyDue[layer] = 0;
		if (layer) fullWantKey = true;
		else wantKey = true;
		if (now - heldAt >= KEY_SOON_MS) heldAt = -Infinity;
	}
	if (!held.any || !live || !videoSetup || clockOffset === null || unwatched()
		|| now - heldAt < REFRESH_MS) return;
	const frame = held.open();
	if (!frame) return;
	heldAt = now;
	const stamp = Math.round(((performance.timeOrigin + now) / 1000 + clockOffset) * 1e6);
	const made = [];
	if (fullSetup && !fullSetup.alias && fullState === 'ready' && fullViewers > 0
		&& making[1] < 2) made.push(make(frame, fullSetup, 1, takeFull, stamp));
	if (making[0] < 2) made.push(make(frame, videoSetup, 0, takeVideo, stamp));
	Promise.allSettled(made).then(() => frame.close());
};
// A viewer's ask for a keyframe of the full layer or the world layer, from a direct viewer or
// the relay: a full layer that repeats the world layer takes its keyframes from it.
const askedKey = (full) => {
	const now = performance.now(), layer = full && fullSetup && !fullSetup.alias ? 1 : 0;
	if (now - keyAt[layer] < KEY_GAP_MS) {
		keyDue[layer] = keyAt[layer] + KEY_GAP_MS;
		return;
	}
	if (layer) fullWantKey = true;
	else wantKey = true;
	if (now - heldAt < KEY_SOON_MS) return;
	heldAt = -Infinity;
	refresh();
};
// Reads the flat share of a frame (content.js): drawn once at its own size, then a 4 by 3 grid
// of TILE-pixel tiles spread over it, or all of it when it is smaller than a tile.
const flatShare = (frame) => {
	const width = frame.displayWidth, height = frame.displayHeight;
	if (!lens || lens.canvas.width !== width || lens.canvas.height !== height) {
		const canvas = new globalThis.OffscreenCanvas(width, height);
		lens = canvas.getContext('2d', {willReadFrequently: true});
	}
	lens.drawImage(frame, 0, 0, width, height);
	const tiles = width < TILE || height < TILE ? [[0, 0, width, height]]
		: Array.from({length: 12}, (_, at) => [Math.round((width - TILE) * (at % 4) / 3),
			Math.round((height - TILE) * Math.floor(at / 4) / 2), TILE, TILE]);
	let flat = 0, total = 0;
	for (const [x, y, wide, tall] of tiles) {
		const pixels = new Uint32Array(lens.getImageData(x, y, wide, tall).data.buffer);
		const counted = flatBlocks(pixels, wide, tall);
		flat += counted.flat;
		total += counted.total;
	}
	return total ? flat / total : 0;
};
// While stronger compression is on and someone watches, a look at the held frame at most
// every LOOK_MS; a changed verdict plans the full layer again, which restarts its encoder with
// the new hint.
const lookAt = () => {
	const now = performance.now();
	if (!strong || strongBroken || !looking || !held.any || !live || unwatched()
		|| now - lookedAt < LOOK_MS) return;
	lookedAt = now;
	const frame = held.open();
	if (!frame) return;
	try {
		if (sense.look(flatShare(frame), now)) choose(asked);
	} catch (e) {
		looking = false;
	}
	frame.close();
};
// Reads a captured track's frames, as the page's frame callbacks would have: the world
// layer at up to 30 a second, the full layer at up to its rung's rate while wanted. Each is
// stamped on the page's audible clock when it arrives.
// Every frame closes once its pictures and the copy to hold are made, and none is kept: the
// browser gives no more than two at once (last-picture.js). The newest track's frames say what
// size the pictures come at: its first fits the world layer to that size and plans the full
// layer for it, as after the page moved the capture to another box (`refit`), and a size that
// changes later (a window resized) is kept for the next plan.
const pull = async (readable) => {
	const reader = trackReader = readable.getReader();
	nextAt[0] = nextAt[1] = -Infinity;
	source = null;
	for (;;) {
		let read;
		try {
			read = await reader.read();
		} catch (e) {
			break;
		}
		if (read.done) break;
		const frame = read.value;
		heldAt = performance.now();
		const made = [held.keep(frame)];
		if (trackReader === reader && frame.displayWidth > 0 && frame.displayHeight > 0) {
			const first = !source;
			source = {width: frame.displayWidth, height: frame.displayHeight};
			if (first) refit();
		}
		if (live && videoSetup && clockOffset !== null && !unwatched()) {
			const wall = (performance.timeOrigin + performance.now()) / 1000;
			const stamp = Math.round((wall + clockOffset) * 1e6);
			const at = frame.timestamp / 1000;
			if (fullSetup && !fullSetup.alias && fullState === 'ready' && fullViewers > 0
				&& making[1] < 2 && paced(1, at, 1000 / rates(FULL)[1])) {
				made.push(make(frame, fullSetup, 1, takeFull, stamp));
			}
			if (making[0] < 2 && paced(0, at, 1000 / rates(0)[1])) {
				made.push(make(frame, videoSetup, 0, takeVideo, stamp));
			}
		}
		Promise.allSettled(made).then(() => frame.close());
	}
	if (trackReader === reader) trackReader = null;
};
const setupAudio = async (sampleRate) => {
	const config = {codec: 'opus', sampleRate, numberOfChannels: 2,
		bitrate: audioSetup.bitrate || 160000};
	try {
		if (!(await AudioEncoder.isConfigSupported(config)).supported) return false;
		const made = new AudioEncoder({
			output: (encoded) => {
				if (encoded.byteLength > QUIET_BYTES) quiet = 0;
				else if (++quiet > QUIET_KEEP && (quiet - QUIET_KEEP) % QUIET_EVERY) return;
				packets++;
				chunk(AUDIO, false, encoded.timestamp, encoded, 0);
			},
			// The sound's encoder set up again while `mendable`; its packets need no keyframe.
			error: () => {
				if (audio !== made) return;
				audio = null;
				if (!mendable(2)) return finish('failed', 'codec');
				setupAudio(sampleRate).then((ok) => { if (!ok) finish('failed', 'codec'); });
			},
		});
		audio = made;
		made.configure(config);
		return true;
	} catch (e) {
		return false;
	}
};
const connect = (url, ticket) => {
	// The counters move with every chunk; the page reads them a few times a second.
	timer = setInterval(() => {
		refresh();
		lookAt();
		const since = lostAt || doubtAt;
		if (since && performance.now() - since > RELINK_WAIT_MS) finish('failed', 'closed');
		report();
	}, 250);
	ws = dial(url, ticket);
};
// Whether a socket that closed with `closed` was lost rather than let go: no code the relay
// sends itself, nor one that ends the share. A sharer's socket the relay replaced made way for
// one of its own page's newer sockets, which takes over or is asked for again.
const lostWith = (closed) => !ENDING_CODES.includes(closed) && (closed === REPLACED
	|| closed < RELAY_CODES[0] || closed > RELAY_CODES[1]);
// Opens a relay socket with `ticket`: the share's first, or a new one for a lost socket.
const dial = (url, ticket) => {
	const socket = new WebSocket(url);
	socket.binaryType = 'arraybuffer';
	socket.onopen = () => socket.send(ticket);
	socket.onmessage = (event) => {
		if ((ws !== socket && next !== socket) || !(event.data instanceof ArrayBuffer)) return;
		const bytes = new Uint8Array(event.data);
		if (bytes.length < 3 || bytes[0] !== WIRE) return;
		if (socket === next) {
			if (bytes[1] !== ACCEPTED || !live) return;
			// The relay closed the old socket as it took this one (`_replace_older`); its
			// viewers wait for each layer's configuration and a keyframe.
			const old = ws;
			ws = next;
			next = null;
			lostAt = doubtAt = 0;
			code = 0;
			old.onclose = old.onmessage = null;
			if (old.readyState < 2) {
				try { old.close(1000); } catch (e) { /* already closing */ }
			}
			resend(true);
		} else if (bytes[1] === ACCEPTED && !accepted && state === 'connecting') {
			accepted = true;
			begin();
		} else if (bytes[1] === KEY_ASK && bytes.length >= 4) {
			askedKey(!!(bytes[2] & FULL));
		} else if (bytes[1] === VIEWERS && bytes.length >= 5) {
			// The viewers, then those asking for the full layer, in a plain codec, and stepped;
			// a count the relay does not send is 0.
			const count = (at) => (bytes.length >= at + 2 ? bytes[at] | (bytes[at + 1] << 8) : 0);
			audience(count(3), {full: count(5), plain: count(7), stepped: count(9)}, peers,
				peerCounts);
		}
		report();
	};
	socket.onclose = (event) => {
		if (socket === next) {
			// A new socket that did not take: the old one, if it still works, carries on, and
			// the page asks for another ticket while it may.
			next = null;
			code = event.code;
			if (!lostAt) doubtAt = doubtAt || performance.now();
			return report();
		}
		if (ws !== socket) return;
		code = event.code;
		// Lost on the way, or replaced by a new socket whose word has not come yet: the share
		// runs on for its direct viewers.
		if (accepted && live && lostWith(code)) {
			lostAt = lostAt || performance.now();
			doubtAt = 0;
			audience(0, {full: 0, plain: 0, stepped: 0}, peers, peerCounts);
			return report();
		}
		if (accepted) finish(ENDING_CODES.includes(code) ? 'ended' : 'failed', 'closed');
		else finish('failed', 'rejected');
	};
	return socket;
};
onmessage = async (event) => {
	const message = event.data;
	if (message.type === 'start') {
		videoSetup = message.video;
		audioSetup = message.audio;
		ladder = message.ladder && Array.isArray(message.ladder.rungs) ? message.ladder : null;
		onDemand = !!message.onDemand;
		strong = !!message.strong;
		epoch = typeof message.epoch === 'number' && isFinite(message.epoch)
			? message.epoch : null;
		// A world layer a `refit` set up again meanwhile is that one's to finish.
		const gen = worldGen + 1;
		if (videoSetup && !(await setupVideo(videoSetup.width, videoSetup.height))
			&& worldGen === gen) videoSetup = null;
		if (audioSetup && !(await setupAudio(audioSetup.sampleRate))) audioSetup = null;
		if (state !== 'connecting') return;
		if (!videoSetup && !audioSetup) return finish('failed', 'codec');
		connect(message.url, message.ticket);
		choose(asked);
		report();
	} else if (message.type === 'quality') {
		// The rung to send and the box the capture is held to: the full layer moves to the
		// rung, and the world layer follows a box that moved (not a step of auto-quality.js's,
		// nor a window resized meanwhile). A page that grabs the pictures itself says their size
		// too.
		if (!Number.isInteger(message.rung)) return;
		const was = box;
		asked = message.rung;
		box = sized(message.box);
		source = sized(message.source) || source;
		if (!was || !box || was.width !== box.width || was.height !== box.height) refit();
		else choose(asked);
	} else if (message.type === 'strong') {
		// Stronger compression turned on or off: the full layer is planned again.
		strong = !!message.on;
		choose(asked);
	} else if (message.type === 'boost') {
		boost = message.times >= 1 && message.times <= 4 ? message.times : 1;
		reboost();
	} else if (message.type === 'video') {
		takeVideo(message.bitmap, message.timestamp);
	} else if (message.type === 'full') {
		takeFull(message.bitmap, message.timestamp);
	} else if (message.type === 'clock') {
		clockOffset = typeof message.offset === 'number' && isFinite(message.offset)
			? message.offset : null;
	} else if (message.type === 'track') {
		if (state === 'ended' || state === 'failed') message.readable.cancel().catch(() => {});
		else pull(message.readable);
	} else if (message.type === 'port') {
		port = message.port;
		port.onmessage = (block) => {
			if (!live || !audioSetup || !audio || audio.state !== 'configured') return;
			const left = block.data.left, right = block.data.right, rate = audioSetup.sampleRate;
			const planes = new Float32Array(left.length * 2);
			planes.set(left, 0);
			planes.set(right, left.length);
			const input = new AudioData({format: 'f32-planar', sampleRate: rate,
				numberOfFrames: left.length, numberOfChannels: 2,
				timestamp: Math.round(block.data.frame / rate * 1e6), data: planes});
			audio.encode(input);
			input.close();
		};
	} else if (message.type === 'keys') {
		turn.take(message.list, message.current, message.fresh, message.cut);
	} else if (message.type === 'key') {
		askedKey(!!message.full);
	} else if (message.type === 'relink') {
		// A newer ticket replaces a socket still on its way, closed with no goodbye: had the
		// relay taken it meanwhile, it holds the share for the newer one.
		if (!live || typeof message.ticket !== 'string') return;
		if (next) {
			next.onclose = next.onmessage = null;
			try { next.close(4000); } catch (e) { /* already closing */ }
		}
		next = dial(message.url, message.ticket);
		report();
	} else if (message.type === 'direct') {
		audience(viewers, relayCounts, message.viewers | 0, {full: message.full | 0,
			plain: message.plain | 0, stepped: message.stepped | 0});
		report();
	} else if (message.type === 'stop') {
		finish('ended', '');
		close();
	}
};
