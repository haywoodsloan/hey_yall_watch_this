import assert from 'node:assert/strict';
import {test} from 'node:test';

import {SAFE, forget, page} from '../../../web/js/engine/capacity.js';
import {SOUND_BITS, WORLD_BITS, layerBits} from '../../../web/js/engine/direct.js';
import {ladder} from '../../../web/js/engine/ladder.js';
import {qualityStatus} from '../../../web/js/engine/quality.js';

// A share link at rung 2 (1080p60, 6 Mbit/s) with the plan its worker last reported.
const sharing = (plan) => ({role: 'share', ladder: ladder(), plan});

test('a full layer counts its plan\'s bits: half its rung\'s on the strong plan', () => {
	assert.deepEqual(layerBits(sharing(null)), [WORLD_BITS, WORLD_BITS]);
	// A plan from before plans said their bits counts its rung's.
	assert.deepEqual(layerBits(sharing({rung: 2, alias: false})),
		[WORLD_BITS, 6000000 + SOUND_BITS]);
	assert.deepEqual(layerBits(sharing({rung: 2, alias: false, bitrate: 6000000})),
		[WORLD_BITS, 6000000 + SOUND_BITS]);
	assert.deepEqual(layerBits(sharing({rung: 2, alias: false, bitrate: 3000000, strong: true})),
		[WORLD_BITS, 3000000 + SOUND_BITS]);
	// A full layer that repeats the world layer costs what that layer does.
	assert.deepEqual(layerBits(sharing({rung: 7, alias: true, bitrate: 1200000})),
		[WORLD_BITS, WORLD_BITS]);
	// WORLD_BITS is the most the world layer sends: its 1280x720 picture's, with its sound.
	assert.equal(WORLD_BITS, 1900000 + SOUND_BITS);
	// Once the worker says the world layer's size, its own bits count.
	const small = Object.assign(sharing({rung: 6, alias: false, bitrate: 2100000}),
		{width: 960, height: 540});
	assert.deepEqual(layerBits(small), [1200000 + SOUND_BITS, 2100000 + SOUND_BITS]);
	small.plan = {rung: 7, alias: true, bitrate: 1200000};
	assert.deepEqual(layerBits(small), [1200000 + SOUND_BITS, 1200000 + SOUND_BITS]);
	const large = Object.assign(sharing({rung: 5, alias: true, bitrate: 1900000}),
		{width: 1280, height: 720});
	assert.deepEqual(layerBits(large), [WORLD_BITS, WORLD_BITS]);
});

test('a share\'s quality says its codec, whether it is strong, its hint and its slow pictures', () => {
	const link = Object.assign(sharing({rung: 2, width: 1920, height: 1080, framerate: 60,
		alias: false, bitrate: 3000000, codec: 'av01', strong: true, hint: 'text'}),
	{fullLost: 4, directLost: 1, fullSlow: 3, strongBroken: false});
	assert.deepEqual(qualityStatus(link), {rung: 2, width: 1920, height: 1080, rate: 60,
		alias: false, lost: 5, codec: 'av01', strong: true, hint: 'text', slow: 3, broken: false,
		plain: false, instead: '', layers: 1, absorb: false, covered: [], tight: null,
		room: 0, boost: 1});
	assert.equal(qualityStatus({...link, boost: {at: 1.5}}).boost, 1.5, 'given more than its plan');
	// What a measured upload carries of the pictures beside the sound, for one viewer.
	page.upload = 3000000;
	assert.equal(qualityStatus(link).room, 3000000 * SAFE - SOUND_BITS);
	page.upload = 100000;
	assert.equal(qualityStatus(link).room, 1, 'measured, and nothing left');
	forget();
	// While the room's converters cover everyone that needs another codec, and whom.
	Object.assign(link, {absorb: true, covered: new Set([7, 9])});
	assert.deepEqual([qualityStatus(link).absorb, qualityStatus(link).covered], [true, [7, 9]]);
	link.plan = {rung: 5, width: 1280, height: 720, framerate: 30, alias: true, codec: 'avc1'};
	assert.equal(qualityStatus(link).alias, true);
	// A plan held to H.264 for a viewer says which strong codec it would have been in: AV1
	// unless the worker says HEVC.
	const held = (more) => {
		link.plan = {rung: 2, width: 1920, height: 1080, framerate: 60, codec: 'avc1', ...more};
		const {plain, instead} = qualityStatus(link);
		return [plain, instead];
	};
	assert.deepEqual(held({plain: true, instead: 'hvc1'}), [true, 'hvc1']);
	assert.deepEqual(held({plain: true, instead: 'av01'}), [true, 'av01']);
	assert.deepEqual(held({plain: true}), [true, 'av01']);
	assert.deepEqual(held({plain: false, instead: 'hvc1'}), [false, '']);
	link.plan = null;
	link.strongBroken = true;
	assert.deepEqual(qualityStatus(link), {rung: -1, width: 0, height: 0, rate: 0, alias: false,
		lost: 5, codec: '', strong: false, hint: '', slow: 3, broken: true, plain: false,
		instead: '', layers: 1, room: 0});
	// Known before the first picture, for the rung the share starts at (auto-quality.js).
	page.upload = 3000000;
	assert.equal(qualityStatus(link).room, 3000000 * SAFE - SOUND_BITS);
	forget();
});

test('a watch\'s quality says its form, and half the frame rate while it skips pictures', () => {
	const link = {role: 'watch', rate: 60, form: 3, layer: 1, layered: true, skipped: 9};
	const seen = () => {
		const {rate, form, skipped} = qualityStatus(link);
		return {rate, form, skipped};
	};
	assert.deepEqual(seen(), {rate: 30, form: 3, skipped: 9});
	// A forwarded watch resting at form 0 skips them too while it is sent the layer.
	link.form = 0;
	assert.equal(seen().rate, 30);
	// At the full rate: on the world layer, at a form that skips nothing, or with nothing to skip.
	for (const more of [{layer: 0}, {layer: 1, form: 2}, {form: 3, layered: false}]) {
		Object.assign(link, more);
		assert.equal(seen().rate, 60);
	}
});

test('a watch\'s quality says whether its own form holds the share to H.264 while it is live',
	() => {
		const link = {role: 'watch', form: 2, state: 'live', holds: true};
		assert.equal(qualityStatus(link).holds, true);
		link.state = 'ended';
		assert.equal(qualityStatus(link).holds, false);
		Object.assign(link, {state: 'live', holds: false});
		assert.equal(qualityStatus(link).holds, false);
	});
