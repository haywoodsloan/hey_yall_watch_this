// Sharing: a captured screen or microphone handed to an encoding worker, which seals it and
// sends it to the relay and, through this page, to the direct viewers.
// Ported from Untitled Friends Game (scripts/media/web_media_link.gd).

import {endTrack} from './call.js';
import {pushed, steer} from './capture-rate.js';
import {beat, layerState, serving} from './direct.js';
import {worldBox} from './ladder.js';
import {myId} from './peers.js';
import {fanned, readLadder} from './quality.js';
import {audible, create, fail, fitted, links, running, supported} from './state.js';

// A picture that has not changed is grabbed again this often, as the worker does for a track.
const REFRESH_MS = 500;
// A voice needs far fewer bits than a programme's sound.
const SOUND_BITRATE = 160000, VOICE_BITRATE = 64000;
let tapReady = null;
// The tracks handed to workers so far: each reading of a capture's rate names its own.
let tracks = 0;

// Tells a share's worker the audible clock's offset from the wall clock, in seconds, when it
// moves by a millisecond or a second has passed: the worker stamps a track's frames with it.
export const clock = (link, force) => {
	const at = performance.now();
	const offset = audible(running(), at) - (performance.timeOrigin + at) / 1000;
	if (!force && Math.abs(offset - link.offset) < 0.001 && at - link.clocked < 1000) return;
	link.offset = offset;
	link.clocked = at;
	link.worker.postMessage({type: 'clock', offset});
};
// Hands a captured screen's frames straight to its worker, where the browser can read a
// track's frames there: the page's main thread then never scales them, and a hidden page (the
// sharer is usually looking at what it shares) keeps sending. The track is cloned, so ending
// the share's reader never ends the picture on the local screen. Anything else stays on its
// element's frame callbacks.
const offload = (link, item) => {
	if (typeof MediaStreamTrackProcessor !== 'function' || !item.stream) return false;
	const track = item.stream.getVideoTracks()[0];
	if (!track || track.readyState !== 'live') return false;
	let clone = null;
	try {
		clone = track.clone();
		const readable = new MediaStreamTrackProcessor({track: clone}).readable;
		link.worker.postMessage({type: 'track', readable, track: link.track = ++tracks}, [readable]);
	} catch (e) {
		if (clone) clone.stop();
		return false;
	}
	link.clone = clone;
	clock(link, true);
	return true;
};
// The box a rung's pictures fit in, as a capture's `box` (capture.js) says it.
const boxOf = (rung) => ({width: rung.width, height: rung.height, fps: rung.framerate});
const sameBox = (a, b) => !!a && !!b && a.width === b.width && a.height === b.height
	&& a.fps === b.fps;
// Holds a share's capture to `box`, larger or smaller than the one it has. The browser starts
// a capture again at a new size and rate only for a track that is alone on its source, and
// otherwise just scales and thins what it already captures, which never grows. So the worker's
// clone is ended first and a new one handed over once the capture has moved; the picture on
// the local screen is the same track throughout. A capture the browser leaves as it was keeps
// sharing at what it gives. One that fell short is asked for more (`repace`).
const recapture = async (link, box) => {
	const item = link.item, track = item.stream ? item.stream.getVideoTracks()[0] : null;
	if (!track || track.readyState !== 'live' || !item.box) return;
	const want = item.heldTo(box, !!item.trial && pushed(item.trial, box.fps)), rate = want.frameRate.max;
	if (sameBox(item.box, box) && item.rate === rate) return;
	const offloaded = !!link.clone;
	if (offloaded) link.clone.stop();
	link.clone = null;
	try {
		await track.applyConstraints(want);
		item.box = box;
		item.rate = rate;
	} catch (e) { /* refused: the capture stays as it was */ }
	// A share that can no longer read its capture starts again (streams.js).
	if (offloaded && links.get(link.id) === link && !offload(link, item)) fail(link, 'capture');
};
// Moves a share's full layer to rung `index` of its ladder, with its capture held to the box of
// rung `choice`, the sharer's own pick: `index` is below it while the share steps down by itself
// (auto-quality.js), which the worker does alone by scaling and pacing what is captured. A new
// choice moves the capture (`recapture`), so the sharer can go up as well as down while
// sharing, and a lower choice captures no more than it sends. Moves run one at a time, and one
// that a newer move overtook is skipped. The worker then gets the rung and the capture's box,
// which its world layer is fitted to (encoder.worker.js's `refit`); it reads the pictures' size
// from its track, and is told it by a page that grabs them itself.
export const requalify = (link, index, choice) => {
	link.quality = index;
	link.choice = choice;
	const ladder = link.ladder, el = link.item && link.item.el;
	if (!ladder || !link.picture || !link.worker || !el) return;
	const token = ++link.qualityToken;
	const current = () => links.get(link.id) === link && token === link.qualityToken;
	const top = ladder.rungs[Math.max(0, Math.min(choice, ladder.rungs.length - 1))];
	link.requalified = link.requalified.then(async () => {
		if (!current()) return;
		await recapture(link, boxOf(top));
		if (!current()) return;
		const box = link.item.box;
		const message = {type: 'quality', rung: index,
			box: box ? {width: box.width, height: box.height} : null};
		if (!link.clone) {
			if (!(el.videoWidth > 0 && el.videoHeight > 0)) return;
			message.source = {width: el.videoWidth, height: el.videoHeight};
		}
		link.worker.postMessage(message);
	}).catch(() => { /* the next move still runs */ });
};
// Each tick, a share looks at how many pictures a second its capture gives, as its worker last read
// them (`link.pace`), and asks the capture for more where that is too few, or for its own rate again
// where asking brought nothing (capture-rate.js's `steer`). At a 60, only while the full layer goes
// out at 60: the world layer needs 30. Not while a move is under way, which leaves the share
// without a reader.
export const repace = (link) => {
	const item = link.item, plan = link.plan;
	if (!item || !item.trial || !item.box || !link.clone || link.state !== 'live') return;
	const fps = item.box.fps, was = pushed(item.trial, fps);
	const sending = fps >= 60 ? !!plan && !plan.alias && plan.framerate >= 60 && link.layer === 1
		: link.viewers > 0 || serving(link).length > 0;
	const pace = link.pace && link.pace.track === link.track ? link.pace : null;
	if (steer(item.trial, pace, {fps, sending, now: performance.now()}) === was) return;
	link.requalified = link.requalified.then(() => (links.get(link.id) === link
		? recapture(link, item.box) : null)).catch(() => { /* the next move still runs */ });
};
// Turns stronger compression on or off for a share's full layer (ladder.js's `strong`): the
// worker plans the layer again, in AV1 or back in H.264.
export const strengthen = (link, on) => {
	if (link.strong === !!on || !link.worker) return;
	link.strong = !!on;
	link.worker.postMessage({type: 'strong', on: link.strong});
};
// Silences a share's sound, or lets it through again, without a gap in what is encoded.
export const mute = (link, on) => {
	if (link.muted === !!on) return;
	link.muted = !!on;
	if (link.tap) link.tap.port.postMessage({mute: link.muted});
	if (link.callTrack) link.callTrack.enabled = !link.muted;
};
// Each tick, a share on its element's frame callbacks grabs a still picture again, so a
// viewer who arrives while nothing moves still gets one.
export const regrab = (link) => {
	if (link.grab && link.state === 'live' && performance.now() - link.grabbedAt >= REFRESH_MS) {
		link.grab(performance.now());
	}
};

// Gives a share a new ticket for a new relay socket: its own was lost (its stats' `lost`), or
// may have died unseen in a network cut.
export const relink = (link, url, ticket) => {
	if (link.worker && link.state === 'live') {
		link.worker.postMessage({type: 'relink', url, ticket});
	}
};
// Shares `item` ({kind, el, source, stream, box} from capture.js, and for a screen `heldTo`, what
// its capture is asked for, `rate`, the rate asked for now, and `trial`): a screen's picture and
// sound, or with `options.voice` a microphone. `options.ladder` is the full layer's ladder, and
// `options.strong` whether it starts with stronger compression.
export const share = (item, url, ticket, options) => {
	const link = create('share');
	const settings = options || {};
	// A captured sound alone has no element: a microphone's share.
	if (!supported || !item || (!item.el && !item.source)) {
		fail(link, 'unsupported');
		return link.id;
	}
	const el = item.el, ctx = running();
	let worker;
	try {
		worker = new Worker(new URL('./encoder.worker.js', import.meta.url), {type: 'module'});
	} catch (e) {
		fail(link, 'unsupported');
		return link.id;
	}
	Object.assign(link, {worker, item, tap: null, frameHandle: 0, shown: -1, flight: 0,
		fullShown: -1, fullFlight: 0, outbox: [], peers: new Map(), refused: new Map(), me: myId(),
		layers: [layerState(), layerState()], told: [0, 0, 0, 0], directBytes: 0,
		ladder: readLadder(settings.ladder), quality: -1, choice: -1, qualityToken: 0,
		requalified: Promise.resolve(), plan: null, track: 0, pace: null,
		picture: false, voice: !!settings.voice, muted: !!settings.muted, grab: null,
		grabbedAt: 0, strong: !!settings.strong, fullSlow: 0, strongBroken: false});
	worker.onmessage = (event) => {
		const data = event.data;
		if (links.get(link.id) !== link) return;
		if (data.type === 'wire') return fanned(link, data.data);
		if (data.type !== 'status') return;
		const settled = link.state === 'failed' || link.state === 'ended';
		for (const name of ['state', 'error', 'code', 'viewers', 'frames', 'audio', 'bytes',
			'codec', 'fullFrames', 'fullLost', 'fullSlow', 'strongBroken', 'lost', 'dialing']) {
			if (!settled || (name !== 'state' && name !== 'error')) link[name] = data[name];
		}
		link.layer = data.full ? 1 : 0;
		link.plan = data.plan || null;
		link.pace = data.pace;
		// The world layer's size, which moves with the capture's box: what the page grabs at.
		if (data.world && link.picture) {
			link.width = data.world.width;
			link.height = data.world.height;
			if (video) Object.assign(video, data.world);
		}
		beat(link);
	};
	worker.onerror = () => fail(link, 'unsupported');
	let audio = null, video = null;
	if (ctx && item.source && ctx.audioWorklet) {
		audio = {sampleRate: ctx.sampleRate, bitrate: link.voice ? VOICE_BITRATE : SOUND_BITRATE};
		if (!tapReady) {
			tapReady = ctx.audioWorklet.addModule(new URL('./tap.worklet.js', import.meta.url));
			tapReady.catch(() => { tapReady = null; });
		}
		tapReady.then(() => {
			if (links.get(link.id) !== link || !item.source) return;
			const tap = new AudioWorkletNode(ctx, 'hywt-media-tap',
				{numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1]});
			const channel = new MessageChannel();
			tap.port.postMessage({port: channel.port1, mute: link.muted}, [channel.port1]);
			worker.postMessage({type: 'port', port: channel.port2}, [channel.port2]);
			item.source.connect(tap);
			tap.connect(ctx.destination);
			link.tap = tap;
		}, () => { /* shares without sound */ });
	}
	if (item.kind === 'video' && el && el.videoWidth > 0
		&& typeof el.requestVideoFrameCallback === 'function') {
		const most = worldBox(item.box);
		const [width, height] = fitted(el.videoWidth, el.videoHeight, most.width, most.height);
		link.width = width;
		link.height = height;
		link.picture = true;
		video = {width, height};
		const grab = (size, type, flight, stamp) => {
			link[flight]++;
			createImageBitmap(el, {resizeWidth: size.width, resizeHeight: size.height,
				resizeQuality: 'medium'}).then((bitmap) => {
				link[flight]--;
				if (links.get(link.id) !== link || link.state !== 'live') return bitmap.close();
				worker.postMessage({type, bitmap, timestamp: stamp}, [bitmap]);
			}, () => { link[flight]--; });
		};
		// The world layer at up to 30 frames a second, at the size its worker last said, the full
		// layer at up to its rung's rate while wanted (and not the world layer's own pictures).
		// Nothing is grabbed while nobody watches.
		const take = (shown) => {
			if (link.state !== 'live' || (!link.viewers && !serving(link).length)) return;
			const stamp = Math.round(audible(running(), shown) * 1e6);
			const worldGap = 1000 / 31, plan = link.plan;
			link.grabbedAt = performance.now();
			if (plan && !plan.alias && link.layer && link.fullFlight < 2
				&& shown - link.fullShown >= 1000 / (plan.framerate + 1)) {
				link.fullShown = shown;
				grab(plan, 'full', 'fullFlight', stamp);
			}
			if (link.flight < 2 && shown - link.shown >= worldGap) {
				link.shown = shown;
				grab(video, 'video', 'flight', stamp);
			}
		};
		const onFrame = (now, meta) => {
			if (links.get(link.id) !== link) return;
			link.frameHandle = el.requestVideoFrameCallback(onFrame);
			take(meta.expectedDisplayTime || now);
		};
		if (!offload(link, item)) {
			link.frameHandle = el.requestVideoFrameCallback(onFrame);
			link.grab = take;
		}
	}
	// The wall clock, in Unix milliseconds, at timestamp 0 on the clock the stamps come from.
	const at = performance.now();
	const epoch = performance.timeOrigin + at - audible(ctx, at) * 1000;
	if (!audio && !video) fail(link, 'unsupported');
	else {
		worker.postMessage({type: 'start', url, ticket, video, audio, ladder: link.ladder,
			epoch, onDemand: true, strong: link.strong});
	}
	return link.id;
};
// Ends a share: its capture's reader, its tap and its worker.
export const stopShare = (link) => {
	const el = link.item && link.item.el;
	endTrack(link);
	if (el && link.frameHandle && el.cancelVideoFrameCallback) {
		el.cancelVideoFrameCallback(link.frameHandle);
	}
	if (link.clone) link.clone.stop();
	if (link.tap) {
		try { link.tap.disconnect(); } catch (e) { /* already gone */ }
		if (link.item.source) {
			try { link.item.source.disconnect(link.tap); } catch (e) { /* already gone */ }
		}
		link.tap.port.postMessage({port: null});
	}
	if (link.worker) {
		const worker = link.worker;
		worker.postMessage({type: 'stop'});
		setTimeout(() => worker.terminate(), 2000);
	}
};
