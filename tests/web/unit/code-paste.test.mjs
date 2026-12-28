// Telling pasted code from other text, and the fence it gets (ui/code-paste.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {fenced, fromEditor, looksLikeCode} from '../../../web/js/ui/code-paste.js';
import {openFence, parseMarkdown} from '../../../web/js/ui/markdown.js';

const CODE = {
	javascript: 'const total = items.length;\nfor (const item of items) {\n\tcount(item);\n}',
	python: 'def greet(name):\n    message = "hi " + name\n    print(message)\n    return message',
	html: '<ul class="list">\n  <li>One</li>\n  <li>Two</li>\n</ul>',
	css: '.box {\n\tcolor: red;\n\tmargin: 0 auto;\n}',
	json: '{\n  "name": "ana",\n  "age": 3\n}',
	c: '#include <stdio.h>\nint main(void) {\n  printf("hi");\n  return 0;\n}',
	calls: 'open(door)\nclose(door)',
};
const PROSE = {
	list: 'Plan for tonight:\n- **pizza** at 7\n- the movie at 8\n\n> bring a blanket',
	verse: 'The night was long;\nthe road was dark;\nand no one came;\nuntil the morning.',
	chat: 'Ana: are you coming?\nBen: yes (maybe late)\nAna: ok!',
	letter: 'Hi all,\n\nif you want to come, tell me:\nwe leave at 8.\n\nThanks,\nAna',
	links: 'https://example.com/a?b=c\nhttps://example.com/d?e=f',
	numbers: '1. one\n2. two\n3. three',
	address: 'Ana <ana@example.com>\nBen <ben@example.com>',
};

test('code is told from its shape, and what people write is not taken for it', () => {
	for (const [name, text] of Object.entries(CODE)) assert.ok(looksLikeCode(text), name);
	for (const [name, text] of Object.entries(PROSE)) assert.ok(!looksLikeCode(text), name);
	assert.ok(!looksLikeCode('let x = 1;'), 'one line goes into a sentence');
	assert.ok(!looksLikeCode(`Look:\n\`\`\`\n${CODE.javascript}\n\`\`\``), 'already fenced');
});

test('an editor\'s word is taken, except where its language is prose', () => {
	assert.ok(fromEditor('{"version":1,"mode":"python"}'));
	for (const data of ['', 'x', 'null', '{}', '{"mode":"markdown"}', '{"mode":"plaintext"}']) {
		assert.ok(!fromEditor(data), data);
	}
	const text = 'SELECT name\nFROM people';
	assert.equal(fenced(text), '');
	assert.equal(fenced(text, {editor: '{"mode":"sql"}'}), `\`\`\`\n${text}\n\`\`\`\n`);
	assert.equal(fenced('name', {editor: '{"mode":"sql"}'}), '', 'one line stays as it is');
});

test('the fence stands on lines of its own, longer than any inside, and is closed', () => {
	const code = CODE.calls;
	assert.equal(fenced(`\n${code}\n\n`), `\`\`\`\n${code}\n\`\`\`\n`);
	assert.equal(fenced(code, {before: '/tts '}), `\n\`\`\`\n${code}\n\`\`\`\n`);
	assert.equal(fenced(code, {before: 'see\n', after: '\nok'}), `\`\`\`\n${code}\n\`\`\``);
	assert.equal(fenced(code, {before: '```\n'}), '', 'nothing inside a block already open');
	const ticks = 'run(`a`)\nrun("````")';
	const [block, ...rest] = parseMarkdown(fenced(ticks));
	assert.deepEqual([block.type, block.text, rest.length], ['code', ticks, 0]);
	assert.ok(!openFence(fenced(ticks)));
});
