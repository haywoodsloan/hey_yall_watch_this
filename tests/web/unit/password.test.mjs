import assert from 'node:assert/strict';
import {test} from 'node:test';

import {SYMBOLS, generatePassword} from '../../../web/js/crypto/password.js';

test('a generated password is four groups of five letters and digits', () => {
	for (let i = 0; i < 50; i++) {
		assert.match(generatePassword(), /^[2-9a-z]{5}(-[2-9a-z]{5}){3}$/);
	}
});

test('the symbols leave out the pairs that read alike, and there are 32 of them', () => {
	assert.equal(new Set(SYMBOLS).size, 32);
	assert.equal(SYMBOLS.length, 32);
	assert.doesNotMatch(SYMBOLS, /[01lo]/);
	assert.match(SYMBOLS, /^[2-9a-z]+$/);
});

test('no two generated passwords are alike, and every symbol is as likely as the next', () => {
	const made = new Set(), seen = new Map();
	const count = 2000;
	for (let i = 0; i < count; i++) {
		const password = generatePassword();
		made.add(password);
		for (const symbol of password.replaceAll('-', '')) {
			seen.set(symbol, (seen.get(symbol) || 0) + 1);
		}
	}
	assert.equal(made.size, count);
	// 40,000 symbols over 32: about 1,250 of each, and never near 250 away by chance.
	const fair = count * 20 / SYMBOLS.length;
	for (const symbol of SYMBOLS) {
		const times = seen.get(symbol) || 0;
		assert.ok(Math.abs(times - fair) < 250, `${symbol} came up ${times} times`);
	}
	assert.equal(seen.size, SYMBOLS.length);
});
