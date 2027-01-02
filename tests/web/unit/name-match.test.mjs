// Whether a chat message names you (name-match.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {namesYou} from '../../../web/js/name-match.js';

const says = (name, text) => namesYou(name, {text});
const named = (name, ...texts) => {
	for (const text of texts) assert.ok(says(name, text), `${name} in ${JSON.stringify(text)}`);
};
const not = (name, ...texts) => {
	for (const text of texts) assert.ok(!says(name, text), `${name} not in ${JSON.stringify(text)}`);
};

test('case and @ make no difference', () => {
	named('Sam', 'Sam', 'hey SAM!', '@sam look', 'ask @Sam, please', 'Sam\'s turn', '`Sam`',
		'https://example.com/sam');
});

test('a name inside a longer word or number does not count', () => {
	not('Sam', 'Samantha', 'flotsam', 'Sam2', '2Sam', 'samé');
});

test('part of a name of two words does not count', () => {
	not('Sam Lee', 'Sam', 'Lee', 'SamLee');
	named('Sam Lee', 'hi sam lee', 'Sam   Lee', 'Sam\n\tLee');
	named('Sam  Lee', 'Sam Lee');
});

test('punctuation and emoji at a name\'s ends may be left out', () => {
	for (const name of ['Sam 🎸', 'Sam ❤️', 'Sam 👩‍💻', '🎸 Sam', 'Sam!', '(Sam)', '*_Sam_*',
		'Sam 👍🏽', 'Sam 🇨🇦', 'Sam #️⃣', 'Sam 🏴󠁧󠁢󠁳󠁣󠁴󠁿']) {
		named(name, 'Sam', 'hi @sam');
		named(name, `hi ${name}`);
		not(name, 'Samantha');
	}
});

test('symbols at a name\'s ends may be left out', () => {
	for (const name of ['~Sam~', 'Sam ★', '★ Sam', 'Sam $', '<Sam>', '^Sam^', '|Sam|', 'Sam ™']) {
		named(name, 'Sam', 'hi @sam');
		named(name, `hi ${name}`);
		not(name, 'Samantha');
	}
	not('Sam ★ Lee', 'Sam Lee');
});

test('a name of nothing but symbols matches only as it is', () => {
	named('★', 'a ★ is born');
	not('★', 'a star is born', '');
	named('~$~', 'pay ~$~');
	not('~$~', 'pay $');
});

test('whether an emoji is written with a variation selector makes no difference', () => {
	for (const [name, text] of [['❤', '❤\uFE0F'], ['❤\uFE0F', '❤'], ['❤\uFE0F', '❤\uFE0E'],
		['Sam ❤ Lee', 'Sam ❤\uFE0F Lee'], ['Sam ❤\uFE0F Lee', 'Sam ❤ Lee'],
		['Sam ❤\uFE0E Lee', 'Sam ❤\uFE0F Lee'], ['Sam #\uFE0F\u20E3', 'Sam #\u20E3']]) {
		named(name, text);
	}
	not('\uFE0F', 'a \uFE0F b', 'Sam');
});

test('digits are never left out', () => {
	named('Sam 2', 'sam 2 go');
	not('Sam 2', 'Sam');
	named('Agent 007', 'agent 007');
	not('Agent 007', 'Agent');
	not('Sam 1️⃣', 'Sam');
});

test('a name of nothing but emoji or punctuation matches only as it is', () => {
	named('🎸', 'play it 🎸');
	not('🎸', 'play it', '');
	named('!!', 'wow !!');
	not('!!', 'wow !');
});

test('an emoji right before the name does not hide it', () => {
	named('Sam', '❤️Sam', '#️⃣Sam', '🎸Sam🎸');
});

test('a combining mark right after the name stops a match', () => {
	not('Sam', 'Sam\u0301', 'Samm\u0327');
	not('Jose', 'Jose\u0301');
});

test('the composed and decomposed forms are the same name', () => {
	named('Jos\u00e9', 'hi Jose\u0301');
	named('Jose\u0301', 'hi JOS\u00c9');
});

test('a name with a pattern\'s characters is only itself', () => {
	named('a.b*c (d) [e] $f^ |g\\', 'yo a.b*c (d) [e] $f^ |g\\ hi');
	not('a.b', 'aXb');
	not('Sam+', 'Samm');
});

test('/tts itself never matches, and what follows it does', () => {
	not('tts', '/tts hello');
	not('code-aloud', '/tts /code-aloud hello');
	named('Sam', '/tts hi Sam', '/tts /code-aloud Sam');
});

test('a picture never names anyone', () => {
	assert.equal(namesYou('Picture', {text: 'Picture', picture: {broken: true}}), false);
});

test('a poll\'s question and choices count, and not the word put before them', () => {
	const poll = (question, ...choices) =>
		({text: `Poll: ${question}`, poll: {question, choices}});
	assert.ok(namesYou('Sam', poll('Where is Sam?', 'Here', 'There')));
	assert.ok(namesYou('Sam', poll('Who drives?', 'Priya', 'sam')));
	assert.ok(!namesYou('Sam', poll('Who drives?', 'Sa', 'm')));
	assert.ok(!namesYou('Poll', poll('Who drives?', 'Priya', 'Jordan')));
});
