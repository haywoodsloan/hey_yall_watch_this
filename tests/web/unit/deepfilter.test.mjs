import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';

import {DOWNLOAD_BYTES, FILES, STORE} from '../../../web/js/engine/deepfilter.js';

const read = (url) => readFileSync(fileURLToPath(url));
const source = (name) => readFileSync(new URL(`../../../web/js/engine/${name}`, import.meta.url),
	'utf8');

test('Advanced\'s files are the ones the page checks a download against', () => {
	for (const file of Object.values(FILES)) {
		const bytes = read(file.url);
		assert.equal(bytes.length, file.bytes, file.url.pathname);
		assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256,
			file.url.pathname);
	}
	assert.equal(DOWNLOAD_BYTES, FILES.wasm.bytes + FILES.model.bytes);
	// The menu says how much it downloads.
	const page = readFileSync(new URL('../../../web/index.html', import.meta.url), 'utf8');
	assert.match(page, new RegExp(`Downloads ${Math.round(DOWNLOAD_BYTES / 1e6)} MB the first time`));
});

test('a new build of Advanced is kept under a new name, so browsers download it once', () => {
	assert.ok(STORE.startsWith('hywt-deepfilternet-'));
	assert.ok(STORE.includes(FILES.wasm.sha256.slice(0, 12)));
	assert.ok(STORE.includes(FILES.model.sha256.slice(0, 12)));
});

test('the worklet holds the sound back exactly as far as the model does', () => {
	// The model's own settings, from config.ini in its archive.
	const archive = gunzipSync(read(FILES.model.url)).toString('latin1');
	const value = (name) => Number(new RegExp(`^${name} = (\\d+)`, 'm').exec(archive)[1]);
	const hop = value('hop_size'), window = value('fft_size');
	const ahead = Math.max(value('conv_lookahead'), value('df_lookahead'));
	assert.equal(value('sr'), 48000);
	assert.equal(Number(/const FRAME = (\d+);/.exec(source('deepfilter.worker.js'))[1]), hop);
	const worklet = source('deepfilter.worklet.js');
	assert.equal(Number(/const FRAME = (\d+);/.exec(worklet)[1]), hop);
	assert.equal(Number(/const LATE = (\d+);/.exec(worklet)[1]), (window - hop + ahead * hop) / hop);
});

test('the worker calls only what the vendored glue exports', () => {
	const glue = readFileSync(new URL('../../../web/vendor/deepfilternet/df.js', import.meta.url),
		'utf8');
	const imported = /import \{([^}]+)\}/.exec(source('deepfilter.worker.js'))[1]
		.split(',').map((name) => name.trim()).filter(Boolean);
	for (const name of imported) {
		assert.match(glue, new RegExp(`export (function ${name}\\(|\\{ ${name} \\})`), name);
	}
});
