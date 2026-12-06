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
};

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
