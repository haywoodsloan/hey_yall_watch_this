// The words of the sharer's "H.264" badge's note (ui/plain-help.js), for each mix of members it
// names.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {plainHelp} from '../../../web/js/ui/plain-help.js';

const WHILE = 'Your stream will automatically use H.264 instead while they watch, which requires '
	+ 'about twice as much bandwidth.';
const ALL = 'All streams in this room will automatically use H.264 instead, which requires about '
	+ 'twice as much bandwidth.';

test('with nobody named, a member\'s computer is said to be behind', () => {
	assert.deepEqual(plainHelp([], []), [
		{text: 'A member\'s computer can\'t keep up with AV1 video.'}, {text: WHILE}]);
	assert.deepEqual(plainHelp(), plainHelp([], []));
});

test('members whose computers are behind are named while they watch', () => {
	assert.deepEqual(plainHelp([], ['Ben']), [
		{text: 'The following member\'s computer can\'t keep up with AV1 video:'},
		{names: ['Ben']}, {text: WHILE}]);
	assert.deepEqual(plainHelp([], ['Ben', 'Cy']), [
		{text: 'The following members\' computers can\'t keep up with AV1 video:'},
		{names: ['Ben', 'Cy']}, {text: WHILE}]);
});

test('members whose browsers cannot play AV1 are named as before', () => {
	assert.deepEqual(plainHelp(['Cy']), [
		{text: 'The following member is using a browser that doesn\'t support AV1:'},
		{names: ['Cy']}, {text: ALL}]);
	assert.deepEqual(plainHelp(['Cy', 'Di'], []), [
		{text: 'The following members are using browsers that don\'t support AV1:'},
		{names: ['Cy', 'Di']}, {text: ALL}]);
});

test('both are named, each under its own line, then what it costs the room', () => {
	assert.deepEqual(plainHelp(['Cy'], ['Ben', 'Di']), [
		{text: 'The following member is using a browser that doesn\'t support AV1:'},
		{names: ['Cy']},
		{text: 'The following members\' computers can\'t keep up with AV1 video:'},
		{names: ['Ben', 'Di']}, {text: ALL}]);
});

test('a sharer whose stronger codec is HEVC is told so, and only of their own stream', () => {
	assert.deepEqual(plainHelp(['Cy'], [], 'HEVC'), [
		{text: 'The following member is using a browser that doesn\'t support HEVC:'},
		{names: ['Cy']}, {text: WHILE}]);
	assert.deepEqual(plainHelp(['Cy', 'Di'], ['Ben'], 'HEVC'), [
		{text: 'The following members are using browsers that don\'t support HEVC:'},
		{names: ['Cy', 'Di']},
		{text: 'The following member\'s computer can\'t keep up with HEVC video:'},
		{names: ['Ben']}, {text: WHILE}]);
	assert.deepEqual(plainHelp([], [], 'HEVC'), [
		{text: 'A member\'s computer can\'t keep up with HEVC video.'}, {text: WHILE}]);
	// Named or not, AV1 reads as before.
	assert.deepEqual(plainHelp(['Cy'], ['Ben'], 'AV1'), plainHelp(['Cy'], ['Ben']));
});
