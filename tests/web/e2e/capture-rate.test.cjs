// A 60 frames a second share on Windows, whose capture is asked for 120 pictures a second
// (capture.js's `heldTo`): what is encoded and sent stays at 60, and another quality moves what
// is asked for along with it. A stand-in for the picker hands over 120 pictures a second, as
// Chrome does there. Its own server and browser, like the other files. Run with
// `npm run test:e2e`.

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

// Chrome on Windows with a picture that moves 120 times a second, written as the capture would
// write it. `__asked` holds every frame rate the capture was asked for, `__made` the pictures
// written.
const windowsAt120 = () => {
	Object.defineProperty(navigator, 'userAgentData', {get: () => ({platform: 'Windows',
		mobile: false, brands: [{brand: 'Chromium', version: '159'}]})});
	window.__asked = [];
	window.__made = 0;
	const apply = window.MediaStreamTrack.prototype.applyConstraints;
	window.MediaStreamTrack.prototype.applyConstraints = function (wanted) {
		if (this.kind === 'video') window.__asked.push(wanted.frameRate);
		return this.kind === 'video' ? Promise.resolve() : apply.call(this, wanted);
	};
	navigator.mediaDevices.getDisplayMedia = async (options) => {
		window.__asked.push(options.video.frameRate);
		const canvas = new window.OffscreenCanvas(960, 540), pen = canvas.getContext('2d');
		const track = new window.MediaStreamTrackGenerator({kind: 'video'});
		const writer = track.writable.getWriter(), from = performance.now();
		const write = () => {
			while (window.__made * 1000 / 120 <= performance.now() - from) {
				const step = window.__made++;
				pen.fillStyle = `hsl(${step % 360} 70% 40%)`;
				pen.fillRect(0, 0, 960, 540);
				pen.fillStyle = '#fff';
				pen.fillRect((step * 5) % 900, 240, 60, 60);
				writer.write(new VideoFrame(canvas, {timestamp: Math.round(step * 1e6 / 120)}))
					.catch(() => {});
			}
		};
		setInterval(write, 4);
		return new MediaStream([track]);
	};
};

test('a 60 share asks Windows for 120 pictures a second and sends 60 of them', async () => {
	const ana = await visit({init: windowsAt120});
	const code = await create(ana.page, 'Ana');
	await pickQuality(ana.page, '540p · 60 fps');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code, viewport: {width: 1920, height: 1200}});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana');
	await ana.page.waitForFunction(() => {
		const {stats} = window.__hywtTest.room().streams.shares.get('screen');
		return stats && stats.quality.rate === 60 && stats.fullFrames > 60;
	});
	const count = () => ana.page.evaluate(() => {
		const {stats} = window.__hywtTest.room().streams.shares.get('screen');
		return {at: performance.now(), sent: stats.fullFrames, lost: stats.quality.lost || 0,
			made: window.__made};
	});
	const from = await count();
	await sleep(5000);
	const to = await count(), seconds = (to.at - from.at) / 1000;
	const made = (to.made - from.made) / seconds;
	const sent = (to.sent + to.lost - from.sent - from.lost) / seconds;
	assert.ok(made > 100, `the capture gave ${made.toFixed(1)} pictures a second`);
	assert.ok(sent > 50 && sent < 63, `the share took ${sent.toFixed(1)} of them a second`);

	// Another quality moves what the capture is asked for, down and up again.
	await pickQuality(ana.page, '540p · 30 fps');
	await ana.page.waitForFunction(() => window.__asked.length === 2);
	await pickQuality(ana.page, '720p · 60 fps');
	await ana.page.waitForFunction(() => window.__asked.length === 3);
	assert.deepEqual(await ana.page.evaluate(() => window.__asked), [{ideal: 120, max: 120},
		{ideal: 30, max: 30}, {ideal: 120, max: 120}]);
});
