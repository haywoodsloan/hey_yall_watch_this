// Which slash commands the chat's box offers for what is typed so far (ui/commands.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {COMMANDS, matching} from '../../../web/js/ui/commands.js';
import {ttsCommand} from '../../../web/js/ui/speech.js';

const names = (text, caret = text.length) => matching(text, caret).map(({name}) => name);
const texts = (text, caret = text.length) => matching(text, caret).map((each) => each.text);

test('a slash alone lists every command, and letters keep those that start so', () => {
	assert.deepEqual(names('/'), COMMANDS.map(({name}) => name));
	assert.deepEqual(names('/t'), ['/tts']);
	assert.deepEqual(names('/TT'), ['/tts']);
	assert.deepEqual(names('/tts'), ['/tts']);
	assert.deepEqual(names('/c'), ['/code-aloud']);
	assert.deepEqual(names('/x'), []);
	assert.deepEqual(names('/ttsx'), []);
});

test('behind /tts only what counts there is listed', () => {
	assert.deepEqual(names('/tts '), []);
	assert.deepEqual(names('/tts /'), ['/code-aloud']);
	assert.deepEqual(names('/tts /t'), []);
	assert.deepEqual(names('/code-aloud /'), []);
	assert.deepEqual(names('/tts /code-aloud /'), []);
});

test('a slash anywhere but at the message\'s start lists nothing', () => {
	for (const text of ['', 'hello', 'and/or', 'see /t', '/tts hello /', 'one\n/t']) {
		assert.deepEqual(names(text), [], text);
	}
	assert.deepEqual(names('/tts', 2), [], 'nor does one with the caret inside it');
	assert.deepEqual(names('/t hello', 2), ['/tts'], 'typed in front of a message it does');
});

test('a picked command is one the message then starts with', () => {
	assert.deepEqual(texts('/t'), ['/tts ']);
	assert.deepEqual(texts('/tts /c'), ['/tts /code-aloud ']);
	assert.deepEqual(texts('/c'), ['/tts /code-aloud '], 'with the one it needs before it');
	for (const {text} of matching('/', 1)) assert.equal(ttsCommand(`${text}hello`).body, 'hello');
});
