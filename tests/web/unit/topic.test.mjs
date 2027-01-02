// The topic line's rules (topic.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {MAX_REV, MAX_TOPIC_LENGTH, TopicHold, cleanTopic, newer, readMark, readTopic}
	from '../../../web/js/topic.js';

test('a topic is one line, cleaned as a name is, of at most 100 code points', () => {
	assert.equal(cleanTopic('  Chapter\n4\tnow\u2028ok '), 'Chapter 4 now ok');
	assert.equal(cleanTopic('a\r\nb'), 'a b');
	assert.equal([...cleanTopic('\u{1F355}'.repeat(200))].length, MAX_TOPIC_LENGTH);
	assert.equal(cleanTopic('\u200B\u200B'), '');
	assert.equal(cleanTopic(5), '');
	assert.equal(cleanTopic('<b>**x**</b>'), '<b>**x**</b>');
});

test('a mark is two whole numbers in range', () => {
	assert.deepEqual(readMark([1, 2]), [1, 2]);
	for (const bad of [null, [], [1], [1, 2, 3], [0, 1], [1, 0], [1.5, 1], ['1', 1],
		[MAX_REV + 1, 1], {0: 1, 1: 2, length: 2}]) {
		assert.equal(readMark(bad), null, JSON.stringify(bad));
	}
});

test('a topic on the way in is checked, cut, and named', () => {
	assert.deepEqual(readTopic({rev: 2, by: 3, name: ' Ana\n', text: `a\nb${'c'.repeat(200)}`}),
		{rev: 2, by: 3, name: 'Ana', text: `a b${'c'.repeat(97)}`});
	assert.equal(readTopic({rev: 1, by: 1, text: ''}).name, 'Someone');
	for (const bad of [null, 'x', {}, {rev: 0, by: 1, text: ''}, {rev: 1, by: MAX_REV + 1, text: ''},
		{rev: 1, by: 1}, {rev: 1, by: 1, text: 5}]) {
		assert.equal(readTopic(bad), null, JSON.stringify(bad));
	}
});

test('the higher rev wins, then the higher writer', () => {
	assert.ok(newer([2, 1], [1, 9]));
	assert.ok(newer([1, 2], [1, 1]));
	assert.ok(newer([1, 1], null));
	assert.ok(!newer([1, 1], [1, 1]));
	assert.ok(!newer([1, 1], [2, 1]));
	assert.ok(!newer(null, null));
});

test('a save is one above the highest seen, marks too, and stops at the most', () => {
	const hold = new TopicHold();
	assert.deepEqual(hold.save('a', 1, 'Ana'), {rev: 1, by: 1, name: 'Ana', text: 'a'});
	hold.see(7);
	assert.equal(hold.save('b', 1, 'Ana').rev, 8);
	assert.equal(hold.offer({rev: 3, by: 9, name: 'x', text: 'old'}), false);
	assert.equal(hold.topic.text, 'b');
	assert.equal(hold.offer({rev: 9, by: 2, name: 'Ben', text: ''}), true);
	assert.equal(hold.topic.text, '');
	assert.deepEqual(hold.mark, [9, 2]);
	hold.see(MAX_REV);
	assert.equal(hold.save('c', 3, 'Cy').rev, MAX_REV);
});
