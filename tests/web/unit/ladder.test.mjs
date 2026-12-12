import assert from 'node:assert/strict';
import {test} from 'node:test';

import {RUNGS, STRONG_SHARE, ladder} from '../../../web/js/engine/ladder.js';

test('every rung names an AV1 main profile level for stronger compression', () => {
	assert.deepEqual(RUNGS.map((rung) => [rung.id, rung.av1]), [
		['1440p60', 'av01.0.13M.08'], ['1440p30', 'av01.0.12M.08'],
		['1080p60', 'av01.0.09M.08'], ['1080p30', 'av01.0.08M.08'],
		['720p60', 'av01.0.08M.08'], ['720p30', 'av01.0.05M.08'],
		['540p60', 'av01.0.05M.08'], ['540p30', 'av01.0.04M.08'],
	]);
});

test('the worker\'s ladder gives each rung an AV1 plan at half its bits', () => {
	assert.equal(STRONG_SHARE, 0.5);
	const {rungs} = ladder();
	assert.equal(rungs.length, RUNGS.length);
	rungs.forEach((rung, at) => {
		assert.equal(rung.bitrate, RUNGS[at].bitrate);
		assert.deepEqual(rung.codecs, RUNGS[at].codecs);
		assert.deepEqual(rung.strong, {codec: RUNGS[at].av1,
			bitrate: Math.round(RUNGS[at].bitrate / 2)});
	});
	assert.equal(rungs[2].strong.bitrate, 3000000);
});
