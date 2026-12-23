// The robot voice (ui/robot/): the text its engine is handed, the pieces it is made in, the
// sound that comes out, and that the vendored file is the one its README lists. How it sounds
// is not tested.

import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {gunzipSync} from 'node:zlib';

import {ring, startFlite, trim} from '../../../web/js/ui/robot/flite.js';
import {MOST, pieces, spoken} from '../../../web/js/ui/robot/text.js';

const vendor = new URL('../../../web/vendor/flite/', import.meta.url);
const read = (path) => readFileSync(new URL(path, vendor));
const program = WebAssembly.compile(gunzipSync(read('flite.wasm.gz.bin')));

test('signs are said by name, and names of code as words', () => {
	assert.equal(spoken('Hey y’all, watch this! 🎉'), "Hey y'all, watch this!");
	assert.equal(spoken('if (myVolume >= 10) return;'),
		'if, my Volume greater than equals 10, return;');
	assert.equal(spoken('see app.js, e.g. v1.5'), 'see app dot js, e.g. v1.5');
	assert.equal(spoken("(text) => [...tidy(text)].join('')"), 'text, arrow, tidy, text, dot join,');
	assert.equal(spoken('MAX_CHAT_LENGTH'), 'MAX CHAT LENGTH');
	assert.equal(spoken('café'), 'cafe');
});

test('text is made a sentence at a time, and a long one in parts that together hold it all', () => {
	assert.deepEqual(pieces('One. Two! See e.g. three?'), ['One.', 'Two!', 'See e.g. three?']);
	assert.deepEqual(pieces('🎉 ... !'), []);
	for (const text of ['one, two '.repeat(100), 'word '.repeat(200), 'x'.repeat(999)]) {
		const parts = pieces(text);
		assert.ok(parts.length > 1 && parts.every((part) => part.length <= MOST));
		assert.equal(parts.join('').replace(/ /g, ''), text.replace(/ /g, ''));
	}
});

test('the silence at the ends is cut to what is asked for, and the ring comes after', () => {
	const samples = new Int16Array(100);
	samples[40] = 16384;
	assert.equal(trim(samples, 10, 20).length, 31);
	assert.equal(trim(new Int16Array(100), 0, 0).length, 0);
	const rung = ring(samples, 1000);
	assert.equal(rung.length, 107);
	assert.ok(rung[40] > rung[47] && rung[47] > 0);
	assert.equal(rung.filter((sample) => sample !== 0).length, 2);
});

test('the engine says words it knows and words it does not, slower and faster', async () => {
	const engine = await startFlite(await program);
	const seconds = (text, look) => {
		const {samples, rate} = engine.say(text, look);
		assert.equal(rate, 16000);
		assert.ok(samples.some((sample) => Math.abs(sample) > 0.1), text);
		assert.ok(samples.every((sample) => Math.abs(sample) <= 1), text);
		return samples.length / rate;
	};
	const usual = seconds('Everyone in the room sees it.');
	assert.ok(usual > 1 && usual < 4);
	assert.ok(seconds('Everyone in the room sees it.', {rate: 0.8}) > usual * 1.1);
	for (const word of ['zorbit', 'qzx', 'a', '2026']) seconds(word);
});

test('the vendored file is the one its README lists', () => {
	const rows = [...read('README.md').toString('utf8')
		.matchAll(/^\| `([^`]+)` (?:\|.*)?\| (\d+) \| `([0-9a-f]{64})` \|$/gm)];
	assert.equal(rows.length, 1);
	for (const [, name, bytes, hash] of rows) {
		const file = read(name);
		assert.equal(file.length, Number(bytes), name);
		assert.equal(createHash('sha256').update(file).digest('hex'), hash, name);
	}
});
