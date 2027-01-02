// The streaming engine's face: links that share a capture or watch a stream, over the server's
// relay or a direct WebRTC channel, sealed end to end with the room's keys.
//
// A link is named by the id `share`, `watch` or `direct` returns. Nothing here knows about
// rooms: streams.js asks the server for tickets, carries the signals `signals` hands it to
// the other member, hands in the ones that arrive (`inbound`), and calls `tick` a few times a
// second and `show` every display frame. Direct links ride `peers`, the one connection this
// page shares with each other member, which streams.js tells who the page is.
// Ported from Untitled Friends Game (scripts/media/web_media_link.gd).

import {loudness} from './audio.js';
import {page as uplink} from './capacity.js';
import {SAY, callKeys, dropCallKeys, heardFrom} from './call.js';
import {AV1, HEVC} from './codecs.js';
import {
	TRIAL, attach, attachPictures, attachSound, balance, becomeLeaf, closeDirect, direct, inbound,
	namedBelow, queuedBelow, reattach, report, serving, signals, takenBelow, upkeep, wantsFull, watchDirect,
} from './direct.js';
import {LABEL, laneStats, lanesOf} from './lane.js';
import {LABEL as PICTURES_LABEL, picsStats} from './pictures.js';
import * as peers from './peers.js';
import {DEFAULT, RUNGS, highOf, ladder} from './ladder.js';
import {qualityStatus} from './quality.js';
import {reach as chip} from './reach.js';
import {riseOf} from './rise.js';
import {LABEL as SCREENS_LABEL, attachScreens, screensTick, shared} from './screens.js';
import {SWITCH_MS} from './seal.js';
import {clock, mute, regrab, relink, requalify, share, stopShare, strengthen} from './share.js';
import {CONFIG, drop, links, supported} from './state.js';
import {syncKeys, syncStatus, syncTick} from './timing.js';
import {
	LABEL as UPLOAD_LABEL, answerCheck, checkDue, checkTick, checkUplink, resetChecks,
} from './upload-check.js';
import {
	ask, away, cannotDecode, decoders, leaveSeat, moveView, opened, pictureOff, present, reclock,
	restore, seat, setNoLarge, watch,
} from './watch.js';

const rtc = peers.rtc;
let strongAsked = null, strongHardAsked = null, placesAsked = null;
// Whether this browser decodes each strong codec, AV1 and HEVC, asked once as the page loads;
// true where it cannot be asked. A watch takes a full layer in a strong codec its page does not
// decode in H.264 instead (watch.js's forms).
const decoded = (codec) => (supported && typeof VideoDecoder.isConfigSupported === 'function'
	? VideoDecoder.isConfigSupported({codec, codedWidth: 1920, codedHeight: 1080})
		.then((result) => !!result.supported, () => false)
	: Promise.resolve(true));
// In the TV app the stick's chip has to play it too (reach.js).
const no = Promise.resolve(false);
const strongDecoded = chip.av1 ? decoded(RUNGS[3].av1) : no;
const hevcDecoded = chip.hevc ? decoded(RUNGS[3].hevc) : no;
strongDecoded.then((able) => { if (!able) cannotDecode('av01'); });
hevcDecoded.then((able) => { if (!able) cannotDecode('hvc1'); });
if (chip.no1440) setNoLarge(true);
// Whether the graphics card decodes video for this browser at all: H.264, which every card
// that decodes anything does (`prefer-hardware`, only ever asked). False with the browser's
// graphics acceleration switched off; true where it cannot be asked.
const gpuDecoded = supported && typeof VideoDecoder.isConfigSupported === 'function'
	? VideoDecoder.isConfigSupported({codec: RUNGS[3].codecs[0], codedWidth: 1920,
		codedHeight: 1080, hardwareAcceleration: 'prefer-hardware'})
		.then((result) => !!result.supported, () => true)
	: Promise.resolve(true);
// Whether the browser encodes `config`, on a GPU's encoder alone with `hardware`
// (`prefer-hardware`, only ever asked).
const encodes = async (config, hardware) => {
	try {
		return !!(await VideoEncoder.isConfigSupported(hardware
			? Object.assign({}, config, {hardwareAcceleration: 'prefer-hardware'})
			: config)).supported;
	} catch (e) {
		return false;
	}
};
// A rung's strong plan as its encoder is configured, in AV1 or, with `hevc`, in HEVC.
const strongConfig = (rung, hevc) => {
	const config = {codec: hevc ? rung.strong.hevc : rung.strong.codec, width: rung.width,
		height: rung.height, bitrate: rung.strong.bitrate, framerate: rung.framerate,
		latencyMode: 'realtime'};
	if (hevc) config.hevc = {format: 'annexb'};
	return config;
};
// Where and in which codec this computer encodes a rung's strong plan, as the share's worker
// picks it (encoder.worker.js's `strongPick`): AV1 on the GPU, else HEVC on the GPU, else AV1 on
// the CPU. {place: 'gpu', 'cpu' or '', codec: 'av01', 'hvc1' or ''}.
const strongPlace = async (rung) => {
	const av1 = strongConfig(rung, false);
	if (await encodes(av1, true)) return {place: 'gpu', codec: 'av01'};
	if (await encodes(strongConfig(rung, true), true)) return {place: 'gpu', codec: 'hvc1'};
	return (await encodes(av1, false)) ? {place: 'cpu', codec: 'av01'} : {place: '', codec: ''};
};
// Whether this browser encodes the default rung's strong plan at all, or with `hardware` on a
// GPU's encoder alone.
const strongCheck = async (hardware) => {
	if (typeof VideoEncoder !== 'function' || !VideoEncoder.isConfigSupported) return false;
	const {place} = await strongPlace(ladder().rungs[DEFAULT]);
	return hardware ? place === 'gpu' : !!place;
};

// Where this computer encodes each rung's plans, as the browser lists it, for the sizes and
// rates the rung asks for: for each rung, `strong` its strong plan (ladder.js's `strong`), with
// the codec that plan is in here (`codec`: 'av01' or 'hvc1', `strongPlace`), and `plain` the one
// without it (H.264 where the browser has it), each 'gpu' where the GPU's encoder takes it
// (`prefer-hardware`, only ever asked), 'cpu' where only the browser's own encoder does, and ''
// where neither does. The plain plan is the first of the rung's codecs the browser encodes, in
// High where the GPU takes that, as the share's worker picks it (encoder.worker.js's
// `encoderFor`, `withHigh`).
const placesCheck = async () => {
	if (typeof VideoEncoder !== 'function' || !VideoEncoder.isConfigSupported) return [];
	const able = encodes;
	const configOf = (codec, rung, bitrate) => {
		const config = {codec, width: rung.width, height: rung.height, bitrate,
			framerate: rung.framerate, latencyMode: 'realtime'};
		if (codec.startsWith('avc1')) config.avc = {format: 'annexb'};
		return config;
	};
	const places = [];
	for (const rung of ladder().rungs) {
		const strong = await strongPlace(rung);
		const place = {strong: strong.place, codec: strong.codec, plain: ''};
		for (const codec of rung.codecs) {
			const plain = configOf(codec, rung, rung.bitrate);
			if (!(await able(plain))) continue;
			const high = highOf(codec);
			const gpu = (!!high && await able(configOf(high, rung, rung.bitrate), true))
				|| await able(plain, true);
			place.plain = gpu ? 'gpu' : 'cpu';
			break;
		}
		places.push(place);
	}
	return places;
};

// What a link is doing, for the page: `state` is connecting, live, ended or failed (then
// `error` says why), `frames` the pictures sent or shown, `audio` the sound packets sent or
// played, `viewers` everyone a share reaches, `direct` those it serves itself, `orphan`
// why a direct watch lost its source, `sync` the shared delay or clock error in ms (-1 on its
// own lead), `quality` the full layer's plan, `answered` whether a direct watch's source answered
// its ask, `lost` whether a share's relay socket was lost (or a new one failed while the old
// may have died unseen) and waits for a new ticket (`relink`), and `dialing` whether a new
// socket is on its way. `call`: for a voice watch, whether it hears the voice on call audio
// (call.js); for a voice share, how many listeners do.
// Everyone a share reaches peer to peer: its direct viewers, and the viewers each one reports
// forwarding to (a report lists the viewer itself first).
const reach = (link) => serving(link).reduce(
	(count, peer) => count + (peer.tree ? peer.tree.length : 1), 0);
const stats = (link) => {
	const sharing = link.role === 'share';
	const peers = sharing ? serving(link).length : link.direct && link.state === 'live' ? 1 : 0;
	return {
		state: link.state,
		error: link.error,
		code: link.code,
		width: link.width,
		height: link.height,
		frames: sharing ? link.frames : link.uploaded,
		audio: link.audio,
		viewers: link.viewers + (sharing ? reach(link) : serving(link).length),
		direct: peers,
		bytes: link.bytes + (sharing ? link.directBytes : 0),
		lead: Math.round(link.lead * 1000),
		latency: Math.round(link.latency),
		codec: link.codec,
		layer: link.layer,
		fullFrames: link.fullFrames,
		unopened: link.unopened,
		orphan: link.orphan || '',
		// Whether a watch's source took it on a guess of what its uplink carries (direct.js).
		trial: !sharing && !!((link.caps2 || 0) & TRIAL),
		answered: !!link.answered,
		lost: !!link.lost,
		dialing: !!link.dialing,
		sync: syncStatus(link),
		quality: qualityStatus(link),
		sound: sharing ? null : {...laneStats(link), concealed: link.concealed || 0},
		call: sharing ? serving(link).filter((peer) => peer.call).length : !!link.call,
		// A voice that called before this page's sound could play, and waits for it.
		callWaits: !!link.callWaiting,
		// For a screen's share: whether it plans with another screen's page (screens.js).
		planned: sharing && shared(link),
		lanes: lanesOf(serving(link), performance.now()),
		// For the connection report (report.js), counted over the link's life: keyframes this
		// watch asked its source for, coders set up again after an error, pictures not shown
		// for coming too late (live first), and sounds not played for the same.
		keysAsked: link.keysAsked || 0,
		remade: link.remade || 0,
		late: link.late || 0,
		unplayed: link.unplayed || 0,
		// How much later than usual the stream reaches a watch (ms, rise.js), and for a share
		// how many of its direct viewers say so (direct.js's `queuedBelow`).
		queue: sharing ? 0 : link.rise ? riseOf(link.rise, performance.now()).queue : 0,
		queued: sharing ? serving(link).filter((peer) => queuedBelow(link, peer,
			performance.now())).length : !!link.rise && link.rise.queued,
		// A watch's picture lane (pictures.js): open, messages, and messages its source gave up;
		// for a share, how many direct viewers take their pictures on one.
		pictures: sharing ? serving(link).filter((peer) => peer.picsLive).length
			: {...picsStats(link), carries: !!link.picsVideo && !!link.pics},
	};
};

export const engine = {
	supported,
	rtc,
	share,
	// A new ticket for a share whose relay socket was lost.
	relink(id, url, ticket) {
		const link = links.get(id);
		if (link && link.role === 'share') relink(link, url, ticket);
	},
	watch,
	direct,
	reattach,
	// This page's upload as measured (capacity.js), in bits a second: `upload` 0 until a
	// shortage measured it, and `held`, the most it was seen to send.
	uplink: () => ({upload: uplink.upload, held: uplink.held}),
	inbound,
	signals,
	// The connections this page shares with other members, one each, and a channel one of them
	// opened on theirs for the stream link `id` serves (false when the link did not expect it):
	// the stream's own, its sound lane, labelled as the stream with `soundLabel` after it, or its
	// picture lane, with `picturesLabel` after it.
	peers,
	attach,
	attachSound,
	soundLabel: LABEL,
	attachPictures,
	picturesLabel: PICTURES_LABEL,
	// The channel on which the pages that share screens tell each other their plans (screens.js),
	// labelled `screensLabel` alone, for this page's own screen share `id`.
	attachScreens,
	screensLabel: SCREENS_LABEL,
	// This page's checks of its uplink (upload-check.js): whether one is `due`, `start` one with the
	// first of the members given that answers (and tell others what it found), `tick` for the
	// page's tick, and `reset` for a page that is someone new. `answer` takes the channel, labelled
	// `uploadLabel`, another member opened for theirs.
	check: {due: checkDue, start: checkUplink, tick: checkTick, reset: resetChecks,
		answer: answerCheck},
	uploadLabel: UPLOAD_LABEL,
	// Runs a link's upkeep and returns its stats, or null for a link that is gone. `level` is
	// a watch's volume (0 to 5); `full` whether it wants the full layer (a screen watch on a page
	// that is away asks as if it did not: watch.js's `away`); `videoOff` whether its picture is
	// turned off; `tree` whether the room forwards (a voice's does not) and `leaf` whether this
	// watch takes no viewers of its own (one that becomes a leaf lets those it has go); `quality`
	// the rung a share sends, and `choice` the rung its sharer picked, which its capture is held
	// to (`quality` itself when not given); `strong` whether a share's full layer uses stronger
	// compression; `plain` and `noHevc` the ids of the members whose browsers cannot decode AV1
	// and HEVC, as the room knows them, `no1440` those who play nothing over 1080p (a watch may make
	// its picture smaller for one: convert.js), `wish` the rung a share would go out at but for them
	// (size.js), `here` those of every member present, and `sharers` those of
	// the other members sharing a screen, for a screen's share to plan with (screens.js); `spared`
	// whether a watch had a converter's stream within SPARE_MS (cover.js), which on the relay
	// keeps its request for a plain codec to itself (watch.js's `ask`); `view` the pop-out's view
	// whose window shows a watch, or none for the page's (watch.js).
	tick(id, options) {
		const link = links.get(id);
		if (!link) return null;
		const {level = 1, full = false, videoOff = false, tree = false, leaf = false,
			quality, plain, noHevc, no1440, wish, place = null, slide = false, clean = null} = options || {};
		const choice = options && Number.isInteger(options.choice) ? options.choice : quality;
		const sharing = link.role === 'share';
		const was = link.level;
		link.level = level;
		if (!sharing && link.voice) {
			// The cleanup first: a voice that was silent is never heard without it.
			link.clean = clean;
			if (link.chain) link.chain.set(clean, was === 0);
		}
		if (link.gain) link.gain.gain.value = level;
		if (!sharing && link.voice) {
			link.place = place;
			link.slide = slide;
			if (link.gain) seat(link);
		}
		link.tree = !!tree; // a share holds offers for a viewer yet to report only in a tree room
		if (!sharing) {
			becomeLeaf(link, !!leaf || !!link.voice);
			link.spared = !!(options && options.spared);
			const view = (options && options.view) || null;
			if ((link.view || null) !== view) moveView(link, view);
			link.away = !link.voice && away(undefined, view);
			link.fullScreen = !!full && !videoOff;
			pictureOff(link, videoOff);
			// A direct watch asks from the moment its source takes it, not only once live: one
			// sent a full layer it cannot decode has nothing to go live on until its request
			// brings H.264.
			if (link.state === 'live' || (link.state === 'connecting' && link.direct
				&& link.accepted)) {
				reclock(link);
				ask(link, link.fullScreen && !link.away, wantsFull(link), namedBelow(link), undefined,
					takenBelow(link));
			}
		}
		if (Array.isArray(no1440)) link.no1440 = new Set(no1440);
		if (sharing && Number.isInteger(wish)) link.wish = wish;
		// The strong codecs each member's browser cannot decode, by id, for placing them
		// (cover.js): a viewer says what it takes itself once it reports.
		if (sharing && (Array.isArray(plain) || Array.isArray(noHevc))) {
			link.cannot = new Map((plain || []).map((member) => [member, AV1]));
			for (const member of noHevc || []) {
				link.cannot.set(member, (link.cannot.get(member) || 0) | HEVC);
			}
		}
		// The members in the room now, for whether a converter that went away may come back.
		if (sharing && Array.isArray(options && options.here)) link.here = new Set(options.here);
		if (sharing && Number.isInteger(quality)
			&& (quality !== link.quality || choice !== link.choice)) {
			requalify(link, quality, choice);
		}
		if (sharing && options && typeof options.strong === 'boolean') {
			strengthen(link, options.strong);
		}
		if (sharing && link.clone) clock(link, false);
		if (sharing) regrab(link);
		if (link.direct) watchDirect(link);
		syncTick(link);
		upkeep(link);
		report(link);
		if (sharing) balance(link);
		if (sharing && Array.isArray(options && options.sharers)) screensTick(link, options.sharers);
		return stats(link);
	},
	// The person's "Try again now": a watch that stepped down for falling behind goes back to the
	// best form it may take at once (watch.js's `restore`), which its next `tick` asks for.
	// Nothing for a share or a link that is gone.
	restore(id) {
		const link = links.get(id);
		return !!link && link.role === 'watch' && restore(link, performance.now());
	},
	// Draws a watch's due picture; call once a display frame.
	show(id) {
		const link = links.get(id);
		if (link && link.role === 'watch' && link.state === 'live') present(link);
	},
	// The canvas a watch draws on, or null for none. A watch keeps drawing where the last one
	// left off, so a canvas handed from one link to the next never goes blank between them.
	canvas(id, canvas) {
		const link = links.get(id);
		if (!link || link.role !== 'watch' || link.canvas === canvas) return;
		link.canvas = canvas;
		link.context = null;
	},
	// How loud a voice's watch is as it arrives, before the listener's volume for it: its RMS,
	// 0 to 1 of full scale. 0 for any other link, and until the voice's first sound plays.
	loudness(id) {
		const link = links.get(id);
		return link && link.gauge ? loudness(link.gauge) : 0;
	},
	// Silences a share's sound without stopping it.
	mute(id, on) {
		const link = links.get(id);
		if (link && link.role === 'share') mute(link, on);
	},
	// Whether this browser can encode the default rung's full layer with stronger compression
	// (ladder.js's `strong`, in AV1 or on a GPU in HEVC), asked once: false where it has no
	// VideoEncoder.
	strongSupported() {
		if (!strongAsked) strongAsked = strongCheck(false);
		return strongAsked;
	},
	// Whether this computer's GPU has an encoder for it, asked once. The share's worker never
	// names one: left to itself, the browser encodes on the GPU where it can and on the CPU
	// where it cannot, so this only says which to expect.
	strongHardware() {
		if (!strongHardAsked) strongHardAsked = strongCheck(true);
		return strongHardAsked;
	},
	// Where this computer encodes each rung's strong and H.264 plans, 'gpu', 'cpu' or '', and
	// the strong plan's codec there (see `placesCheck`), asked once: what the toolbar's quality
	// menu and Settings show.
	encodePlaces() {
		if (!placesAsked) placesAsked = placesCheck();
		return placesAsked;
	},
	// Whether this browser decodes AV1, the stronger compression's first codec: a promise, asked
	// once as the page loads. One that does not makes an AV1 full layer it watches go out as
	// H.264.
	decodesStrong() {
		return strongDecoded;
	},
	// The same for HEVC, the strong codec of a computer whose GPU encodes it but not AV1.
	decodesHevc() {
		return hevcDecoded;
	},
	// Whether the graphics card decodes video for this browser: a promise. Where it does not,
	// HEVC cannot play and the processor decodes everything else (browser.js's `codecFix`).
	decodesOnGpu() {
		return gpuDecoded;
	},
	// Whether 1440p is more than this device plays at all: only ever true in the TV app, whose
	// stick's chip was asked (reach.js).
	no1440: chip.no1440,
	// The room's keys for this link, derived for its stream, as [[id, base64 key], ...]: a
	// share seals with `current`, which this page has had since `since` (performance.now()), and a
	// watch opens whatever it holds, a stashed configuration first. `cut` counts the room's new
	// lists of secrets (room-keys.js): a key from before one goes at once.
	keys(id, current, list, since = -Infinity, cut) {
		const link = links.get(id);
		if (!link) return;
		if (link.role === 'share') {
			const fresh = performance.now() - since < SWITCH_MS;
			if (link.worker) {
				link.worker.postMessage({type: 'keys', list, current, fresh,
					...(cut === undefined ? {} : {cut})});
			}
			if (link.voice) callKeys(SAY, list, current, fresh, cut);
			syncKeys(link, list, current);
			return;
		}
		link.kit.set(list, cut);
		if (link.voice && link.direct) {
			callKeys(heardFrom(link.sharer), list, undefined, undefined, cut);
		}
		for (const layer of [0, 1]) {
			const stashed = link.stash[layer];
			if (stashed && link.kit.has(link.kit.idOf(stashed.body))) {
				link.stash[layer] = null;
				opened(link, CONFIG, stashed.flags, stashed.body);
			}
		}
	},
	// A new list of secrets: every share, watch, return probe, and call drops every key it
	// has, so nothing is sealed or opened until the new ones are derived.
	dropKeys(cut) {
		for (const id of [...links.keys()]) engine.keys(id, 0, [], -Infinity, cut);
		dropCallKeys(cut);
	},
	stop(id) {
		const link = links.get(id);
		if (!link) return;
		drop(id);
		closeDirect(link);
		if (link.role === 'share') return stopShare(link);
		if (link.ws && link.ws.readyState < 2) link.ws.close(1000);
		decoders(link);
		leaveSeat(link);
		if (link.chain) link.chain.stop();
		if (link.gain) {
			try { link.gain.disconnect(); } catch (e) { /* already gone */ }
		}
	},
};
