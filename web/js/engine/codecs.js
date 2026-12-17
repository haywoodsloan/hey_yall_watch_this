// Codec families where one byte names several, and what a converter makes of a picture.
//
// A full layer comes in AV1 or HEVC (the strong codecs, at half a rung's bits) or in H.264,
// which every browser decodes. A viewer's reports and requests say which strong codecs it takes
// (decodes and keeps up with), and a viewer whose GPU can re-encode the stream says which
// families it decodes and encodes there (convert.js). `pickTarget` is the one rule for what a
// converter makes of a stream for viewers that cannot take it as sent: the converter's page
// follows it (convert.js) and the sharer's page plans the room by it (cover.js).

import {RUNGS, STRONG_SHARE, WORLD_TOP} from './ladder.js';

export const AV1 = 1, HEVC = 2, H264 = 4, STRONG_CODECS = AV1 | HEVC;
// The family bit of a codec string or a family's name ('av01.0.09M.08', 'hvc1'), 0 for others.
export const codecBit = (codec) => {
	const family = String(codec || '').slice(0, 4);
	return family === 'av01' ? AV1 : family === 'hvc1' || family === 'hev1' ? HEVC
		: family === 'avc1' ? H264 : 0;
};
// A family bit's name as the worker's plans and the configurations say it.
export const familyOfBit = (bit) => (bit === AV1 ? 'av01' : bit === HEVC ? 'hvc1'
	: bit === H264 ? 'avc1' : '');

// The rung a picture of `width` by `height` at `framerate` frames a second belongs to, whatever
// rung its sharer chose (a window smaller than the choice is sent at its own size): the
// smallest box at its rate, 60 or 30, that holds it.
export const naturalRung = (width, height, framerate) => {
	const rate = framerate > 30 ? 60 : 30;
	let found = rate === 60 ? 0 : 1;
	RUNGS.forEach((rung, at) => {
		if (rung.framerate === rate && width <= rung.width && height <= rung.height) found = at;
	});
	return found;
};
// Whether rung `at` gives a viewer more than the world layer does: larger than 1280x720, or
// faster than 30 frames a second. Converting to anything else would cost a GPU for a picture
// the world layer already carries in H.264.
export const pastWorld = (at) => at >= 0 && at < RUNGS.length
	&& (at < WORLD_TOP || RUNGS[at].framerate > RUNGS[WORLD_TOP].framerate);
// The rung a converter re-encodes a picture of rung `natural` at, given the rungs its GPU
// encodes a family at (`mask`, bit `at` for rung `at`): that rung, else the next down the
// ladder that is no larger and no faster, so a GPU the browser lists only to 30 frames a second
// above 1080p turns a 1440p60 share into 1440p30. -1 where none is worth converting to
// (`pastWorld`).
export const convertRung = (mask, natural) => {
	const from = RUNGS[natural];
	if (!from) return -1;
	for (let at = natural; at < RUNGS.length; at++) {
		const rung = RUNGS[at];
		if ((mask >> at) & 1 && pastWorld(at) && rung.framerate <= from.framerate
			&& rung.width <= from.width && rung.height <= from.height) return at;
	}
	return -1;
};
// What a converter makes of a full layer in family `from` whose pictures belong to rung
// `natural`, for viewers that together take the families in `accept` (H.264 always): {codec,
// rung}, or null where it makes nothing of it. `caps` is the converter's {dec, enc}: the strong
// families its GPU decodes, and for each family the rungs its GPU encodes (`enc[family]`).
// The best picture first (the rung nearest the stream's own), then the fewest bits: a strong
// codec before H.264 at the same rung. Never HEVC for a picture of text (`text`: it spends
// more bits there than H.264 does), and only H.264 where a viewer needs pictures it may skip
// (`stepped`: the strong codecs are never layered).
export const pickTarget = (caps, from, natural, accept, text, stepped) => {
	if (!caps || !(caps.dec & from)) return null;
	let best = null;
	for (const codec of [AV1, HEVC, H264]) {
		if (codec === from || !((accept | H264) & codec)) continue;
		if (codec !== H264 && (stepped || (codec === HEVC && text))) continue;
		const rung = convertRung((caps.enc && caps.enc[codec]) || 0, natural);
		if (rung >= 0 && (!best || rung < best.rung)) best = {codec, rung};
	}
	return best;
};
// A converted layer's video bits a second: its rung's in H.264, STRONG_SHARE of them in a
// strong codec, as a share's own plans.
export const targetBits = ({codec, rung}) => (codec === H264 ? RUNGS[rung].bitrate
	: Math.round(RUNGS[rung].bitrate * STRONG_SHARE));
