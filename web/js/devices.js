// The microphones and speakers this browser offers, for Settings, with or without a room.
//
// All the page's sound plays through one AudioContext (engine/audio.js), so the speakers are
// that context's sink: `setSpeaker` remembers the choice in settings.js and moves it there. A
// remembered speaker that is unplugged leaves the sound on the system default until it is
// back. The microphone is opened by capture.js and switched by room.js's `setMic`; this lists
// them.
//
// A browser names its devices only once the page may use the microphone: until then the lists
// come back empty and `named` false, and `allowDevices` asks.

import {audioContext, output, resumeAudio, setOutput} from './engine/audio.js';
import {settings} from './settings.js';

// The entries Chrome adds for whichever device the system picks: "System default" stands for
// them.
const PSEUDO = ['default', 'communications'];
const TONE_S = 0.5;

const media = () => (typeof navigator !== 'undefined' ? navigator.mediaDevices : null);

// Whether this browser can send the page's sound to a speaker of the person's choosing.
export const canPickSpeaker = typeof AudioContext === 'function'
	&& typeof AudioContext.prototype.setSinkId === 'function';

// Resolves {mics: [{id, label}], speakers: [{id, label}], named}: every audio input and output
// but the system's own default entries, and whether the browser gave their names.
export const listDevices = async () => {
	const found = {mics: [], speakers: [], named: false};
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

// Plays the page's sound on `deviceId` ('' for the system default) and remembers it. Resolves
// false when that device could not be used, and the system default plays instead.
export const setSpeaker = async (deviceId) => {
	const id = typeof deviceId === 'string' ? deviceId : '';
	settings.set('speakerId', id);
	if (!audioContext()) return !id;
	return setOutput(id);
};

// A half-second tone on the speakers chosen now, through the limiter every stream plays
// through. Resolves true once it plays. Call it from a click: the clock starts only after one.
export const testSpeaker = async () => {
	const ctx = audioContext();
	if (!ctx || !(await resumeAudio())) return false;
	const tone = ctx.createOscillator(), level = ctx.createGain(), at = ctx.currentTime;
	tone.frequency.value = 660;
	// Faded in and out, so it does not click.
	level.gain.setValueAtTime(0, at);
	level.gain.linearRampToValueAtTime(0.3, at + 0.02);
	level.gain.setValueAtTime(0.3, at + TONE_S - 0.05);
	level.gain.linearRampToValueAtTime(0, at + TONE_S);
	tone.connect(level).connect(output(ctx));
	tone.onended = () => level.disconnect();
	tone.start(at);
	tone.stop(at + TONE_S);
	return true;
};

// Calls `callback` whenever a device is plugged in or out; returns the call that stops it.
export const onDevicesChanged = (callback) => {
	const devices = media();
	if (!devices || typeof devices.addEventListener !== 'function') return () => {};
	const heard = () => callback();
	devices.addEventListener('devicechange', heard);
	return () => devices.removeEventListener('devicechange', heard);
};

// The remembered speaker plays while it is plugged in, and the system default while it is not:
// a sink that went away could otherwise leave the room silent. A list without names says
// nothing about what is plugged in, so it changes nothing.
const follow = async () => {
	const wanted = settings.get('speakerId');
	if (!wanted || !canPickSpeaker) return;
	const {speakers, named} = await listDevices();
	if (!named) return;
	setOutput(speakers.some((speaker) => speaker.id === wanted) ? wanted : '');
};

// The remembered speaker, from the moment the page's sound clock is made.
setOutput(settings.get('speakerId'));
onDevicesChanged(follow);
