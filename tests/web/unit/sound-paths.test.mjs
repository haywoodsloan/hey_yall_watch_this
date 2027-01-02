// Every sound the page plays goes through the loudness ceiling (engine/audio.js): it enters at
// `output`, `screens`, or a watch's `outlet`. So nothing else in the page may reach the speakers.
// This reads the page's scripts for the ways there are, and lists the ones allowed.

import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('../../../web/js', import.meta.url));
// A way to the speakers: a clock's own output, or an element that plays by itself. A call such
// as markdown's `this.destination(at)` is not one.
const WAYS = /\.destination\b(?!\()|new Audio\b|createElement\('audio'|el\('audio'/g;
const ALLOWED = {
	// The stage's end, and the element that plays it on a chosen speaker in Firefox.
	'engine/audio.js': ['.destination', "createElement('audio'"],
	// A muted element, so that Chromium's Web Audio hears the call's track; it plays nothing.
	'engine/call.js': ['new Audio'],
	// A share's tap, which puts out silence.
	'engine/share.js': ['.destination'],
	// The self-check's recorder, which puts out silence too.
	'self-check.js': ['.destination'],
};

const scripts = (dir) => readdirSync(dir, {withFileTypes: true}).flatMap((entry) =>
	entry.isDirectory() ? scripts(join(dir, entry.name))
		: entry.name.endsWith('.js') ? [join(dir, entry.name)] : []);

test('nothing reaches the speakers around the ceiling', () => {
	const found = {};
	for (const file of scripts(ROOT)) {
		const ways = readFileSync(file, 'utf8').match(WAYS);
		if (ways) found[relative(ROOT, file).replaceAll('\\', '/')] = ways;
	}
	assert.deepEqual(found, ALLOWED);
	assert.match(readFileSync(join(ROOT, 'engine/call.js'), 'utf8'), /el\.muted = true;/);
});
