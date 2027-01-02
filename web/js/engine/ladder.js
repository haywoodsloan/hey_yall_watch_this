// The quality ladder a sharer picks for a share's full layer, the stream a large tile shows:
// eight rungs from 1440p60 down to 540p30, 1080p60 by default. The small layer is at most
// 1280x720 at 30 frames a second, and no larger than the chosen rung's box (so 960x540 at a
// 540p choice), at the 720p30 rung's bits when it is larger than 960x540 and the 540p30 rung's
// otherwise (`worldBits`). Where a rung's picture fits the small layer's at 30 frames a second
// or less, the full layer re-sends the small layer's pictures rather than encoding them twice,
// unless it is planned in AV1 (encoder.worker.js's `resolve`).
//
// Bitrates follow one law through 540p30 at 1.2 Mbit/s and 1080p60 at 6 Mbit/s: bits a second
// grow with the pixel rate to the power 0.774. They are what a room is planned by; while everyone's
// connection carries it the full layer is given up to twice as many (boost.js). A picture smaller
// than its rung's box is sent at its own size, never scaled up. Each rung lists its codecs in the order the encoder tries
// them: H.264 constrained baseline at the level its size and rate need (then a level below),
// VP8, then VP9. The share's worker takes the first rung from the choice down that the browser
// can encode.
//
// Each rung also names the AV1 main profile at the level its size and rate need (`av1`). With
// stronger compression on, the worker tries that first, at STRONG_SHARE of the rung's bits
// (`strong`): AV1 keeps a picture as sharp as H.264 does on about half the data, for about
// three times the encoding work, which falls on the sharer's computer alone. A rung the
// browser cannot encode in AV1 goes out in H.264 as before.
//
// Each rung names the HEVC main profile too, at the level its size and rate need (`hevc`). A
// GPU's HEVC encoder keeps a moving picture as sharp as its AV1 one does on the same bits
// (measured on an NVIDIA RTX 5070 Ti), and far more GPUs have one: where the GPU encodes a rung
// in HEVC but not in AV1, the strong plan is HEVC, at the same share of the rung's bits
// (encoder.worker.js's `strongPick`). No browser encodes HEVC on the CPU.
// Ported from Untitled Friends Game (scripts/media/media_quality.gd).

export const RUNGS = [
	{id: '1440p60', width: 2560, height: 1440, framerate: 60, bitrate: 9400000,
		av1: 'av01.0.13M.08', hevc: 'hvc1.1.6.L150.B0',
		codecs: ['avc1.42e033', 'avc1.42e032', 'vp8', 'vp09.00.50.08']},
	{id: '1440p30', width: 2560, height: 1440, framerate: 30, bitrate: 5500000,
		av1: 'av01.0.12M.08', hevc: 'hvc1.1.6.L150.B0',
		codecs: ['avc1.42e032', 'vp8', 'vp09.00.50.08']},
	{id: '1080p60', width: 1920, height: 1080, framerate: 60, bitrate: 6000000,
		av1: 'av01.0.09M.08', hevc: 'hvc1.1.6.L123.B0',
		codecs: ['avc1.42e02a', 'avc1.42e028', 'vp8', 'vp09.00.41.08']},
	{id: '1080p30', width: 1920, height: 1080, framerate: 30, bitrate: 3500000,
		av1: 'av01.0.08M.08', hevc: 'hvc1.1.6.L120.B0',
		codecs: ['avc1.42e028', 'vp8', 'vp09.00.40.08']},
	{id: '720p60', width: 1280, height: 720, framerate: 60, bitrate: 3200000,
		av1: 'av01.0.08M.08', hevc: 'hvc1.1.6.L120.B0',
		codecs: ['avc1.42e020', 'avc1.42e01f', 'vp8', 'vp09.00.40.08']},
	{id: '720p30', width: 1280, height: 720, framerate: 30, bitrate: 1900000,
		av1: 'av01.0.05M.08', hevc: 'hvc1.1.6.L93.B0',
		codecs: ['avc1.42e01f', 'vp8', 'vp09.00.31.08']},
	{id: '540p60', width: 960, height: 540, framerate: 60, bitrate: 2100000,
		av1: 'av01.0.05M.08', hevc: 'hvc1.1.6.L93.B0',
		codecs: ['avc1.42e020', 'avc1.42e01f', 'vp8', 'vp09.00.31.08']},
	{id: '540p30', width: 960, height: 540, framerate: 30, bitrate: 1200000,
		av1: 'av01.0.04M.08', hevc: 'hvc1.1.6.L90.B0',
		codecs: ['avc1.42e01f', 'vp8', 'vp09.00.10.08']},
];
// 720p30, the largest the small (world) layer gets, then the last rung, and the default.
export const WORLD_TOP = 5, LAST = 7, DEFAULT = 2;
// The largest tile, in device pixels, left to the small layer: a tile drawn larger asks for
// the full layer.
export const SMALL_TILE_WIDTH = 960, SMALL_TILE_HEIGHT = 540;
// The world layer's bits a second for a picture of `width` by `height`: the 720p30 rung's for
// one with more pixels than 960x540, else the 540p30 rung's.
export const worldBits = (width, height) =>
	RUNGS[width * height > 960 * 540 ? WORLD_TOP : LAST].bitrate;
// The world layer's codecs, in the order the encoder tries them: the 720p30 rung's, H.264 for
// every browser (only the full layer is ever AV1).
export const WORLD_CODECS = RUNGS[WORLD_TOP].codecs;
// The box the world layer's picture fits in for a capture held to `box`: 1280x720, or the
// capture's own box where that is smaller either way.
export const worldBox = (box) => ({
	width: Math.min(RUNGS[WORLD_TOP].width, box && box.width > 0 ? box.width : Infinity),
	height: Math.min(RUNGS[WORLD_TOP].height, box && box.height > 0 ? box.height : Infinity)});

// Whether what is shared is itself small, which the world layer's picture (`world`) then stands
// in for at any rung: pictures of `size` fit that picture and 960x540, and reach neither side of
// `box`, the box the capture is held to. A capture that fills its box may be of something larger,
// held down to it, as every screen is at a 540p rung. A larger source (a 1280x720 window at a
// 60 fps rung) gets a full layer of its own.
const FILLS = 0.98;
export const smallSource = (size, world, box) => !!box && !!world
	&& size.width <= RUNGS[LAST].width && size.height <= RUNGS[LAST].height
	&& size.width <= world.width && size.height <= world.height
	&& size.width < box.width * FILLS && size.height < box.height * FILLS;
// Whether a full layer of `width` by `height` at `framerate` frames a second repeats the world
// layer's picture (`world`) rather than being encoded apart: 'always' where it fits that picture
// at 30 frames a second or less and fits 960x540, or at any rate for a small source (`small`,
// `smallSource`); 'unless-av1' where it fits that picture at 30 or less but is larger than
// 960x540, which repeats it unless it is planned in AV1; else ''.
export const repeatsWorld = (width, height, framerate, world, small) => {
	if (width > world.width || height > world.height
		|| (framerate > RUNGS[WORLD_TOP].framerate && !small)) return '';
	return small || (width <= RUNGS[LAST].width && height <= RUNGS[LAST].height)
		? 'always' : 'unless-av1';
};
// `index` when it names a rung, else DEFAULT.
export const validRung = (index) =>
	(Number.isInteger(index) && index >= 0 && index < RUNGS.length ? index : DEFAULT);
export const rungOf = (index) => RUNGS[validRung(index)];
// The share of a rung's bits its AV1 plan is given.
export const STRONG_SHARE = 0.5;
// The ladder as a share's worker reads it: each rung's H.264 plan, and its strong one (`strong`):
// AV1 (`codec`) or, where the GPU encodes that and not AV1, HEVC (`hevc`), at the same bits.
export const ladder = () => ({rungs: RUNGS.map(({width, height, framerate, bitrate, codecs,
	av1, hevc}) => ({width, height, framerate, bitrate, codecs: [...codecs],
	strong: {codec: av1, hevc, bitrate: Math.round(bitrate * STRONG_SHARE)}}))});
// The strong codecs, the ones not every browser decodes, by family: what a codec string starts
// with, HEVC's two spellings counted as one. `familyOf` gives a codec's family ('avc1' for
// H.264), and `codecName` the name people know a family by.
export const STRONG_FAMILIES = ['av01', 'hvc1'];
export const familyOf = (codec) => {
	const family = String(codec || '').split('.')[0];
	return family === 'hev1' ? 'hvc1' : family;
};
export const codecName = (family) => ({av01: 'AV1', hvc1: 'HEVC', avc1: 'H.264'})[familyOf(family)]
	|| '';
// H.264 High profile at the level of a Constrained Baseline codec (`avc1.42e0LL` gives
// `avc1.6400LL`), or '' for any other codec. A GPU's H.264 encoder keeps a moving picture about
// 3 dB sharper in High than in Constrained Baseline on the same bits (measured on an NVIDIA RTX
// 5070 Ti), so the share's worker asks for High first where the GPU encodes it.
export const highOf = (codec) => {
	const level = /^avc1\.42e0([0-9a-f]{2})$/i.exec(codec || '');
	return level ? `avc1.6400${level[1]}` : '';
};
// Whether a plan may be encoded with two temporal layers (`scalabilityMode: 'L1T2'`), so a
// viewer that cannot keep up skips every other picture: the browser encodes it so
// (`withModes`), and not at the price of a GPU encoder, which Chromium would trade for its
// software one when the GPU's lacks the mode: it is not the case that the GPU encodes the plan
// (`hardware`) but not with the mode (`hardwareModes`). The sharer's computer never pays for a
// viewer's step.
export const layerable = (withModes, hardware, hardwareModes) =>
	!!withModes && !(hardware && !hardwareModes);
// The rung a share at rung `index` goes out at while someone watching plays nothing larger than
// 1080p: the same rate at 1080p for a 1440p one, and any other as it is.
export const fullHd = (index) => RUNGS.findIndex((rung, at) => at >= index && rung.height <= 1080
	&& rung.framerate === RUNGS[index].framerate);
// The size and rate a screen is captured at for rung `index`.
export const pickBox = (index) => {
	const rung = rungOf(index);
	return {width: rung.width, height: rung.height, fps: rung.framerate};
};
