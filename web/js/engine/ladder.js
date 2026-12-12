// The quality ladder a sharer picks for a share's full layer, the stream a large tile shows:
// eight rungs from 1440p60 down to 540p30, 1080p60 by default. The small layer stays 540p30
// whatever the choice; at 540p30 the two coincide, so the full layer re-sends the small layer's
// pictures rather than encoding them twice.
//
// Bitrates follow one law through 540p30 at 1.2 Mbit/s and 1080p60 at 6 Mbit/s: bits a second
// grow with the pixel rate to the power 0.774. A picture smaller than its rung's box is sent at
// its own size, never scaled up. Each rung lists its codecs in the order the encoder tries
// them: H.264 constrained baseline at the level its size and rate need (then a level below),
// VP8, then VP9. The share's worker takes the first rung from the choice down that the browser
// can encode.
//
// Each rung also names the AV1 main profile at the level its size and rate need (`av1`). With
// stronger compression on, the worker tries that first, at STRONG_SHARE of the rung's bits
// (`strong`): AV1 keeps a picture as sharp as H.264 does on about half the data, for about
// three times the encoding work, which falls on the sharer's computer alone. A rung the
// browser cannot encode in AV1 goes out in H.264 as before.
// Ported from Untitled Friends Game (scripts/media/media_quality.gd).

export const RUNGS = [
	{id: '1440p60', width: 2560, height: 1440, framerate: 60, bitrate: 9400000,
		av1: 'av01.0.13M.08',
		codecs: ['avc1.42e033', 'avc1.42e032', 'vp8', 'vp09.00.50.08']},
	{id: '1440p30', width: 2560, height: 1440, framerate: 30, bitrate: 5500000,
		av1: 'av01.0.12M.08',
		codecs: ['avc1.42e032', 'vp8', 'vp09.00.50.08']},
	{id: '1080p60', width: 1920, height: 1080, framerate: 60, bitrate: 6000000,
		av1: 'av01.0.09M.08',
		codecs: ['avc1.42e02a', 'avc1.42e028', 'vp8', 'vp09.00.41.08']},
	{id: '1080p30', width: 1920, height: 1080, framerate: 30, bitrate: 3500000,
		av1: 'av01.0.08M.08',
		codecs: ['avc1.42e028', 'vp8', 'vp09.00.40.08']},
	{id: '720p60', width: 1280, height: 720, framerate: 60, bitrate: 3200000,
		av1: 'av01.0.08M.08',
		codecs: ['avc1.42e020', 'avc1.42e01f', 'vp8', 'vp09.00.40.08']},
	{id: '720p30', width: 1280, height: 720, framerate: 30, bitrate: 1900000,
		av1: 'av01.0.05M.08',
		codecs: ['avc1.42e01f', 'vp8', 'vp09.00.31.08']},
	{id: '540p60', width: 960, height: 540, framerate: 60, bitrate: 2100000,
		av1: 'av01.0.05M.08',
		codecs: ['avc1.42e020', 'avc1.42e01f', 'vp8', 'vp09.00.31.08']},
	{id: '540p30', width: 960, height: 540, framerate: 30, bitrate: 1200000,
		av1: 'av01.0.04M.08',
		codecs: ['avc1.42e01f', 'vp8', 'vp09.00.10.08']},
];
// 540p30, the small layer's own quality, and the default.
export const WORLD = 7, DEFAULT = 2;
// The world layer's box: a tile drawn larger asks for the full layer.
export const WORLD_WIDTH = 960, WORLD_HEIGHT = 540;

// `index` when it names a rung, else DEFAULT.
export const validRung = (index) =>
	(Number.isInteger(index) && index >= 0 && index < RUNGS.length ? index : DEFAULT);
export const rungOf = (index) => RUNGS[validRung(index)];
// The share of a rung's bits its AV1 plan is given.
export const STRONG_SHARE = 0.5;
// The ladder as a share's worker reads it: each rung's H.264 plan, and its AV1 one (`strong`).
export const ladder = () => ({rungs: RUNGS.map(({width, height, framerate, bitrate, codecs,
	av1}) => ({width, height, framerate, bitrate, codecs: [...codecs],
	strong: {codec: av1, bitrate: Math.round(bitrate * STRONG_SHARE)}}))});
// Whether a plan may be encoded with two temporal layers (`scalabilityMode: 'L1T2'`), so a
// viewer that cannot keep up skips every other picture: the browser encodes it so
// (`withModes`), and not at the price of a GPU encoder, which Chromium would trade for its
// software one when the GPU's lacks the mode: it is not the case that the GPU encodes the plan
// (`hardware`) but not with the mode (`hardwareModes`). The sharer's computer never pays for a
// viewer's step.
export const layerable = (withModes, hardware, hardwareModes) =>
	!!withModes && !(hardware && !hardwareModes);
// The size and rate a screen is captured at for rung `index`.
export const pickBox = (index) => {
	const rung = rungOf(index);
	return {width: rung.width, height: rung.height, fps: rung.framerate};
};
