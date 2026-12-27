// Dropped pictures and short interruptions, driven through real pages (Dec 21): a decoder or an
// encoder that fails mid-stream, a share whose relay socket is lost in a network cut, and a
// watch that asks while the room's connection is down. Its own server and browser, like the
// other files. Run with `npm run test:e2e`. Real network cuts of a few seconds to half a minute
// were measured on one machine with a second user's browser and iptables (the interrupts kit in
// the project files); these scenes stand in for their parts.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	create, fakeTabWithSound, join, launch, person, room, sleep, startServer, watches, watching,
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

// The share's worker, given a way to break its encoders (`__break`: each configured one closes
// and reports an error, as a GPU's does when it is reset) and to lose its relay socket (`__cut`:
// it closes with a code that is not a goodbye, as the relay sees a socket lost). Through
// content.js, a module only the worker loads: the worker's own file must come from the server.
const workerTap = `(() => {
	if (typeof WorkerGlobalScope === 'undefined') return;
	const Encoder = self.VideoEncoder, Socket = self.WebSocket;
	const encoders = [], sockets = [];
	self.VideoEncoder = class extends Encoder {
		constructor(init) {
			super(init);
			encoders.push({encoder: this, error: init.error});
		}
	};
	self.WebSocket = class extends Socket {
		constructor(...args) {
			super(...args);
			sockets.push(this);
		}
	};
	self.addEventListener('message', (event) => {
		const what = event.data && event.data.type;
		if (what === '__break') {
			for (const one of encoders.splice(0)) {
				if (one.encoder.state !== 'configured') continue;
				one.encoder.close();
				one.error(new DOMException('The encoder was reset.', 'EncodingError'));
			}
		} else if (what === '__cut' && sockets.length) {
			sockets[sockets.length - 1].close(4000);
		}
	});
})()`;
const tapWorker = (page) => page.route('**/js/engine/content.js', async (route) => {
	const response = await route.fetch();
	await route.fulfill({response, body: `${workerTap};\n${await response.text()}`});
});
// Posts `type` to the page's screen share's worker.
const toWorker = (page, type) => page.evaluate(async (what) => {
	const {links} = await import('/js/engine/state.js');
	const link = [...links.values()].find((each) => each.role === 'share' && !each.voice);
	link.worker.postMessage({type: what});
}, type);
// The page's screen share: its link id, state, and whether its relay socket is lost.
const sharing = (page) => page.evaluate(() => {
	const share = window.__hywtTest.room().streams.shares.get('screen');
	return {link: share.link, state: share.stats && share.stats.state,
		lost: !!(share.stats && share.stats.lost)};
});
// Keeps, every 50 ms, what this page's watch of `name`'s screen does: its link, route and the
// pictures it showed.
const record = (page, name) => page.evaluate((who) => {
	window.__rec = [];
	window.__recTimer = setInterval(() => {
		const room = window.__hywtTest.room();
		const member = [...room.members.values()].find((each) => each.name === who);
		const watcher = member && room.streams.watchers.get(`${member.id}:screen`);
		const stats = watcher && watcher.stats;
		window.__rec.push({link: watcher ? watcher.link : 0, path: watcher ? watcher.path : '',
			frames: stats ? stats.frames : 0, at: performance.now()});
	}, 50);
}, name);
// Keeps the page's screen watch's picture decoder, and later says whether it is the same one:
// a configuration again makes a new one, which waits for a keyframe.
const keepDecoder = (page) => page.evaluate(async () => {
	const {links} = await import('/js/engine/state.js');
	window.__decoder = [...links.values()].find((each) => each.role === 'watch'
		&& each.videoDecoder).videoDecoder;
});
const sameDecoder = (page) => page.evaluate(async () => {
	const {links} = await import('/js/engine/state.js');
	return [...links.values()].some((each) => each.videoDecoder === window.__decoder);
});
const recorded = (page) => page.evaluate(() => {
	clearInterval(window.__recTimer);
	return window.__rec;
});
// Waits until the watch of `name`'s screen has shown `more` pictures past `from` on the same
// link.
const shows = (page, name, from, more) => page.waitForFunction(([who, start, count]) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	const watcher = member && room.streams.watchers.get(`${member.id}:screen`);
	return !!watcher && !!watcher.stats && watcher.stats.frames >= start + count;
}, [name, from, more]);

scene('a decoder that fails mid-stream is set up again, and the watch keeps its direct route',
	async () => {
		const ana = await visit({init: `(${fakeTabWithSound})()`});
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		await sleep(1000);
		const before = await watching(ben.page, 'Ana');
		const watchLink = await room(ben.page, () =>
			[...window.__hywtTest.room().streams.watchers.values()][0].link);
		await record(ben.page, 'Ana');
		// A damaged picture: the decoder reports an error and closes, as a GPU's does when reset.
		const fed = await ben.page.evaluate(async () => {
			const {links} = await import('/js/engine/state.js');
			const link = [...links.values()].find((each) => each.role === 'watch'
				&& each.videoDecoder);
			const decoder = link.videoDecoder;
			decoder.decode(new EncodedVideoChunk({type: 'key', timestamp: 0,
				data: new Uint8Array(2000).fill(7)}));
			await new Promise((done) => { setTimeout(done, 500); });
			return {replaced: link.videoDecoder !== decoder, closed: decoder.state === 'closed'};
		});
		assert.deepEqual(fed, {replaced: true, closed: true});
		await shows(ben.page, 'Ana', before.frames, 30);
		const rows = await recorded(ben.page);
		assert.deepEqual([...new Set(rows.map((row) => `${row.link}:${row.path}`))],
			[`${watchLink}:direct`], 'the same watch, on its direct route, throughout');
	});

scene('an encoder that fails mid-share is set up again, and its viewers keep watching',
	async () => {
		const ana = await visit({init: `(${fakeTabWithSound})()`});
		await tapWorker(ana.page);
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		await sleep(1000);
		const share = await sharing(ana.page);
		const before = await watching(ben.page, 'Ana');
		await record(ben.page, 'Ana');
		await toWorker(ana.page, '__break');
		await shows(ben.page, 'Ana', before.frames, 30);
		// Again, a few seconds on: each is set up again while the failures stay few.
		await sleep(2000);
		const again = await watching(ben.page, 'Ana');
		await toWorker(ana.page, '__break');
		await shows(ben.page, 'Ana', again.frames, 30);
		assert.deepEqual(await sharing(ana.page), share, 'the same share, live');
		const rows = await recorded(ben.page);
		assert.equal(new Set(rows.map((row) => `${row.link}:${row.path}`)).size, 1);
	});

scene('a share whose relay socket is lost keeps its direct viewers and takes its relay viewers '
	+ 'back on a new socket', async () => {
	const ana = await visit({init: `(${fakeTabWithSound})()`});
	await tapWorker(ana.page);
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	const [anaId, benId] = await Promise.all([ana, ben].map((each) =>
		room(each.page, () => window.__hywtTest.room().me)));
	// Cy reaches nobody but the server, and watches through its relay.
	await cy.page.evaluate((ids) => {
		window.__hywtMediaNoRoute = ids;
		const [watcher] = window.__hywtTest.room().streams.watchers.values();
		watcher.endWatch();
		watcher.toRelay(performance.now());
	}, [anaId, benId]);
	await watches(cy.page, 'Ana', 'screen', 'relay');
	await sleep(1000);
	const share = await sharing(ana.page);
	const [benBefore, cyBefore] = await Promise.all([ben, cy].map((each) =>
		watching(each.page, 'Ana')));
	await Promise.all([ben, cy].map((each) => record(each.page, 'Ana')));
	await keepDecoder(ben.page);
	await toWorker(ana.page, '__cut');
	// The share notices and asks for a new socket, which takes Cy back.
	await ana.page.waitForFunction(() => {
		const stats = window.__hywtTest.room().streams.shares.get('screen').stats;
		return stats && stats.lost;
	});
	await ana.page.waitForFunction(() => {
		const stats = window.__hywtTest.room().streams.shares.get('screen').stats;
		return stats && !stats.lost;
	});
	await shows(cy.page, 'Ana', cyBefore.frames, 30);
	await shows(ben.page, 'Ana', benBefore.frames, 60);
	assert.deepEqual(await sharing(ana.page), share, 'the same share, never started again');
	const [benRows, cyRows] = await Promise.all([ben, cy].map((each) => recorded(each.page)));
	assert.equal(new Set(benRows.map((row) => `${row.link}:${row.path}`)).size, 1,
		'Ben keeps the same direct watch');
	assert.ok(await sameDecoder(ben.page),
		'and the same decoder: the new socket was no news to Ben');
	assert.deepEqual([...new Set(cyRows.map((row) => row.path))], ['relay'],
		'Cy keeps watching through the relay');
});

scene('a new relay socket that fails leaves the share on its old one', async () => {
	const ana = await visit({init: `(${fakeTabWithSound})()`});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	const anaId = await room(ana.page, () => window.__hywtTest.room().me);
	await cy.page.evaluate((ids) => {
		window.__hywtMediaNoRoute = ids;
		const [watcher] = window.__hywtTest.room().streams.watchers.values();
		watcher.endWatch();
		watcher.toRelay(performance.now());
	}, [anaId]);
	await watches(cy.page, 'Ana', 'screen', 'relay');
	await sleep(1000);
	const share = await sharing(ana.page);
	const before = await watching(cy.page, 'Ana');
	await record(cy.page, 'Ana');
	// A relink whose ticket the relay refuses, as one after a cut that left the old socket
	// alive and the new one unlucky: the old one carries on meanwhile.
	await ana.page.evaluate(async (link) => {
		const {engine} = await import('/js/engine/index.js');
		const room = window.__hywtTest.room();
		engine.relink(link, room.streams.shares.get('screen').env.mediaUrl, 'x'.repeat(22));
	}, share.link);
	await shows(cy.page, 'Ana', before.frames, 20);
	assert.deepEqual(await sharing(ana.page), share, 'the same share, never started again');
	const rows = await recorded(cy.page);
	assert.deepEqual([...new Set(rows.map((row) => `${row.link}:${row.path}`))],
		[`${rows[0].link}:relay`], 'Cy keeps the same relay watch');
	// Pictures kept coming while the new socket failed.
	let longest = 0, since = rows[0].at;
	for (let i = 1; i < rows.length; i++) {
		if (rows[i].frames !== rows[i - 1].frames) since = rows[i].at;
		longest = Math.max(longest, rows[i].at - since);
	}
	assert.ok(longest < 1000, `${Math.round(longest)} ms without a new picture`);
});

scene('a watch that asked while the room connection was down asks again once it is back',
	async () => {
		const ana = await visit({init: `(${fakeTabWithSound})()`});
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		const ben = await visit({hash: code, rough: ['freeze']});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		// Ben's room connection goes down and stays down: every new socket is closed at once.
		let down = true;
		await ben.page.routeWebSocket(/\/ws$/, (socket) => {
			if (down) socket.close();
			else socket.connectToServer();
		});
		await ben.page.evaluate(() => window.__hywtTest.room().net.socket.close());
		await ben.page.waitForFunction(() => window.__hywtTest.room().connection === 'reconnecting');
		// Meanwhile Ben's watch ends and starts over, as one whose connection closed does.
		await ben.page.evaluate(() => {
			const [watcher] = window.__hywtTest.room().streams.watchers.values();
			watcher.endWatch();
			watcher.retryAt = 0;
		});
		await record(ben.page, 'Ana');
		await sleep(3000);
		down = false;
		await ben.page.waitForFunction(() => window.__hywtTest.room().connection === 'open', null,
			{timeout: 10000});
		const back = Date.now();
		// Direct again well inside a direct watch's own 8 s wait, which an ask lost while the
		// connection was down used to run out before the relay took over.
		await watches(ben.page, 'Ana', 'screen', 'direct');
		assert.ok(Date.now() - back < 5000, `direct again ${Date.now() - back} ms after`);
		const rows = await recorded(ben.page);
		assert.ok(!rows.some((row) => row.path === 'relay'), 'never through the relay');
	});
