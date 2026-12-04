// Which browsers the site lets share a screen: Chromium's, told by brand or by user agent.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {SCREEN_SHARING_ONLY, isChromium} from '../../../web/js/browser.js';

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
