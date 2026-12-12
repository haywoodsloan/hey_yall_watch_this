// Which browsers may share a screen. Screen sharing is built on, and only tested in,
// Chromium: Chrome, Edge and the browsers made from the same engine. Any other browser that
// can handle the streams may join a room to watch, listen, and talk through its microphone,
// and is told why its screen sharing controls are off.

import {engine} from './engine/index.js';

export const SCREEN_SHARING_ONLY = 'Screen sharing is only available on Chrome, Edge, or '
	+ 'other Chromium based browsers.';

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

// Whether this browser can take part at all (watch, listen, and talk where it has a
// microphone), and whether it may also share a screen.
export const canWatch = engine.supported;
export const mayShareScreen = canWatch && isChromium(globalThis.navigator);
