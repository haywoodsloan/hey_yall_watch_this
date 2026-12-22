// A share on Windows whose capture gives fewer pictures than it asked for
// (engine/capture-rate.js): a 60 is asked for 120, which it keeps where more pictures come, while
// what is encoded and sent stays at 60. A stand-in for the picker gives the pictures, at
// rates in the middle of what counts as short, so a busy machine that loses a few still tries.
// Its own server and browser, like the other files. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, join, launch, person, pickQuality, sleep, startServer, watches} =
	require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	const errors = open.flatMap((visitor) => visitor.errors);
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	if (browser) await browser.close();
	if (server) await server.stop();
	assert.deepEqual(errors, [], 'no page threw');
});

// Chrome on Windows sharing a picture that comes `gives[rate]` times a second while its capture is
// asked for `rate`. `__asked` holds every frame rate the capture was asked for, `__made` the
// pictures written.
const windows = (gives) => {
	Object.defineProperty(navigator, 'userAgentData', {get: () => ({platform: 'Windows',
		mobile: false, brands: [{brand: 'Chromium', version: '159'}]})});
	window.__asked = [];
	window.__made = 0;
	let rate = 0, next = performance.now();
	const ask = ({max}) => {
		window.__asked.push(max);
		rate = gives[max];
	};
	const apply = window.MediaStreamTrack.prototype.applyConstraints;
	window.MediaStreamTrack.prototype.applyConstraints = function (wanted) {
		if (this.kind !== 'video') return apply.call(this, wanted);
		ask(wanted.frameRate);
		return Promise.resolve();
	};
	navigator.mediaDevices.getDisplayMedia = async (options) => {
		ask(options.video.frameRate);
		const canvas = new window.OffscreenCanvas(960, 540), pen = canvas.getContext('2d');
		const track = new window.MediaStreamTrackGenerator({kind: 'video'});
		const writer = track.writable.getWriter();
		const write = () => {
			for (; next <= performance.now(); next += 1000 / rate) {
				const step = window.__made++;
				pen.fillStyle = `hsl(${step % 360} 70% 40%)`;
				pen.fillRect(0, 0, 960, 540);
				pen.fillStyle = '#fff';
				pen.fillRect((step * 5) % 900, 240, 60, 60);
				writer.write(new VideoFrame(canvas, {timestamp: Math.round(next * 1000)}))
					.catch(() => {});
			}
		};
		setInterval(write, 4);
		return new MediaStream([track]);
	};
};
// Ana shares at 540p, 60 or `fps` a second, with Ben watching full size.
const shared = async (gives, fps = 60) => {
	const ana = await visit({init: windows, initArg: gives});
	const code = await create(ana.page, 'Ana');
	await pickQuality(ana.page, `540p · ${fps} fps`);
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code, viewport: {width: 1920, height: 1200}});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana');
	return ana.page;
};
const asked = (page) => page.evaluate(() => window.__asked);
const askedTimes = (page, times) => page.waitForFunction((count) => window.__asked.length === count,
	times);
// The pictures a second the capture gave and the share took over the next few seconds.
const rates = async (page) => {
	const count = () => page.evaluate(() => {
		const {stats} = window.__hywtTest.room().streams.shares.get('screen');
		return {at: performance.now(), made: window.__made,
			sent: stats.fullFrames + (stats.quality.lost || 0)};
	});
	const from = await count();
	await sleep(4000);
	const to = await count(), seconds = (to.at - from.at) / 1000;
	return {made: (to.made - from.made) / seconds, sent: (to.sent - from.sent) / seconds};
};

test('a 60 share whose capture falls short asks for 120, and sends 60', async () => {
	const page = await shared({30: 30, 60: 40, 120: 120});
	await askedTimes(page, 2);
	assert.deepEqual(await asked(page), [60, 120], 'asked for its 60 first');
	const now = await rates(page);
	assert.ok(now.made > 100, `the capture gave ${now.made.toFixed(1)} pictures a second`);
	assert.ok(now.sent > 50 && now.sent < 63, `the share took ${now.sent.toFixed(1)} a second`);

	// A 30 lowers what the capture is asked for, and a 60 raises it to what was found.
	await pickQuality(page, '540p · 30 fps');
	await askedTimes(page, 3);
	await pickQuality(page, '720p · 60 fps');
	await askedTimes(page, 4);
	assert.deepEqual(await asked(page), [60, 120, 30, 120]);
});

test('a picture that is slow itself goes back to asking for 60', async () => {
	const page = await shared({60: 40, 120: 40});
	await askedTimes(page, 3);
	await sleep(8000);
	assert.deepEqual(await asked(page), [60, 120, 60], 'and is left alone after');
	const {sent} = await rates(page);
	assert.ok(sent > 30 && sent < 42, `the share took ${sent.toFixed(1)} a second`);
});

test('a 30 share whose capture falls short asks for 60, and sends 30', async () => {
	const page = await shared({30: 21, 60: 60}, 30);
	await askedTimes(page, 2);
	assert.deepEqual(await asked(page), [30, 60]);
	const now = await rates(page);
	assert.ok(now.made > 50, `the capture gave ${now.made.toFixed(1)} pictures a second`);
	assert.ok(now.sent > 26 && now.sent < 32, `the share took ${now.sent.toFixed(1)} a second`);
});
