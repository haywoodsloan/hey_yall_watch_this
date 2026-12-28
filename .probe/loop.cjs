// Repeats "a sharer changes the quality while sharing" as the test does, noting what the browser's
// capture said, until HYWT_LOOP_MS is up. A stuck change prints everything known about it.
const {create, join, launch, person, pickQuality, startServer, watches, sleep} =
	require('../tests/web/e2e/helpers.cjs');
const LOOP_MS = Number(process.env.HYWT_LOOP_MS || 60000);
const PER_BROWSER = Number(process.env.HYWT_PER_BROWSER || 25);
const CHANGE_MS = 7000;
const rough = ['freeze', 'start', 'errors', 'unopened'];

const watchCapture = () => {
	const log = window.__log = [];
	let ids = 0;
	const names = new WeakMap();
	const name = (track) => {
		if (!names.has(track)) names.set(track, `t${++ids}`);
		return names.get(track);
	};
	const look = (track) => {
		const s = track.getSettings(), st = track.stats;
		return [name(track), track.readyState, track.muted ? 'muted' : 'on', `${s.width}x${s.height}@${s.frameRate}`,
			st ? `${st.totalFrames}/${st.deliveredFrames}/${st.discardedFrames}` : ''].join(' ');
	};
	const say = window.__say = (...what) => log.push([Math.round(performance.now()), ...what].join(' '));
	window.__look = look;
	const media = MediaStreamTrack.prototype;
	const wrap = (key, before, after) => {
		const was = media[key];
		media[key] = function (...args) {
			if (this.kind !== 'video') return was.apply(this, args);
			before(this, args);
			const out = was.apply(this, args);
			after(this, out, args);
			return out;
		};
	};
	const hear = (track) => {
		for (const type of ['mute', 'unmute', 'ended']) track.addEventListener(type, () => say('event', type, look(track)));
	};
	wrap('clone', () => {}, (track, out) => { say('clone', look(track), '->', look(out)); hear(out); });
	wrap('stop', (track) => say('stop', look(track)), () => {});
	wrap('applyConstraints', (track, args) => say('apply', look(track), JSON.stringify(args[0].width.ideal)),
		(track, out) => out.then(() => say('applied', look(track)), (e) => say('refused', e.name, e.message, look(track))));
	const get = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
	navigator.mediaDevices.getDisplayMedia = async (what) => {
		say('getDisplayMedia');
		const stream = await get(what), track = stream.getVideoTracks()[0];
		say('got', look(track));
		hear(track);
		window.__track = track;
		return stream;
	};
	const post = Worker.prototype.postMessage;
	Worker.prototype.postMessage = function (message, ...rest) {
		if (message && ['track', 'quality', 'start'].includes(message.type)) {
			say('worker', message.type, message.rung ?? '', message.box ? message.box.width : '');
		}
		return post.call(this, message, ...rest);
	};
};
// What a stuck page's capture does now: whether the track, a new clone of it, and the preview give
// pictures, and whether each of three ways out brings them back.
const examine = async () => {
	const wait = (ms) => new Promise((done) => setTimeout(done, ms, 'late'));
	const room = window.__hywtTest.room(), share = room.streams.shares.get('screen');
	const {el} = room.captures.get('screen'), track = window.__track, look = window.__look;
	const links = await import('/js/engine/state.js').then((m) => m.links);
	const link = links.get(share.link);
	const count = async (on, ms = 1500) => {
		let clone;
		try {
			clone = on.clone();
			const reader = new MediaStreamTrackProcessor({track: clone}).readable.getReader();
			let n = 0, size = '';
			(async () => { for (;;) { const {done, value} = await reader.read(); if (done) return; n++; size = `${value.displayWidth}x${value.displayHeight}`; value.close(); } })();
			await wait(ms);
			return `${n} ${size}`;
		} catch (e) { return String(e); } finally { if (clone) clone.stop(); }
	};
	const seen = async () => { const from = el.getVideoPlaybackQuality().totalVideoFrames; await wait(1000); return el.getVideoPlaybackQuality().totalVideoFrames - from; };
	const out = {track: look(track), clone: link.clone ? look(link.clone) : null, preview: await seen(),
		previewSize: `${el.videoWidth}x${el.videoHeight} ${el.paused} ${el.readyState}`, state: share.stats.state, frames: share.stats.frames,
		full: share.stats.fullFrames, quality: share.stats.quality, box: link.item.box, token: link.qualityToken};
	out.trackLater = look(track);
	out.cloneLater = link.clone ? look(link.clone) : null;
	out.newClone = await count(track);
	out.cloneOfClone = link.clone ? await count(link.clone) : null;
	out.previewAfter = await seen();
	const how = await Promise.race([track.applyConstraints({width: {ideal: 1280, max: 1280}, height: {ideal: 720, max: 720}, frameRate: {ideal: 30, max: 30}}).then(() => 'ok', (e) => e.name + e.message), wait(4000)]);
	out.applyAgain = [how, look(track), await count(track), await seen()];
	return out;
};

(async () => {
	const server = await startServer({});
	const end = Date.now() + LOOP_MS, tally = {tries: 0, stuck: 0, odd: 0, applied: []};
	while (Date.now() < end) {
		const browser = process.env.HYWT_SHELL ? await require('playwright').chromium.launch({executablePath: process.env.HYWT_SHELL, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']}) : await launch();
		for (let n = 0; n < PER_BROWSER && Date.now() < end; n++) {
			let ana, ben;
			try {
				ana = await person(browser, server.url, {rough, init: watchCapture});
				const code = await create(ana.page, 'Ana');
				await pickQuality(ana.page, '540p · 30 fps');
				await ana.page.click('#tool-screen');
				ben = await person(browser, `${server.url}#${code}`, {rough, viewport: {width: 1920, height: 1200}});
				await join(ben.page, 'Ben');
				await watches(ben.page, 'Ana');
				const shown = (width) => ben.page.waitForFunction((wide) => {
					const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
					return watcher.live && watcher.stats.layer === 1 && watcher.canvas.width === wide;
				}, width, {timeout: CHANGE_MS}).then(() => true, () => false);
				if (!await shown(960)) { console.log('NOSTART', await ana.page.evaluate(() => window.__log.join('\n'))); tally.odd++; continue; }
				// A share that gets no new pictures repeats its last one twice a second, which shows as well.
				const many = () => ben.page.evaluate(() => [...window.__hywtTest.room().streams.watchers.values()][0].stats.frames);
				const from = await many(); await sleep(1500); const came = await many() - from;
				tally.shares = (tally.shares || 0) + 1; tally.fewest = Math.min(tally.fewest ?? 999, came);
				if (came < 6) { tally.starved = (tally.starved || 0) + 1; console.log('STARVED at first', came, await ana.page.evaluate(() => window.__log.join('\n'))); }
				for (const [label, width] of [['1080p · 60 fps', 1920], ['720p · 30 fps', 1280], ['540p · 30 fps', 960], ['1080p · 60 fps', 1920]]) {
					await ana.page.evaluate((to) => window.__say('PICK', to), label);
					await pickQuality(ana.page, label);
					tally.tries++;
					if (await shown(width)) continue;
					tally.stuck++;
					console.log(`STUCK ${label} n=${n}`);
					console.log(await ana.page.evaluate(() => window.__log.join('\n')));
					console.log(JSON.stringify(await Promise.race([ana.page.evaluate(examine), sleep(25000).then(() => 'examine hung')]), null, 1));
					console.log(await ana.page.evaluate(() => window.__log.slice(-14).join('\n')));
					break;
				}
			} catch (error) {
				tally.odd++;
				console.log('ODD', String(error).slice(0, 300));
			} finally {
				await Promise.all([ana, ben].filter(Boolean).map((one) => one.close().catch(() => {})));
			}
		}
		await browser.close();
		console.log(new Date().toISOString(), JSON.stringify(tally));
	}
	console.log('TALLY', JSON.stringify(tally));
	await server.stop().catch((e) => console.log('server', String(e).slice(0, 300)));
	process.exit(0);
})();
