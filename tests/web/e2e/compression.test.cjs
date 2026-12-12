// Stronger compression, driven the way people use it: a screen whose full layer goes out in
// AV1 at half the bits while the setting is on, the hint it is given for what it shows, and
// the browsers that cannot encode or decode it. Its own server and browser, because the room
// tests' server allows one address only so many rooms. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {asFirefox, create, join, launch, person, pictured, room, sleep, startServer, watches} =
	require('./helpers.cjs');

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

// Stands in for the picker with a 1280x720 canvas at 30 frames a second, which shows what
// `__hywtPicture` says: 'busy', a texture of grain that slides by a fraction of a pixel each
// frame with shapes moving over it (hard to compress, but not pure noise), or 'text', a flat
// page with lines of text and a clock that changes, as a desktop shows.
const fakeScreen = () => {
	window.__hywtPicture = 'busy';
	navigator.mediaDevices.getDisplayMedia = async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 1280;
		canvas.height = 720;
		const pen = canvas.getContext('2d');
		const grain = document.createElement('canvas');
		grain.width = 400;
		grain.height = 240;
		const ink = grain.getContext('2d');
		const image = ink.createImageData(grain.width, grain.height);
		// Grain of a modest range: enough that H.264 spends all of its rung's bits on it, and
		// not so wild that it overshoots them (full-range grain makes it send three times
		// its target, which would flatter AV1).
		for (let at = 0; at < image.data.length; at += 4) {
			const level = 100 + Math.random() * 40;
			image.data[at] = level;
			image.data[at + 1] = level + Math.random() * 20;
			image.data[at + 2] = 255 - level;
			image.data[at + 3] = 255;
		}
		ink.putImageData(image, 0, 0);
		let step = 0;
		setInterval(() => {
			step++;
			if (window.__hywtPicture === 'text') {
				pen.fillStyle = '#f4f4f4';
				pen.fillRect(0, 0, canvas.width, canvas.height);
				pen.fillStyle = '#202020';
				pen.font = '16px sans-serif';
				for (let line = 0; line < 14; line++) {
					pen.fillText(`Line ${line + 1} of a page of plain words, as a desktop shows`,
						40, 60 + line * 44);
				}
				pen.fillText(`Clock ${step}`, 1100, 690);
				return;
			}
			// The grain drawn larger than its pixels and moved by a fraction of one, so each
			// frame's pixels are new values no motion search finds whole.
			pen.imageSmoothingEnabled = true;
			const drift = step * 2.37;
			pen.drawImage(grain, -(drift % 160), -((drift * 0.61) % 96), 1280 + 320 + 160,
				720 + 192 + 96);
			for (let shape = 0; shape < 6; shape++) {
				pen.fillStyle = `hsl(${(step * 7 + shape * 60) % 360} 80% 50%)`;
				pen.beginPath();
				pen.arc((step * (5 + shape * 3) + shape * 200) % 1280,
					360 + Math.sin(step / 9 + shape) * 280, 40 + shape * 8, 0, Math.PI * 2);
				pen.fill();
			}
		}, 33);
		return new MediaStream([canvas.captureStream(30).getVideoTracks()[0]]);
	};
};

// The sharer's screen share: its full layer's plan as its stats say it.
const sent = (page) => room(page, () => {
	const share = window.__hywtTest.room().streams.shares.get('screen');
	return share && share.stats ? share.stats.quality : null;
});
// The one watch on a viewer's page: its stats, the canvas's width, and whether its full layer
// is refused.
const seen = (page) => page.evaluate(async () => {
	const {links} = await import('/js/engine/state.js');
	const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
	const link = watcher && links.get(watcher.link);
	return watcher && watcher.stats ? {codec: watcher.stats.codec, layer: watcher.stats.layer,
		bytes: watcher.stats.bytes, frames: watcher.stats.frames, width: watcher.canvas.width,
		refused: !!(link && link.fullRefused)} : null;
});
// Waits until the viewer's watch shows the full layer in `codec`.
const showing = (page, codec, timeout) => page.waitForFunction((wanted) => {
	const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
	return !!watcher && watcher.live && watcher.stats.layer === 1
		&& watcher.stats.codec === wanted;
}, codec, {timeout});
// What the viewer receives, in bits a second, over `seconds`.
const rate = async (page, seconds) => {
	const first = await seen(page);
	const from = Date.now();
	await sleep(seconds * 1000);
	const last = await seen(page);
	return (last.bytes - first.bytes) * 8 / ((Date.now() - from) / 1000);
};
// A sharer at 720p30 on the fake screen and a viewer whose one tile asks for the full layer.
// `sharerInit` and `viewerInit` run on those pages before the site's scripts (the fake screen
// first on the sharer's), and `ready` on the sharer's page before it shares.
const sharing = async ({sharerInit = '', viewerInit, ready} = {}) => {
	const ana = await visit({init: `(${fakeScreen})();\n${sharerInit}`});
	const code = await create(ana.page, 'Ana');
	await ana.page.selectOption('#tool-quality', {label: '720p · 30 fps'});
	if (ready) await ready(ana.page);
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code, viewport: {width: 1920, height: 1200}, init: viewerInit});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana');
	return {ana, ben};
};
// Turns stronger compression on or off, as the switch in Settings does.
const strongly = (page, on) => page.evaluate((value) =>
	window.__hywtTest.room().setStrongCompression(value), on);
// Waits until `read` (run in the page, and may be async) gives true. Playwright's own wait
// takes a promise for a true answer, so an async check needs this.
const until = async (page, read) => {
	for (const end = Date.now() + 30000; Date.now() < end; await sleep(50)) {
		if (await page.evaluate(read)) return;
	}
	assert.fail('timed out waiting in the page');
};
const NOTE = 'Sends your screen as AV1 at about half the bitrate.';
const WARNING = 'No GPU encoder for AV1 on this computer, so the CPU will encode it. '
	+ 'Expect high CPU use at 1080p and up.';
// What the page remembers as this person's choice: 'on', 'off', or '' with none made.
const choice = (page) => page.evaluate(async () =>
	(await import('/js/settings.js')).settings.get('strongChoice'));
// A browser that answers for a GPU encoder (`prefer-hardware`) as this one does for its own.
const fakeGpu = `
	const realSupport = VideoEncoder.isConfigSupported.bind(VideoEncoder);
	VideoEncoder.isConfigSupported = (config) => realSupport(Object.assign({}, config,
		{hardwareAcceleration: 'no-preference'}));
`;

scene('a busy screen sends less with stronger compression, switched while sharing', async () => {
	const {ana, ben} = await sharing();
	await showing(ben.page, 'avc1', 30000);
	await sleep(3000);
	const plain = await rate(ben.page, 5);
	const before = await sent(ana.page);
	assert.equal(before.codec, 'avc1');
	assert.equal(before.strong, false);
	assert.equal(before.hint, '');
	// On: the full layer moves to AV1 without the share starting again.
	await strongly(ana.page, true);
	await showing(ben.page, 'av01', 30000);
	await ana.page.waitForFunction(() => {
		const share = window.__hywtTest.room().streams.shares.get('screen');
		return share.stats && share.stats.quality.strong && share.stats.quality.codec === 'av01';
	});
	await sleep(3000);
	const strong = await rate(ben.page, 5);
	const during = await sent(ana.page);
	assert.ok(strong < plain * 0.75, `${Math.round(strong)} bit/s is not under three quarters `
		+ `of ${Math.round(plain)}`);
	assert.equal(during.rung, 5);
	assert.equal(during.width, 1280);
	assert.ok(await pictured(ben.page, 'Ana'));
	assert.equal(await choice(ana.page), 'on');
	// Off again: H.264 comes back.
	await strongly(ana.page, false);
	await showing(ben.page, 'avc1', 30000);
	await ana.page.waitForFunction(() => {
		const share = window.__hywtTest.room().streams.shares.get('screen');
		return !share.stats.quality.strong && share.stats.quality.codec === 'avc1';
	});
	assert.ok(await pictured(ben.page, 'Ana'));
});

scene('a page of text is hinted as text, and as motion once it turns busy', async () => {
	const {ana, ben} = await sharing({ready: async (page) => {
		await page.evaluate(() => { window.__hywtPicture = 'text'; });
		await strongly(page, true);
	}});
	const hinted = (hint, timeout) => ana.page.waitForFunction((wanted) => {
		const share = window.__hywtTest.room().streams.shares.get('screen');
		return !!share.stats && share.stats.quality.strong && share.stats.quality.hint === wanted;
	}, hint, {timeout});
	await hinted('text', 15000);
	await showing(ben.page, 'av01', 30000);
	assert.ok(await pictured(ben.page, 'Ana'));
	// The same screen turns into a game: after a few looks, and no sooner than ten seconds
	// after the last change, its encoder is told it is motion.
	await ana.page.evaluate(() => { window.__hywtPicture = 'busy'; });
	await hinted('motion', 25000);
	await showing(ben.page, 'av01', 30000);
	assert.ok(await pictured(ben.page, 'Ana'));
});

scene('a viewer that cannot decode AV1 keeps the world layer', async () => {
	const {ana, ben} = await sharing({
		ready: (page) => strongly(page, true),
		viewerInit: () => {
			const real = VideoDecoder.isConfigSupported.bind(VideoDecoder);
			VideoDecoder.isConfigSupported = (config) => (String(config.codec).startsWith('av01')
				? Promise.resolve({supported: false, config}) : real(config));
		},
	});
	await ana.page.waitForFunction(() => {
		const share = window.__hywtTest.room().streams.shares.get('screen');
		return !!share.stats && share.stats.quality.codec === 'av01';
	});
	await until(ben.page, async () => {
		const {links} = await import('/js/engine/state.js');
		const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
		const link = links.get(watcher.link);
		return !!link && link.fullRefused && watcher.stats.layer === 0
			&& watcher.canvas.width === 960;
	});
	const then = await seen(ben.page);
	await sleep(2000);
	const now = await seen(ben.page);
	assert.deepEqual([now.codec, now.layer, now.width, now.refused], ['avc1', 0, 960, true]);
	assert.ok(now.frames > then.frames + 20, 'the world layer keeps playing');
	assert.ok(await pictured(ben.page, 'Ana'));
});

scene('a sharer whose browser cannot encode AV1 shares as before with the setting on', async () => {
	const {ana, ben} = await sharing({sharerInit: `
		localStorage.setItem('hywt.settings.v1', JSON.stringify({strongChoice: 'on'}));
		const real = VideoEncoder.isConfigSupported.bind(VideoEncoder);
		VideoEncoder.isConfigSupported = (config) => (String(config.codec).startsWith('av01')
			? Promise.resolve({supported: false, config}) : real(config));
	`});
	await showing(ben.page, 'avc1', 30000);
	await sleep(3000);
	assert.equal((await seen(ben.page)).codec, 'avc1');
	assert.deepEqual(await room(ana.page, () => {
		const room = window.__hywtTest.room(), share = room.streams.shares.get('screen');
		return [room.strongAvailable, share.strong, share.stats.quality.strong,
			share.stats.quality.codec,
			JSON.parse(localStorage.getItem('hywt.settings.v1')).strongChoice];
	}), [false, false, false, 'avc1', 'on']);
	assert.ok(await pictured(ben.page, 'Ana'));
	// Its switch in Settings is off and out of use, and says why.
	await ana.page.click('#room-settings');
	assert.equal(await ana.page.isDisabled('#settings-strong'), true);
	assert.equal(await ana.page.getAttribute('#settings-strong', 'aria-checked'), 'false');
	assert.equal(await ana.page.textContent('#settings-strong-note'),
		'This browser cannot encode AV1.');
	assert.equal(await ana.page.isHidden('#settings-strong-warning'), true);
});

scene('a browser that may not share a screen has the switch out of use, with why', async () => {
	const fox = await visit({init: asFirefox});
	await fox.page.click('#lobby-settings');
	assert.equal(await fox.page.isDisabled('#settings-strong'), true);
	assert.equal(await fox.page.getAttribute('#settings-strong', 'aria-checked'), 'false');
	assert.equal(await fox.page.textContent('#settings-strong-note'), 'Applies to a screen you '
		+ 'share. Screen sharing is only available on Chrome, Edge, or other Chromium based '
		+ 'browsers.');
	assert.equal(await fox.page.isHidden('#settings-strong-warning'), true);
});

scene('where the GPU has an AV1 encoder it is on until turned off, with no warning', async () => {
	const {ana, ben} = await sharing({sharerInit: fakeGpu});
	// Nobody chose anything: the screen goes out in AV1 from the start.
	await showing(ben.page, 'av01', 30000);
	assert.equal(await choice(ana.page), '');
	assert.ok(await pictured(ben.page, 'Ana'));
	await ana.page.click('#room-settings');
	assert.equal(await ana.page.getAttribute('#settings-strong', 'aria-checked'), 'true');
	assert.equal(await ana.page.textContent('#settings-strong-note'),
		`${NOTE} Encoded by this computer's GPU.`);
	assert.equal(await ana.page.isHidden('#settings-strong-warning'), true);
	// Turned off, it is this person's choice: H.264 now, and still off on the next visit.
	await ana.page.click('#settings-strong');
	assert.equal(await ana.page.getAttribute('#settings-strong', 'aria-checked'), 'false');
	assert.equal(await choice(ana.page), 'off');
	await ana.page.click('#settings-done');
	await showing(ben.page, 'avc1', 30000);
	await ana.page.reload();
	await ana.page.waitForSelector('#room:not([hidden])');
	await ana.page.click('#room-settings');
	assert.equal(await ana.page.getAttribute('#settings-strong', 'aria-checked'), 'false');
});

scene('with no GPU encoder it is off with a warning until turned on, and is remembered', async () => {
	const {ana, ben} = await sharing();
	await showing(ben.page, 'avc1', 30000);
	await ana.page.click('#room-settings');
	assert.equal(await ana.page.isDisabled('#settings-strong'), false);
	assert.equal(await ana.page.getAttribute('#settings-strong', 'aria-checked'), 'false');
	// This machine has no GPU encoder, so the switch warns that the CPU would do the work.
	assert.equal(await ana.page.textContent('#settings-strong-note'), NOTE);
	assert.equal(await ana.page.isVisible('#settings-strong-warning'), true);
	assert.equal(await ana.page.textContent('#settings-strong-warning'), WARNING);
	await ana.page.click('#settings-strong');
	assert.equal(await ana.page.getAttribute('#settings-strong', 'aria-checked'), 'true');
	await ana.page.click('#settings-done');
	await showing(ben.page, 'av01', 30000);
	assert.ok(await pictured(ben.page, 'Ana'));
	// The next visit joins from the room's link with the switch still on, and the lobby's
	// Settings turns it off with no room to tell.
	await ana.page.reload();
	await ana.page.waitForSelector('#room:not([hidden])');
	await ana.page.click('#room-settings');
	assert.equal(await ana.page.getAttribute('#settings-strong', 'aria-checked'), 'true');
	await ana.page.click('#settings-done');
	await ana.page.click('#room-leave');
	await ana.page.waitForSelector('#lobby:not([hidden])');
	await ana.page.click('#lobby-settings');
	await ana.page.click('#settings-strong');
	assert.equal(await ana.page.getAttribute('#settings-strong', 'aria-checked'), 'false');
	assert.equal(await choice(ana.page), 'off');
});
