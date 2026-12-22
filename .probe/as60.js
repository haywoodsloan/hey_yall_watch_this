// For share-probe.cjs's --sharer-init: the page takes itself for one on another system, so its
// capture is asked for 60 and never for more (capture.js's `mayPush`).
Object.defineProperty(navigator, 'userAgentData', {get: () => ({platform: 'Linux', mobile: false,
	brands: [{brand: 'Chromium', version: '159'}]})});
