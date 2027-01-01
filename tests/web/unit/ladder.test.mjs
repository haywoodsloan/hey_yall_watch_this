import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	LAST, RUNGS, STRONG_FAMILIES, STRONG_SHARE, WORLD_CODECS, WORLD_TOP, codecName, familyOf,
	fullHd, highOf, ladder, pickBox, repeatsWorld, smallSource, worldBits, worldBox,
} from '../../../web/js/engine/ladder.js';

test('every rung names an AV1 main profile level for stronger compression', () => {
	assert.deepEqual(RUNGS.map((rung) => [rung.id, rung.av1]), [
		['1440p60', 'av01.0.13M.08'], ['1440p30', 'av01.0.12M.08'],
		['1080p60', 'av01.0.09M.08'], ['1080p30', 'av01.0.08M.08'],
		['720p60', 'av01.0.08M.08'], ['720p30', 'av01.0.05M.08'],
		['540p60', 'av01.0.05M.08'], ['540p30', 'av01.0.04M.08'],
	]);
});

test('every rung names an HEVC main profile level too, for a GPU without AV1', () => {
	assert.deepEqual(RUNGS.map((rung) => [rung.id, rung.hevc]), [
		['1440p60', 'hvc1.1.6.L150.B0'], ['1440p30', 'hvc1.1.6.L150.B0'],
		['1080p60', 'hvc1.1.6.L123.B0'], ['1080p30', 'hvc1.1.6.L120.B0'],
		['720p60', 'hvc1.1.6.L120.B0'], ['720p30', 'hvc1.1.6.L93.B0'],
		['540p60', 'hvc1.1.6.L93.B0'], ['540p30', 'hvc1.1.6.L90.B0'],
	]);
});

test('the worker\'s ladder gives each rung a strong plan, AV1 or HEVC, at half its bits', () => {
	assert.equal(STRONG_SHARE, 0.5);
	const {rungs} = ladder();
	assert.equal(rungs.length, RUNGS.length);
	rungs.forEach((rung, at) => {
		assert.equal(rung.bitrate, RUNGS[at].bitrate);
		assert.deepEqual(rung.codecs, RUNGS[at].codecs);
		assert.deepEqual(rung.strong, {codec: RUNGS[at].av1, hevc: RUNGS[at].hevc,
			bitrate: Math.round(RUNGS[at].bitrate / 2)});
	});
	assert.equal(rungs[2].strong.bitrate, 3000000);
});

test('a codec is known by its family, and a family by the name people use', () => {
	assert.deepEqual(STRONG_FAMILIES, ['av01', 'hvc1']);
	assert.deepEqual(['av01.0.09M.08', 'hvc1.1.6.L123.B0', 'hev1.1.6.L93.B0', 'avc1.640028', 'vp8',
		'', undefined].map(familyOf), ['av01', 'hvc1', 'hvc1', 'avc1', 'vp8', '', '']);
	// Every rung's strong codecs are of those families, and nothing else on the ladder is.
	for (const rung of RUNGS) {
		assert.deepEqual([familyOf(rung.av1), familyOf(rung.hevc)], STRONG_FAMILIES);
		assert.ok(!rung.codecs.some((codec) => STRONG_FAMILIES.includes(familyOf(codec))));
	}
	assert.deepEqual(['av01', 'hvc1', 'hev1.1.6.L93.B0', 'avc1', 'vp8', ''].map(codecName),
		['AV1', 'HEVC', 'HEVC', 'H.264', '', '']);
});

test('the world layer is at most 720p30, at the 720p30 rung\'s bits above 960x540', () => {
	assert.deepEqual([RUNGS[WORLD_TOP].id, RUNGS[LAST].id], ['720p30', '540p30']);
	assert.equal(worldBits(1280, 720), 1900000);
	assert.equal(worldBits(1280, 544), 1900000, 'more pixels than 960x540');
	assert.equal(worldBits(960, 540), 1200000);
	assert.equal(worldBits(720, 720), 1200000, 'fewer pixels, though taller');
	assert.equal(worldBits(0, 0), 1200000);
	// H.264 for every browser, at the 720p30 rung's level; never AV1.
	assert.deepEqual(WORLD_CODECS, ['avc1.42e01f', 'vp8', 'vp09.00.31.08']);
	assert.ok(!WORLD_CODECS.some((codec) => codec.startsWith('av01')));
	// Its box: 1280x720, or the capture's box where that is smaller.
	for (const [index, box] of [[0, [1280, 720]], [2, [1280, 720]], [5, [1280, 720]],
		[6, [960, 540]], [7, [960, 540]]]) {
		const {width, height} = worldBox(pickBox(index));
		assert.deepEqual([width, height], box, RUNGS[index].id);
	}
	assert.deepEqual(worldBox(null), {width: 1280, height: 720});
});

test('a full layer repeats the world layer where it fits that layer\'s picture', () => {
	const large = {width: 1280, height: 720}, small = {width: 960, height: 540};
	// Fits 960x540 at 30 frames a second or less: always, whatever stronger compression says.
	assert.equal(repeatsWorld(960, 540, 30, large, false), 'always', '540p30 at a 1080p choice');
	assert.equal(repeatsWorld(960, 540, 30, small, false), 'always', '540p30 at a 540p choice');
	assert.equal(repeatsWorld(640, 360, 30, large, false), 'always');
	// Larger than 960x540 but within the world layer's picture at 30 or less: unless in AV1.
	assert.equal(repeatsWorld(1280, 720, 30, large, false), 'unless-av1', 'the 720p30 rung');
	assert.equal(repeatsWorld(1280, 720, 15, large, false), 'unless-av1');
	// Faster than 30, or larger than the world layer's picture: encoded apart.
	assert.equal(repeatsWorld(1280, 720, 60, large, false), '', 'the 720p60 rung');
	assert.equal(repeatsWorld(960, 540, 60, small, false), '', 'the 540p60 rung');
	assert.equal(repeatsWorld(1920, 1080, 30, large, false), '');
	assert.equal(repeatsWorld(1280, 720, 30, small, false), '', 'a 540p choice\'s world layer');
	// A small source stands in at any rate.
	assert.equal(repeatsWorld(800, 450, 60, large, true), 'always');
});

test('a source is small only within 960x540 and inside its capture\'s box', () => {
	const large = {width: 1280, height: 720}, box = pickBox(2);
	assert.equal(smallSource({width: 800, height: 450}, large, box), true);
	assert.equal(smallSource({width: 960, height: 540}, large, box), true);
	// A 1280x720 window at a 60 fps rung gets a full layer of its own, as before.
	assert.equal(smallSource({width: 1280, height: 720}, large, box), false);
	assert.equal(smallSource({width: 1000, height: 500}, large, box), false);
	// A capture that fills its box may be of something larger, held down to it.
	assert.equal(smallSource({width: 960, height: 540}, {width: 960, height: 540}, pickBox(6)),
		false);
	assert.equal(smallSource({width: 800, height: 450}, large, null), false);
});

test('H.264 High at the level of each rung\'s Constrained Baseline, and nothing for others', () => {
	assert.deepEqual(RUNGS.map((rung) => highOf(rung.codecs[0])), ['avc1.640033', 'avc1.640032',
		'avc1.64002a', 'avc1.640028', 'avc1.640020', 'avc1.64001f', 'avc1.640020', 'avc1.64001f']);
	assert.equal(highOf(WORLD_CODECS[0]), 'avc1.64001f');
	for (const codec of ['vp8', 'vp09.00.31.08', 'av01.0.09M.08', 'avc1.64001f', '', undefined]) {
		assert.equal(highOf(codec), '', String(codec));
	}
});

test('a share held to 1080p for a stick keeps its frame rate, and a smaller one is left alone', () => {
	assert.deepEqual(RUNGS.map((rung, at) => [rung.id, RUNGS[fullHd(at)].id]), [
		['1440p60', '1080p60'], ['1440p30', '1080p30'], ['1080p60', '1080p60'],
		['1080p30', '1080p30'], ['720p60', '720p60'], ['720p30', '720p30'],
		['540p60', '540p60'], ['540p30', '540p30'],
	]);
});
