// Which browsers may stream. Sharing a screen or a microphone is built on, and only tested
// in, Chromium: Chrome, Edge and the browsers made from the same engine. Any other browser
// that can decode the streams may join a room to watch and listen, and is told why its
// sharing controls are off.

import {engine} from './engine/index.js';

export const STREAMING_ONLY = 'Streaming is only available on Chrome, Edge, or other '
	+ 'Chromium based browsers.';

// Whether `nav` (a Navigator) belongs to a Chromium browser. The browser's own list of
// brands answers where there is one; elsewhere (an older Chromium, or a page not served over
// HTTPS) the user agent does. Chrome and Edge on an iPhone are Safari underneath, and say so.
export const isChromium = (nav) => {
	const brands = nav && nav.userAgentData && nav.userAgentData.brands;
	if (Array.isArray(brands) && brands.length) {
		return brands.some((each) => each && each.brand === 'Chromium');
	}
	return /(?:Chrome|Chromium)\/\d/.test(String((nav && nav.userAgent) || ''));
};

// Whether this browser can watch and listen at all, and whether it may also share.
export const canWatch = engine.supported;
export const canStream = canWatch && isChromium(globalThis.navigator);
