// What a stick's chip plays, as the TV app says it (engine/reach.js), on chips like the ones sold.

import assert from 'node:assert/strict';
import {test} from 'node:test';

const asked = [];
// The app as the page finds it while it loads: a stick with no AV1, asked as the site asks.
globalThis.HywtTV = {plays(type, width, height, rate) {
	asked.push(`${type} ${width}x${height}@${rate}`);
	return type !== 'video/av01';
}};
const {reach, reachOf} = await import('../../../web/js/engine/reach.js');

// A chip that plays each codec up to a height and rate: {avc1: [1440, 60], ...}.
const chip = (most) => (family, {height, framerate}) => {
	const [top, rate] = most[family] || [0, 0];
	return height < top || (height === top && framerate <= rate);
};

test('a 4K stick with every codec is held to nothing', () => {
	assert.deepEqual(reachOf(chip({avc1: [2160, 60], hvc1: [2160, 60], av01: [2160, 60]})),
		{av1: true, hevc: true, no1440: false});
});

test('a 4K stick without AV1 says so, and still takes 1440p', () => {
	assert.deepEqual(reachOf(chip({avc1: [2160, 30], hvc1: [2160, 60]})),
		{av1: false, hevc: true, no1440: false}, '1440p60 in H.264 steps down to 30 by itself');
});

test('an HD stick holds the room to 1080p and takes the strong codecs it plays there', () => {
	assert.deepEqual(reachOf(chip({avc1: [1080, 60], hvc1: [1080, 60]})),
		{av1: false, hevc: true, no1440: true});
	assert.deepEqual(reachOf(chip({avc1: [1080, 60], hvc1: [1080, 60], av01: [1080, 60]})),
		{av1: true, hevc: true, no1440: true});
});

test('a strong codec the chip plays only at half the rate is no better than H.264', () => {
	assert.deepEqual(reachOf(chip({avc1: [1440, 60], hvc1: [1440, 30], av01: [1080, 60]})),
		{av1: false, hevc: false, no1440: false});
});

test('a chip that answers nothing believable limits nothing', () => {
	assert.deepEqual(reachOf(() => false), {av1: true, hevc: true, no1440: false});
	assert.deepEqual(reachOf(chip({avc1: [720, 60]})), {av1: true, hevc: true, no1440: false});
});

test('the app is asked by Android\'s names, and its answer is the page\'s', () => {
	assert.deepEqual(reach, {av1: false, hevc: true, no1440: false});
	assert.deepEqual(asked, ['video/avc 2560x1440@30', 'video/av01 2560x1440@60',
		'video/hevc 2560x1440@60']);
});
