// What a converter makes of a stream (codecs.js): the one rule its page follows and the sharer's
// page plans the room by.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	ANY_FORM, AV1, H264, HEVC, STRONG_CODECS, codecBit, convertRung, familyOfBit, formFamily, formOf,
	formsOf, isLarge, largeRung, naturalRung, pastWorld,
	pickTarget, targetBits,
} from '../../../web/js/engine/codecs.js';
import {RUNGS, STRONG_SHARE} from '../../../web/js/engine/ladder.js';

const at = (id) => RUNGS.findIndex((rung) => rung.id === id);
const mask = (...rungs) => rungs.reduce((bits, id) => bits | 1 << at(id), 0);
const EVERY = (1 << RUNGS.length) - 1;

test('a codec string names its family, and a family its name', () => {
	assert.equal(codecBit('av01.0.09M.08'), AV1);
	assert.equal(codecBit('hvc1.1.6.L123.B0'), HEVC);
	assert.equal(codecBit('hev1.1.6.L93.B0'), HEVC);
	assert.equal(codecBit('avc1.42e02a'), H264);
	assert.equal(codecBit('avc1'), H264);
	for (const other of ['vp8', 'vp09.00.41.08', '', null, undefined]) {
		assert.equal(codecBit(other), 0);
	}
	for (const bit of [AV1, HEVC, H264]) assert.equal(codecBit(familyOfBit(bit)), bit);
	assert.equal(familyOfBit(0), '');
	assert.equal(STRONG_CODECS, AV1 | HEVC);
	assert.equal(STRONG_CODECS & H264, 0);
});

test('a picture belongs to the smallest rung at its rate that holds it', () => {
	assert.equal(naturalRung(1920, 1080, 60), at('1080p60'));
	assert.equal(naturalRung(1920, 1080, 30), at('1080p30'));
	assert.equal(naturalRung(2560, 1440, 60), at('1440p60'));
	// A window smaller than its sharer's choice is sent at its own size.
	assert.equal(naturalRung(1600, 900, 60), at('1080p60'));
	assert.equal(naturalRung(1280, 720, 60), at('720p60'));
	assert.equal(naturalRung(800, 500, 30), at('540p30'));
	// Wider than any rung: the largest at its rate.
	assert.equal(naturalRung(3440, 1440, 60), at('1440p60'));
	assert.equal(naturalRung(3440, 1440, 30), at('1440p30'));
});

test('only a rung that gives more than the world layer is worth converting to', () => {
	const worth = RUNGS.filter((rung, index) => pastWorld(index)).map((rung) => rung.id);
	assert.deepEqual(worth, ['1440p60', '1440p30', '1080p60', '1080p30', '720p60', '540p60']);
	assert.equal(pastWorld(-1), false);
	assert.equal(pastWorld(RUNGS.length), false);
});

test('a converter keeps the rung, or takes the next down its GPU encodes', () => {
	assert.equal(convertRung(EVERY, at('1080p60')), at('1080p60'));
	// A GPU the browser lists only to 30 frames a second above 1080p.
	const slow = EVERY & ~mask('1440p60');
	assert.equal(convertRung(slow, at('1440p60')), at('1440p30'));
	// Never larger or faster than the picture, and never a rung the world layer already gives.
	assert.equal(convertRung(mask('1440p60', '1080p60'), at('1080p30')), -1);
	assert.equal(convertRung(mask('720p30', '540p30'), at('1080p60')), -1);
	assert.equal(convertRung(mask('540p60'), at('1080p60')), at('540p60'));
	assert.equal(convertRung(EVERY, at('720p30')), -1);
	assert.equal(convertRung(0, at('1080p60')), -1);
	assert.equal(convertRung(EVERY, 99), -1);
});

test('a converter makes the best picture, then the codec with the fewest bits', () => {
	const natural = at('1080p60');
	const all = {dec: AV1 | HEVC, enc: {[H264]: EVERY, [HEVC]: EVERY, [AV1]: EVERY}};
	// From AV1: HEVC for viewers that all take it, else H.264.
	assert.deepEqual(pickTarget(all, AV1, natural, HEVC, false, false), {codec: HEVC, rung: natural});
	assert.deepEqual(pickTarget(all, AV1, natural, 0, false, false), {codec: H264, rung: natural});
	// From HEVC: AV1 before H.264, and never the stream's own codec again.
	assert.deepEqual(pickTarget(all, HEVC, natural, AV1, false, false), {codec: AV1, rung: natural});
	assert.deepEqual(pickTarget(all, HEVC, natural, HEVC, false, false),
		{codec: H264, rung: natural});
	assert.deepEqual(pickTarget(all, AV1, natural, AV1, false, false), {codec: H264, rung: natural});
	// HEVC spends more bits on text than H.264 does; AV1 does not.
	assert.deepEqual(pickTarget(all, AV1, natural, HEVC, true, false), {codec: H264, rung: natural});
	assert.deepEqual(pickTarget(all, HEVC, natural, AV1, true, false), {codec: AV1, rung: natural});
	// A viewer that needs pictures it may skip gets H.264: strong codecs are never layered.
	assert.deepEqual(pickTarget(all, AV1, natural, HEVC, false, true), {codec: H264, rung: natural});
	// The larger picture wins over the stronger codec.
	const mixed = {dec: AV1, enc: {[H264]: EVERY, [HEVC]: mask('1080p30', '720p60')}};
	assert.deepEqual(pickTarget(mixed, AV1, natural, HEVC, false, false),
		{codec: H264, rung: natural});
	const small = {dec: AV1, enc: {[H264]: mask('1080p30'), [HEVC]: mask('1080p30')}};
	assert.deepEqual(pickTarget(small, AV1, natural, HEVC, false, false),
		{codec: HEVC, rung: at('1080p30')});
});

test('a converter makes nothing of a stream its GPU cannot decode or re-encode', () => {
	const natural = at('1080p60');
	assert.equal(pickTarget(null, AV1, natural, 0, false, false), null);
	assert.equal(pickTarget({dec: HEVC, enc: {[H264]: EVERY}}, AV1, natural, 0, false, false), null);
	assert.equal(pickTarget({dec: AV1, enc: {}}, AV1, natural, 0, false, false), null);
	assert.equal(pickTarget({dec: AV1}, AV1, natural, 0, false, false), null);
	// It encodes only the codec the stream is already in.
	assert.equal(pickTarget({dec: AV1, enc: {[AV1]: EVERY}}, AV1, natural, AV1, false, false), null);
	// Nothing worth it of a picture the world layer carries.
	assert.equal(pickTarget({dec: AV1, enc: {[H264]: EVERY}}, AV1, at('720p30'), 0, false, false),
		null);
});

test('a form is a codec and whether the picture is over 1080p', () => {
	assert.deepEqual(['1440p60', '1440p30', '1080p60', '540p30'].map((id) => largeRung(at(id))),
		[true, true, false, false]);
	assert.equal(largeRung(-1), false);
	for (const family of [AV1, HEVC, H264]) {
		const small = formOf(family, at('1080p60')), large = formOf(family, at('1440p30'));
		assert.equal(small, family);
		assert.notEqual(large, family);
		assert.deepEqual([isLarge(small), isLarge(large)], [false, true]);
		assert.deepEqual([formFamily(small), formFamily(large)], [family, family]);
		assert.ok(ANY_FORM & small && ANY_FORM & large);
	}
	// A viewer takes H.264, and the strong codecs it says, at any size; a stick up to 1080p.
	const all = formsOf(HEVC, false), stick = formsOf(HEVC, true);
	const takes = (forms, family, rung) => !!(forms & formOf(family, at(rung)));
	assert.deepEqual([takes(all, HEVC, '1440p60'), takes(all, H264, '1440p60'),
		takes(all, AV1, '1440p60'), takes(all, AV1, '1080p60')], [true, true, false, false]);
	assert.deepEqual([takes(stick, HEVC, '1440p30'), takes(stick, H264, '1440p30'),
		takes(stick, HEVC, '1080p60'), takes(stick, H264, '1080p60')], [false, false, true, true]);
});

test('for a viewer that plays nothing over 1080p a converter makes a 1440p picture smaller', () => {
	const big = at('1440p60'), full = at('1080p60');
	const all = {dec: AV1 | HEVC | H264, shrinks: true,
		enc: {[H264]: EVERY, [HEVC]: EVERY, [AV1]: EVERY}};
	const pick = (caps, family, families, more = {}) => pickTarget(caps, formOf(family, big), big,
		formsOf(families, true), !!more.text, !!more.stepped);
	assert.deepEqual(pick(all, AV1, AV1 | HEVC), {codec: AV1, rung: full}, 'the stream\'s own codec');
	assert.deepEqual(pick(all, AV1, HEVC), {codec: HEVC, rung: full});
	assert.deepEqual(pick(all, AV1, 0), {codec: H264, rung: full});
	assert.deepEqual(pick(all, AV1, AV1, {stepped: true}), {codec: H264, rung: full});
	assert.deepEqual(pick(all, HEVC, HEVC, {text: true}), {codec: H264, rung: full});
	assert.deepEqual(pick(all, H264, AV1), {codec: AV1, rung: full}, 'from H.264 too');
	assert.deepEqual(pick(all, H264, 0), {codec: H264, rung: full});
	// 30 frames a second where that is all the GPU encodes at 1080p.
	const slow = {...all, enc: {[H264]: mask('1440p60', '1080p30'), [AV1]: mask('1440p60')}};
	assert.deepEqual(pick(slow, AV1, AV1), {codec: H264, rung: at('1080p30')});
	// A page from before sizes makes none smaller, nor does a GPU that does not decode H.264.
	assert.equal(pick({...all, shrinks: false}, AV1, AV1), null);
	assert.equal(pick({...all, dec: AV1 | HEVC}, H264, AV1), null);
	// For viewers that play 1440p, as ever: another codec at that size, and nothing of H.264.
	assert.deepEqual(pickTarget(all, formOf(AV1, big), big, formsOf(HEVC, false), false, false),
		{codec: HEVC, rung: big});
	assert.equal(pickTarget(all, formOf(H264, big), big, formsOf(HEVC, false), false, false), null);
	// At 1080p a stick is like anyone.
	assert.equal(pickTarget(all, H264, full, formsOf(AV1, true), false, false), null);
});

test('a converted layer has its rung\'s bits in H.264 and half of them in a strong codec', () => {
	const rung = at('1080p60');
	assert.equal(targetBits({codec: H264, rung}), RUNGS[rung].bitrate);
	assert.equal(targetBits({codec: HEVC, rung}), Math.round(RUNGS[rung].bitrate * STRONG_SHARE));
	assert.equal(targetBits({codec: AV1, rung}), Math.round(RUNGS[rung].bitrate * STRONG_SHARE));
});
