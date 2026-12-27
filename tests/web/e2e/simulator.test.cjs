// The simulator the balancing tests run on, held to real pages: the same rooms are played in real
// browsers through the real server and in the simulator (`simulated.mjs`), and everyone must end
// up watching through the same person, in the same codec. The balancing's numbers come from
// thousands of simulated rooms, so they are worth what the simulated viewers are: until Dec 24
// those who lost their source together asked one after another, each on the reports the one before
// it had changed, where real ones all ask within milliseconds on the same reports. Run with
// `npm run test:e2e`.

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const {after, before, test} = require('node:test');
const {
	create, join, launch, person, pickQuality, room, sleep, startServer,
} = require('./helpers.cjs');

let server, browser;
before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

// Stands in for the picker with a 1280x720 picture that changes a few times a second, so eight
// pages on one machine keep up with it and nobody is moved for being late.
const fakeScreen = () => {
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
			pen.fillStyle = `hsl(${(step * 25) % 360} 80% 55%)`;
			pen.fillRect((step * 40) % 1280, 200, 160, 160);
		}, 400);
		return new MediaStream([canvas.captureStream(60).getVideoTracks()[0]]);
	};
};
// Draws the page a few times a second instead of sixty, for the same reason.
const calm = () => {
	const next = window.requestAnimationFrame.bind(window);
	window.requestAnimationFrame = (work) => setTimeout(() => next(work), 150);
	window.cancelAnimationFrame = (id) => clearTimeout(id);
};
// A browser that cannot decode AV1, as the page asks it and as a watch asks of each configuration.
const noAv1 = () => {
	const real = VideoDecoder.isConfigSupported.bind(VideoDecoder);
	VideoDecoder.isConfigSupported = (config) => (String(config.codec).startsWith('av01')
		? Promise.resolve({supported: false, config}) : real(config));
};
// What the one screen is to this page: who it comes from and in which codec, as `simulated.mjs`
// writes it, or why it does not show it yet.
const seen = (page) => room(page, () => {
	const here = window.__hywtTest.room(), [watcher] = here.streams.watchers.values();
	if (!watcher) return 'no watch';
	if (watcher.path === 'relay') return 'relay: ';
	const {stats} = watcher, from = here.members.get(watcher.peer);
	if (!watcher.live || !stats || !from) return 'waits';
	const codec = {avc1: 'h264', av01: 'av1'}[stats.codec] || stats.codec;
	return `${from.name}: ${stats.layer ? codec : 'world'}${
		stats.quality && stats.quality.converted ? '*' : ''}`;
});

// Notes on the sharer's page who came late or lost pictures, by its reports or its own channels:
// the room moves such a viewer, or whoever watches through it.
const noteLate = async () => {
	const {links} = await import('/js/engine/state.js');
	const {QUEUED, WEAK, weak} = await import('/js/engine/direct.js');
	const late = window.__late = new Set(), {members} = window.__hywtTest.room();
	const add = (id) => late.add((members.get(id) || {}).name || id);
	setInterval(() => {
		for (const link of links.values()) {
			if (link.role !== 'share') continue;
			for (const peer of link.peers.values()) {
				if (weak(peer, performance.now())) add(peer.id);
				for (const [at, entry] of (peer.tree || []).entries()) {
					if (entry[3] & WEAK || entry[4] & QUEUED) add(at ? entry[0] : peer.id);
				}
			}
		}
	}, 250);
};

// Plays `scene` both ways. `people` are who joins and what each is: one who saves their upload
// (`saver`), who converts (`converts`), or whose browser has no AV1 (`plain`). Each step comes
// `after` so many seconds. At a `look` the real room has HOLD_MS more to come to what the
// simulator says, and must still be so a moment later. Where the simulator has several answers
// (`together`), the room must keep to one of them from look to look. The simulated viewers keep
// up and measure alike, and real pages on a machine with other work now and then do not: one play
// in about 16 on GitHub's machines gave a seat to someone else. So a room that came to something
// else is played again, up to PLAYS times in all. A simulator that is wrong is wrong each time.
const HOLD_MS = 15000, STILL_MS = 2000, PLAYS = 3;
const plays = async (scene) => {
	const answers = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'simulated.mjs'),
		JSON.stringify(scene)], {encoding: 'utf8'}));
	for (let tries = 1; ; tries++) {
		const {real, expected, at, late} = await played(scene, answers);
		if (!expected) return real;
		const when = `look ${at + 1} of play ${tries}, ${
			late.length ? `with ${late.join(', ')} late` : 'with nobody late'}`;
		if (tries === PLAYS) assert.deepEqual(real, expected, when);
		console.log(`${when}: ${JSON.stringify(real)}, not ${JSON.stringify(expected)}`);
	}
};
// One play in real pages: what was seen at the last look (`real`), or at the first that was in none
// of `answers` (`at`), with one that was `expected`, and who was late.
const played = async (scene, answers) => {
	const pages = new Map();
	const load = async (name, url) => {
		const {plain, converts} = scene.people[name] || {};
		const visitor = await person(browser, url, {viewport: {width: 1440, height: 900},
			init: `(${fakeScreen})(); (${calm})(); ${plain ? `(${noAv1})();` : ''}
				window.__hywtMediaConvert = ${!!converts};`});
		pages.set(name, visitor);
		return visitor.page;
	};
	try {
		const sharer = await load(scene.sharer, server.url);
		const code = await create(sharer, scene.sharer), here = new Set();
		await pickQuality(sharer, '720p · 60 fps');
		await room(sharer, `window.__hywtTest.room().setStrongCompression(${!!scene.strong})`);
		// Every page is open before the clock starts: opening one is the heavy part.
		for (const name of Object.keys(scene.people)) await load(name, `${server.url}#${code}`);
		await sharer.click('#tool-screen');
		await sharer.evaluate(noteLate);
		const look = async () => {
			const names = [...here], now = await Promise.all(names.map((name) =>
				seen(pages.get(name).page)));
			return Object.fromEntries(names.map((name, at) => [name, now[at]]));
		};
		const same = (one, other) => Object.keys(one).every((name) => one[name] === other[name]);
		let due = Date.now(), looks = 0, seenLast = null;
		for (const {after: wait, act, name} of scene.steps) {
			due += wait * 1000;
			await sleep(Math.max(0, due - Date.now()));
			const page = name && pages.get(name).page;
			if (act === 'join') {
				assert.equal(await join(page, name), '');
				if (scene.people[name].saver) {
					await room(page, () => window.__hywtTest.room().setBandwidthSaver(true));
				}
				here.add(name);
			} else if (act === 'leave') {
				await page.click('#room-leave');
				here.delete(name);
			} else if (act === 'relay') {
				// Its direct route gives up, as one that failed does.
				await room(page, () => {
					const [watcher] = window.__hywtTest.room().streams.watchers.values();
					watcher.endWatch();
					watcher.toRelay(performance.now());
				});
			} else {
				const until = Date.now() + HOLD_MS, at = looks++;
				let real = null, fits = [];
				while (!fits.length && Date.now() < until) {
					if (real) await sleep(250);
					real = await look();
					fits = answers.filter((answer) => same(real, answer[at]));
					if (!fits.length) continue;
					await sleep(STILL_MS);
					const still = await look();
					if (!same(real, still)) fits = [];
					real = still;
				}
				if (!fits.length) {
					return {real, expected: answers[0][at], at,
						late: await sharer.evaluate(() => [...window.__late])};
				}
				answers = fits;
				seenLast = real;
				due = Math.max(due, Date.now() - STILL_MS);
			}
		}
		assert.deepEqual([...pages.values()].flatMap(({errors}) => errors), [], 'no page threw');
		return {real: seenLast};
	} finally {
		await Promise.all([...pages.values()].map((visitor) => visitor.close()));
	}
};
const joins = (names, after) => names.map((name) => ({after, act: 'join', name}));

test('friends who leave: the viewers they passed the stream on to go where the simulator puts them',
	async () => {
		await plays({sharer: 'Ana',
			people: {Ben: {}, Cy: {}, Dee: {}, Eli: {}, Fay: {}, Gus: {}, Hal: {}},
			// Ben passes the stream on to two others, and so does Cy.
			together: ['Eli', 'Fay', 'Gus', 'Hal'],
			steps: [...joins(['Ben', 'Cy', 'Dee', 'Eli', 'Fay', 'Gus', 'Hal'], 2),
				{after: 4, act: 'look'}, {after: 1, act: 'leave', name: 'Ben'}, {after: 8, act: 'look'},
				{after: 1, act: 'leave', name: 'Cy'}, {after: 8, act: 'look'}]});
	});

test('a converter back from the relay: the room keeps AV1, as in the simulator', async () => {
	// Amy and Al save their upload in two of the seats. Without the wait of joins.js's `pairing`,
	// Pat and Peg took the last two, Gia came back below them on the small picture, where it
	// could convert nothing, and the whole room was in H.264 from then on.
	const last = await plays({sharer: 'Ana', strong: true, together: ['Pat', 'Peg'],
		people: {Amy: {saver: true}, Al: {saver: true}, Gia: {converts: true}, Pat: {plain: true},
			Peg: {plain: true}},
		steps: [...joins(['Amy', 'Al', 'Gia', 'Pat', 'Peg'], 2), {after: 6, act: 'look'},
			{after: 1, act: 'relay', name: 'Gia'}, {after: 5, act: 'look'}, {after: 25, act: 'look'}]});
	for (const name of ['Amy', 'Al', 'Gia']) assert.match(last[name], /: av1$/, name);
	for (const name of ['Pat', 'Peg']) assert.match(last[name], /: h264\*$/, name);
});
