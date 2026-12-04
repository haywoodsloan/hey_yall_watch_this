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
// Ported from Untitled Friends Game (scripts/media/media_quality.gd).

export const RUNGS = [
	{id: '1440p60', width: 2560, height: 1440, framerate: 60, bitrate: 9400000,
		codecs: ['avc1.42e033', 'avc1.42e032', 'vp8', 'vp09.00.50.08']},
	{id: '1440p30', width: 2560, height: 1440, framerate: 30, bitrate: 5500000,
		codecs: ['avc1.42e032', 'vp8', 'vp09.00.50.08']},
	{id: '1080p60', width: 1920, height: 1080, framerate: 60, bitrate: 6000000,
		codecs: ['avc1.42e02a', 'avc1.42e028', 'vp8', 'vp09.00.41.08']},
	{id: '1080p30', width: 1920, height: 1080, framerate: 30, bitrate: 3500000,
		codecs: ['avc1.42e028', 'vp8', 'vp09.00.40.08']},
	{id: '720p60', width: 1280, height: 720, framerate: 60, bitrate: 3200000,
		codecs: ['avc1.42e020', 'avc1.42e01f', 'vp8', 'vp09.00.40.08']},
	{id: '720p30', width: 1280, height: 720, framerate: 30, bitrate: 1900000,
		codecs: ['avc1.42e01f', 'vp8', 'vp09.00.31.08']},
	{id: '540p60', width: 960, height: 540, framerate: 60, bitrate: 2100000,
		codecs: ['avc1.42e020', 'avc1.42e01f', 'vp8', 'vp09.00.31.08']},
	{id: '540p30', width: 960, height: 540, framerate: 30, bitrate: 1200000,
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
// The ladder as a share's worker reads it.
export const ladder = () => ({rungs: RUNGS.map(({width, height, framerate, bitrate, codecs}) =>
	({width, height, framerate, bitrate, codecs: [...codecs]}))});
// The size and rate a screen is captured at for rung `index`.
export const pickBox = (index) => {
	const rung = rungOf(index);
	return {width: rung.width, height: rung.height, fps: rung.framerate};
};
