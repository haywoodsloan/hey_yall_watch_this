// What this member shares: a screen, window or tab from the browser's own picker, with its
// sound where the browser offers it, and a microphone. Each capture is an item the engine's
// share takes: {kind, el, source, stream, box}. A microphone's also has a `gauge`, which says
// how loud it is (engine/audio.js's `loudness`), and can switch its noise suppression, and how
// hard it works, while it is shared (`denoise`).
//
// A screen's picture plays in a muted <video> (the local preview, and the engine's fallback
// source), and its sound feeds only the encoder, never the speakers: the program already
// plays here. Ending its tracks, as the browser's own "Stop sharing" does, ends the share.
// Adapted from Untitled Friends Game (scripts/media/web_local_media.gd).

import {audioContext, gauge} from './engine/audio.js';
import {advancedReady} from './engine/deepfilter.js';
import {canDenoise, denoiser} from './engine/denoise.js';
import {pickBox} from './engine/ladder.js';
import {micChain} from './engine/mic-chain.js';
import {micCleanup} from './mic-cleanup.js';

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
// suppression only where `browserNoise` asks for it, the fallback where neither of ours can
// run. `deviceId` keeps a reopened microphone the same one, or opens the one chosen in
// Settings; without one the system's default opens.
const openMic = (browserNoise, deviceId) => navigator.mediaDevices.getUserMedia({
	audio: {deviceId: deviceId ? {exact: deviceId} : undefined, echoCancellation: true,
		noiseSuppression: !!browserNoise, autoGainControl: true},
	video: false,
});
// The chosen microphone, or the system's default where that one cannot be opened (unplugged,
// or busy). A refusal is the person's answer, and is not asked again.
const openChosen = (browserNoise, deviceId) => openMic(browserNoise, deviceId).catch((e) => {
	if (!deviceId || (e && e.name === 'NotAllowedError')) throw e;
	return openMic(browserNoise);
});

// A shared microphone. While noise cancelling is on, its sound runs through a suppressor at the
// level asked for (engine/denoise.js): Standard, RNNoise, or Advanced, DeepFilterNet. Then it
// goes into `head`, through what mic-cleanup.js asks for (engine/mic-chain.js), and comes out of
// `source`, which stays the same node whatever is switched behind it, so the share and the gauge
// hanging off it never notice.
//
// Advanced runs only once its files are loaded (engine/deepfilter.js's `loadAdvanced`, which
// the room starts): until then, or where it breaks or this computer cannot keep up with it,
// Standard stands in, and `onTrouble` says why. Where neither can run (an old browser, a clock
// that is not 48 kHz, its files not loading), the browser's own noise suppression stands in. A
// browser keeps the processing a microphone was opened with for as long as any track of it is
// live, and changing a track's constraints does not change it, so switching that one closes the
// microphone and opens it again underneath: its sound pauses for as long as that takes,
// usually a blink.
class Mic {
	constructor(ctx, canRun, noise) {
		this.kind = 'audio';
		this.el = null;
		this.box = null;
		this.source = ctx.createGain();
		this.gauge = gaugeOf(this.source);
		this.head = ctx.createGain();
		this.chain = micChain(ctx, this.head, this.source, {onFail: noise.onStageFail});
		this.unfollow = micCleanup.onChange((value) => this.chain.set(value));
		this.chain.set(micCleanup.value);
		// What runs when it is stopped (the self-check's recording ends with it).
		this.stops = new Set();
		this.label = 'Microphone';
		this.hasSound = true;
		this.stream = null;
		this.input = null;
		this.stopped = false;
		this.onEnded = () => {};
		this.ending = ended(this);
		// Called when Advanced stops ('failed') or this computer cannot keep up ('slow').
		this.onTrouble = noise.onTrouble || (() => {});
		// Which of ours can run here, the suppressor in place once made, and whether it is on.
		this.canRun = canRun;
		this.can = {standard: canRun, advanced: canRun};
		this.suppressor = null;
		this.filtering = false;
		// Whether the browser's own suppression runs on the microphone as opened.
		this.browserNoise = false;
		this.wanted = {on: !!noise.on, level: noise.level === 'advanced' ? 'advanced' : 'standard'};
		this.switching = null;
	}

	// The device the microphone is opened on now: the browser's id for it, or '' where it does
	// not say.
	get deviceId() {
		const track = this.stream ? this.stream.getAudioTracks()[0] : null;
		return track ? String(track.getSettings().deviceId || '') : '';
	}

	// What suppresses its noise now: 'advanced', 'standard', 'browser' or 'off'.
	get suppression() {
		if (this.filtering && this.suppressor) return this.suppressor.level;
		return this.browserNoise ? 'browser' : 'off';
	}

	// Whether its noise is suppressed now, by any.
	get noiseCancel() {
		return this.suppression !== 'off';
	}

	// What should suppress it: the level asked for, or the nearest this page can run now.
	get target() {
		if (!this.wanted.on) return 'off';
		if (this.wanted.level === 'advanced' && this.can.advanced && advancedReady()) {
			return 'advanced';
		}
		if (this.can.standard) return 'standard';
		return 'browser';
	}

	// Feeds a newly opened microphone in.
	plugIn(stream, browserNoise) {
		const track = stream.getAudioTracks()[0] || null;
		const input = sourceOf(track);
		if (!input) {
			for (const each of stream.getTracks()) each.stop();
			throw new Error('no sound');
		}
		input.connect(this.suppressor ? this.suppressor.node : this.head);
		this.chain.raw(input);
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

	// Puts a suppressor between the microphone and `head`, in place of the one there was.
	insert(made) {
		const old = this.suppressor;
		made.node.connect(this.head);
		// Only the edge it replaces: the cough detector keeps its own (mic-chain.js).
		try { this.input.disconnect(old ? old.node : this.head); } catch (e) { /* already gone */ }
		this.input.connect(made.node);
		if (old) old.stop();
		this.suppressor = made;
		this.filtering = true;
		this.tell();
		made.onfail = () => this.lose(made, 'failed');
		made.onslow = () => this.lose(made, 'slow');
	}

	// A suppressor that breaks while running, or cannot keep up, gives way to the next best. It
	// stays in place until that one is in, so no noise slips out meanwhile (a broken one passes
	// nothing).
	lose(made, why) {
		if (this.suppressor !== made || this.stopped || !this.can[made.level]) return;
		this.can[made.level] = false;
		if (made.level === 'advanced') this.onTrouble(why);
		this.denoise(this.wanted.on, this.wanted.level);
	}

	// Takes the suppressor out, the microphone straight into `head`.
	remove() {
		const made = this.suppressor;
		this.suppressor = null;
		this.filtering = false;
		try { this.input.disconnect(made.node); } catch (e) { /* already gone */ }
		this.input.connect(this.head);
		this.tell();
		made.stop();
	}

	// Tells the chain what stands in front of it, which the cough mute's timing goes by.
	tell() {
		const made = this.suppressor;
		this.chain.path({suppressor: made
			? `${made.level}${this.filtering ? '' : '-passing'}` : 'none'});
	}

	// One step towards `target`.
	async apply(target) {
		if (target === 'advanced' || target === 'standard') {
			if (this.suppressor && this.suppressor.level === target) {
				this.suppressor.on(true);
				this.filtering = true;
				this.tell();
			} else {
				let made = null;
				try {
					made = await denoiser(this.source.context, true, target);
				} catch (e) {
					this.can[target] = false;
					if (target === 'advanced') this.onTrouble('failed');
					return;
				}
				if (this.stopped) {
					made.stop();
					return;
				}
				this.insert(made);
			}
			// One of ours does the work: the browser's own would only take out more of the voice.
			if (this.browserNoise) await this.reopen(false);
			return;
		}
		// Off, ours passes the sound through, ready to switch back on at once; one that can no
		// longer run here is taken out.
		if (this.suppressor && !this.can[this.suppressor.level]) this.remove();
		else if (this.suppressor) this.suppressor.on(false);
		this.filtering = false;
		this.tell();
		const browser = target === 'browser';
		if (this.browserNoise !== browser) await this.reopen(browser);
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

	// Resolves once noise cancelling is `on` at `level`, or as near as this page gets, or the
	// microphone has ended. Switching again while it switches just changes where it ends up.
	// `chosen` is the person choosing it: a level given up on earlier is tried again.
	denoise(on, level = this.wanted.level, chosen = false) {
		this.wanted = {on: !!on, level: level === 'advanced' ? 'advanced' : 'standard'};
		if (chosen && this.wanted.on) this.can[this.wanted.level] = this.canRun;
		if (!this.switching) this.queue(Promise.resolve());
		return this.switching;
	}

	// Steps towards `target` until there, or until a step gets nowhere.
	async converge() {
		while (!this.stopped && this.suppression !== this.target) {
			const target = this.target;
			await this.apply(target);
			// A step that got nowhere, with nothing else to try (a browser that cannot switch
			// its own says so): stop asking.
			if (!this.stopped && this.suppression !== target && this.target === target) break;
		}
	}

	// Runs `first`, then steps towards the noise cancelling wanted, as `switching`: one thing at
	// a time touches the microphone, and whatever is asked meanwhile is where it ends up.
	queue(first) {
		const mine = first.catch(() => {}).then(() => this.converge())
			.finally(() => { if (this.switching === mine) this.switching = null; });
		this.switching = mine;
		return mine;
	}

	// Moves to microphone `deviceId` ('' for the system default) in place: the new one opens
	// with the processing the old one had, goes into the same suppressor, and only then does
	// the old one close, so the share, its noise cancelling and its gauge carry on with a
	// blink at most. Waits for any switch under way first. Rejects, keeping the old one, when
	// the new one cannot be opened.
	useDevice(deviceId) {
		const id = typeof deviceId === 'string' ? deviceId : '';
		const swap = (this.switching || Promise.resolve()).catch(() => {}).then(async () => {
			if (this.stopped) throw new Error('no sound');
			const stream = await openMic(this.browserNoise, id);
			if (this.stopped) {
				for (const each of stream.getTracks()) each.stop();
				throw new Error('no sound');
			}
			const old = {stream: this.stream, input: this.input};
			// Throws, with the new one closed and the old one still in, where it has no sound.
			this.plugIn(stream, this.browserNoise);
			for (const each of old.stream.getTracks()) {
				each.removeEventListener('ended', this.ending);
				each.stop();
			}
			try { old.input.disconnect(); } catch (e) { /* already gone */ }
		});
		this.queue(swap);
		return swap;
	}

	stop() {
		this.stopped = true;
		if (this.input) this.unplug();
		else if (this.stream) for (const each of this.stream.getTracks()) each.stop();
		if (this.suppressor) this.suppressor.stop();
		this.suppressor = null;
		this.unfollow();
		this.chain.stop();
		try { this.source.disconnect(); } catch (e) { /* already gone */ }
		for (const run of [...this.stops]) run();
		this.stops.clear();
	}
}

// Opens the microphone, with noise cancelling while `noise.on`, at `noise.level` (settings.js
// remembers the person's choice); `noise.onTrouble` hears why Advanced could not run, and
// `noise.onStageFail` that a stage of mic-chain.js failed. The
// suppressor loads alongside the browser's permission prompt: Advanced where its files are
// already loaded on this page, else Standard, until they are.
// `deviceId` is the microphone chosen in Settings: '' or a missing one opens the default.
export const captureMic = async (noise = {on: true, level: 'standard'}, deviceId = '') => {
	const ctx = audioContext();
	if (!ctx) throw new Error('no sound');
	const canRun = canDenoise(ctx);
	const first = !canRun || !noise.on ? null
		: noise.level === 'advanced' && advancedReady() ? 'advanced' : 'standard';
	const early = first ? denoiser(ctx, true, first).catch(() => null) : null;
	const browserNoise = !canRun && !!noise.on;
	let stream;
	try {
		stream = await openChosen(browserNoise, deviceId);
	} catch (e) {
		if (early) early.then((made) => made && made.stop());
		throw e;
	}
	const capture = new Mic(ctx, canRun, noise);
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
		else {
			capture.can[first] = false;
			if (first === 'advanced') capture.onTrouble('failed');
		}
	}
	// Where the first did not load, the next best takes over.
	await capture.denoise(noise.on, noise.level);
	// Nothing is shared before what cleans it up is in.
	await capture.chain.ready();
	if (capture.stopped) throw new Error('no sound');
	return capture;
};
