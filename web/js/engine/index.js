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
import {
	attach, balance, becomeLeaf, closeDirect, direct, inbound, namedBelow, reattach, report,
	serving, signals, upkeep, wantsFull, watchDirect,
} from './direct.js';
import * as peers from './peers.js';
import {DEFAULT, highOf, ladder} from './ladder.js';
import {qualityStatus} from './quality.js';
import {clock, mute, regrab, requalify, share, stopShare, strengthen} from './share.js';
import {CONFIG, links, supported} from './state.js';
import {syncKeys, syncStatus, syncTick} from './timing.js';
import {
	ask, decoders, opened, pictureOff, present, reclock, restore, setPlainOnly, watch,
} from './watch.js';

const rtc = peers.rtc;
let strongAsked = null, strongHardAsked = null, placesAsked = null;
// Whether this browser decodes AV1, asked once as the page loads; true where it cannot be
// asked. One that does not takes every full layer in H.264 (watch.js's forms).
const strongDecoded = supported && typeof VideoDecoder.isConfigSupported === 'function'
	? VideoDecoder.isConfigSupported({codec: 'av01.0.08M.08', codedWidth: 1920, codedHeight: 1080})
		.then((result) => !!result.supported, () => false)
	: Promise.resolve(true);
strongDecoded.then((able) => { if (!able) setPlainOnly(true); });
// Whether this browser encodes the default rung's strong plan at all, or with `hardware` on a
// GPU's encoder alone.
const strongCheck = async (hardware) => {
	if (typeof VideoEncoder !== 'function' || !VideoEncoder.isConfigSupported) return false;
	const rung = ladder().rungs[DEFAULT];
	const config = {codec: rung.strong.codec, width: rung.width, height: rung.height,
		bitrate: rung.strong.bitrate, framerate: rung.framerate, latencyMode: 'realtime'};
	if (hardware) config.hardwareAcceleration = 'prefer-hardware';
	try {
		return !!(await VideoEncoder.isConfigSupported(config)).supported;
	} catch (e) {
		return false;
	}
};

// Where this computer encodes each rung's plans, as the browser lists it, for the sizes and
// rates the rung asks for: for each rung, `strong` its AV1 plan (ladder.js's `strong`) and
// `plain` the one without it (H.264 where the browser has it), each 'gpu' where the GPU's encoder takes it (`prefer-hardware`, only
// ever asked), 'cpu' where only the browser's own encoder does, and '' where neither does. The
// plain plan is the first of the rung's codecs the browser encodes, in High where the GPU
// takes that, as the share's worker picks it (encoder.worker.js's `encoderFor`, `withHigh`).
const placesCheck = async () => {
	if (typeof VideoEncoder !== 'function' || !VideoEncoder.isConfigSupported) return [];
	const able = async (config, hardware) => {
		try {
			return !!(await VideoEncoder.isConfigSupported(hardware
				? Object.assign({}, config, {hardwareAcceleration: 'prefer-hardware'})
				: config)).supported;
		} catch (e) {
			return false;
		}
	};
	const configOf = (codec, rung, bitrate) => {
		const config = {codec, width: rung.width, height: rung.height, bitrate,
			framerate: rung.framerate, latencyMode: 'realtime'};
		if (codec.startsWith('avc1')) config.avc = {format: 'annexb'};
		return config;
	};
	const places = [];
	for (const rung of ladder().rungs) {
		const strong = configOf(rung.strong.codec, rung, rung.strong.bitrate);
		const place = {strong: !(await able(strong)) ? ''
			: (await able(strong, true)) ? 'gpu' : 'cpu', plain: ''};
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
// own lead), `quality` the full layer's plan.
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
		sync: syncStatus(link),
		quality: qualityStatus(link),
	};
};

export const engine = {
	supported,
	rtc,
	share,
	watch,
	direct,
	reattach,
	inbound,
	signals,
	// The connections this page shares with other members, one each, and a channel one of them
	// opened on theirs for the stream link `id` serves (false when the link did not expect it).
	peers,
	attach,
	// Runs a link's upkeep and returns its stats, or null for a link that is gone. `level` is
	// a watch's volume (0 to 5); `full` whether it wants the full layer; `videoOff` whether its
	// picture is turned off; `tree` whether the room forwards (a voice's does not) and `leaf`
	// whether this watch takes no viewers of its own (one that becomes a leaf lets those it has
	// go); `quality` the rung a share sends, and `choice` the rung its sharer picked, which its
	// capture is held to (`quality` itself when not given); `strong` whether a share's full
	// layer uses stronger compression.
	tick(id, options) {
		const link = links.get(id);
		if (!link) return null;
		const {level = 1, full = false, videoOff = false, tree = false, leaf = false,
			quality} = options || {};
		const choice = options && Number.isInteger(options.choice) ? options.choice : quality;
		const sharing = link.role === 'share';
		link.level = level;
		if (link.gain) link.gain.gain.value = level;
		link.tree = !!tree; // a share holds offers for a viewer yet to report only in a tree room
		if (!sharing) {
			becomeLeaf(link, !!leaf || !!link.voice);
			link.fullScreen = !!full && !videoOff;
			pictureOff(link, videoOff);
			if (link.state === 'live') {
				reclock(link);
				ask(link, link.fullScreen, wantsFull(link), namedBelow(link));
			}
		}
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
	// (ladder.js's `strong`), asked once: false where it has no VideoEncoder.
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
	// Where this computer encodes each rung's AV1 and H.264 plans, 'gpu', 'cpu' or '' (see
	// `placesCheck`), asked once: what the toolbar's quality menu and Settings show.
	encodePlaces() {
		if (!placesAsked) placesAsked = placesCheck();
		return placesAsked;
	},
	// Whether this browser decodes AV1, the stronger compression's codec: a promise, asked once
	// as the page loads. One that does not makes a full layer it watches go out as H.264.
	decodesStrong() {
		return strongDecoded;
	},
	// The room's keys for this link, derived for its stream, as [[id, base64 key], ...]: a
	// share seals with `current`, and a watch opens whatever it holds, a stashed configuration
	// first.
	keys(id, current, list) {
		const link = links.get(id);
		if (!link) return;
		if (link.role === 'share') {
			if (link.worker) link.worker.postMessage({type: 'keys', list, current});
			syncKeys(link, list, current);
			return;
		}
		link.kit.set(list);
		for (const layer of [0, 1]) {
			const stashed = link.stash[layer];
			if (stashed && link.kit.has(link.kit.idOf(stashed.body))) {
				link.stash[layer] = null;
				opened(link, CONFIG, stashed.flags, stashed.body);
			}
		}
	},
	stop(id) {
		const link = links.get(id);
		if (!link) return;
		links.delete(id);
		closeDirect(link);
		if (link.role === 'share') return stopShare(link);
		if (link.ws && link.ws.readyState < 2) link.ws.close(1000);
		decoders(link);
		for (const node of [link.gauge, link.gain]) {
			if (!node) continue;
			try { node.disconnect(); } catch (e) { /* already gone */ }
		}
	},
};
