// The rate a screen's capture is asked for. Windows hands a browser a new picture at most every
// 1/60 s unless it is asked for more, which on a 143 Hz screen is every third refresh, 48 a
// second (measured on Sloan's PC, 2026-12-22): a 60 there asks for 120, and the share's worker
// sends at most 60 of them.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {heldTo} from '../../../web/js/capture.js';
import {pickBox, RUNGS} from '../../../web/js/engine/ladder.js';

const nav = (platform, ...brands) => ({userAgentData: {platform, mobile: false,
	brands: brands.map((brand) => ({brand, version: '159'}))}});
const CHROME = nav('Windows', 'Google Chrome', 'Chromium');
const EDGE = nav('Windows', 'Microsoft Edge', 'Chromium');
const box = (id) => pickBox(RUNGS.findIndex((rung) => rung.id === id));

test('Chrome and Edge on Windows are asked for 120 pictures a second for every 60', () => {
	for (const browser of [CHROME, EDGE]) {
		for (const rung of RUNGS.filter((each) => each.framerate === 60)) {
			assert.deepEqual(heldTo(box(rung.id), browser).frameRate, {ideal: 120, max: 120}, rung.id);
		}
	}
});

test('a 30 is asked for as 30, on Windows too', () => {
	for (const rung of RUNGS.filter((each) => each.framerate === 30)) {
		assert.deepEqual(heldTo(box(rung.id), CHROME).frameRate, {ideal: 30, max: 30}, rung.id);
	}
});

test('every other system and browser is asked for just the rate that is sent', () => {
	const others = [nav('macOS', 'Google Chrome', 'Chromium'), nav('Linux', 'Chromium'),
		nav('Chrome OS', 'Google Chrome', 'Chromium'),
		{userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0'},
		undefined];
	for (const browser of others) {
		assert.deepEqual(heldTo(box('1080p60'), browser).frameRate, {ideal: 60, max: 60});
	}
});

test('a capture is held to its box whatever its rate', () => {
	for (const browser of [CHROME, undefined]) {
		const {width, height} = heldTo(box('1440p60'), browser);
		assert.deepEqual([width, height], [{ideal: 2560, max: 2560}, {ideal: 1440, max: 1440}]);
	}
});
