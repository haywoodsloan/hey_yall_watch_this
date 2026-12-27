// Converters, in real browsers: a viewer that re-encodes the sharer's AV1 for one whose browser
// cannot play it, so the share stays AV1 for everyone else, and the whole room in H.264 as soon
// as nobody can convert. The pages convert with the browser's software coders
// (`__hywtMediaConvert = true`: this machine has no GPU; a real page converts only on one).
// Its own server and browser, as the compression tests have. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	create, join, launch, person, pickQuality, pictured, pooled, room, sleep, startServer, watches,
	watching,
} = require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		const errors = open.flatMap((visitor) => visitor.errors);
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		assert.deepEqual(errors, [], 'no page threw');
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

// Stands in for the picker with a 1280x720 canvas at 30 frames a second: shapes moving over a
// gradient, which every codec here keeps up with in software.
const fakeScreen = () => {
	navigator.mediaDevices.getDisplayMedia = async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 1280;
		canvas.height = 720;
		const pen = canvas.getContext('2d');
		let step = 0;
		setInterval(() => {
			step++;
			const shade = pen.createLinearGradient(0, 0, 1280, 720);
			shade.addColorStop(0, '#203050');
			shade.addColorStop(1, '#507030');
			pen.fillStyle = shade;
			pen.fillRect(0, 0, 1280, 720);
			for (let shape = 0; shape < 5; shape++) {
				pen.fillStyle = `hsl(${(step * 5 + shape * 70) % 360} 80% 55%)`;
				pen.fillRect((step * (4 + shape * 2) + shape * 240) % 1280,
					120 + shape * 110, 90, 70);
			}
		}, 33);
		return new MediaStream([canvas.captureStream(30).getVideoTracks()[0]]);
	};
};
// A browser that cannot decode AV1, as the page asks it and as a watch asks of each
// configuration; it never converts either.
const noAv1 = () => {
	window.__hywtMediaConvert = false;
	const real = VideoDecoder.isConfigSupported.bind(VideoDecoder);
	VideoDecoder.isConfigSupported = (config) => (String(config.codec).startsWith('av01')
		? Promise.resolve({supported: false, config}) : real(config));
};
const converter = 'window.__hywtMediaConvert = true;';
// A small screen that hardly moves: a share that costs this machine next to nothing.
const still = () => {
	navigator.mediaDevices.getDisplayMedia = async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 640;
		canvas.height = 360;
		const pen = canvas.getContext('2d');
		let step = 0;
		setInterval(() => {
			pen.fillStyle = `hsl(${step++ * 20 % 360} 60% 40%)`;
			pen.fillRect(0, 0, 640, 360);
		}, 500);
		return new MediaStream([canvas.captureStream(5).getVideoTracks()[0]]);
	};
};
const large = {width: 1920, height: 1200};
const me = (page) => room(page, () => window.__hywtTest.room().me);
// The sharer's screen share: its full layer's plan as its stats say it.
const sent = (page) => room(page, () => {
	const share = window.__hywtTest.room().streams.shares.get('screen');
	return share && share.stats ? share.stats.quality : null;
});
// The one watch on a viewer's page, as its stats say it.
const seen = (page) => page.evaluate(() => {
	const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
	const stats = watcher && watcher.stats;
	return stats ? {codec: stats.codec, layer: stats.layer, frames: stats.frames, path: watcher.path,
		peer: watcher.peer, quality: stats.quality} : null;
});
// Waits until the viewer's watch shows the full layer in `codec`.
const showing = (page, codec, timeout = 30000) => page.waitForFunction((wanted) => {
	const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
	return !!watcher && watcher.live && watcher.stats.layer === 1
		&& watcher.stats.codec === wanted;
}, codec, {timeout});
// Waits until the sharer's full layer is planned in `codec`, held to H.264 (`plain`) or not.
const planned = (page, codec, plain, timeout = 30000) => page.waitForFunction(([wanted, held]) => {
	const share = window.__hywtTest.room().streams.shares.get('screen');
	return !!share.stats && share.stats.quality.codec === wanted
		&& share.stats.quality.plain === held;
}, [codec, plain], {timeout});
// Waits until the viewer's full layer is H.264 another viewer converted (`on`), or is not.
const converted = (page, on, timeout = 30000) => page.waitForFunction((wanted) => {
	const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
	return !!watcher && watcher.live && watcher.stats.layer === 1
		&& watcher.stats.codec === 'avc1' && watcher.stats.quality.converted === wanted;
}, on, {timeout});
const moving = async (page, name) => {
	const then = await watching(page, name);
	await sleep(2000);
	const now = await watching(page, name);
	return now.live && now.frames > then.frames + 10;
};

scene('a viewer that cannot play AV1 gets H.264 from another viewer, and the share stays AV1',
	async () => {
		const ana = await visit({init: `(${fakeScreen})();`});
		const code = await create(ana.page, 'Ana');
		// 720p60: a full layer the world layer does not already carry, so worth converting.
		await pickQuality(ana.page, '720p · 60 fps');
		await room(ana.page, () => window.__hywtTest.room().setStrongCompression(true));
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code, viewport: large, init: converter});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		await showing(ben.page, 'av01');
		const benId = await me(ben.page);
		// Ben's report tells Ana's page his computer converts.
		await sleep(2500);
		// Cy's browser cannot play AV1: Ana's page sends it to watch through Ben, who converts.
		const cy = await visit({hash: code, viewport: large, init: `(${noAv1})();`});
		await join(cy.page, 'Cy');
		await watches(cy.page, 'Ana', 'screen', 'forwarded');
		const cyId = await me(cy.page);
		await converted(cy.page, true);
		assert.equal((await seen(cy.page)).peer, benId, 'Cy watches through Ben');
		assert.ok(await pictured(cy.page, 'Ana'));
		assert.ok(await moving(cy.page, 'Ana'), 'the converted picture keeps moving');
		// Ben still has AV1, and says what he converts.
		const through = await seen(ben.page);
		assert.equal(through.codec, 'av01');
		const {converts} = through.quality;
		assert.ok(converts, 'Ben converts');
		assert.deepEqual([converts.width, converts.height, converts.codec.slice(0, 4),
			converts.viewers], [1280, 720, 'avc1', 1]);
		assert.ok(converts.made > 30, `made ${converts.made} pictures`);
		// The share was never turned to H.264, and its page knows who is covered.
		const share = await sent(ana.page);
		assert.deepEqual([share.codec, share.strong, share.plain, share.absorb],
			['av01', true, false, true]);
		assert.deepEqual(share.covered, [cyId]);
		assert.deepEqual(await room(ana.page, () => window.__hywtTest.room().plainFor), [],
			'nobody holds the room to H.264');
		// Cy's own badge names the codec he gets and says why; nobody else is shown one.
		await cy.page.waitForSelector('.tile-lowered:not([hidden])');
		assert.equal(await cy.page.textContent('.tile-lowered:not([hidden])'), 'H.264');
		await cy.page.hover('.tile-lowered:not([hidden])');
		await cy.page.waitForSelector('#tip:not([hidden])');
		assert.deepEqual(await cy.page.$$eval('#tip p', (nodes) =>
			nodes.map((node) => node.textContent)), ['This browser doesn\'t support AV1, so '
			+ 'another viewer\'s computer is converting Ana\'s stream to H.264 for it. Everyone '
			+ 'else still gets AV1.']);
		assert.equal(await cy.page.$$eval('#tip button', (nodes) => nodes.length), 0);
		await cy.page.mouse.move(0, 0);
		for (const {page} of [ana, ben]) {
			assert.equal(await page.$$eval('.lowered-badge:not([hidden]), .plain-badge:not([hidden])',
				(nodes) => nodes.length), 0);
		}
		// Ben turns his bandwidth saver on: he passes nothing on, nobody else converts, and the
		// whole room drops to H.264, as before converters.
		await room(ben.page, () => window.__hywtTest.room().setBandwidthSaver(true));
		await planned(ana.page, 'avc1', true);
		await converted(cy.page, false);
		await showing(ben.page, 'avc1');
		assert.ok(await moving(cy.page, 'Ana'));
		assert.deepEqual(await room(ana.page, () => window.__hywtTest.room().plainFor), ['Cy']);
		// He turns it off again: once he offers, Cy is moved back under him and AV1 returns.
		await room(ben.page, () => window.__hywtTest.room().setBandwidthSaver(false));
		await planned(ana.page, 'av01', false, 60000);
		await showing(ben.page, 'av01');
		await converted(cy.page, true);
		assert.ok(await moving(cy.page, 'Ana'));
		assert.deepEqual((await sent(ana.page)).covered, [cyId]);
	});

scene('a share that starts in a full room never leaves AV1 for a viewer that cannot play it',
	async () => {
		const ana = await visit({init: `(${fakeScreen})();`});
		const code = await create(ana.page, 'Ana');
		await pickQuality(ana.page, '720p · 60 fps');
		await room(ana.page, () => window.__hywtTest.room().setStrongCompression(true));
		// Cy, who needs H.264, asks as early as Ben, before Ben's page can say that it converts.
		const cy = await visit({hash: code, viewport: large, init: `(${noAv1})();`});
		await join(cy.page, 'Cy');
		const ben = await visit({hash: code, viewport: large, init: converter});
		await join(ben.page, 'Ben');
		await sleep(1000);
		// What the share is planned in, and whom Cy watches through, whenever either changes.
		await room(ana.page, () => {
			window.__plans = [];
			setInterval(() => {
				const share = window.__hywtTest.room().streams.shares.get('screen');
				const quality = share && share.stats && share.stats.quality;
				const now = quality && quality.codec ? quality.codec : '';
				if (now && window.__plans.at(-1) !== now) window.__plans.push(now);
			}, 50);
		});
		await room(cy.page, () => {
			window.__sources = [];
			setInterval(() => {
				const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
				if (!watcher || !watcher.live) return;
				const now = watcher.path === 'forwarded' ? watcher.peer : watcher.path;
				if (window.__sources.at(-1) !== now) window.__sources.push(now);
			}, 50);
		});
		await ana.page.click('#tool-screen');
		await converted(cy.page, true);
		await sleep(3000);
		assert.deepEqual(await ana.page.evaluate(() => window.__plans), ['av01']);
		assert.deepEqual(await cy.page.evaluate(() => window.__sources), [await me(ben.page)]);
	});

scene('a converter goes on converting while its own page shows nothing', async () => {
	const ana = await visit({init: `(${fakeScreen})();`});
	const code = await create(ana.page, 'Ana');
	await pickQuality(ana.page, '720p · 60 fps');
	await room(ana.page, () => window.__hywtTest.room().setStrongCompression(true));
	await ana.page.click('#tool-screen');
	// Ben's decoders lend out four pictures at a time and stop until one comes back, as a
	// GPU's do: a picture his page never shows is one it never gives back.
	const ben = await visit({hash: code, viewport: large, init: `(${pooled})(4);\n${converter}`,
		rough: ['freeze']});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	await showing(ben.page, 'av01');
	await sleep(2500);
	const cy = await visit({hash: code, viewport: large, init: `(${noAv1})();`});
	await join(cy.page, 'Cy');
	await watches(cy.page, 'Ana', 'screen', 'forwarded');
	const cyId = await me(cy.page);
	await converted(cy.page, true);
	assert.ok(await moving(cy.page, 'Ana'));
	// Ben's page stops showing pictures, as a tab behind another does (a hidden page gets no
	// display frames). The conversion decodes the stream for itself, so Cy's picture goes on.
	await room(ben.page, () => { window.__hywtTest.room().show = () => {}; });
	await sleep(6000);
	const then = (await seen(ben.page)).quality.converts;
	assert.ok(then, 'Ben still converts');
	assert.ok(await moving(cy.page, 'Ana'), 'the converted picture keeps moving');
	const now = (await seen(ben.page)).quality.converts;
	assert.ok(now && now.made > then.made + 30, 'Ben goes on making pictures');
	const mine = await seen(cy.page);
	assert.deepEqual([mine.codec, mine.quality.converted], ['avc1', true]);
	const share = await sent(ana.page);
	assert.deepEqual([share.codec, share.plain, share.covered], ['av01', false, [cyId]]);
	assert.deepEqual(await room(ana.page, () => window.__hywtTest.room().plainFor), []);
});

scene('a viewer whose converter drops to the relay waits on the small picture, and the share '
	+ 'stays AV1', async () => {
	const ana = await visit({init: `(${fakeScreen})();`});
	const code = await create(ana.page, 'Ana');
	await pickQuality(ana.page, '720p · 60 fps');
	await room(ana.page, () => window.__hywtTest.room().setStrongCompression(true));
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code, viewport: large, init: converter});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	await showing(ben.page, 'av01');
	const benId = await me(ben.page), anaId = await me(ana.page);
	await sleep(2500);
	const cy = await visit({hash: code, viewport: large, init: `(${noAv1})();`});
	await join(cy.page, 'Cy');
	await watches(cy.page, 'Ana', 'screen', 'forwarded');
	await converted(cy.page, true);
	assert.equal((await seen(cy.page)).peer, benId);
	// Ana's page has seen Ben's conversion reach Cy: what Cy waits on is that it had one.
	await ana.page.waitForFunction((id) => {
		const share = window.__hywtTest.room().streams.shares.get('screen');
		return !!share.stats && share.stats.quality.covered.includes(id);
	}, await me(cy.page), {timeout: 15000});
	// Ben's watch gives its direct route up, as it does when that route fails: he goes to the
	// relay for the ten seconds until his first try to come back, and Cy loses his source.
	await ben.page.evaluate(() => {
		const [watcher] = window.__hywtTest.room().streams.watchers.values();
		watcher.endWatch();
		watcher.toRelay(performance.now());
	});
	await watches(ben.page, 'Ana', 'screen', 'relay');
	// Cy waits as Ana's own direct viewer, on the world layer, and is told why.
	await cy.page.waitForFunction((sharer) => {
		const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
		return !!watcher && watcher.live && watcher.peer === sharer && watcher.stats.layer === 0;
	}, anaId, {timeout: 15000});
	// The badge says H.264 for Ben's copy until the page next looks at it.
	await cy.page.waitForFunction(() => {
		const badge = document.querySelector('.tile-lowered:not([hidden])');
		return !!badge && badge.textContent === '720p';
	}, null, {timeout: 5000});
	await cy.page.hover('.tile-lowered:not([hidden])');
	await cy.page.waitForSelector('#tip:not([hidden])');
	assert.deepEqual(await cy.page.$$eval('#tip p', (nodes) =>
		nodes.map((node) => node.textContent)), ['The computer that was converting Ana\'s stream '
		+ 'for this browser has stopped for a moment, so it is showing at 720p. A higher quality '
		+ 'will come back by itself within a few seconds.']);
	assert.equal(await cy.page.$$eval('#tip button', (nodes) => nodes.length), 0);
	await cy.page.mouse.move(0, 0);
	// Until Ben is back and converting for Cy again, the share is never turned to H.264.
	const plans = [];
	const back = converted(cy.page, true, 40000).then(() => true);
	let done = false;
	back.then(() => { done = true; }, () => { done = true; });
	while (!done) {
		const share = await sent(ana.page);
		plans.push(share ? `${share.codec}${share.plain ? ' held' : ''}` : 'none');
		await sleep(250);
	}
	assert.ok(await back);
	assert.deepEqual([...new Set(plans)], ['av01'], 'AV1 throughout');
	assert.equal((await seen(cy.page)).peer, benId, 'Cy watches through Ben again');
	assert.equal((await watching(ben.page, 'Ana')).path, 'direct', 'Ben is back');
	assert.ok(await moving(cy.page, 'Ana'));
	await cy.page.waitForSelector('.tile-lowered:not([hidden])');
	assert.equal(await cy.page.textContent('.tile-lowered:not([hidden])'), 'H.264');
});

scene('a viewer that shares a screen too is passed over for one whose GPU has nothing to do',
	async () => {
		const ana = await visit({init: `(${fakeScreen})();`});
		const code = await create(ana.page, 'Ana');
		await pickQuality(ana.page, '720p · 60 fps');
		await room(ana.page, () => window.__hywtTest.room().setStrongCompression(true));
		await ana.page.click('#tool-screen');
		// Wide enough that each of two screens is drawn large.
		const wide = {width: 2600, height: 1400};
		const ben = await visit({hash: code, viewport: wide, init: `${converter}(${still})();`});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		const dee = await visit({hash: code, viewport: wide, init: converter});
		await join(dee.page, 'Dee');
		await watches(dee.page, 'Ana', 'screen', 'direct');
		// Both could convert, and Ben came first; but he starts a share of his own.
		await ben.page.click('#tool-screen');
		await watches(dee.page, 'Ben', 'screen', 'direct');
		const [benId, deeId, anaId] = [await me(ben.page), await me(dee.page), await me(ana.page)];
		await showing(dee.page, 'av01');
		await sleep(2500);
		// What their reports say of their GPUs, as Ana's page reads it.
		const work = await room(ana.page, async () => {
			const {links} = await import('/js/engine/state.js');
			const {entryWork} = await import('/js/engine/direct.js');
			const share = window.__hywtTest.room().streams.shares.get('screen');
			return [...links.get(share.link).peers.values()].map(({id, tree}) =>
				[id, entryWork(tree[0])]);
		});
		assert.ok(new Map(work).get(benId) > 0, `Ben's own screen counts: ${JSON.stringify(work)}`);
		assert.equal(new Map(work).get(deeId), 0);
		const cy = await visit({hash: code, viewport: wide, init: `(${noAv1})();`});
		await join(cy.page, 'Cy');
		await cy.page.waitForFunction((id) => {
			const watcher = window.__hywtTest.room().streams.watchers.get(`${id}:screen`);
			return !!watcher && watcher.live && watcher.stats.layer === 1
				&& watcher.stats.quality.converted === true;
		}, anaId);
		assert.equal((await watching(cy.page, 'Ana')).peer, deeId, 'Cy watches Ana through Dee');
		assert.equal((await sent(ana.page)).codec, 'av01');
		// Ana's page has told Ben's whose GPU it put to work, so that his would ask another first.
		const told = await ben.page.evaluate(async (sharer) => {
			const {links} = await import('/js/engine/state.js');
			const share = window.__hywtTest.room().streams.shares.get('screen');
			return [...links.get(share.link).screens.get(sharer).works];
		}, anaId);
		assert.deepEqual(told, [[deeId, 1280 * 720 * 60]]);
	});
