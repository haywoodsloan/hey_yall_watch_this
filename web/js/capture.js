// What this member shares: a screen, window or tab from the browser's own picker, with its
// sound where the browser offers it, and a microphone. Each capture is an item the engine's
// share takes: {kind, el, source, stream, box}. A microphone's also has a `gauge`, which says
// how loud it is (engine/audio.js's `loudness`), and can switch its noise suppression while it
// is shared (`denoise`).
//
// A screen's picture plays in a muted <video> (the local preview, and the engine's fallback
// source), and its sound feeds only the encoder, never the speakers: the program already
// plays here. Ending its tracks, as the browser's own "Stop sharing" does, ends the share.
// Adapted from Untitled Friends Game (scripts/media/web_local_media.gd).

import {audioContext, gauge} from './engine/audio.js';
import {canDenoise, denoiser} from './engine/denoise.js';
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

// The microphone's sound as the browser hands it over: with its echo cancelling and gain
// control always (the room's sound plays on the same computer), and with its own noise
// suppression only where `browserNoise` asks for it, the fallback where RNNoise cannot run.
// `deviceId` keeps a reopened microphone the same one.
const openMic = (browserNoise, deviceId) => navigator.mediaDevices.getUserMedia({
	audio: {deviceId: deviceId ? {exact: deviceId} : undefined, echoCancellation: true,
		noiseSuppression: !!browserNoise, autoGainControl: true},
	video: false,
});

// A shared microphone. Its sound runs through RNNoise (engine/denoise.js) while noise
// cancelling is on, and comes out of `source`, which stays the same node whatever is switched
// behind it, so the share and the gauge hanging off it never notice.
//
// Where RNNoise cannot run (an old browser, a clock that is not 48 kHz, its files not
// loading), the browser's own noise suppression stands in. A browser keeps the processing a
// microphone was opened with for as long as any track of it is live, and changing a track's
// constraints does not change it, so switching that one closes the microphone and opens it
// again underneath: its sound pauses for as long as that takes, usually a blink.
class Mic {
	constructor(ctx, rnnoise, noiseCancel) {
		this.kind = 'audio';
		this.el = null;
		this.box = null;
		this.source = ctx.createGain();
		this.gauge = gaugeOf(this.source);
		this.label = 'Microphone';
		this.hasSound = true;
		this.stream = null;
		this.input = null;
		this.stopped = false;
		this.onEnded = () => {};
		this.ending = ended(this);
		// Whether RNNoise does the suppressing here, its node once made, and whether it is on.
		this.rnnoise = rnnoise;
		this.suppressor = null;
		this.filtering = false;
		// Whether the browser's own suppression runs on the microphone as opened.
		this.browserNoise = false;
		this.wanted = !!noiseCancel;
		this.switching = null;
	}

	// Whether its noise is suppressed now, by either.
	get noiseCancel() {
		return this.rnnoise ? this.filtering : this.browserNoise;
	}

	// Feeds a newly opened microphone in.
	plugIn(stream, browserNoise) {
		const track = stream.getAudioTracks()[0] || null;
		const input = sourceOf(track);
		if (!input) {
			for (const each of stream.getTracks()) each.stop();
			throw new Error('no sound');
		}
		input.connect(this.suppressor ? this.suppressor.node : this.source);
		this.stream = stream;
		this.input = input;
		this.label = String(track.label || 'Microphone').slice(0, 80);
		// What the browser says it applies, where it says; else what was asked.
		const applied = track.getSettings().noiseSuppression;
		this.browserNoise = typeof applied === 'boolean' ? applied : !!browserNoise;
		track.addEventListener('ended', this.ending);
	}

	unplug() {
		for (const each of this.stream.getTracks()) {
			each.removeEventListener('ended', this.ending);
			each.stop();
		}
		try { this.input.disconnect(); } catch (e) { /* already gone */ }
	}

	// Puts RNNoise between the microphone and `source`.
	insert(made) {
		made.node.connect(this.source);
		try { this.input.disconnect(); } catch (e) { /* already gone */ }
		this.input.connect(made.node);
		this.suppressor = made;
		this.filtering = true;
		// A suppressor that breaks while running is taken out, and the browser's stands in.
		made.onfail = () => {
			if (this.suppressor !== made || this.stopped) return;
			this.suppressor = null;
			this.filtering = false;
			this.rnnoise = false;
			try { this.input.disconnect(); } catch (e) { /* already gone */ }
			this.input.connect(this.source);
			made.stop();
			this.denoise(this.wanted);
		};
	}

	// One step towards noise cancelling `on`.
	async apply(on) {
		if (this.rnnoise) {
			if (on && !this.suppressor) {
				let made = null;
				try {
					made = await denoiser(this.source.context, true);
				} catch (e) {
					this.rnnoise = false;
					return;
				}
				if (this.stopped) made.stop();
				else this.insert(made);
				return;
			}
			if (this.suppressor) this.suppressor.on(on);
			this.filtering = on && !!this.suppressor;
			return;
		}
		await this.reopen(on);
	}

	// Closes the microphone and opens it again with the browser's noise suppression `on`. One
	// that cannot be opened again ends the capture, as unplugging it would.
	async reopen(on) {
		const deviceId = this.stream.getAudioTracks()[0]?.getSettings().deviceId;
		this.unplug();
		try {
			const stream = await openMic(on, deviceId).catch(() => openMic(on));
			if (this.stopped) {
				for (const each of stream.getTracks()) each.stop();
				return;
			}
			this.plugIn(stream, on);
		} catch (e) {
			this.ending();
		}
	}

	// Resolves once noise cancelling is `on`, or as near as this browser gets, or the
	// microphone has ended. Switching again while it switches just changes where it ends up.
	denoise(on) {
		this.wanted = !!on;
		if (!this.switching) {
			this.switching = (async () => {
				while (!this.stopped && this.noiseCancel !== this.wanted) {
					const browsers = !this.rnnoise;
					await this.apply(this.wanted);
					// A browser that cannot switch its own says so: stop asking.
					if (browsers && !this.stopped && this.noiseCancel !== this.wanted) break;
				}
			})().finally(() => { this.switching = null; });
		}
		return this.switching;
	}

	stop() {
		this.stopped = true;
		if (this.input) this.unplug();
		else if (this.stream) for (const each of this.stream.getTracks()) each.stop();
		if (this.suppressor) this.suppressor.stop();
		this.suppressor = null;
		try { this.source.disconnect(); } catch (e) { /* already gone */ }
	}
}

// Opens the microphone, with noise cancelling while `noiseCancel` is on (settings.js
// remembers the person's choice). RNNoise loads alongside the browser's permission prompt.
export const captureMic = async (noiseCancel = true) => {
	const ctx = audioContext();
	if (!ctx) throw new Error('no sound');
	const rnnoise = canDenoise(ctx);
	const early = rnnoise && noiseCancel ? denoiser(ctx, true).catch(() => null) : null;
	const browserNoise = !rnnoise && !!noiseCancel;
	let stream;
	try {
		stream = await openMic(browserNoise);
	} catch (e) {
		if (early) early.then((made) => made && made.stop());
		throw e;
	}
	const capture = new Mic(ctx, rnnoise, noiseCancel);
	try {
		capture.plugIn(stream, browserNoise);
	} catch (e) {
		if (early) early.then((made) => made && made.stop());
		capture.stop();
		throw e;
	}
	if (early) {
		const made = await early;
		if (made && !capture.stopped) capture.insert(made);
		else if (made) made.stop();
		else capture.rnnoise = false;
	}
	// Where RNNoise did not load, the browser's own takes over.
	await capture.denoise(noiseCancel);
	if (capture.stopped) throw new Error('no sound');
	return capture;
};
