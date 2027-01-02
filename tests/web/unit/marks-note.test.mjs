// The words of the note that tells a sharer not looking at their screen that someone marks it
// (ui/marks-controls.js), with the kinds Focus quiets left out.

import assert from 'node:assert/strict';
import {test} from 'node:test';

// The module's tooltip makes its element as it loads.
const element = () => ({setAttribute() {}, addEventListener() {}});
globalThis.document = {createElement: element, addEventListener() {}};
globalThis.window = {addEventListener() {}};
const {noteWords} = await import('../../../web/js/ui/marks-controls.js');

const drew = (name) => ({name, line: true, point: false});
const pointed = (name) => ({name, line: false, point: true});
const both = (name) => ({name, line: true, point: true});

test('the note names those who mark, and says drawing where any drew', () => {
	assert.equal(noteWords([]), '');
	assert.equal(noteWords([pointed('Ben')]), 'Ben is pointing at your screen');
	assert.equal(noteWords([pointed('Ben'), drew('Cy')]), 'Ben and Cy are drawing on your screen');
	assert.equal(noteWords([pointed('Ben'), pointed('Cy'), both('Dee')]),
		'Ben and 2 others are drawing on your screen');
});

test('a quieted kind is not counted, nor anyone with nothing else', () => {
	const writers = [drew('Ben'), pointed('Cy'), both('Dee')];
	assert.equal(noteWords(writers, {drawings: true}), 'Cy and Dee are pointing at your screen');
	assert.equal(noteWords(writers, {ripples: true}), 'Ben and Dee are drawing on your screen');
	assert.equal(noteWords(writers, {ripples: true, drawings: true}), '');
	assert.equal(noteWords([drew('Ben')], {drawings: true}), '');
});
