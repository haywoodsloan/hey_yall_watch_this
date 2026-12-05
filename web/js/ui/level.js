// How full a microphone's icon is drawn for how loud its sound is (ui/mic-meter.js).

// The loudness (RMS, in decibels below full scale) drawn as an empty icon and as a full one.
// Talking through a browser's own gain control sits near -20 dB, so a voice fills most of the
// icon and only something loud fills it all, while a quiet room's hiss stays under the floor.
export const QUIET_DB = -50, LOUD_DB = -10;
// How long a full icon takes to empty once its sound stops.
export const FALL_MS = 300;

// The fill, 0 to 1, for a sound whose RMS is `loudness` (0 to 1 of full scale). It rises evenly
// with the decibels, which is how loudness is heard.
export const fillFor = (loudness) => {
	if (!(loudness > 0)) return 0;
	const db = 20 * Math.log10(loudness);
	return Math.max(0, Math.min(1, (db - QUIET_DB) / (LOUD_DB - QUIET_DB)));
};

// The fill to draw `elapsed` ms after `shown` was drawn, when the sound now asks for `wanted`:
// up at once, so a word shows as it starts, and down gradually, so the icon does not flicker
// between syllables.
export const settle = (shown, wanted, elapsed) => (wanted >= shown ? wanted
	: Math.max(wanted, shown - Math.max(0, elapsed) / FALL_MS));
