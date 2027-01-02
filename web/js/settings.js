// What this browser remembers between rooms and visits: the person's name and how they like to
// share. Kept in localStorage; a browser that refuses it just forgets.

import {LEVELS} from './engine/denoise.js';
import {DEFAULT, validRung} from './engine/ladder.js';

const KEY = 'hywt.settings.v1';
const DEFAULTS = {
	name: '',
	// Whether a sharer sees their own screen as a tile.
	selfView: true,
	// Whether a shared screen's sound is sent with it.
	streamAudio: true,
	// The quality a screen is shared at: a rung of engine/ladder.js.
	quality: DEFAULT,
	// Whether the people panel is open.
	people: true,
	// Whether the browser suppresses the noise around this person's microphone, and how hard:
	// a level of engine/denoise.js.
	noiseCancel: true,
	noiseLevel: 'standard',
	// Whether an invite link asks for a name even when one is remembered.
	askName: false,
	// The microphone and the speakers chosen in Settings, by the browser's device id; '' is the
	// system default. One that is missing is kept, and the default stands in until it is back.
	micId: '',
	speakerId: '',
	// Whether this page plays the sounds for someone joining and someone sharing a screen
	// (chimes.js).
	roomSounds: true,
	// Whether this page never passes the streams it watches on to other viewers.
	bandwidthSaver: false,
	// Stronger compression (engine/ladder.js's `strong`) as this person set it, 'on' or 'off';
	// '' until they do, which leaves it to what the computer can do (`strongOn`).
	strongChoice: '',
	// Whether the lobby says what would let this browser use the stronger codecs (browser.js's
	// `codecFix`); off once the person asks not to be shown it again.
	codecHelp: true,
	// Whether a message from someone else makes a sound (chimes.js); off until asked for.
	chatSound: false,
	// Whether friends' voices are spread left and right (voice-places.js); off until asked for.
	spreadVoices: false,
	// Whether shared screens are turned down while a friend talks (duck.js); off until asked for.
	quietScreens: false,
	// Whether a status picked from the list also posts a note in chat (status.js); a typed
	// command always posts one.
	statusNotes: true,
	// Whether a message that starts with /tts is read aloud as it arrives (ui/speech.js), and
	// how loud messages are read, 0 to 1.
	ttsPlay: true,
	ttsVolume: 1,
	// The voice a chat message is read aloud in (ui/speech.js): '' for the robot voice, 'system'
	// for the computer's default, else a speech voice's URI.
	voiceId: '',
	// Whether a TV plays the room's voices along with the screens (ui/tv-view.js).
	tvVoices: true,
};

// A remembered string is kept only while it is a string of at most 256 characters, and a
// switch only while it is a boolean: anything else is the default.
const text = (value, fallback) => typeof value === 'string' && value.length <= 256 ? value
	: fallback;
const flag = (value, fallback) => typeof value === 'boolean' ? value : fallback;

const share = (value, fallback) => Number.isFinite(value) && value >= 0 && value <= 1
	? value : fallback;

const read = () => {
	try {
		const stored = JSON.parse(localStorage.getItem(KEY) || '{}');
		return stored && typeof stored === 'object' ? stored : {};
	} catch (e) {
		return {};
	}
};

export const settings = (() => {
	const stored = read();
	const values = {
		name: typeof stored.name === 'string' ? stored.name.slice(0, 64) : DEFAULTS.name,
		selfView: typeof stored.selfView === 'boolean' ? stored.selfView : DEFAULTS.selfView,
		streamAudio: typeof stored.streamAudio === 'boolean' ? stored.streamAudio
			: DEFAULTS.streamAudio,
		quality: validRung(stored.quality),
		people: typeof stored.people === 'boolean' ? stored.people : DEFAULTS.people,
		noiseCancel: typeof stored.noiseCancel === 'boolean' ? stored.noiseCancel
			: DEFAULTS.noiseCancel,
		noiseLevel: LEVELS.includes(stored.noiseLevel) ? stored.noiseLevel : DEFAULTS.noiseLevel,
		askName: flag(stored.askName, DEFAULTS.askName),
		micId: text(stored.micId, DEFAULTS.micId),
		speakerId: text(stored.speakerId, DEFAULTS.speakerId),
		roomSounds: flag(stored.roomSounds, DEFAULTS.roomSounds),
		bandwidthSaver: flag(stored.bandwidthSaver, DEFAULTS.bandwidthSaver),
		strongChoice: ['on', 'off'].includes(stored.strongChoice) ? stored.strongChoice
			: DEFAULTS.strongChoice,
		codecHelp: flag(stored.codecHelp, DEFAULTS.codecHelp),
		chatSound: flag(stored.chatSound, DEFAULTS.chatSound),
		spreadVoices: flag(stored.spreadVoices, DEFAULTS.spreadVoices),
		quietScreens: flag(stored.quietScreens, DEFAULTS.quietScreens),
		statusNotes: flag(stored.statusNotes, DEFAULTS.statusNotes),
		ttsPlay: flag(stored.ttsPlay, DEFAULTS.ttsPlay),
		ttsVolume: share(stored.ttsVolume, DEFAULTS.ttsVolume),
		voiceId: text(stored.voiceId, DEFAULTS.voiceId),
		tvVoices: flag(stored.tvVoices, DEFAULTS.tvVoices),
	};
	return {
		get: (name) => values[name],
		set(name, value) {
			if (!(name in DEFAULTS) || values[name] === value) return;
			values[name] = value;
			try {
				localStorage.setItem(KEY, JSON.stringify(values));
			} catch (e) { /* private browsing: remembered for this visit only */ }
		},
	};
})();

// Whether a shared screen's full layer goes out in a stronger codec at half the bits: as this
// person set it, and until they do, on where the computer's GPU encodes AV1 or HEVC (`gpu`) and
// off where its CPU would have to.
export const strongOn = (gpu) => {
	const choice = settings.get('strongChoice');
	return choice ? choice === 'on' : !!gpu;
};
