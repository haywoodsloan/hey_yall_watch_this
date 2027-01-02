// Whether the person here said they are 18 or older and agreed to the room rules (rules.js). A
// TV's screen is driven by a remote in tests/web/e2e/tv.test.cjs, and a computer's dialog in
// tests/web/e2e/rules.test.cjs.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {Agreement, RULES} from '../../../web/js/rules.js';
import {FakeStorage} from './fake-storage.mjs';

const KEY = 'hywt.rules.v1';

test('an agreement is kept for the next visit, as the number of the rules agreed to', () => {
	const storage = new FakeStorage(), agreement = new Agreement(storage);
	assert.equal(agreement.given, false);
	agreement.give();
	assert.equal(agreement.given, true);
	assert.equal(storage.getItem(KEY), String(RULES));
	assert.equal(new Agreement(storage).given, true, 'a new page reads the same');
});

test('rules that changed are agreed to anew', () => {
	const storage = new FakeStorage();
	for (const stored of [String(RULES - 1), String(RULES + 1), 'true', '', '1.0']) {
		storage.setItem(KEY, stored);
		assert.equal(new Agreement(storage).given, false, stored);
	}
});

test('a browser that refuses storage remembers for the page', () => {
	const refusing = {getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); }};
	for (const storage of [refusing, null]) {
		const agreement = new Agreement(storage);
		assert.equal(agreement.given, false);
		agreement.give();
		assert.equal(agreement.given, true);
		assert.equal(new Agreement(storage).given, false, 'the next page asks again');
	}
});
