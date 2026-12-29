// The microphones and speakers this browser offers, for Settings, with or without a room.
//
// All the page's sound plays through one AudioContext (engine/audio.js), so the speakers are
// where that context's sound goes: `setSpeaker` remembers the choice in settings.js and moves
// it there. A remembered speaker that is unplugged leaves the sound on the system default
// until it is back. The microphone is opened by capture.js and switched by room.js's `setMic`;
// this lists them.
//
// A browser names its devices only once the page may use the microphone: until then the lists
// come back empty and `named` false, and `allowDevices` asks.
//
// Firefox also wants the person's leave for each speaker (`allowSpeaker`). It shows its own
// prompt the first time a speaker is chosen, and forgets between visits that the page may use
// it: on a later visit the leave comes back without a prompt, but only when asked for from a
// click or a key, so `regain` asks at the first one.

import {ceiling} from './ceiling.js';
import {
	audioContext, canChooseOutput, output, outputIsPiped, resumeAudio, setOutput, steady,
} from './engine/audio.js';
import {settings} from './settings.js';

// The entries Chrome adds for whichever device the system picks: "System default" stands for
// them.
const PSEUDO = ['default', 'communications'];
const TONE_S = 0.5;

const media = () => (typeof navigator !== 'undefined' ? navigator.mediaDevices : null);

// Whether this browser can send the page's sound to a speaker of the person's choosing.
export const canPickSpeaker = canChooseOutput;

// Resolves {mics: [{id, label}], speakers: [{id, label}], named, withheld}: every audio input
// and output but the system's own default entries, whether the browser gave their names, and
// whether it still keeps the microphones' names back (Firefox names a speaker it was asked
// for by itself, with the microphone not allowed).
export const listDevices = async () => {
	const found = {mics: [], speakers: [], named: false, withheld: false};
	const devices = media();
	if (!devices || typeof devices.enumerateDevices !== 'function') return found;
	let all = [];
	try {
		all = await devices.enumerateDevices();
	} catch (e) {
		return found;
	}
	for (const device of all) {
		const list = device.kind === 'audioinput' ? found.mics
			: device.kind === 'audiooutput' ? found.speakers : null;
		if (list === found.mics && !device.label) found.withheld = true;
		if (!list || !device.deviceId || PSEUDO.includes(device.deviceId)) continue;
		if (device.label) found.named = true;
		list.push({id: device.deviceId, label: String(device.label || '').slice(0, 80)});
	}
	// Without names the entries cannot be told apart, so none is offered.
	if (!found.named) {
		found.mics = [];
		found.speakers = [];
	}
	return found;
};

// Opens the browser's prompt for the microphone and closes the microphone at once: from then
// on the devices are listed by name. Resolves true when allowed. Call it from a click.
export const allowDevices = async () => {
	const devices = media();
	if (!devices || typeof devices.getUserMedia !== 'function') return false;
	try {
		const stream = await devices.getUserMedia({audio: true, video: false});
		for (const track of stream.getTracks()) track.stop();
		return true;
	} catch (e) {
		return false;
	}
};

// Asks the browser to let the page use speaker `id`, where it wants asking: only a browser that
// plays the sound through an element and has the call for it (Firefox). Call it from a click
// or a key. Resolves {id} with the id to use (the browser may give the device a new one, or
// the person pick another in its prompt), {refused: true} when the person said no, {later:
// true} when no click counted, and {} where there is nothing to ask or the asking failed.
const allowSpeaker = async (id) => {
	const devices = media();
	if (!outputIsPiped || !devices || typeof devices.selectAudioOutput !== 'function') return {};
	try {
		const device = await devices.selectAudioOutput({deviceId: id});
		return device && device.deviceId ? {id: device.deviceId} : {};
	} catch (e) {
		const name = e && e.name;
		return name === 'NotAllowedError' ? {refused: true}
			: name === 'InvalidStateError' ? {later: true} : {};
	}
};

// Whether this visit has settled which speaker plays: by a choice made in it, or by `regain`.
let settled = false;

// Plays the page's sound on `deviceId` ('' for the system default) and remembers it. Resolves
// false when that device could not be used, and the system default plays instead. A speaker
// the person would not allow is not remembered: a later visit would only ask again.
export const setSpeaker = async (deviceId) => {
	let id = typeof deviceId === 'string' ? deviceId : '';
	settled = true;
	if (id) {
		const allowed = await allowSpeaker(id);
		if (allowed.refused) {
			settings.set('speakerId', '');
			setOutput('');
			return false;
		}
		id = allowed.id || id;
	}
	settings.set('speakerId', id);
	if (!audioContext()) return !id;
	return setOutput(id);
};

// A half-second tone on the speakers chosen now, through the limiter every stream plays
// through. Resolves true once it plays. Call it from a click: the clock starts only after one.
// The test tone that plays now, and a number for each test asked for.
let testTone = null, testAsked = 0;
export const stopSpeakerTest = () => {
	testAsked++;
	if (testTone) testTone.stop();
	testTone = null;
	steady(false, 'test-speaker');
};
export const testSpeaker = async () => {
	stopSpeakerTest();
	const asked = testAsked;
	// A test sound holds the clock from the click until it ends: a self-check that stops for it
	// would otherwise rest the clock under it (self-check.js).
	steady(true, 'test-speaker');
	const ctx = audioContext();
	if (!ctx || !(await resumeAudio()) || asked !== testAsked) {
		if (asked === testAsked) steady(false, 'test-speaker');
		return false;
	}
	const tone = ctx.createOscillator(), level = ctx.createGain(), at = ctx.currentTime;
	tone.frequency.value = 660;
	// Faded in and out, so it does not click.
	level.gain.setValueAtTime(0, at);
	level.gain.linearRampToValueAtTime(0.3, at + 0.02);
	level.gain.setValueAtTime(0.3, at + TONE_S - 0.05);
	level.gain.linearRampToValueAtTime(0, at + TONE_S);
	tone.connect(level).connect(output(ctx));
	tone.onended = () => {
		level.disconnect();
		if (testTone !== tone) return;
		testTone = null;
		steady(false, 'test-speaker');
	};
	tone.start(at);
	tone.stop(at + TONE_S);
	testTone = tone;
	return true;
};

// The loudness ceiling's test: a soft tone of 1.5 s that rises from silence over its first
// second to the level of the step chosen (at No limit, -6 dBFS), and holds it. Levels as they
// leave the page, so the tone goes in as much lower as the compressor raises it. `done` runs
// once, never before this returns, when the tone ends, is stopped, or cannot start. Call it
// from a click, and stop it with the function returned.
export const COMPRESSOR_DB = 1.7;
const RISE_S = 1, CEILING_TEST_S = 1.5, FADE_S = 0.02;
export const testCeiling = (done) => {
	let over = false, tone = null, fade = null;
	const finish = () => {
		if (over) return;
		over = true;
		steady(false, 'test-ceiling');
		queueMicrotask(done);
	};
	steady(true, 'test-ceiling');
	const start = async () => {
		const ctx = audioContext();
		if (!ctx || !(await resumeAudio()) || over) return finish();
		const peak = 10 ** ((Math.min(ceiling.step.db, -6) - COMPRESSOR_DB) / 20);
		const at = ctx.currentTime, level = ctx.createGain();
		tone = ctx.createOscillator();
		fade = ctx.createGain();
		tone.frequency.value = 440;
		level.gain.setValueAtTime(0, at);
		level.gain.linearRampToValueAtTime(peak, at + RISE_S);
		tone.connect(level).connect(fade).connect(output(ctx));
		tone.onended = () => {
			fade.disconnect();
			finish();
		};
		tone.start(at);
		tone.stop(at + CEILING_TEST_S);
	};
	start().catch(finish);
	return () => {
		if (over) return;
		finish();
		if (!tone) return;
		// A short fade, so stopping it does not click.
		const at = tone.context.currentTime;
		fade.gain.setValueAtTime(1, at);
		fade.gain.linearRampToValueAtTime(0, at + FADE_S);
		tone.stop(at + FADE_S);
	};
};

// Calls `callback` whenever a device is plugged in or out, once the speakers have followed the
// change (`follow`), so what it reads is where the sound is now; returns the call that stops it.
const watchers = new Set();
export const onDevicesChanged = (callback) => {
	watchers.add(callback);
	return () => watchers.delete(callback);
};

// The remembered speaker plays while it is plugged in, and the system default while it is not:
// a sink that went away could otherwise leave the room silent. A list without names says
// nothing about what is plugged in, so it changes nothing.
const follow = async () => {
	const wanted = settings.get('speakerId');
	if (!wanted || !canPickSpeaker) return;
	const {speakers, named} = await listDevices();
	if (!named) return;
	await setOutput(speakers.some((speaker) => speaker.id === wanted) ? wanted : '');
};
const changed = async () => {
	try {
		await follow();
	} catch (e) { /* the lists are told all the same */ }
	for (const callback of [...watchers]) callback();
};

// The remembered speaker on a later visit, where the browser wants asking again (see the top):
// asked for at the first click or key, which is when sound can start too. An answer settles
// it for this visit; a no forgets the speaker, so the next visit does not ask.
const GESTURES = ['click', 'keydown'];
const regain = async () => {
	const wanted = settings.get('speakerId');
	if (settled || !wanted) return;
	settled = true;
	const allowed = await allowSpeaker(wanted);
	if (allowed.later) {
		settled = false;
		return;
	}
	for (const type of GESTURES) document.removeEventListener(type, regain, true);
	// A choice made in Settings while the browser was asking stands.
	if (settings.get('speakerId') !== wanted) return;
	if (allowed.refused) {
		settings.set('speakerId', '');
		setOutput('');
		return;
	}
	if (allowed.id && allowed.id !== wanted) settings.set('speakerId', allowed.id);
	setOutput(allowed.id || wanted);
};

// The remembered speaker, from the moment the page's sound clock is made.
setOutput(settings.get('speakerId'));
if (media() && typeof media().addEventListener === 'function') {
	media().addEventListener('devicechange', changed);
}
if (outputIsPiped && settings.get('speakerId') && typeof document !== 'undefined') {
	for (const type of GESTURES) document.addEventListener(type, regain, true);
}
