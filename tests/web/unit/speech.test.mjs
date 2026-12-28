// What a chat message's markdown makes of the voice (ui/speech.js): the utterances read aloud
// from the tree, with no real speech.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {parseMarkdown} from '../../../web/js/ui/markdown.js';
import {CODE_CHUNK, codePieces, preface, ttsCommand, utterances} from '../../../web/js/ui/speech.js';

const say = (text, options) => utterances(parseMarkdown(text), options);
const words = (text, options) => say(text, options).map((item) => item.text);

test('plain text is one utterance at the voice\'s own pitch and rate', () => {
	assert.deepEqual(say('hello there'), [{text: 'hello there', pitch: 1, rate: 1, volume: 0.8}]);
});

test('bold is louder and lower, italic higher, split from the words around them', () => {
	const [a, b, c, d, e] = say('one **two** three *four* five');
	assert.deepEqual([a.text, b.text, c.text, d.text, e.text],
		['one', 'two', 'three', 'four', 'five']);
	assert.ok(b.volume > a.volume && b.pitch < a.pitch);
	assert.ok(d.pitch > a.pitch);
	assert.equal(c.pitch, a.pitch);
});

test('bold italic combines both', () => {
	const [, both] = say('a ***b***');
	assert.ok(both.volume > 0.8);
	assert.equal(both.pitch, 1.05);
});

test('a heading is louder and slower, a quote lower and slower', () => {
	const [h] = say('# Title');
	assert.ok(h.volume > 0.8 && h.rate < 1);
	const [q] = say('> said');
	assert.ok(q.pitch < 1 && q.rate < 1);
});

test('inline code is slower and flat, even inside italic', () => {
	const items = say('*see `x` now*');
	const x = items.find((item) => item.text === 'x');
	assert.equal(x.pitch, 1);
	assert.ok(x.rate < 1);
});

test('struck text is skipped, and a link is read by its words', () => {
	assert.deepEqual(words('keep ~~drop~~ [the docs](https://example.com/secret) end'),
		['keep the docs end']);
});

test('a list is read item by item, a numbered one with its numbers', () => {
	assert.deepEqual(words('- one\n- two'), ['one', 'two']);
	assert.deepEqual(words('3. a\n4. b'), ['3.', 'a', '4.', 'b']);
});

test('separate paragraphs are separate utterances, and a rule says nothing', () => {
	assert.deepEqual(words('a\n\n---\n\nb'), ['a', 'b']);
});

test('a code block is skipped, with a word, unless reading code is on', () => {
	assert.deepEqual(words('hi\n\n```\nlet x = 1;\n```'), ['hi', 'code block skipped']);
	assert.deepEqual(words('hi\n\n```\nlet x = 1;\n```', {readCode: false}),
		['hi', 'code block skipped']);
});

test('a code block read aloud is opened, read whole and slow and flat, and closed', () => {
	const items = say('```\nlet x = 1;\nlet y = 2;\n```', {readCode: true});
	assert.equal(items[0].text, 'code block');
	assert.equal(items[items.length - 1].text, 'end code block');
	const body = items.slice(1, -1);
	assert.equal(body.map((item) => item.text).join(' '), 'let x = 1; let y = 2;');
	for (const item of body) assert.ok(item.rate < 1 && item.pitch === 1);
});

test('a long code block is read whole, in pieces, with no cap', () => {
	const lines = Array.from({length: 100}, (_, i) => `line number ${i} of the code`);
	const items = say(`\`\`\`\n${lines.join('\n')}\n\`\`\``, {readCode: true});
	const body = items.slice(1, -1);
	assert.ok(body.length > 1);
	assert.equal(body.map((item) => item.text).join(' '), lines.join(' '));
	for (const item of body) assert.ok(item.text.length <= CODE_CHUNK);
});

test('code pieces keep every word even of a line longer than a piece, and of one with no spaces', () => {
	const long = 'word '.repeat(300).trim();
	assert.equal(codePieces(long).join('').replace(/\s+/g, ' ').trim(), long);
	const solid = 'x'.repeat(CODE_CHUNK * 3 + 7);
	assert.equal(codePieces(solid).join('').replace(/\s/g, ''), solid);
	for (const piece of codePieces(solid)) assert.ok(piece.length <= CODE_CHUNK + 1);
});

test('an empty message, or one of only struck text, says nothing', () => {
	assert.deepEqual(say(''), []);
	assert.deepEqual(say('~~gone~~'), []);
});

test('pitch, rate and volume stay inside what speechSynthesis takes', () => {
	const items = say('> # **** *a* `b`\n\n> > > **x**', {readCode: true});
	for (const item of items) {
		assert.ok(item.pitch >= 0 && item.pitch <= 2);
		assert.ok(item.rate >= 0.1 && item.rate <= 10);
		assert.ok(item.volume >= 0 && item.volume <= 1);
	}
});

test('the Speaker uses the voice the person chose while the browser lists it', async () => {
	const voices = [
		{voiceURI: 'a', name: 'Alpha', lang: 'en-US', default: true},
		{voiceURI: 'b', name: 'Sam', lang: 'en-US', default: false},
	];
	globalThis.window = {speechSynthesis: {getVoices: () => voices}};
	globalThis.document = {documentElement: {lang: 'en-US'}};
	try {
		const {Speaker} = await import('../../../web/js/ui/speech.js');
		const speaker = new Speaker();
		assert.equal(speaker.pick('b').name, 'Sam');
		assert.equal(speaker.pick('gone').name, 'Alpha', 'a voice no longer listed falls back');
		assert.equal(speaker.pick('').name, 'Alpha');
	} finally {
		delete globalThis.window;
		delete globalThis.document;
	}
});

test('/tts and /code-aloud are taken off the front of a message, and only there', () => {
	assert.deepEqual(ttsCommand('/tts hello'), {tts: true, code: false, body: 'hello'});
	assert.deepEqual(ttsCommand('/TTS /code-aloud\n```\nx\n```'),
		{tts: true, code: true, body: '```\nx\n```'});
	for (const text of ['/tts', '/tts ', '/ttsx hello', 'say /tts hello', '/code-aloud hello']) {
		assert.deepEqual(ttsCommand(text), {tts: false, code: false, body: text});
	}
});

test('a message read aloud is introduced by its sender', () => {
	assert.equal(preface('Bill').text, 'Bill says:');
});
