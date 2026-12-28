// Stronger compression, driven the way people use it: a screen whose full layer goes out in
// AV1 at half the bits while the setting is on, the hint it is given for what it shows, and
// the browsers that cannot encode or decode it. Its own server and browser, because the room
// tests' server allows one address only so many rooms. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	asFirefox, create, join, launch, person, pickQuality, pictured, pooled, room, sleep, startServer,
	watches, watching,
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
// A sharer at 720p30 (or `quality`) on the fake screen and a viewer whose one tile asks for the
// full layer. `sharerInit` and `viewerInit` run on those pages before the site's scripts (the
// fake screen first on the sharer's), and `ready` on the sharer's page before it shares. At
// 720p30 the full layer repeats the world layer's 1280x720 pictures unless it is AV1; at 720p60
// it is always encoded apart (the fake screen draws 30 frames a second, so it carries those).
const sharing = async ({sharerInit = '', viewerInit, ready, quality = '720p · 30 fps'} = {}) => {
	const ana = await visit({init: `(${fakeScreen})();\n${sharerInit}`});
	const code = await create(ana.page, 'Ana');
	await pickQuality(ana.page, quality);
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
const NOTE = 'Enables AV1 compression, which can save about half the bandwidth.';
const WARNING = 'Your GPU doesn\'t support this encoding, so your CPU will be used instead.';
const GPU_MOST = 'Your GPU supports this encoding for most resolutions and framerates.';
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
	// In H.264 the 720p30 full layer is the world layer's own 1280x720 pictures; in AV1 it is
	// encoded apart.
	assert.equal(before.alias, true);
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
	assert.equal(during.alias, false);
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

// A viewer's browser that cannot decode AV1, as the page asks it (engine/index.js) and as a
// watch asks of each configuration.
const noAv1 = () => {
	const real = VideoDecoder.isConfigSupported.bind(VideoDecoder);
	VideoDecoder.isConfigSupported = (config) => (String(config.codec).startsWith('av01')
		? Promise.resolve({supported: false, config}) : real(config));
};
// Notes every notice the room gives this page in `__hywtNotes`, from now on.
const noting = (page) => page.evaluate(() => {
	const room = window.__hywtTest.room(), told = room.onNotice;
	window.__hywtNotes = [];
	room.onNotice = (text) => {
		window.__hywtNotes.push(text);
		told(text);
	};
});
const notes = (page) => page.evaluate(() => window.__hywtNotes);
// Waits until the sharer's full layer is planned in `codec`, with `plain` as given.
const planned = (page, codec, plain, timeout) => page.waitForFunction(([wanted, held]) => {
	const share = window.__hywtTest.room().streams.shares.get('screen');
	return !!share.stats && share.stats.quality.codec === wanted
		&& share.stats.quality.plain === held;
}, [codec, plain], {timeout});
const PLAIN_NOTE = 'Someone watching cannot play AV1 video, so they get your screen in H.264 for '
	+ 'now, which requires about twice as much bandwidth.';
// The sharer's amber "H.264" badges a page shows now: on her own tile, and as a chip in her own
// row of the people panel.
const plainBadges = (page) => page.$$eval('.plain-badge:not([hidden])', (nodes) =>
	nodes.map((node) => node.classList.contains('tile-plain') ? 'tile'
		: node.classList.contains('person-plain') ? 'person' : 'elsewhere').sort());
// A warning chip in the people panel (`selector`, one of `.person-plain`, `.person-lowered` and
// `.person-relay`) that shows now: its accessible name, its size, whether it is drawn, and the
// size of its word, which only a screen reader is given. Null for none.
const chip = (page, selector) => page.evaluate((wanted) => {
	const node = document.querySelector(`.person ${wanted}:not([hidden])`);
	if (!node) return null;
	const box = node.getBoundingClientRect(), word = node.querySelector('span');
	const seen = word.getBoundingClientRect();
	return {name: node.textContent, role: node.getAttribute('role'), width: box.width,
		height: box.height, drawn: box.width > 0 && getComputedStyle(node).visibility === 'visible',
		word: [seen.width, seen.height], compact: node.classList.contains('compact')};
}, selector);
// Whether the browser names one button in the people panel `name`, as a screen reader hears it.
const named = async (page, name) => await page.locator('.person')
	.getByRole('button', {name, exact: true}).count() === 1;
// Opens the note of the sharer's badge on her own tile, or with `where` 'person' her chip in the
// people panel: its paragraphs, list items, and buttons (it has none).
const plainNote = async (page, where = 'tile') => {
	await page.hover(where === 'tile' ? '.tile-plain' : '.person-plain:not([hidden])');
	await page.waitForSelector('#tip:not([hidden])');
	const shown = {
		lines: await page.$$eval('#tip p', (nodes) => nodes.map((node) => node.textContent)),
		names: await page.$$eval('#tip li', (nodes) => nodes.map((node) => node.textContent)),
		buttons: await page.$$eval('#tip button', (nodes) => nodes.length),
	};
	await page.mouse.move(0, 0);
	await page.waitForSelector('#tip', {state: 'hidden'});
	return shown;
};
// The sharer's note says what it costs of the members named only, never of the whole room.
const PLAIN_COST = 'They get your stream in H.264 instead, which requires about twice as much '
	+ 'bandwidth.';
// A viewer's amber badges for a screen it gets less of than it could (ui/lowered-badge.js):
// where each shows and its label.
const loweredBadges = (page) => page.$$eval('.lowered-badge:not([hidden])', (nodes) =>
	nodes.map((node) => [node.classList.contains('tile-lowered') ? 'tile'
		: node.classList.contains('person-lowered') ? 'person' : 'elsewhere',
	node.textContent]).sort());
// Waits until the viewer shows the badge labelled `label` on the sharer's tile and as a chip in
// her row of the people panel, and nowhere else.
const lowering = (page, label, timeout = 30000) => page.waitForFunction((wanted) => {
	const nodes = [...document.querySelectorAll('.lowered-badge:not([hidden])')];
	return nodes.length === 2 && nodes.every((node) => node.textContent === wanted)
		&& !!document.querySelector('.tile-lowered:not([hidden])')
		&& !!document.querySelector('.person .person-lowered:not([hidden])');
}, label, {timeout});
const TRY = 'Try again now';
// Opens the note of the viewer's badge on the sharer's tile, or with `where` 'person' its chip
// in her people row: its paragraphs, then its buttons' words, if any. `leave` moves the pointer
// away and waits for the note to close.
const loweredNote = async (page, leave = true, where = 'tile') => {
	await page.hover(where === 'tile' ? '.tile-lowered:not([hidden])'
		: '.person-lowered:not([hidden])');
	await page.waitForSelector('#tip:not([hidden])');
	const lines = await page.$$eval('#tip p', (nodes) => nodes.map((node) => node.textContent));
	const buttons = await page.$$eval('#tip button', (nodes) =>
		nodes.map((node) => node.textContent));
	if (leave) {
		await page.mouse.move(0, 0);
		await page.waitForSelector('#tip', {state: 'hidden'});
	}
	return buttons.length ? [...lines, buttons] : lines;
};
// A compact chip as app.css draws it: a 22 px circle, its word kept for a screen reader alone.
const COMPACT = {width: 22, height: 22, drawn: true, word: [1, 1], compact: true,
	role: 'button'};
const LOWERED_COST = 'which requires about twice as much bandwidth.';

for (const path of ['relay', 'direct']) {
	scene(`a viewer that cannot decode AV1 gets H.264 for everyone while it watches (${path})`,
		async () => {
			const {ana, ben} = await sharing({
				ready: async (page) => {
					await noting(page);
					await strongly(page, true);
				},
				viewerInit: path === 'relay'
					? `delete window.RTCPeerConnection;\n(${noAv1})();` : noAv1,
			});
			const cy = await visit({hash: await room(ana.page, () =>
				window.__hywtTest.room().code), viewport: {width: 1920, height: 1200}});
			await join(cy.page, 'Cy');
			await watches(cy.page, 'Ana');
			assert.equal((await watching(ben.page, 'Ana')).path, path);
			// Both large, both on the full layer in H.264, and the sharer told why. Her badge
			// shows on her own tile and as a chip in her own people row, and each note says
			// what it means; nobody watching is shown one.
			await planned(ana.page, 'avc1', true, 30000);
			await ana.page.waitForSelector('.tile-plain:not([hidden])');
			await ana.page.waitForSelector('.person-plain:not([hidden])');
			assert.deepEqual(await plainBadges(ana.page), ['person', 'tile']);
			assert.deepEqual(await chip(ana.page, '.person-plain'), {...COMPACT, name: 'H.264'});
			assert.ok(await named(ana.page, 'H.264'));
			// It names Ben, whose join said his browser cannot play AV1, and not Cy.
			const anaNote = {lines: ['The following member is using a browser that doesn\'t '
				+ 'support AV1:', PLAIN_COST], names: ['Ben'], buttons: 0};
			assert.deepEqual(await plainNote(ana.page), anaNote);
			assert.deepEqual(await plainNote(ana.page, 'person'), anaNote);
			assert.deepEqual(await room(ana.page, () => window.__hywtTest.room().plainFor),
				['Ben']);
			assert.deepEqual(await room(cy.page, () => {
				const room = window.__hywtTest.room();
				return [room.plainFor, [...room.members.values()].map((member) =>
					[member.name, !!member.no_av1])];
			}), [['Ben'], [['Ana', false], ['Ben', true], ['Cy', false]]]);
			assert.deepEqual(await plainBadges(ben.page), []);
			assert.deepEqual(await plainBadges(cy.page), []);
			await showing(ben.page, 'avc1', 30000);
			await showing(cy.page, 'avc1', 30000);
			// Ben is told on Ana's tile and by the chip in her people row that his browser has
			// her screen in H.264 for everyone, with nothing to try (no button); Cy, who plays
			// AV1 and gets H.264 only because of Ben, and Ana are shown nothing.
			await lowering(ben.page, 'H.264');
			assert.deepEqual(await loweredBadges(ben.page), [['person', 'H.264'], ['tile', 'H.264']]);
			assert.deepEqual(await chip(ben.page, '.person-lowered'), {...COMPACT, name: 'H.264'});
			const benNote = ['This browser doesn\'t support AV1, so it gets Ana\'s stream in H.264 '
				+ `instead, ${LOWERED_COST}`];
			assert.deepEqual(await loweredNote(ben.page), benNote);
			assert.deepEqual(await loweredNote(ben.page, true, 'person'), benNote);
			assert.deepEqual(await loweredBadges(cy.page), []);
			assert.deepEqual(await loweredBadges(ana.page), []);
			assert.ok(await pictured(ben.page, 'Ana'));
			assert.ok(await pictured(cy.page, 'Ana'));
			// Held to H.264, the 720p30 full layer is the world layer's own 1280x720 pictures.
			const before = await sent(ana.page);
			assert.deepEqual([before.strong, before.plain, before.width, before.alias],
				[false, true, 1280, true]);
			// Its tile shrinks to the world layer's size: AV1 again within the hold.
			await ben.page.setViewportSize({width: 640, height: 480});
			await planned(ana.page, 'av01', false, 30000);
			await ana.page.waitForFunction(() =>
				!document.querySelector('.plain-badge:not([hidden])'));
			await showing(cy.page, 'av01', 30000);
			assert.ok(await pictured(cy.page, 'Ana'));
			// Her badge was on screen all along, so no toast said the same.
			assert.ok(!(await notes(ana.page)).includes(PLAIN_NOTE));
		});
}

scene('a sharer with no badge of hers on screen is told of H.264 by a toast, once', async () => {
	// Her own screen is hidden and the people panel is closed: neither badge has a place.
	const {ana} = await sharing({viewerInit: noAv1, ready: async (page) => {
		await noting(page);
		await strongly(page, true);
		await page.click('#tool-self');
		await page.click('#room-people-toggle');
		await page.waitForSelector('#people', {state: 'hidden'});
	}});
	await planned(ana.page, 'avc1', true, 30000);
	await ana.page.waitForFunction((words) => window.__hywtNotes.includes(words), PLAIN_NOTE);
	assert.ok(await ana.page.isHidden('.tile-plain'));
	assert.ok(await ana.page.isHidden('.person-plain'));
	// The panel opened again shows the chip, and the toast is not said twice.
	await ana.page.click('#room-people-toggle');
	await ana.page.waitForSelector('.person-plain:not([hidden])');
	await sleep(1000);
	assert.equal((await notes(ana.page)).filter((text) => text === PLAIN_NOTE).length, 1);
});

scene('a forwarded viewer that cannot decode AV1 gets H.264 only while its branch watches large',
	async () => {
		// One direct viewer each, so Cy watches Ana through Ben and is sent whatever Ben is.
		const limit = 'window.__hywtMediaDirectLimit = 1;', small = {width: 640, height: 480};
		const ana = await visit({init: `(${fakeScreen})();\n${limit}`});
		const code = await create(ana.page, 'Ana');
		await pickQuality(ana.page, '720p · 30 fps');
		await strongly(ana.page, true);
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code, viewport: small, init: limit});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		const cy = await visit({hash: code, viewport: small, init: `${limit}\n(${noAv1})();`});
		await join(cy.page, 'Cy');
		await watches(cy.page, 'Ana', 'screen', 'forwarded');
		// Nobody watches large: Cy only names the form it could take, and the plan stays AV1.
		await sleep(3000);
		const idle = await sent(ana.page);
		assert.deepEqual([idle.codec, idle.plain], ['av01', false]);
		// So the sharer is shown no H.264 badge either.
		assert.ok(await ana.page.isVisible('.tile.mine'));
		assert.deepEqual(await plainBadges(ana.page), []);
		// Ben watches large: his request is raised to the form Cy named, so both get H.264 and
		// Cy never sees AV1 it cannot decode.
		await ben.page.setViewportSize({width: 1920, height: 1200});
		await planned(ana.page, 'avc1', true, 30000);
		await showing(ben.page, 'avc1', 30000);
		await showing(cy.page, 'avc1', 30000);
		assert.ok(await pictured(cy.page, 'Ana'));
		// Ben's tile shrinks: nothing keeps the large picture up for Cy, and it is AV1 again
		// once the hold runs out, with Cy back on the world layer.
		await ben.page.setViewportSize(small);
		await planned(ana.page, 'av01', false, 30000);
		await cy.page.waitForFunction(() => {
			const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
			return watcher.live && watcher.stats.layer === 0;
		}, null, {timeout: 30000});
		const then = await watching(cy.page, 'Ana');
		await sleep(2000);
		const now = await watching(cy.page, 'Ana');
		assert.ok(now.frames > then.frames + 10, 'its picture keeps moving');
		assert.equal((await sent(ana.page)).codec, 'av01');
	});

scene('a forwarded viewer that cannot keep up is shown the badge when its branch rests on 720p',
	async () => {
		// Cy watches Ana large through Ben, whose own tile is small: only Cy wants the large
		// picture, so once Cy's computer gives it up Ben is sent the small one, and so is Cy.
		const limit = 'window.__hywtMediaDirectLimit = 1;';
		const ana = await visit({init: `(${fakeScreen})();\n${limit}`});
		const code = await create(ana.page, 'Ana');
		await pickQuality(ana.page, '720p · 60 fps');
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code, viewport: {width: 640, height: 480}, init: limit});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		const cy = await visit({hash: code, viewport: {width: 1920, height: 1200}, init: limit,
			rough: ['freeze']});
		await join(cy.page, 'Cy');
		await watches(cy.page, 'Ana', 'screen', 'forwarded');
		await showing(cy.page, 'avc1', 30000);
		await noting(cy.page);
		await strain(cy.page, 0);
		await cy.page.waitForFunction(() => {
			const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
			return watcher.live && watcher.stats.layer === 0;
		}, null, {timeout: 30000});
		await lowering(cy.page, '720p');
		assert.deepEqual(await loweredNote(cy.page), ['This computer couldn\'t keep up with Ana\'s '
			+ 'stream, so it is showing at 720p.',
		'It will automatically try a higher quality again every few minutes.', [TRY]]);
		assert.deepEqual(await notes(cy.page), []);
	});

const NO_AV1 = 'This browser cannot play AV1 video. While you are in a room, the streams you '
	+ 'watch automatically use H.264 instead, which requires about twice the bandwidth.';
// The page's answer to whether it decodes AV1, once the lobby has had it too.
const decodes = (page) => page.evaluate(async () =>
	(await import('/js/engine/index.js')).engine.decodesStrong());
const toasts = (page) => page.locator('#toasts .toast').allTextContents();

scene('a browser that cannot decode AV1 is told in the lobby what its watching large costs',
	async () => {
		const ben = await visit({init: noAv1});
		await ben.page.waitForSelector('#lobby-no-av1:not([hidden])');
		assert.equal(await ben.page.textContent('#lobby-no-av1'), NO_AV1);
		const ana = await visit();
		await ana.page.waitForSelector('#lobby:not([hidden])');
		assert.equal(await decodes(ana.page), true);
		assert.ok(await ana.page.isHidden('#lobby-no-av1'));
	});

scene('a join straight from a link says nothing of AV1 until a stream shows its badge', async () => {
	const ana = await visit({init: fakeScreen});
	const code = await create(ana.page, 'Ana');
	await pickQuality(ana.page, '720p · 30 fps');
	await strongly(ana.page, true);
	const ben = await visit({init: noAv1});
	assert.equal(await join(ben.page, 'Ben', {code}), '');
	await ben.page.click('#room-leave');
	await ben.page.waitForSelector('#lobby:not([hidden])');
	// The same browser opening the link with its name remembered goes straight in, past the
	// lobby's notice. The word on the microphone is the last a join says.
	const again = await visit({hash: code, init: noAv1, viewport: {width: 1920, height: 1200},
		storage: await ben.context.storageState()});
	await again.page.waitForSelector('#room:not([hidden])');
	await again.page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')]
		.some((node) => node.textContent === 'Your mic is currently muted.'));
	assert.equal(await decodes(again.page), false);
	assert.deepEqual((await toasts(again.page)).filter((text) => text.includes('AV1')), []);
	// Ana shares in AV1: the badge says what it means for this browser, and no toast does.
	await noting(again.page);
	await ana.page.click('#tool-screen');
	await watches(again.page, 'Ana');
	await lowering(again.page, 'H.264');
	assert.deepEqual(await loweredNote(again.page), ['This browser doesn\'t support AV1, so it '
		+ `gets Ana's stream in H.264 instead, ${LOWERED_COST}`]);
	assert.deepEqual((await notes(again.page)).filter((text) => text.includes('AV1')), []);
});

// The watch's form on a viewer's page, the pictures it skipped and how many it showed.
const form = (page) => page.evaluate(() => {
	const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
	const quality = watcher && watcher.stats && watcher.stats.quality;
	return quality ? {form: quality.form, skipped: quality.skipped, rate: quality.rate,
		frames: watcher.stats.frames, layer: watcher.stats.layer, codec: watcher.stats.codec} : null;
});
// Makes the viewer's decoder look busy until its watch reaches `wanted`, then lets it be.
const strain = async (page, wanted) => {
	await page.evaluate(() => { window.__hywtMediaDecodeQueue = 100; });
	await page.waitForFunction((goal) => {
		const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
		return !!watcher && !!watcher.stats && watcher.stats.quality.form === goal;
	}, wanted, {timeout: 30000});
	await page.evaluate(() => { window.__hywtMediaDecodeQueue = 0; });
};

scene('a viewer that cannot keep up steps to H.264, to half the frame rate, then to 720p',
	async () => {
		// At 720p60: at 720p30 a viewer held to H.264 gets the world layer's own pictures, which
		// are never layered, so there would be no half rate to step to.
		const {ana, ben} = await sharing({ready: (page) => strongly(page, true),
			quality: '720p · 60 fps'});
		await showing(ben.page, 'av01', 30000);
		await noting(ben.page);
		// Behind on AV1: H.264 at the same size and rate, which the sharer sends at once.
		await strain(ben.page, 2);
		await planned(ana.page, 'avc1', true, 30000);
		await showing(ben.page, 'avc1', 30000);
		// Ben's browser plays AV1, but his computer said it cannot keep up, so the sharer's badge
		// names him for that, on her tile and in her people row alike.
		await ana.page.waitForSelector('.tile-plain:not([hidden])');
		await ana.page.waitForSelector('.person-plain:not([hidden])');
		await ana.page.waitForFunction(() =>
			window.__hywtTest.room().behindFor.join() === 'Ben', null, {timeout: 10000});
		const anaNote = {names: ['Ben'], buttons: 0, lines: [
			'The following member\'s computer can\'t keep up with AV1 video:',
			PLAIN_COST]};
		assert.deepEqual(await plainNote(ana.page), anaNote);
		assert.deepEqual(await plainNote(ana.page, 'person'), anaNote);
		assert.equal((await sent(ana.page)).layers, 1);
		// Ben is told on Ana's tile and by the chip in her people row that his computer has her
		// screen in H.264 for everyone, that it will try AV1 again, and that he can try it now;
		// Ana is shown no such badge.
		await lowering(ben.page, 'H.264');
		const behind = ['This computer couldn\'t keep up with AV1 video, so it gets Ana\'s stream '
			+ `in H.264 instead, ${LOWERED_COST}`,
		'It will automatically try AV1 again every few minutes.', [TRY]];
		assert.deepEqual(await loweredNote(ben.page), behind);
		assert.deepEqual(await loweredNote(ben.page, true, 'person'), behind);
		assert.deepEqual(await loweredBadges(ana.page), []);
		// Behind on H.264: two temporal layers, and the viewer skips every other picture.
		await strain(ben.page, 3);
		await ana.page.waitForFunction(() => window.__hywtTest.room().streams.shares.get('screen')
			.stats.quality.layers === 2, null, {timeout: 30000});
		await ben.page.waitForFunction(() => {
			const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
			return watcher.stats.quality.skipped > 20;
		}, null, {timeout: 30000});
		const then = await form(ben.page);
		await sleep(2000);
		const now = await form(ben.page);
		// Half the rung's 60 frames a second.
		assert.deepEqual([now.form, now.layer, now.codec, now.rate], [3, 1, 'avc1', 30]);
		assert.ok(now.skipped > then.skipped + 10, 'it keeps skipping');
		assert.ok(now.frames > then.frames + 10, 'its picture keeps moving');
		assert.ok(await pictured(ben.page, 'Ana'));
		await lowering(ben.page, 'Half rate');
		assert.deepEqual(await chip(ben.page, '.person-lowered'), {...COMPACT, name: 'Half rate'});
		assert.ok(await named(ben.page, 'Half rate'));
		assert.deepEqual(await loweredNote(ben.page), ['This computer couldn\'t keep up with Ana\'s '
			+ 'stream, so it is showing at half the frame rate.',
		'It will automatically try the full frame rate again every few minutes.', [TRY]]);
		// By keyboard: focus on the badge opens its note, Tab reaches the button, and Escape
		// closes the note with focus back on the badge.
		await ben.page.focus('.tile-lowered');
		await ben.page.waitForSelector('#tip:not([hidden])');
		await ben.page.keyboard.press('Tab');
		assert.equal(await ben.page.evaluate(() => document.activeElement.textContent), TRY);
		await ben.page.keyboard.press('Escape');
		await ben.page.waitForSelector('#tip', {state: 'hidden'});
		assert.equal(await ben.page.evaluate(() =>
			document.activeElement.classList.contains('tile-lowered')), true);
		await ben.page.evaluate(() => document.activeElement.blur());
		// Behind at half the rate: the world layer for a rest, at 1280x720.
		await strain(ben.page, 0);
		await ben.page.waitForFunction(() => {
			const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
			return watcher.stats.layer === 0 && watcher.canvas.width === 1280
				&& watcher.canvas.height === 720;
		}, null, {timeout: 30000});
		assert.ok(await pictured(ben.page, 'Ana'));
		await lowering(ben.page, '720p');
		// The badge said each step, so no toast did.
		assert.deepEqual(await notes(ben.page), []);
		assert.deepEqual(await chip(ben.page, '.person-lowered'), {...COMPACT, name: '720p'});
		assert.deepEqual(await loweredBadges(ana.page), []);
		// With the decoder free again Ben need not wait for the climb back (a form each rest):
		// the button in the note of the chip in Ana's people row, reached with the pointer from
		// the chip, tries AV1 at once.
		assert.deepEqual(await loweredNote(ben.page, false, 'person'), ['This computer couldn\'t '
			+ 'keep up with Ana\'s stream, so it is showing at 720p.',
		'It will automatically try a higher quality again every few minutes.', [TRY]]);
		await ben.page.click('#tip button');
		await ben.page.waitForSelector('#tip', {state: 'hidden'});
		await ben.page.waitForFunction(() => {
			const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
			return watcher.stats.quality.form === 1
				&& !document.querySelector('.lowered-badge:not([hidden])');
		}, null, {timeout: 5000});
		// AV1 once the sharer's hold (ten seconds) runs out, her badge gone with it, and Ben's
		// name a few seconds after his last word that he was behind.
		await planned(ana.page, 'av01', false, 30000);
		await showing(ben.page, 'av01', 30000);
		assert.equal((await form(ben.page)).form, 1);
		assert.ok(await pictured(ben.page, 'Ana'));
		// The page redraws twice a second, so the badge goes a moment after the plan does.
		await ana.page.waitForFunction(() => !document.querySelector('.plain-badge:not([hidden])'),
			null, {timeout: 5000});
		await ana.page.waitForFunction(() => !window.__hywtTest.room().behindFor.length, null,
			{timeout: 20000});
	});

// Hides the page or shows it again, as a tab switch does: Playwright's own pages never hide.
const visible = (page, on) => page.evaluate((shown) => {
	Object.defineProperty(document, 'hidden', {configurable: true, get: () => !shown});
	Object.defineProperty(document, 'visibilityState', {configurable: true,
		get: () => (shown ? 'visible' : 'hidden')});
	document.dispatchEvent(new Event('visibilitychange'));
}, on);
// Takes focus from the page's window, or gives it back, as clicking into another window and
// back does: Playwright's own pages always have focus.
const focus = (page, on) => page.evaluate((focused) => {
	document.hasFocus = () => focused;
	window.dispatchEvent(new Event(focused ? 'focus' : 'blur'));
}, on);
// The watch's form and slow pictures noted, read from the engine.
const ladder = (page) => page.evaluate(async () => {
	const {links} = await import('/js/engine/state.js');
	const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
	const link = links.get(watcher.link);
	return {form: link.form, slow: link.slowAt.length};
});
// Waits until the viewer's watch is back at its best form at the full rate, with no badge.
const recovered = (page) => page.waitForFunction(() => {
	const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
	return watcher.stats.quality.form === 1 && watcher.stats.quality.rate === 60
		&& !document.querySelector('.lowered-badge:not([hidden])');
}, null, {timeout: 30000});

// Notes on the sharer's page, every 50 ms from now on, each codec its full layer's plan names
// and whether her "H.264" badge shows, in `__hywtPlans`.
const watchPlans = (page) => page.evaluate(() => {
	window.__hywtPlans = {codecs: [], badge: false};
	setInterval(() => {
		const share = window.__hywtTest.room().streams.shares.get('screen');
		const codec = share && share.stats ? share.stats.quality.codec : '';
		const plans = window.__hywtPlans;
		if (codec && !plans.codecs.includes(codec)) plans.codecs.push(codec);
		if (document.querySelector('.plain-badge:not([hidden])')) plans.badge = true;
	}, 50);
});

scene('a viewer that cannot decode AV1 gives the share back its AV1 while its page is hidden',
	async () => {
		// Nobody converts, so while Ben's page shows the share is in H.264 for him.
		const {ana, ben} = await sharing({ready: (page) => strongly(page, true),
			viewerInit: noAv1});
		await planned(ana.page, 'avc1', true, 30000);
		await showing(ben.page, 'avc1', 30000);
		// Hidden for AWAY_MS (watch.js), his page asks for the small picture and nothing of its
		// own: AV1 again once the worker's hold on his last request runs out.
		await visible(ben.page, false);
		await planned(ana.page, 'av01', false, 25000);
		await ben.page.waitForFunction(() => {
			const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
			return watcher.live && watcher.stats.layer === 0;
		}, null, {timeout: 5000});
		// Shown again, it asks as before: the full picture, in H.264, within a few seconds.
		await visible(ben.page, true);
		await showing(ben.page, 'avc1', 5000);
		// Never first in the H.264 the share sent before he left. The plan itself, as the page's
		// stats say it a tick later.
		assert.equal(await ana.page.evaluate(async () => {
			const {links} = await import('/js/engine/state.js');
			return links.get(window.__hywtTest.room().streams.shares.get('screen').link).plan.codec;
		}), 'avc1');
		assert.ok(await pictured(ben.page, 'Ana'));
	});

// Stands in for the picker with a 1280x720 canvas that changes 60 times a second: shapes moving
// over a flat page, light enough that software coders keep up with every one of them.
const fastScreen = () => {
	navigator.mediaDevices.getDisplayMedia = async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 1280;
		canvas.height = 720;
		const pen = canvas.getContext('2d');
		let step = 0;
		setInterval(() => {
			step++;
			pen.fillStyle = '#203050';
			pen.fillRect(0, 0, 1280, 720);
			for (let shape = 0; shape < 5; shape++) {
				pen.fillStyle = `hsl(${(step * 5 + shape * 70) % 360} 80% 55%)`;
				pen.fillRect((step * (4 + shape * 2) + shape * 240) % 1280,
					120 + shape * 110, 90, 70);
			}
		}, 16);
		return new MediaStream([canvas.captureStream(60).getVideoTracks()[0]]);
	};
};

scene('a viewer whose decoder lends out a few pictures at a time is not taken for a slow one',
	async () => {
		// As on a GPU: at 60 pictures a second the page keeps more decoded pictures for their
		// time to play than the decoder lends out, so the decoder's queue is long for as long as
		// the share lasts, and nothing is behind.
		const {ana, ben} = await sharing({sharerInit: `(${fastScreen})();`,
			viewerInit: `(${pooled})(4);`, quality: '720p · 60 fps'});
		await showing(ben.page, 'avc1', 30000);
		assert.equal((await sent(ana.page)).rate, 60);
		const held = () => ben.page.evaluate(async () => {
			const {links} = await import('/js/engine/state.js');
			const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
			const link = links.get(watcher.link);
			return {queued: link.videoDecoder.decodeQueueSize, waiting: link.queue.length};
		});
		const then = await form(ben.page);
		let longest = 0;
		for (let look = 0; look < 16; look++) {
			await sleep(500);
			const now = await held();
			assert.ok(now.waiting <= 4, `the page holds ${now.waiting} decoded pictures`);
			longest = Math.max(longest, now.queued);
		}
		const now = await form(ben.page);
		assert.deepEqual([now.form, now.layer, now.codec, now.skipped], [1, 1, 'avc1', 0]);
		// Every picture is shown: taken for slow, the watch froze for up to two seconds at a
		// time on its way to half the frame rate.
		assert.ok(now.frames > then.frames + 8 * 40, `showed ${now.frames - then.frames} in 8 s`);
		assert.equal((await sent(ana.page)).layers, 1);
		assert.deepEqual(await room(ana.page, () => window.__hywtTest.room().behindFor), []);
		assert.deepEqual(await loweredBadges(ben.page), []);
		assert.ok(longest > 8, `the decoder's queue reached ${longest}`);
	});

scene('out of focus, a viewer behind on AV1 rests on 720p, and is back on AV1 when focus returns',
	async () => {
		const {ana, ben} = await sharing({ready: (page) => strongly(page, true),
			quality: '720p · 60 fps'});
		await showing(ben.page, 'av01', 30000);
		await noting(ana.page);
		await watchPlans(ana.page);
		// Shown, with its window in the background (another window on another monitor has
		// focus): judged all the same, but falling behind on AV1 there takes it to the world
		// layer, which costs nobody anything, never H.264 for everyone.
		await focus(ben.page, false);
		await strain(ben.page, 0);
		await lowering(ben.page, '720p');
		await sleep(2000);
		assert.equal((await ladder(ben.page)).form, 0);
		// The browser may have been saving work for a window nobody was at: focus back, and the
		// watch is at AV1 at once, without the button, and the badge and chip go.
		await focus(ben.page, true);
		assert.equal((await ladder(ben.page)).form, 1);
		await recovered(ben.page);
		await showing(ben.page, 'av01', 30000);
		// A decoder that looks full while the page is hidden steps nothing down, and counts no
		// slow picture for later.
		await visible(ben.page, false);
		await ben.page.evaluate(() => { window.__hywtMediaDecodeQueue = 100; });
		await sleep(3000);
		assert.deepEqual(await ladder(ben.page), {form: 1, slow: 0});
		await ben.page.evaluate(() => { window.__hywtMediaDecodeQueue = 0; });
		await visible(ben.page, true);
		await sleep(1000);
		assert.deepEqual(await ladder(ben.page), {form: 1, slow: 0});
		assert.deepEqual(await loweredBadges(ben.page), []);
		assert.ok(await pictured(ben.page, 'Ana'));
		// The sharer's share was AV1 throughout: no H.264 plan, badge, or toast.
		assert.deepEqual(await ana.page.evaluate(() => window.__hywtPlans),
			{codecs: ['av01'], badge: false});
		assert.deepEqual(await plainBadges(ana.page), []);
		assert.equal((await notes(ana.page)).filter((text) => text === PLAIN_NOTE).length, 0);
		assert.equal((await sent(ana.page)).codec, 'av01');
	});

scene('a viewer that stepped down at its window stays down when the person comes back',
	async () => {
		const {ben} = await sharing({quality: '720p · 60 fps'});
		await showing(ben.page, 'avc1', 30000);
		// In focus: this computer could not keep up, which leaving and coming back does not
		// change.
		await strain(ben.page, 3);
		await lowering(ben.page, 'Half rate');
		await focus(ben.page, false);
		await focus(ben.page, true);
		await visible(ben.page, false);
		await visible(ben.page, true);
		await sleep(1000);
		assert.equal((await ladder(ben.page)).form, 3);
		assert.deepEqual(await loweredBadges(ben.page), [['person', 'Half rate'],
			['tile', 'Half rate']]);
		// "Try again now" still takes it to its best form at once.
		assert.deepEqual(await loweredNote(ben.page, false), ['This computer couldn\'t keep up '
			+ 'with Ana\'s stream, so it is showing at half the frame rate.',
		'It will automatically try the full frame rate again every few minutes.', [TRY]]);
		await ben.page.click('#tip button');
		await ben.page.waitForSelector('#tip', {state: 'hidden'});
		await recovered(ben.page);
		assert.ok(await pictured(ben.page, 'Ana'));
	});

// The world layer, on Chromium's own fake screen, whose capture really moves with the choice:
// read from the captured track in the share's worker, and grabbed from the preview by the page
// where the browser cannot hand a track's frames to a worker.
for (const path of ['track', 'page']) {
	scene(`a small tile shows the world layer at 720p, or 540p at a 540p choice (${path})`,
		async () => {
			const ana = await visit({init: path === 'page'
				? 'delete window.MediaStreamTrackProcessor;' : ''});
			const code = await create(ana.page, 'Ana');
			await ana.page.click('#tool-screen');
			// A window small enough that the one tile is left to the world layer.
			const ben = await visit({hash: code, viewport: {width: 800, height: 600}});
			await join(ben.page, 'Ben');
			await watches(ben.page, 'Ana');
			// The world layer's picture as the viewer draws it, and as the sharer's page grabs it
			// (the share link's size, which its worker reports).
			const small = (width, height) => ben.page.waitForFunction(([wide, tall]) => {
				const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
				return watcher.live && watcher.stats.layer === 0 && !watcher.full
					&& watcher.canvas.width === wide && watcher.canvas.height === tall;
			}, [width, height], {timeout: 20000});
			const grabbed = () => ana.page.evaluate(async () => {
				const {links} = await import('/js/engine/state.js');
				const share = [...links.values()].find((link) => link.role === 'share'
					&& link.picture);
				return [share.width, share.height];
			});
			// Moving: its picture keeps coming through each change.
			const moving = async () => {
				const then = await watching(ben.page, 'Ana');
				await ben.page.waitForFunction((frames) => [...window.__hywtTest.room().streams
					.watchers.values()][0].stats.frames > frames + 10, then.frames);
				assert.ok(await pictured(ben.page, 'Ana'));
			};
			// The default, 1080p60: the small picture is 1280x720.
			await small(1280, 720);
			assert.deepEqual(await grabbed(), [1280, 720]);
			await moving();
			// A 540p choice holds it to 960x540, and the share goes on.
			await pickQuality(ana.page, '540p · 30 fps');
			await small(960, 540);
			await moving();
			for (let look = 0; look < 50 && (await grabbed())[0] !== 960; look++) await sleep(100);
			assert.deepEqual(await grabbed(), [960, 540]);
			// And back up: 1280x720 again.
			await pickQuality(ana.page, '1080p · 60 fps');
			await small(1280, 720);
			await moving();
			assert.deepEqual(await grabbed(), [1280, 720]);
			assert.equal(await ana.page.textContent('#tool-screen-text'), 'Stop sharing');
		});
}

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
	// The quality menu says the share is held to H.264, and why.
	await ana.page.click('#tool-quality');
	await ana.page.waitForSelector('#quality-legend:not([hidden])');
	assert.equal(await ana.page.textContent('#quality-legend-codec'),
		'Limited to H.264 compression (AV1/HEVC not supported)');
	await ana.page.keyboard.press('Escape');
	// Its switch in Settings is off and out of use, and says why.
	await ana.page.click('#room-settings');
	assert.equal(await ana.page.isDisabled('#settings-strong'), true);
	assert.equal(await ana.page.getAttribute('#settings-strong', 'aria-checked'), 'false');
	assert.equal(await ana.page.textContent('#settings-strong-note'),
		'This browser cannot encode AV1 or HEVC.');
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
		`${NOTE} Your GPU supports this encoding for all resolutions and framerates.`);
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

// A GPU whose encoders the browser lists as Chromium lists an NVIDIA one's: up to 1920x1080 at
// any rate, and larger only at 30 frames a second.
const fakeNvidia = `
	const realSupport = VideoEncoder.isConfigSupported.bind(VideoEncoder);
	VideoEncoder.isConfigSupported = (config) => {
		if (config.hardwareAcceleration !== 'prefer-hardware') return realSupport(config);
		if (config.width * config.height > 1920 * 1080 && config.framerate > 30) {
			return Promise.resolve({supported: false, config});
		}
		return realSupport(Object.assign({}, config, {hardwareAcceleration: 'no-preference'}));
	};
`;
// The Quality menu's marks, in its order: 'GPU', 'CPU', or '' where none shows.
const marks = (page) => page.$$eval('#quality-items [data-level]', (items) => items.map((item) => {
	const tag = item.querySelector('.place-tag');
	return tag.hidden ? '' : tag.textContent;
}));

scene('the quality menu marks what encodes each quality, and Settings warns of AV1 on the CPU',
	async () => {
		const ana = await visit({init: fakeNvidia});
		await create(ana.page, 'Ana');
		// The GPU encodes AV1, so stronger compression is on and the marks are AV1's: the CPU
		// encodes 1440p60, which the GPU is not listed for, and the GPU every other quality.
		await ana.page.click('#tool-quality');
		await ana.page.waitForSelector('#quality-legend:not([hidden])');
		const expected = ['CPU', 'GPU', 'GPU', 'GPU', 'GPU', 'GPU', 'GPU', 'GPU'];
		assert.deepEqual(await marks(ana.page), expected);
		// The legend's lines are one line each.
		assert.ok(await ana.page.$$eval('#quality-legend p', (lines) => lines.every((line) =>
			line.scrollWidth <= line.clientWidth && line.getClientRects().length === 1)));
		assert.equal(await ana.page.textContent('#quality-legend-codec'),
			'AV1 (stronger) compression is enabled');
		assert.equal(await ana.page.getAttribute('#quality-items [data-level="0"]', 'title'),
			'Your processor (CPU) does the encoding at this quality.');
		// The quality in use, 1080p60, is checked, and its mark and words are on the button.
		assert.equal(await ana.page.getAttribute('#quality-items [data-level="2"]', 'aria-checked'),
			'true');
		assert.equal(await ana.page.getAttribute('#quality-items [data-level="0"]', 'aria-checked'),
			'false');
		assert.match(await ana.page.getAttribute('#tool-quality', 'title'),
			/ Your graphics card \(GPU\) does the encoding at 1080p · 60 fps\.$/);
		assert.ok(await ana.page.isVisible('#tool-quality-place.gpu'));
		await ana.page.keyboard.press('Escape');
		await ana.page.waitForSelector('#quality-menu', {state: 'hidden'});
		// 1440p60 picked: the button says the CPU, and Settings warns while AV1 is on.
		await pickQuality(ana.page, '1440p · 60 fps');
		await ana.page.waitForFunction(() =>
			document.getElementById('tool-quality-level').textContent === '1440p · 60 fps');
		assert.match(await ana.page.getAttribute('#tool-quality', 'title'),
			/ Your processor \(CPU\) does the encoding at 1440p · 60 fps\.$/);
		assert.ok(await ana.page.isVisible('#tool-quality-place.cpu'));
		await ana.page.click('#room-settings');
		assert.equal(await ana.page.textContent('#settings-strong-note'), `${NOTE} ${GPU_MOST}`);
		assert.equal(await ana.page.textContent('#settings-strong-warning'), 'Your processor (CPU) '
			+ 'does the encoding at 1440p · 60 fps, the quality you picked. Expect high CPU use, or '
			+ 'pick a quality marked GPU.');
		// Off, the warning goes and the marks are H.264's.
		await ana.page.click('#settings-strong');
		assert.equal(await ana.page.isHidden('#settings-strong-warning'), true);
		await ana.page.click('#settings-done');
		await ana.page.click('#tool-quality');
		await ana.page.waitForFunction(() => document.getElementById('quality-legend-codec')
			.textContent === 'Limited to H.264 compression (AV1 toggled off)');
		assert.deepEqual(await marks(ana.page), expected);
	});

// A computer whose GPU encodes HEVC and H.264 but not AV1, as Chromium lists an NVIDIA card
// older than the RTX 40s: up to 1920x1080 at any rate, larger only at 30 frames a second, and
// HEVC nowhere else (no browser encodes it on the CPU). This Chromium has no HEVC at all, so
// VP9 stands in for it under HEVC's name: what is tested is the page's choices and what
// travels, not the codec. Run on the sharer's page, and in its share's worker (`inWorker`).
const hevcGpu = `(() => {
	if (typeof VideoEncoder !== 'function' || VideoEncoder.hevcStandIn) return;
	const Real = VideoEncoder, ask = Real.isConfigSupported.bind(Real);
	const hevc = (config) => /^h(vc|ev)1/.test(String(config.codec));
	const standIn = (config) => {
		const swapped = Object.assign({}, config, {codec: 'vp09.00.40.08'});
		delete swapped.hevc;
		delete swapped.hardwareAcceleration;
		return swapped;
	};
	self.VideoEncoder = class extends Real {
		configure(config) {
			return super.configure(hevc(config) ? standIn(config) : config);
		}

		static isConfigSupported(config) {
			const no = Promise.resolve({supported: false, config});
			const listed = !(config.width * config.height > 1920 * 1080 && config.framerate > 30);
			if (hevc(config)) {
				return !listed ? no : ask(standIn(config)).then((answer) =>
					({supported: answer.supported, config}));
			}
			if (config.hardwareAcceleration !== 'prefer-hardware') return ask(config);
			if (!listed || String(config.codec).startsWith('av01')) return no;
			return ask(Object.assign({}, config, {hardwareAcceleration: 'no-preference'}));
		}
	};
	self.VideoEncoder.hevcStandIn = true;
})()`;
// Gives the share's worker that computer too, before any of its own code runs: through
// content.js, a module only the worker loads. (The worker's own file must come from the server:
// one a route answers may not open its socket to this machine.)
const inWorker = (page) => page.route('**/js/engine/content.js', async (route) => {
	const response = await route.fetch();
	await route.fulfill({response, body: `${hevcGpu};\n${await response.text()}`});
});
// A viewer's browser that plays HEVC: the same stand-in, decoded.
const hevcPlays = () => {
	const Real = VideoDecoder, ask = Real.isConfigSupported.bind(Real);
	const hevc = (config) => /^h(vc|ev)1/.test(String(config.codec));
	const standIn = (config) => Object.assign({}, config, {codec: 'vp09.00.40.08'});
	window.VideoDecoder = class extends Real {
		configure(config) {
			return super.configure(hevc(config) ? standIn(config) : config);
		}

		static isConfigSupported(config) {
			return hevc(config)
				? ask(standIn(config)).then((answer) => ({supported: answer.supported, config}))
				: ask(config);
		}
	};
};
const HEVC_NOTE = 'Enables HEVC compression, which can save about half the bandwidth.';
// What each member's join said its browser cannot play: [name, no AV1, no HEVC].
const cannotPlay = (page) => room(page, () => [...window.__hywtTest.room().members.values()]
	.map((member) => [member.name, !!member.no_av1, !!member.no_hevc]));

scene('where the GPU encodes HEVC and not AV1, moving pictures go out in HEVC unasked, and a '
	+ 'desktop as before', async () => {
	const {ana, ben} = await sharing({sharerInit: hevcGpu, viewerInit: `(${hevcPlays})();`,
		quality: '720p · 60 fps', ready: async (page) => {
			await noting(page);
			await inWorker(page);
		}});
	// Cy's browser plays HEVC and not AV1, as an older Safari: nothing is lowered for it here.
	const cy = await visit({hash: await room(ana.page, () => window.__hywtTest.room().code),
		viewport: {width: 1920, height: 1200}, init: `(${noAv1})();\n(${hevcPlays})();`});
	await join(cy.page, 'Cy');
	await watches(cy.page, 'Ana');
	// Nobody chose anything: the busy screen goes out in HEVC at half the rung's bits, with no
	// hint, and both play it as sent.
	await planned(ana.page, 'hvc1', false, 30000);
	assert.equal(await choice(ana.page), '');
	const plan = await sent(ana.page);
	assert.deepEqual([plan.strong, plan.hint, plan.plain, plan.instead, plan.layers, plan.rung],
		[true, '', false, '', 1, 4]);
	await showing(ben.page, 'hvc1', 30000);
	await showing(cy.page, 'hvc1', 30000);
	assert.ok(await pictured(ben.page, 'Ana'));
	assert.ok(await pictured(cy.page, 'Ana'));
	assert.deepEqual(await cannotPlay(ana.page),
		[['Ana', false, true], ['Ben', false, false], ['Cy', true, false]]);
	assert.deepEqual(await decodes(cy.page), false);
	assert.deepEqual([(await form(ben.page)).form, (await form(cy.page)).form], [1, 1]);
	// The same screen turns into a desktop: H.264 as without the setting, which is nobody's
	// doing, so no badge and no notice.
	await ana.page.evaluate(() => { window.__hywtPicture = 'text'; });
	await planned(ana.page, 'avc1', false, 30000);
	const desk = await sent(ana.page);
	assert.deepEqual([desk.strong, desk.hint, desk.plain, desk.instead], [false, '', false, '']);
	await showing(ben.page, 'avc1', 30000);
	await showing(cy.page, 'avc1', 30000);
	assert.ok(await pictured(ben.page, 'Ana'));
	assert.deepEqual(await plainBadges(ana.page), []);
	assert.deepEqual(await loweredBadges(ben.page), []);
	assert.deepEqual(await loweredBadges(cy.page), []);
	// Busy again: HEVC again, a few looks and no sooner than ten seconds later.
	await ana.page.evaluate(() => { window.__hywtPicture = 'busy'; });
	await planned(ana.page, 'hvc1', false, 40000);
	await showing(ben.page, 'hvc1', 30000);
	await showing(cy.page, 'hvc1', 30000);
	assert.ok(await pictured(cy.page, 'Ana'));
	assert.deepEqual((await notes(ana.page)).filter((text) => !/ joined\.$/.test(text)), []);
	// Settings has the switch on with no warning, and says what it does on this computer.
	await ana.page.click('#room-settings');
	assert.equal(await ana.page.getAttribute('#settings-strong', 'aria-checked'), 'true');
	assert.equal(await ana.page.textContent('#settings-strong-note'),
		`${HEVC_NOTE} ${GPU_MOST}`);
	assert.equal(await ana.page.isHidden('#settings-strong-warning'), true);
	await ana.page.click('#settings-done');
	// The quality menu's marks: the GPU for every quality but 1440p60, which only AV1 on the
	// CPU can do here. Its last line names the codec of the quality in use, 720p60's HEVC, on
	// one line.
	await ana.page.click('#tool-quality');
	await ana.page.waitForSelector('#quality-legend:not([hidden])');
	assert.deepEqual(await marks(ana.page),
		['CPU', 'GPU', 'GPU', 'GPU', 'GPU', 'GPU', 'GPU', 'GPU']);
	assert.equal(await ana.page.textContent('#quality-legend-codec'),
		'HEVC (stronger) compression is enabled');
	assert.ok(await ana.page.$$eval('#quality-legend p', (lines) => lines.every((line) =>
		line.scrollWidth <= line.clientWidth && line.getClientRects().length === 1)));
	// Switched off, it names HEVC as off, and AV1 once 1440p60 is in use.
	await ana.page.keyboard.press('Escape');
	await ana.page.click('#room-settings');
	await ana.page.click('#settings-strong');
	await ana.page.click('#settings-done');
	const codecLine = (text) => ana.page.waitForFunction((line) =>
		document.getElementById('quality-legend-codec').textContent === line, text);
	await ana.page.click('#tool-quality');
	await codecLine('Limited to H.264 compression (HEVC toggled off)');
	await ana.page.keyboard.press('Escape');
	await pickQuality(ana.page, '1440p · 60 fps');
	await ana.page.click('#tool-quality');
	await codecLine('Limited to H.264 compression (AV1 toggled off)');
});

scene('a viewer that cannot play HEVC gets H.264 for everyone while it watches, and is named',
	async () => {
		// Ben's browser is this one as it is: AV1, and no HEVC.
		const {ana, ben} = await sharing({sharerInit: hevcGpu, quality: '720p · 60 fps',
			viewerInit: onLinux,
			ready: async (page) => {
				await noting(page);
				await inWorker(page);
			}});
		const cy = await visit({hash: await room(ana.page, () => window.__hywtTest.room().code),
			viewport: {width: 1920, height: 1200}, init: `(${hevcPlays})();`});
		await join(cy.page, 'Cy');
		await watches(cy.page, 'Ana');
		// Both large: the full layer in H.264 for both, and the sharer told why by her badge,
		// which names Ben and the codec his browser lacks.
		await planned(ana.page, 'avc1', true, 30000);
		assert.equal((await sent(ana.page)).instead, 'hvc1');
		await ana.page.waitForSelector('.tile-plain:not([hidden])');
		await ana.page.waitForSelector('.person-plain:not([hidden])');
		assert.deepEqual(await plainBadges(ana.page), ['person', 'tile']);
		const anaNote = {lines: ['The following member is using a browser that doesn\'t support '
			+ 'HEVC:', PLAIN_COST], names: ['Ben'], buttons: 0};
		assert.deepEqual(await plainNote(ana.page), anaNote);
		assert.deepEqual(await plainNote(ana.page, 'person'), anaNote);
		assert.deepEqual(await room(ana.page, () => {
			const room = window.__hywtTest.room();
			return [room.plainCodec, room.plainFor, room.behindFor];
		}), ['HEVC', ['Ben'], []]);
		assert.deepEqual(await cannotPlay(cy.page),
			[['Ana', false, true], ['Ben', false, true], ['Cy', false, false]]);
		await showing(ben.page, 'avc1', 30000);
		await showing(cy.page, 'avc1', 30000);
		// Ben is told his browser has her screen in H.264 for everyone, with nothing to try;
		// Cy, who plays HEVC, is shown nothing.
		await lowering(ben.page, 'H.264');
		const benNote = ['This browser doesn\'t support HEVC, so it gets Ana\'s stream in H.264 '
			+ `instead, ${LOWERED_COST}`];
		assert.deepEqual(await loweredNote(ben.page), benNote);
		assert.deepEqual(await loweredNote(ben.page, true, 'person'), benNote);
		assert.deepEqual(await loweredBadges(cy.page), []);
		assert.deepEqual([(await form(ben.page)).form, (await form(cy.page)).form], [2, 1]);
		assert.ok(await pictured(ben.page, 'Ana'));
		assert.ok(await pictured(cy.page, 'Ana'));
		// His tile shrinks to the small picture's size: HEVC again within the hold.
		await ben.page.setViewportSize({width: 640, height: 480});
		await planned(ana.page, 'hvc1', false, 30000);
		await ana.page.waitForFunction(() => !document.querySelector('.plain-badge:not([hidden])'));
		await showing(cy.page, 'hvc1', 30000);
		assert.ok(await pictured(cy.page, 'Ana'));
		assert.deepEqual((await notes(ana.page)).filter((text) => !/ joined\.$/.test(text)), []);
	});

// What a person can do so that their browser plays HEVC (web/js/browser.js's `codecFix`). A
// page that calls itself Edge, or Chrome, on Windows, as each lists its brands there.
const calls = (brand) => `(() => {
	const data = {mobile: false, platform: 'Windows', brands: [{brand: '${brand}', version: '159'},
		{brand: 'Not/A)Brand', version: '8'}, {brand: 'Chromium', version: '159'}]};
	Object.defineProperty(Navigator.prototype, 'userAgentData', {configurable: true,
		get: () => data});
})();`;
const asEdge = calls('Microsoft Edge'), asChrome = calls('Google Chrome');
// The same browser saying it runs on Linux, where nothing is offered, whatever the computer
// these tests run on.
const onLinux = `(() => {
	Object.defineProperty(NavigatorUAData.prototype, 'platform', {configurable: true,
		get: () => 'Linux'});
})();`;
// A graphics card that decodes video. This Chromium has none, so what is asked of the card
// alone is answered as it would be of the browser.
const gpuDecodes = `(() => {
	const real = VideoDecoder.isConfigSupported.bind(VideoDecoder);
	VideoDecoder.isConfigSupported = (config) => real(
		config.hardwareAcceleration === 'prefer-hardware'
			? Object.assign({}, config, {hardwareAcceleration: 'no-preference'}) : config);
})();`;
// Keeps what the page copies, in place of the clipboard a headless page may not write.
const copying = `(() => {
	navigator.clipboard.writeText = async (text) => { window.__hywtCopied = text; };
})();`;
const fixOf = (page) => page.evaluate(async () => (await import('/js/browser.js')).codecHelp);
const GET_HEVC = 'Edge cannot play HEVC video on this PC until Microsoft\'s HEVC Video Extensions '
	+ 'are installed. Until then, a stream sent as HEVC automatically comes to you as H.264 '
	+ 'instead, which requires about twice the bandwidth.';
const GPU_OFF = 'Graphics acceleration looks to be off in this browser, so it cannot use your '
	+ 'graphics card for video. Your processor does the work instead, and HEVC video cannot play '
	+ 'at all.';
const STORE = 'ms-windows-store://pdp/?ProductId=9N4WGH0Z6VHQ';
const shown = (page) => page.$$eval('#lobby .notice:not([hidden])', (nodes) =>
	nodes.map((node) => node.id));

scene('Edge on Windows without the HEVC extensions is offered them in the lobby, by a link that '
	+ 'opens the Store, until the person says not again', async () => {
	const ben = await visit({init: `${asEdge}\n${gpuDecodes}`});
	await ben.page.waitForSelector('#lobby-get-hevc:not([hidden])');
	assert.deepEqual(await shown(ben.page), ['lobby-get-hevc']);
	assert.equal(await ben.page.textContent('#lobby-get-hevc p'), GET_HEVC);
	assert.equal(await ben.page.getAttribute('#lobby-hevc-store', 'href'), STORE);
	assert.equal(await ben.page.textContent('#lobby-hevc-store'), 'Open the Microsoft Store');
	// They are free, and the Store's button is the notice's only link: nothing to buy.
	assert.equal(await ben.page.textContent('#lobby-get-hevc .notice-fine'),
		'They are free from the Microsoft Store. Restart Edge once they are installed.');
	assert.deepEqual(await ben.page.$$eval('#lobby-get-hevc a', (links) =>
		links.map((link) => link.id)), ['lobby-hevc-store']);
	// The words fit the card, and the button is one a pointer can hit.
	assert.ok(await ben.page.$eval('#lobby-get-hevc', (notice) =>
		notice.scrollWidth <= notice.clientWidth));
	const box = await ben.page.locator('#lobby-hevc-store').boundingBox();
	assert.ok(box.height >= 30 && box.width > 150, JSON.stringify(box));
	// Put away, it stays away on the next visit, though the browser is as it was.
	await ben.page.click('#lobby-get-hevc .notice-hide');
	assert.deepEqual(await shown(ben.page), []);
	await ben.page.reload();
	await ben.page.waitForSelector('#lobby:not([hidden])');
	assert.equal(await fixOf(ben.page), 'hevc');
	assert.deepEqual(await shown(ben.page), []);
});

scene('a browser that plays HEVC, one that nothing would teach it, and one that is no desktop\'s '
	+ 'are offered nothing', async () => {
	// Edge with the extensions; Chrome, which asks the graphics card itself; and this Chromium
	// as it is, on Linux.
	for (const init of [`${asEdge}\n${gpuDecodes}\n(${hevcPlays})();`, `${asChrome}\n${gpuDecodes}`,
		onLinux]) {
		const page = (await visit({init})).page;
		await page.waitForSelector('#lobby:not([hidden])');
		assert.equal(await fixOf(page), '');
		assert.deepEqual(await shown(page), []);
	}
});

scene('a desktop browser whose graphics card decodes no video is told where the switch is',
	async () => {
		for (const [init, address] of [[asEdge, 'edge://settings/system'],
			[asChrome, 'chrome://settings/system']]) {
			const page = (await visit({init: `${init}\n${copying}`})).page;
			await page.waitForSelector('#lobby-gpu-off:not([hidden])');
			// The extensions would change nothing until the switch is on, so Edge is told of
			// the switch alone.
			assert.deepEqual(await shown(page), ['lobby-gpu-off']);
			assert.equal(await page.textContent('#lobby-gpu-off p'), GPU_OFF);
			assert.equal(await page.textContent('#lobby-gpu-off .notice-fine'), `To turn it on, open `
				+ `${address} in a new tab, switch on "Use graphics acceleration when available", `
				+ 'and restart the browser.');
			await page.click('#lobby-gpu-copy');
			await page.waitForFunction(() => !!window.__hywtCopied);
			assert.equal(await page.evaluate(() => window.__hywtCopied), address);
			assert.deepEqual(await toasts(page), ['Address copied. Paste it into a new tab.']);
			await page.click('#lobby-gpu-off .notice-hide');
			assert.deepEqual(await shown(page), []);
		}
	});

scene('in the room, Edge that cannot play an HEVC stream is offered the extensions by its badge',
	async () => {
		const {ana, ben} = await sharing({sharerInit: hevcGpu, quality: '720p · 60 fps',
			viewerInit: `${asEdge}\n${gpuDecodes}`, ready: inWorker});
		// Cy's Chrome has graphics acceleration off: told of the switch, with nothing to press.
		const cy = await visit({hash: await room(ana.page, () => window.__hywtTest.room().code),
			viewport: {width: 1920, height: 1200}, init: asChrome});
		await join(cy.page, 'Cy');
		await watches(cy.page, 'Ana');
		await planned(ana.page, 'avc1', true, 30000);
		await lowering(ben.page, 'H.264');
		await lowering(cy.page, 'H.264');
		const why = 'This browser doesn\'t support HEVC, so it gets Ana\'s stream in H.264 '
			+ `instead, ${LOWERED_COST}`;
		const benNote = [why, 'Edge can play HEVC once Microsoft\'s HEVC Video Extensions are '
			+ 'installed and Edge is restarted.', ['Open the Microsoft Store']];
		assert.deepEqual(await loweredNote(ben.page, true, 'person'), benNote);
		assert.deepEqual(await loweredNote(cy.page), [why, 'It can play HEVC once "Use graphics '
			+ 'acceleration when available" is switched on in its settings.']);
		// The button follows the Store's link, as the lobby's does, and the note closes.
		await ben.page.evaluate(() => {
			window.HTMLAnchorElement.prototype.click = function click() {
				window.__hywtOpened = this.href;
			};
		});
		assert.deepEqual(await loweredNote(ben.page, false), benNote);
		await ben.page.click('#tip button');
		await ben.page.waitForSelector('#tip', {state: 'hidden'});
		assert.equal(await ben.page.evaluate(() => window.__hywtOpened), STORE);
		assert.ok(await pictured(ben.page, 'Ana'));
	});
