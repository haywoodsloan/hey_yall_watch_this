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

// What a person can do so that their browser plays and sends the stronger codecs. Two things
// only, both for Chromium on a desktop (measured in Edge and Chrome 159 on Windows):
//
// - Edge on Windows plays HEVC through Windows' own decoder, which is there only once
//   Microsoft's HEVC Video Extensions are installed from the Microsoft Store. Chrome asks the
//   graphics card itself and needs nothing. No browser needs anything for AV1 (Edge has had
//   its own decoder since 121).
// - With "Use graphics acceleration when available" switched off in the browser's settings,
//   no video is decoded or encoded on the graphics card: HEVC, which has no CPU version, does
//   not play at all, and AV1 loads the processor.
//
// Firefox and Safari have nothing to switch on: Firefox on Windows cannot play HEVC through
// this route whatever its settings, and Safari plays AV1 only where the device has the chip.

// The Store's page for the extensions, opened in the Store app: the listing Microsoft's own
// help for Edge links, free where the Store offers it for the PC. Where it does not, the paid
// listing, on the web, is the same thing.
export const HEVC_STORE = 'ms-windows-store://pdp/?ProductId=9N4WGH0Z6VHQ';
export const HEVC_STORE_PAID = 'https://apps.microsoft.com/detail/9nmzlz57r3t7';
// Opens the Store on them, as following a link to it does: the browser asks the person first,
// and the page stays where it is.
export const openHevcStore = () => {
	const link = document.createElement('a');
	link.href = HEVC_STORE;
	link.click();
};

const brandsOf = (nav) => {
	const brands = nav && nav.userAgentData && nav.userAgentData.brands;
	return Array.isArray(brands) && brands.length ? brands.map((each) => each && each.brand) : null;
};
const agentOf = (nav) => String((nav && nav.userAgent) || '');

// Whether `nav` is Microsoft Edge, by its brand, or by its user agent where it lists none.
export const isEdge = (nav) => {
	const brands = brandsOf(nav);
	return brands ? brands.includes('Microsoft Edge') : /\bEdg\/\d/.test(agentOf(nav));
};

// The desktop system `nav` runs on, 'windows' or 'mac', and '' for anything else: a phone, a
// tablet, Linux (where Chromium rarely decodes on the graphics card, switched on or not), or
// a Chromebook.
export const desktop = (nav) => {
	const data = nav && nav.userAgentData;
	if (data && typeof data.platform === 'string' && data.platform) {
		if (data.mobile) return '';
		return {Windows: 'windows', macOS: 'mac'}[data.platform] || '';
	}
	const agent = agentOf(nav);
	if (/Mobi|Android|iPhone|iPad/.test(agent)) return '';
	return /Windows NT/.test(agent) ? 'windows' : /Macintosh/.test(agent) ? 'mac' : '';
};

// The address of the settings page that holds the graphics acceleration switch: Edge's own,
// and for every other Chromium browser Chrome's, which they answer to as well. A page cannot
// open it, so the person pastes it.
export const settingsAddress = (nav) => (isEdge(nav) ? 'edge://settings/system'
	: 'chrome://settings/system');

// Which of the two this browser could use, given what it was found to decode: 'gpu' where
// the graphics card decodes no video for it (`gpu` false: acceleration is off, and the
// extensions would change nothing until it is on), 'hevc' for Edge on Windows that does not
// play HEVC (`hevc` false), and '' where there is nothing to do or nothing a person can do.
export const codecFix = (nav, {hevc, gpu}) => {
	if (!isChromium(nav) || !desktop(nav)) return '';
	if (!gpu) return 'gpu';
	return !hevc && isEdge(nav) && desktop(nav) === 'windows' ? 'hevc' : '';
};

// The same for this browser: a promise, asked once as the page loads.
export const codecHelp = canWatch
	? Promise.all([engine.decodesHevc(), engine.decodesOnGpu()])
		.then(([hevc, gpu]) => codecFix(globalThis.navigator, {hevc, gpu}), () => '')
	: Promise.resolve('');
