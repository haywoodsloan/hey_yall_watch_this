// The percentage a person types for a stream's volume (web/js/ui/volume.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MAX_PERCENT, readPercent} from '../../../web/js/ui/volume.js';

test('a typed percentage is a whole number up to the most a stream plays at', () => {
	for (const [text, percent] of [['80', 80], ['80%', 80], [' 80 % ', 80], ['0', 0], ['007', 7],
		['33.6', 34], ['33,4', 33], ['50.', 50], ['500', 500], ['501', MAX_PERCENT],
		['99999', MAX_PERCENT]]) {
		assert.equal(readPercent(text), percent, text);
	}
});

test('anything else typed there is no percentage', () => {
	for (const text of ['', ' ', '%', 'loud', '-5', '5-', '1e3', '0x10', '5 0', '1.2.3', '80%%']) {
		assert.equal(readPercent(text), null, text);
	}
});
