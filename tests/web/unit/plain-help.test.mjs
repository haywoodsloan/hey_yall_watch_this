// The words of the sharer's "H.264" badge's note (ui/plain-help.js), for each mix of members it
// names.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {plainHelp} from '../../../web/js/ui/plain-help.js';

// Said of the members named only, never of the whole room (Sloan, 2026-12-20).
const COST = 'They get your stream in H.264 instead, which requires about twice as much '
	+ 'bandwidth.';

test('with nobody named, a member\'s computer is said to be behind', () => {
	assert.deepEqual(plainHelp([], []), [
		{text: 'A member\'s computer can\'t keep up with AV1 video.'}, {text: COST}]);
	assert.deepEqual(plainHelp(), plainHelp([], []));
});

test('members whose computers are behind are named while they watch', () => {
	assert.deepEqual(plainHelp([], ['Ben']), [
		{text: 'The following member\'s computer can\'t keep up with AV1 video:'},
		{names: ['Ben']}, {text: COST}]);
	assert.deepEqual(plainHelp([], ['Ben', 'Cy']), [
		{text: 'The following members\' computers can\'t keep up with AV1 video:'},
		{names: ['Ben', 'Cy']}, {text: COST}]);
});

test('members whose browsers cannot play AV1 are named as before', () => {
	assert.deepEqual(plainHelp(['Cy']), [
		{text: 'The following member is using a browser that doesn\'t support AV1:'},
		{names: ['Cy']}, {text: COST}]);
	assert.deepEqual(plainHelp(['Cy', 'Di'], []), [
		{text: 'The following members are using browsers that don\'t support AV1:'},
		{names: ['Cy', 'Di']}, {text: COST}]);
});

test('both are named, each under its own line, then what it costs', () => {
	assert.deepEqual(plainHelp(['Cy'], ['Ben', 'Di']), [
		{text: 'The following member is using a browser that doesn\'t support AV1:'},
		{names: ['Cy']},
		{text: 'The following members\' computers can\'t keep up with AV1 video:'},
		{names: ['Ben', 'Di']}, {text: COST}]);
});

test('a sharer whose stronger codec is HEVC is told so in the same words', () => {
	assert.deepEqual(plainHelp(['Cy'], [], 'HEVC'), [
		{text: 'The following member is using a browser that doesn\'t support HEVC:'},
		{names: ['Cy']}, {text: COST}]);
	assert.deepEqual(plainHelp(['Cy', 'Di'], ['Ben'], 'HEVC'), [
		{text: 'The following members are using browsers that don\'t support HEVC:'},
		{names: ['Cy', 'Di']},
		{text: 'The following member\'s computer can\'t keep up with HEVC video:'},
		{names: ['Ben']}, {text: COST}]);
	assert.deepEqual(plainHelp([], [], 'HEVC'), [
		{text: 'A member\'s computer can\'t keep up with HEVC video.'}, {text: COST}]);
	// Named or not, AV1 reads as before.
	assert.deepEqual(plainHelp(['Cy'], ['Ben'], 'AV1'), plainHelp(['Cy'], ['Ben']));
});
