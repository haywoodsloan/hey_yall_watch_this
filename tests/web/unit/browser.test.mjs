// Which browsers the site lets share a screen: Chromium's, told by brand or by user agent.

import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {test} from 'node:test';

import {
	HEVC_STORE, SCREEN_SHARING_ONLY, codecFix, desktop, isChromium, isEdge,
	settingsAddress,
} from '../../../web/js/browser.js';

const UA = {
	chrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
		+ 'Chrome/142.0.0.0 Safari/537.36',
	edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
		+ 'Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
	headless: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) '
		+ 'HeadlessChrome/158.0.8127.36 Safari/537.36',
	firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0',
	safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like '
		+ 'Gecko) Version/26.1 Safari/605.1.15',
	chromeOnIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 '
		+ '(KHTML, like Gecko) CriOS/142.0.7444.77 Mobile/15E148 Safari/604.1',
	firefoxOnIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 '
		+ '(KHTML, like Gecko) FxiOS/144.0 Mobile/15E148 Safari/605.1.15',
};
const brands = (...names) => ({brands: names.map((brand) => ({brand, version: '142'}))});

test('a browser that lists the Chromium brand is Chromium, whatever it calls itself', () => {
	assert.equal(isChromium({userAgent: UA.chrome,
		userAgentData: brands('Chromium', 'Google Chrome', 'Not_A Brand')}), true);
	assert.equal(isChromium({userAgent: UA.edge,
		userAgentData: brands('Microsoft Edge', 'Chromium', 'Not_A Brand')}), true);
	assert.equal(isChromium({userAgent: 'something else',
		userAgentData: brands('Brave', 'Chromium')}), true);
});

test('a list of brands without Chromium wins over the user agent', () => {
	assert.equal(isChromium({userAgent: UA.chrome, userAgentData: brands('Not_A Brand')}), false);
});

test('without a list of brands the user agent answers', () => {
	assert.equal(isChromium({userAgent: UA.chrome}), true);
	assert.equal(isChromium({userAgent: UA.edge}), true);
	assert.equal(isChromium({userAgent: UA.headless}), true);
	// An empty list of brands is no answer.
	assert.equal(isChromium({userAgent: UA.chrome, userAgentData: {brands: []}}), true);
});

test('Firefox, Safari and the iPhone\'s Chrome are not Chromium', () => {
	assert.equal(isChromium({userAgent: UA.firefox}), false);
	assert.equal(isChromium({userAgent: UA.safari}), false);
	assert.equal(isChromium({userAgent: UA.chromeOnIphone}), false);
	assert.equal(isChromium({userAgent: UA.firefoxOnIphone}), false);
	assert.equal(isChromium({userAgent: UA.firefox, userAgentData: {brands: []}}), false);
});

test('no navigator at all is not Chromium', () => {
	assert.equal(isChromium(undefined), false);
	assert.equal(isChromium({}), false);
});

test('the reason names what is held back, and the browsers that have it', () => {
	assert.equal(SCREEN_SHARING_ONLY,
		'Screen sharing is only available on Chrome, Edge, or other Chromium based browsers.');
});

// What a person can do for the stronger codecs: Microsoft's HEVC extensions for Edge on Windows,
// and the graphics acceleration switch for any Chromium on a desktop.
const on = (platform, mobile, ...names) => ({userAgentData: {platform, mobile,
	brands: names.map((brand) => ({brand, version: '159'}))}});
const EDGE = on('Windows', false, 'Microsoft Edge', 'Not/A)Brand', 'Chromium');
const CHROME = on('Windows', false, 'Google Chrome', 'Not/A)Brand', 'Chromium');
const UA_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like '
	+ 'Gecko) Chrome/159.0.0.0 Safari/537.36';
const UA_ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) '
	+ 'Chrome/159.0.0.0 Mobile Safari/537.36';

test('Edge is told by its brand, or by its user agent where it lists none', () => {
	assert.equal(isEdge(EDGE), true);
	assert.equal(isEdge(CHROME), false);
	assert.equal(isEdge({userAgent: UA.edge}), true);
	assert.equal(isEdge({userAgent: UA.chrome}), false);
	// A list of brands wins over the user agent.
	assert.equal(isEdge({userAgent: UA.edge, userAgentData: CHROME.userAgentData}), false);
	assert.equal(isEdge(null), false);
});

test('a desktop is Windows or a Mac, and nothing else', () => {
	assert.equal(desktop(EDGE), 'windows');
	assert.equal(desktop(on('macOS', false, 'Google Chrome', 'Chromium')), 'mac');
	assert.equal(desktop(on('Linux', false, 'Chromium')), '');
	assert.equal(desktop(on('Chrome OS', false, 'Google Chrome', 'Chromium')), '');
	assert.equal(desktop(on('Android', true, 'Google Chrome', 'Chromium')), '');
	assert.equal(desktop({userAgent: UA.chrome}), 'windows');
	assert.equal(desktop({userAgent: UA_MAC}), 'mac');
	assert.equal(desktop({userAgent: UA.headless}), '');
	assert.equal(desktop({userAgent: UA_ANDROID}), '');
	assert.equal(desktop({userAgent: UA.chromeOnIphone}), '');
	assert.equal(desktop(null), '');
});

test('the settings page with the graphics acceleration switch is Edge\'s own, or Chrome\'s', () => {
	assert.equal(settingsAddress(EDGE), 'edge://settings/system');
	assert.equal(settingsAddress(CHROME), 'chrome://settings/system');
	assert.equal(settingsAddress(on('Windows', false, 'Brave', 'Chromium')),
		'chrome://settings/system');
	assert.equal(settingsAddress({userAgent: UA.edge}), 'edge://settings/system');
});

test('Edge on Windows that does not play HEVC is offered the extensions', () => {
	assert.equal(codecFix(EDGE, {hevc: false, gpu: true}), 'hevc');
	assert.equal(codecFix({userAgent: UA.edge}, {hevc: false, gpu: true}), 'hevc');
	// One that plays it needs nothing, and Chrome asks the graphics card itself: nothing to
	// install would change its answer.
	assert.equal(codecFix(EDGE, {hevc: true, gpu: true}), '');
	assert.equal(codecFix(CHROME, {hevc: false, gpu: true}), '');
	assert.equal(codecFix(on('macOS', false, 'Microsoft Edge', 'Chromium'),
		{hevc: false, gpu: true}), '');
});

test('a desktop Chromium whose graphics card decodes nothing is told of the switch first', () => {
	assert.equal(codecFix(EDGE, {hevc: false, gpu: false}), 'gpu');
	assert.equal(codecFix(CHROME, {hevc: false, gpu: false}), 'gpu');
	assert.equal(codecFix(on('macOS', false, 'Google Chrome', 'Chromium'),
		{hevc: false, gpu: false}), 'gpu');
});

test('a browser with nothing to switch on is offered nothing', () => {
	for (const found of [{hevc: false, gpu: false}, {hevc: false, gpu: true}]) {
		assert.equal(codecFix({userAgent: UA.firefox}, found), '');
		assert.equal(codecFix({userAgent: UA.safari}, found), '');
		assert.equal(codecFix({userAgent: UA.chromeOnIphone}, found), '');
		assert.equal(codecFix({userAgent: UA_ANDROID}, found), '');
		assert.equal(codecFix(on('Linux', false, 'Google Chrome', 'Chromium'), found), '');
	}
});

test('the Store link names Microsoft\'s free listing of the HEVC extensions, and the page '
	+ 'names nothing to buy', async () => {
	assert.equal(HEVC_STORE, 'ms-windows-store://pdp/?ProductId=9N4WGH0Z6VHQ');
	// Microsoft sells the same extensions under another listing. The site never points anyone
	// at something to buy (Sloan, 2026-12-18): neither the page nor its scripts name that one.
	const web = new URL('../../../web/', import.meta.url);
	const texts = [await readFile(new URL('index.html', web), 'utf8')];
	for (const name of await readdir(new URL('js/', web), {recursive: true})) {
		if (name.endsWith('.js')) texts.push(await readFile(new URL(`js/${name}`, web), 'utf8'));
	}
	assert.ok(texts.length > 20);
	for (const text of texts) assert.doesNotMatch(text, /9nmzlz57r3t7|paid version/i);
});
