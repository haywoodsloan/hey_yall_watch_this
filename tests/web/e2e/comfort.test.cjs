// Sound comfort: the presets and the cleanup of friends' voices (engine/comfort.js), their
// controls, and loading what they need. "Offline" tests render in an OfflineAudioContext through
// the page's own stages; the others run real rooms. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeNoisyMic, launch, person, startServer,
} = require('./helpers.cjs');

let server, browser;
before(async () => {
	server = await startServer();
	browser = await launch();
});
after(() => closeAll(browser, server));

const pages = [];
// A test of running pages: they are closed after it, and none may have thrown.
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		const errors = pages.flatMap((each) => each.errors);
		await Promise.all(pages.splice(0).map((each) => each.close()));
		assert.deepEqual(errors, [], 'no page threw');
	}
});
const visit = async (options) => {
	const made = await person(browser, server.url, options);
	pages.push(made);
	return made;
};

// Makes the worklet module `name` fail to load until `window.__hywtBroken` is cleared, and, as
// Chromium does, a URL that failed once fail for good. (No route or DevTools block reaches a
// worklet's request.)
const breakModule = (page, name) => page.evaluate((file) => {
	const real = AudioWorklet.prototype.addModule, failed = new Set();
	window.__hywtBroken = true;
	window.__hywtModules = [];
	AudioWorklet.prototype.addModule = function addModule(url, options) {
		const href = String(url);
		if (href.includes(file)) {
			window.__hywtModules.push(href.split('/').pop());
			if (window.__hywtBroken) failed.add(href);
		}
		return failed.has(href) ? Promise.reject(new DOMException('no network', 'AbortError'))
			: real.call(this, url, options);
	};
}, name);

// What suppresses this page's microphone now.
const suppressedBy = (page, by) => page.waitForFunction((wanted) => {
	const capture = window.__hywtTest.room().captures.get('mic');
	return !!capture && capture.suppression === wanted;
}, by);

scene('a noise cancelling worklet that failed to load is loaded by switching it off and on', async () => {
	const ben = await visit({init: fakeNoisyMic});
	await breakModule(ben.page, 'denoise.worklet.js');
	await create(ben.page, 'Ben');
	await ben.page.click('#tool-mic');
	await suppressedBy(ben.page, 'browser');
	await ben.page.click('#tool-noise');
	await suppressedBy(ben.page, 'off');
	await ben.page.evaluate(() => { window.__hywtBroken = false; });
	await ben.page.click('#tool-noise');
	await ben.page.waitForSelector('#noise-menu:not([hidden])');
	await ben.page.click('#noise-menu [data-level="standard"]');
	await suppressedBy(ben.page, 'standard');
	assert.deepEqual(await ben.page.evaluate(() => window.__hywtModules),
		['denoise.worklet.js', 'denoise.worklet.js?retry=1']);
});
