// The TV app on the site (web/tv.apk) is the one tv/android builds: its README gives the signed
// app's hash, and the hash of the files it was built from. A change to the app that isn't built,
// signed, and put on the site fails here.

import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {test} from 'node:test';

const root = new URL('../../../', import.meta.url), app = new URL('tv/android/', root);
const hash = (...parts) => parts.reduce((sum, part) => sum.update(part), createHash('sha256'))
	.digest('hex');
const readme = readFileSync(new URL('README.md', app), 'utf8');
const row = (name) => (new RegExp(`\\| ${name} \\| \`([^\`]+)\` \\|`).exec(readme) || [])[1];

// Every file that goes into the app, by name, and what is in it.
const sources = () => readdirSync(app, {recursive: true, withFileTypes: true})
	.filter((entry) => entry.isFile() && /\.(java|xml|png)$/.test(entry.name))
	.map((entry) => `${entry.parentPath}/${entry.name}`.replace(/\/+/g, '/')).sort()
	.flatMap((path) => [path.slice(path.indexOf('tv/android/')), '\0', readFileSync(path), '\0']);

test('the site\'s TV app is the signed one its README names', () => {
	assert.equal(hash(readFileSync(new URL('web/tv.apk', root))), row('SHA-256 of `web/tv.apk`'));
});

test('the site\'s TV app was built from the files in tv/android', () => {
	assert.equal(hash(...sources()), row('SHA-256 of what it was built from'),
		'build and sign the app again (tv/android/README.md, "Release it")');
	const manifest = readFileSync(new URL('AndroidManifest.xml', app), 'utf8');
	assert.equal(/versionName="([^"]+)"/.exec(manifest)[1], row('Version'));
});
