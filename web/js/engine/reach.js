// What the chip of a TV or a streaming stick plays, as the app around the page says it
// (`HywtTV.plays`, tv/android): a stick's browser says it decodes AV1 wherever it can do so on
// the processor, and a stick's processor is far too slow for that. Asked once as the page loads,
// so a stick starts in the codec it plays instead of falling behind in another first.
//
// A page that is not in the app is not asked: its browser's own answers count (index.js), and a
// watch steps down by itself when it falls behind (watch.js).

import {app} from '../tv.js';
import {RUNGS} from './ladder.js';

// The chip's codecs by the names Android knows them by.
const TYPES = {avc1: 'video/avc', hvc1: 'video/hevc', av01: 'video/av01'};
// The largest picture every stick is expected to play. One that plays nothing larger is sent this
// height at most: by a converter, or by a share that goes out at it (size.js).
const FULL_HD = 1080;

const rungAt = (height, framerate) =>
	RUNGS.find((rung) => rung.height === height && rung.framerate === framerate);

// Reads a chip by asking `plays(family, rung)`: {av1, hevc}, whether it takes a share in that
// strong codec, and `no1440`, whether 1440p is more than it plays at all.
//
// H.264 sets the size, since every share can go out in it: 1440p where the chip plays that at 30
// frames a second or more (at 30, the watch skips every other picture), else 1080p. A strong codec
// counts only where the chip plays it at that size at 60: one it could show only at 30 would be
// no better than H.264, which can skip pictures, and a strong codec cannot (ladder.js). A chip that
// does not play 1080p30 in H.264 is not believed: every TV device does, so it did not answer.
export const reachOf = (plays) => {
	const top = [1440, FULL_HD].find((height) => plays('avc1', rungAt(height, 30)));
	if (!top) return {av1: true, hevc: true, no1440: false};
	const strong = (family) => !!plays(family, rungAt(top, 60));
	return {av1: strong('av01'), hevc: strong('hvc1'), no1440: top < 1440};
};

export const reach = reachOf((family, {width, height, framerate}) =>
	app('plays', TYPES[family], width, height, framerate) === true);
