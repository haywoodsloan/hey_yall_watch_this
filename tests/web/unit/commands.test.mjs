// Which slash commands the chat's box offers for what is typed so far (ui/commands.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	COMMANDS, matching, messageless, pollCommand, statusCommand,
} from '../../../web/js/ui/commands.js';
import {ttsCommand} from '../../../web/js/ui/speech.js';

const names = (text, caret = text.length) => matching(text, caret).map(({name}) => name);
const texts = (text, caret = text.length) => matching(text, caret).map((each) => each.text);

test('a slash alone lists every command, and letters keep those that start so', () => {
	assert.deepEqual(names('/'), COMMANDS.map(({name}) => name));
	assert.deepEqual(names('/t'), ['/tts']);
	assert.deepEqual(names('/ea'), ['/eating']);
	assert.equal(matching('/ea', 3)[0].note, 'Set your status to Eating');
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
	for (const {text} of matching('/', 1).slice(0, 2)) {
		assert.equal(ttsCommand(`${text}hello`).body, 'hello');
	}
});

test('every status command is listed, after the reading ones', () => {
	assert.deepEqual(COMMANDS.map(({name}) => name), ['/tts', '/code-aloud', '/poll', '/away',
		'/bathroom', '/eating', '/busy', '/noisy', '/status', '/here']);
});

test('a command without a message is the whole message, in any case', () => {
	for (const [text, status] of [['/away', 'away'], [' /Bathroom ', 'bath'], ['/EATING\n', 'eat'],
		['/busy', 'busy'], ['/noisy', 'noisy'], ['/here', 'here']]) {
		assert.deepEqual(statusCommand(text), {status}, text);
		assert.ok(messageless(text), text);
	}
	for (const text of ['/away for lunch', '/tts /away', 'away', '/awayx', 'say /away', '/status',
		'/statusx hi', '/eat']) {
		assert.ok(!messageless(text), text);
	}
	for (const text of ['/away for lunch', '/tts /away', '/statusx hi', 'hi /status x', '']) {
		assert.equal(statusCommand(text), null, text);
	}
});

test('/status takes the rest of the box, however it starts', () => {
	for (const text of ['/status Back at 3', '  /status Back at 3', '/STATUS Back at 3',
		'/status\nBack at 3', '/status\tBack at 3', '/status\u00A0Back at 3',
		'/status Back\nat 3']) {
		assert.deepEqual(statusCommand(text), {status: 'custom:Back at 3'}, JSON.stringify(text));
	}
	for (const text of ['/status', ' /status ', '/status\n', '/status\u00A0']) {
		assert.deepEqual(statusCommand(text), {error: 'Type a message after /status.'});
	}
});

test('/poll is listed with its line, runs by one Enter, and takes the rest as the question', () => {
	assert.deepEqual(names('/po'), ['/poll']);
	assert.equal(matching('/po', 3)[0].note, 'Ask the room a question');
	assert.equal(messageless(' /POLL '), true);
	assert.deepEqual(pollCommand('/poll'), {question: ''});
	assert.deepEqual(pollCommand('  /Poll What\nnext?  '), {question: 'What next?'});
	for (const text of ['/tts /poll', '/polls', 'say /poll', 'poll', '/poll-now']) {
		assert.equal(pollCommand(text), null, text);
	}
});
