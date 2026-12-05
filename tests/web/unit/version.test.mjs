import assert from 'node:assert/strict';
import {test} from 'node:test';

import {differs, stampOf} from '../../../web/js/version.js';

// A fetch response with `status` and these headers (named in lower case).
const answer = (status, headers) => ({ok: status >= 200 && status < 300,
	headers: {get: (name) => headers[name.toLowerCase()] ?? null}});

test('a version is named by its ETag, else by when it last changed', () => {
	assert.equal(stampOf(answer(200, {etag: '"72044317"',
		'last-modified': 'Sat, 05 Dec 2026 23:10:14 GMT'})), '"72044317"');
	assert.equal(stampOf(answer(200, {'last-modified': 'Sat, 05 Dec 2026 23:10:14 GMT'})),
		'Sat, 05 Dec 2026 23:10:14 GMT');
});

test('an answer that is not the page, or says nothing of its version, names none', () => {
	assert.equal(stampOf(answer(200, {})), '');
	assert.equal(stampOf(answer(404, {etag: '"x"'})), '');
	assert.equal(stampOf(answer(503, {etag: '"x"'})), '');
	assert.equal(stampOf(null), '');
});

test('only two known versions that differ are an update', () => {
	assert.equal(differs('"a"', '"b"'), true);
	assert.equal(differs('"a"', '"a"'), false);
	// A check that failed, or a page that never learned its own version, stays as it is.
	assert.equal(differs('"a"', ''), false);
	assert.equal(differs('', '"b"'), false);
	assert.equal(differs('', ''), false);
});
