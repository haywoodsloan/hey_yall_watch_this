// What this member shares: a screen, window or tab from the browser's own picker, with its
// sound where the browser offers it, and a microphone. Each capture is an item the engine's
// share takes: {kind, el, source, stream, box}. A microphone's also has a `gauge`, which says
// how loud it is (engine/audio.js's `loudness`).
//
// A screen's picture plays in a muted <video> (the local preview, and the engine's fallback
// source), and its sound feeds only the encoder, never the speakers: the program already
// plays here. Ending its tracks, as the browser's own "Stop sharing" does, ends the share.
// Adapted from Untitled Friends Game (scripts/media/web_local_media.gd).

import {audioContext, gauge} from './engine/audio.js';
import {pickBox} from './engine/ladder.js';

export const canShareScreen = () => !!navigator.mediaDevices
	&& typeof navigator.mediaDevices.getDisplayMedia === 'function';
export const canShareMic = () => !!navigator.mediaDevices
	&& typeof navigator.mediaDevices.getUserMedia === 'function';

// A tab's title or a window's name where the browser gives one, else what kind of thing it is.
const labelOf = (track) => {
	const text = String((track && track.label) || '');
	if (text && !/^(screen|window|web-contents-media-stream):/i.test(text)) return text.slice(0, 80);
	const settings = track && typeof track.getSettings === 'function' ? track.getSettings() : {};
	const surface = settings.displaySurface;
	return surface === 'monitor' ? 'A screen' : surface === 'window' ? 'A window'
		: surface === 'browser' ? 'A tab' : 'A screen';
};
const sourceOf = (track) => {
	const ctx = audioContext();
	if (!ctx || !track) return null;
	try {
		return ctx.createMediaStreamSource(new MediaStream([track]));
	} catch (e) {
		return null;
	}
};
const gaugeOf = (source) => {
	if (!source) return null;
	const node = gauge(source.context);
	source.connect(node);
	return node;
};
const ended = (capture) => () => {
	if (capture.stopped) return;
	capture.stop();
	capture.onEnded();
};

// Opens the browser's picker and resolves with the capture once its first picture is in, at
// most `quality`'s size and rate: its `box`, which says what the capture is held to from then
// on. Rejects when the person cancels or the browser refuses.
// Call it from a click: the picker needs the gesture.
export const captureScreen = async (quality) => {
	const box = pickBox(quality);
	const stream = await navigator.mediaDevices.getDisplayMedia({
		// The box the capture is held to: `box` below. The share moves it when the sharer
		// picks another quality (engine/share.js's `recapture`).
		video: {width: {ideal: box.width, max: box.width}, height: {ideal: box.height, max: box.height},
			frameRate: {ideal: box.fps, max: box.fps}},
		audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false,
			restrictOwnAudio: true, suppressLocalAudioPlayback: false},
		windowAudio: 'window', systemAudio: 'include', selfBrowserSurface: 'exclude',
		surfaceSwitching: 'include', preferCurrentTab: false,
	});
	const video = stream.getVideoTracks()[0] || null, audio = stream.getAudioTracks()[0] || null;
	const el = document.createElement('video');
	el.muted = true;
	el.playsInline = true;
	el.autoplay = true;
	el.srcObject = new MediaStream(video ? [video] : []);
	const capture = {
		kind: 'video',
		el,
		stream,
		box,
		source: sourceOf(audio),
		label: labelOf(video),
		hasSound: !!audio,
		stopped: false,
		onEnded: () => {},
		stop() {
			this.stopped = true;
			for (const track of stream.getTracks()) track.stop();
			if (this.source) {
				try { this.source.disconnect(); } catch (e) { /* already gone */ }
			}
			el.srcObject = null;
			el.remove();
		},
	};
	// The browser's own "Stop sharing" ends the tracks, and with them the share.
	for (const track of stream.getTracks()) track.addEventListener('ended', ended(capture));
	try {
		await el.play();
		if (!el.videoWidth) {
			await new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error('no picture')), 5000);
				el.addEventListener('loadedmetadata', () => {
					clearTimeout(timer);
					resolve();
				}, {once: true});
			});
		}
	} catch (e) {
		capture.stop();
		throw e;
	}
	return capture;
};

// Opens the microphone, with the browser's echo cancelling and noise suppression: the room's
// sound plays on the same computer.
export const captureMic = async () => {
	const stream = await navigator.mediaDevices.getUserMedia({
		audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true},
		video: false,
	});
	const track = stream.getAudioTracks()[0] || null;
	const source = sourceOf(track);
	const capture = {
		kind: 'audio',
		el: null,
		stream,
		box: null,
		source,
		gauge: gaugeOf(source),
		label: String((track && track.label) || 'Microphone').slice(0, 80),
		hasSound: !!track,
		stopped: false,
		onEnded: () => {},
		stop() {
			this.stopped = true;
			for (const each of stream.getTracks()) each.stop();
			if (this.source) {
				try { this.source.disconnect(); } catch (e) { /* already gone */ }
			}
		},
	};
	if (!capture.source) {
		capture.stop();
		throw new Error('no sound');
	}
	track.addEventListener('ended', ended(capture));
	return capture;
};
