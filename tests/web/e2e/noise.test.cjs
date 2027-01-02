// Noise cancelling, driven the way people use it: the hiss taken out of a microphone and
// switched while it talks, the browser's own standing in where RNNoise cannot load, the menu of
// levels, Advanced downloaded once and kept, and Standard where Advanced cannot be downloaded.
// Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	pickLevel,
	create, fakeNoisyMic, join, launch, person, sleep, startServer, watches,
} = require('./helpers.cjs');

let server, browser;
const open = [];
// Opens a page for one more person; every page is closed when its test ends.
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};
const done = async () => {
	const errors = open.flatMap((visitor) => visitor.errors);
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	assert.deepEqual(errors, [], 'no page threw');
};
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		await done();
	}
});

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

// How full a microphone icon is drawn, 0 (empty) to 1 (full): the toolbar's own, or with a
// name the one beside it in the people panel. Null where there is no such icon.
const micFill = (who) => {
	const row = !who ? document.getElementById('tool-mic')
		: [...document.querySelectorAll('.person')].find((each) =>
			each.querySelector('.person-name').textContent.startsWith(who));
	const fill = row && row.querySelector('.mic-fill');
	return fill ? Number(fill.getAttribute('height')) / 11 : null;
};
// Waits until that icon is filled between `low` and `high`, and returns how full it is.
const micFilled = async (page, who, low, high) => {
	let fill = null;
	for (const until = Date.now() + 5000; Date.now() < until; await sleep(50)) {
		fill = await page.evaluate(micFill, who);
		if (fill !== null && fill >= low && fill <= high) return fill;
	}
	return assert.fail(`${who || 'the toolbar'}'s microphone is ${fill} full, not ${low} to ${high}`);
};

// The share a page sends its microphone on, marked so a test can tell it is still the same one.
const markMicShare = (page) => page.evaluate(() => {
	globalThis.__hywtTest.room().streams.shares.get('mic').__hywtMarked = true;
});
const sameMicShare = (page) => page.evaluate(() => {
	const share = globalThis.__hywtTest.room().streams.shares.get('mic');
	return !!share && share.__hywtMarked === true;
});
const asked = (page) => page.evaluate(() => window.__hywtAsked.map((each) => each.noiseSuppression));
// The microphone as this page shares it: whether its noise is suppressed now, and by what
// ('advanced', 'standard', 'browser' or 'off').
const suppressing = (page) => page.evaluate(() => {
	const capture = globalThis.__hywtTest.room().captures.get('mic');
	return capture ? {on: capture.noiseCancel, by: capture.suppression} : null;
});
const suppressedBy = (page, by) => page.waitForFunction((wanted) => {
	const capture = globalThis.__hywtTest.room().captures.get('mic');
	return capture && capture.suppression === wanted;
}, by);
// The level chosen in Settings.
const chosen = (page) => page.$eval('#settings-levels input:checked', (radio) => radio.value);
// Turns noise cancelling on in Settings, at `level`.
const noiseOn = (page, level) => pickLevel(page, level);
// Waits until the icon stays empty: the hiss is out.
const staysEmpty = async (page, who) => {
	await micFilled(page, who, 0, 0);
	for (let check = 0; check < 5; check++) {
		await sleep(100);
		assert.equal(await page.evaluate(micFill, who), 0, `${who || 'the toolbar'} hears hiss`);
	}
};

scene('noise cancelling takes the hiss out of a microphone, and switches while it talks', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeNoisyMic});
	await join(ben.page, 'Ben');
	// It is on to start with (Settings says what it does).
	assert.equal(await chosen(ben.page), 'standard');
	assert.equal(await ben.page.textContent('#settings-level-note'),
		'Removes background noise like fans and typing from your mic. Turn it off for music.');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	// RNNoise runs in his page, so the browser is asked for no suppression of its own, and the
	// hiss never reaches the room: neither his icon nor Ana's fills.
	assert.deepEqual(await suppressing(ben.page), {on: true, by: 'standard'});
	assert.deepEqual(await asked(ben.page), [false]);
	await staysEmpty(ben.page, '');
	await staysEmpty(ana.page, 'Ben');
	// Switched off, the hiss goes out as it is, on the same share and the same microphone.
	await markMicShare(ben.page);
	await pickLevel(ben.page, 'off');
	assert.equal(await chosen(ben.page), 'off');
	await micFilled(ben.page, '', 0.6, 0.95);
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	assert.deepEqual(await suppressing(ben.page), {on: false, by: 'off'});
	// And on again.
	await noiseOn(ben.page, 'standard');
	await staysEmpty(ben.page, '');
	await staysEmpty(ana.page, 'Ben');
	assert.ok(await sameMicShare(ben.page));
	assert.deepEqual(await asked(ben.page), [false]);
	await watches(ana.page, 'Ben', 'mic');
	// The choice is remembered, and can be made before the microphone is on.
	await ben.page.click('#tool-mic');
	await pickLevel(ben.page, 'off');
	// Reloaded on the room's link with the name remembered, the page joins straight away.
	await ben.page.reload();
	await ben.page.waitForSelector('#room:not([hidden])');
	assert.equal(await chosen(ben.page), 'off');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	assert.deepEqual(await suppressing(ben.page), {on: false, by: 'off'});
});

scene('where noise cancelling cannot load, the browser\'s own stands in', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeNoisyMic, rough: ['files']});
	await ben.page.route('**/rnnoise.wasm', (route) => route.fulfill({status: 404}));
	await join(ben.page, 'Ben');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	// The microphone was opened for RNNoise, then again with the browser's suppression.
	assert.deepEqual(await suppressing(ben.page), {on: true, by: 'browser'});
	assert.deepEqual(await asked(ben.page), [false, true]);
	// Switching it opens the microphone once more, under the same share.
	await markMicShare(ben.page);
	await pickLevel(ben.page, 'off');
	await ben.page.waitForFunction(() => window.__hywtAsked.length === 3);
	assert.deepEqual(await asked(ben.page), [false, true, false]);
	assert.deepEqual(await suppressing(ben.page), {on: false, by: 'off'});
	assert.ok(await sameMicShare(ben.page));
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	assert.equal(await ben.page.getAttribute('#tool-mic', 'aria-pressed'), 'true');
});

// The names of Advanced noise cancelling's two large files (its program and its model) that a
// page asks the site for, as it asks.
const advancedFetches = (page) => {
	const fetched = [];
	page.on('request', (request) => {
		const url = request.url();
		if (/\/vendor\/deepfilternet\/[^/]+\.(wasm|bin)$/.test(url)) fetched.push(url.split('/').pop());
	});
	return fetched;
};
const toasted = (page, text) => page.waitForFunction((wanted) =>
	[...document.querySelectorAll('.toasts')].some((host) => host.textContent.includes(wanted)), text);
const downloadWords = (page, text) => page.waitForFunction((wanted) =>
	document.getElementById('settings-level-download').textContent === wanted, text);
const remembered = (page) => page.evaluate(() => {
	const stored = JSON.parse(localStorage.getItem('hywt.settings.v1'));
	return [stored.noiseCancel, stored.noiseLevel];
});

scene('Advanced is chosen in Settings, downloads once, and is kept', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeNoisyMic});
	const fetched = advancedFetches(ben.page);
	await join(ben.page, 'Ben');
	const {page} = ben;
	// Off keeps the level for later, and Settings says Advanced downloads.
	assert.equal(await chosen(page), 'standard');
	await pickLevel(page, 'off');
	assert.deepEqual(await remembered(page), [false, 'standard']);
	await page.click('#room-settings');
	await downloadWords(page, 'Needs a one-time 10 MB download.');
	// Nothing of Advanced is downloaded until it is chosen. Chosen, it downloads at once, before
	// the microphone is on, and Settings says how far it has got until it is in.
	assert.deepEqual(fetched, []);
	await page.click('#settings-level-advanced + span');
	assert.match(await page.textContent('#settings-level-download'), /^(Advanced \d+%)?$/);
	await downloadWords(page, '');
	await page.click('#settings-done');
	assert.deepEqual(fetched.sort(), ['DeepFilterNet3_onnx.bin', 'df_bg.wasm.gz.bin']);
	// The program comes gzipped, so the two are about 10 MB, as Settings said.
	assert.deepEqual(await page.evaluate(() => performance.getEntriesByType('resource')
		.filter((entry) => entry.name.includes('/vendor/deepfilternet/'))
		.map((entry) => [entry.name.split('/').pop(), entry.encodedBodySize]).sort()),
	[['DeepFilterNet3_onnx.bin', 7983136], ['df_bg.wasm.gz.bin', 2161675]]);
	assert.deepEqual(await remembered(page), [true, 'advanced']);
	// The microphone starts with it, and the hiss never reaches the room.
	await page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	await suppressedBy(page, 'advanced');
	assert.deepEqual(await asked(page), [false]);
	await staysEmpty(page, '');
	await staysEmpty(ana.page, 'Ben');
	// Off and on again while it talks, on the same share.
	await markMicShare(page);
	await pickLevel(page, 'off');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	assert.deepEqual(await suppressing(page), {on: false, by: 'off'});
	// It is kept now, so it no longer says it downloads.
	await page.click('#room-settings');
	assert.ok(await page.isHidden('#settings-level-download'));
	await page.click('#settings-done');
	await noiseOn(page, 'advanced');
	await suppressedBy(page, 'advanced');
	await staysEmpty(ana.page, 'Ben');
	// Over to Standard (off, so the hiss goes out for a moment, and on), and it is out again.
	await pickLevel(page, 'off');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	await noiseOn(page, 'standard');
	await suppressedBy(page, 'standard');
	await staysEmpty(ana.page, 'Ben');
	assert.ok(await sameMicShare(page));
	assert.deepEqual(fetched.sort(), ['DeepFilterNet3_onnx.bin', 'df_bg.wasm.gz.bin']);
	// Another visit remembers both choices, and takes Advanced from the browser's store, not
	// the site. (On the room's link with the name remembered, a reload joins straight away.)
	await noiseOn(page, 'advanced');
	await page.click('#tool-mic');
	fetched.length = 0;
	await page.reload();
	await page.waitForSelector('#room:not([hidden])');
	assert.equal(await chosen(page), 'advanced');
	await page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	await suppressedBy(page, 'advanced');
	await staysEmpty(ana.page, 'Ben');
	assert.deepEqual(fetched, []);
	// A computer that cannot keep up with it is put on Standard, which is then what is chosen.
	await page.evaluate(() => window.__hywtTest.room().captures.get('mic').suppressor.onslow());
	await suppressedBy(page, 'standard');
	await toasted(page, 'too busy for Advanced noise cancelling, so Standard is on');
	assert.deepEqual(await remembered(page), [true, 'standard']);
	// RNNoise lets a breath of hiss by while it starts, so the room hears quiet once that is past.
	await sleep(1000);
	await staysEmpty(ana.page, 'Ben');
	// Chosen again, Advanced is tried again.
	await pickLevel(page, 'off');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	await noiseOn(page, 'advanced');
	await suppressedBy(page, 'advanced');
	await staysEmpty(ana.page, 'Ben');
	// Off, another visit leaves Advanced unloaded, and Settings finds it in the browser's store,
	// so it says nothing about a download.
	await pickLevel(page, 'off');
	await page.reload();
	await page.waitForSelector('#room:not([hidden])');
	await page.click('#room-settings');
	assert.equal(await page.evaluate(async () =>
		(await import('/js/engine/deepfilter.js')).advancedReady()), false);
	await sleep(500);
	assert.ok(await page.isHidden('#settings-level-download'));
	assert.deepEqual(fetched, []);
});

scene('where Advanced cannot be downloaded, Standard stays on', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeNoisyMic, rough: ['files']});
	await ben.page.route('**/vendor/deepfilternet/*', (route) => route.fulfill({status: 404}));
	await join(ben.page, 'Ben');
	const {page} = ben;
	await page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	await suppressedBy(page, 'standard');
	await pickLevel(page, 'off');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	// Said in the dialog, which drops its messages as it closes.
	await page.click('#room-settings');
	await page.click('#settings-level-advanced + span');
	await toasted(page, 'Advanced noise cancelling could not be downloaded, so Standard is on');
	await page.click('#settings-done');
	assert.deepEqual(await remembered(page), [true, 'standard']);
	assert.deepEqual(await suppressing(page), {on: true, by: 'standard'});
	await staysEmpty(ana.page, 'Ben');
	// Chosen again, it tries again.
	await page.unroute('**/vendor/deepfilternet/*');
	await pickLevel(page, 'off');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	await noiseOn(page, 'advanced');
	await suppressedBy(page, 'advanced');
	await staysEmpty(ana.page, 'Ben');
});
