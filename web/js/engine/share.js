// Sharing: a captured screen or microphone handed to an encoding worker, which seals it and
// sends it to the relay and, through this page, to the direct viewers.
// Ported from Untitled Friends Game (scripts/media/web_media_link.gd).

import {beat, layerState, serving} from './direct.js';
import {fanned, readLadder} from './quality.js';
import {audible, create, fail, fitted, links, running, supported} from './state.js';

// A picture that has not changed is grabbed again this often, as the worker does for a track.
const REFRESH_MS = 500;
// A voice needs far fewer bits than a programme's sound.
const SOUND_BITRATE = 160000, VOICE_BITRATE = 64000;
let tapReady = null;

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
		link.worker.postMessage({type: 'track', readable}, [readable]);
	} catch (e) {
		if (clone) clone.stop();
		return false;
	}
	link.clone = clone;
	clock(link, true);
	return true;
};
// Silences a share's sound, or lets it through again, without a gap in what is encoded.
export const mute = (link, on) => {
	if (link.muted === !!on) return;
	link.muted = !!on;
	if (link.tap) link.tap.port.postMessage({mute: link.muted});
};
// Each tick, a share on its element's frame callbacks grabs a still picture again, so a
// viewer who arrives while nothing moves still gets one.
export const regrab = (link) => {
	if (link.grab && link.state === 'live' && performance.now() - link.grabbedAt >= REFRESH_MS) {
		link.grab(performance.now());
	}
};

// Shares `item` ({kind, el, source, stream, box} from capture.js): a screen's picture and
// sound, or with `options.voice` a microphone. `options.ladder` is the full layer's ladder.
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
		fullShown: -1, fullFlight: 0, outbox: [], peers: new Map(), refused: new Set(),
		layers: [layerState(), layerState()], told: [0, 0], directBytes: 0,
		ladder: readLadder(settings.ladder), quality: -1, qualityToken: 0, box: null, plan: null,
		picture: false, voice: !!settings.voice, muted: !!settings.muted, grab: null,
		grabbedAt: 0});
	worker.onmessage = (event) => {
		const data = event.data;
		if (links.get(link.id) !== link) return;
		if (data.type === 'wire') return fanned(link, data.data);
		if (data.type !== 'status') return;
		const settled = link.state === 'failed' || link.state === 'ended';
		for (const name of ['state', 'error', 'code', 'viewers', 'frames', 'audio', 'bytes',
			'codec', 'fullFrames', 'fullLost']) {
			if (!settled || (name !== 'state' && name !== 'error')) link[name] = data[name];
		}
		link.layer = data.full ? 1 : 0;
		link.plan = data.plan || null;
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
		const [width, height] = fitted(el.videoWidth, el.videoHeight, 960, 540);
		link.width = width;
		link.height = height;
		link.picture = true;
		// A picture no larger than the world layer's is the full layer too, at any rung.
		video = {width, height, whole: el.videoWidth <= 960 && el.videoHeight <= 540};
		const grab = (size, type, flight, stamp) => {
			link[flight]++;
			createImageBitmap(el, {resizeWidth: size.width, resizeHeight: size.height,
				resizeQuality: 'medium'}).then((bitmap) => {
				link[flight]--;
				if (links.get(link.id) !== link || link.state !== 'live') return bitmap.close();
				worker.postMessage({type, bitmap, timestamp: stamp}, [bitmap]);
			}, () => { link[flight]--; });
		};
		// The world layer at up to 30 frames a second, the full layer at up to its rung's rate
		// while wanted (and not the world layer's own pictures). Nothing is grabbed while
		// nobody watches.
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
			epoch, onDemand: true});
	}
	return link.id;
};
// Ends a share: its capture's reader, its tap and its worker.
export const stopShare = (link) => {
	const el = link.item && link.item.el;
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
