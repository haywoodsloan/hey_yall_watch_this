// The theme script (web/js/theme.js), a classic script run here with a stub page: what it
// applies at load, what it keeps, and when it reads the key again.

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import {FakeStorage} from './fake-storage.mjs';

const source = readFileSync(new URL('../../../web/js/theme.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../../../web/index.html', import.meta.url), 'utf8');

// A page over `storage`, with the script run in it.
const load = (storage = new FakeStorage(), {state = 'loading'} = {}) => {
	const heard = {};
	const metas = {'color-scheme': {content: 'dark'}, 'theme-color': {content: '#0e1014'}};
	const page = {storage, metas, styled: [], told: [], readyState: state};
	const root = {dataset: {}, get offsetWidth() {
		page.styled.push('theming' in root.dataset);
		return 0;
	}};
	page.root = root;
	const window = {
		addEventListener: (type, listener) => { heard[type] = listener; },
		dispatchEvent: (event) => { page.told.push(event.type); },
	};
	const document = {documentElement: root,
		querySelector: (selector) => metas[/name="([^"]+)"/.exec(selector)[1]]};
	vm.runInNewContext(source, {window, document, localStorage: storage, Event: class {
		constructor(type) { this.type = type; }
	}});
	page.theme = window.hywtTheme;
	page.fire = (type, event) => heard[type](event);
	return page;
};

const applied = (page) => [page.root.dataset.theme, page.metas['color-scheme'].content,
	page.metas['theme-color'].content];

test('with nothing stored the page is Dark, and a choice is applied and kept', () => {
	const page = load();
	assert.deepEqual(applied(page), ['dark', 'dark', '#0e1014']);
	assert.equal(page.theme.get(), 'dark');
	page.theme.set('solarized-light');
	assert.deepEqual(applied(page), ['solarized-light', 'light', '#fdf6e3']);
	assert.equal(page.storage.getItem('hywt.theme'), 'solarized-light');
	assert.deepEqual(applied(load(page.storage)), ['solarized-light', 'light', '#fdf6e3']);
	assert.equal(page.told.at(-1), 'hywt-theme');
});

test('only an id of a theme reaches the page', () => {
	for (const bad of ['', 'neon', 'constructor', 'toString', '__proto__', 'Dark']) {
		const storage = new FakeStorage();
		storage.setItem('hywt.theme', bad);
		const page = load(storage);
		assert.equal(page.root.dataset.theme, 'dark', JSON.stringify(bad));
		page.theme.set(bad);
		assert.equal(page.root.dataset.theme, 'dark', JSON.stringify(bad));
		assert.equal(storage.getItem('hywt.theme'), bad, 'and nothing is stored');
	}
});

test('where storage throws, a choice still applies', () => {
	const storage = new FakeStorage();
	storage.broken = true;
	const page = load(storage);
	assert.equal(page.root.dataset.theme, 'dark');
	page.theme.set('ocean');
	assert.equal(page.root.dataset.theme, 'ocean');
	// A tab back from the back/forward cache keeps what it has.
	page.fire('pageshow', {persisted: true});
	assert.equal(page.root.dataset.theme, 'ocean');
});

test('another tab\'s choice, a clear, and a restored tab are followed', () => {
	const page = load();
	page.storage.setItem('hywt.theme', 'forest');
	page.fire('storage', {key: 'hywt.settings.v1'});
	assert.equal(page.root.dataset.theme, 'dark', 'another key says nothing');
	page.fire('storage', {key: 'hywt.theme'});
	assert.equal(page.root.dataset.theme, 'forest');
	page.storage.removeItem('hywt.theme');
	page.fire('storage', {key: null});
	assert.equal(page.root.dataset.theme, 'dark');
	page.storage.setItem('hywt.theme', 'sunset');
	page.fire('pageshow', {persisted: false});
	assert.equal(page.root.dataset.theme, 'dark');
	page.fire('pageshow', {persisted: true});
	assert.equal(page.root.dataset.theme, 'sunset');
});

test('a change after load eases nothing', () => {
	const page = load();
	assert.deepEqual(page.styled, [], 'none is needed before anything is drawn');
	page.theme.set('monokai');
	assert.deepEqual(page.styled, [true], 'styles are worked out while nothing may ease');
	assert.equal('theming' in page.root.dataset, false);
});

test('the script is a blocking one in the head, before the stylesheet', () => {
	const at = (text) => html.indexOf(text);
	assert.ok(at('<script src="js/theme.js"></script>') > at('name="theme-color"'));
	assert.ok(at('<script src="js/theme.js"></script>') < at('rel="stylesheet"'));
	assert.ok(at('rel="stylesheet"') < at('</head>'));
});

test('index.html has no inline script or style', () => {
	for (const tag of html.match(/<script\b[^>]*>/g)) assert.match(tag, /\ssrc=/, tag);
	assert.doesNotMatch(html, /<style\b/);
	assert.doesNotMatch(html, /\sstyle\s*=/);
});
