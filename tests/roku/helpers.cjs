// What the Roku tests share: a real Chromium page holding one RTCPeerConnection as the site's
// pages make them (`web/js/engine/peers.js`), and the stand-in for the Roku (`tv/roku/ref`).
const net = require('node:net');
const path = require('node:path');
const {chromium} = require('playwright');

const REF = path.join(__dirname, '..', '..', 'tv', 'roku', 'ref');
const load = (name) => import(path.join(REF, name));

// Chromium as a visitor has it: its own addresses hidden behind mDNS names, unless `plain`.
const launch = (plain = false) => chromium.launch({args: plain
	? ['--disable-features=WebRtcHideLocalIpsWithMdns'] : []});

// A short mark of a message's bytes, the same in the page and here.
const mark = (bytes) => {
	let hash = 0x811c9dc5;
	for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 0x01000193) >>> 0;
	return `${bytes.length}:${hash}`;
};

// Runs in the page: one connection, and a record of what its channels heard.
const rig = () => {
	const mark = (bytes) => {
		let hash = 0x811c9dc5;
		for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 0x01000193) >>> 0;
		return `${bytes.length}:${hash}`;
	};
	const pc = new RTCPeerConnection({bundlePolicy: 'max-bundle'});
	const kit = window.rig = {pc, channels: {}, heard: {}, closed: {}, opened: {}, candidates: [],
		states: []};
	kit.keep = (channel) => {
		channel.binaryType = 'arraybuffer';
		kit.channels[channel.label] = channel;
		kit.heard[channel.label] = [];
		// How often the page is told the channel opened: once, unless it went back to connecting.
		channel.addEventListener('open', () => {
			kit.opened[channel.label] = (kit.opened[channel.label] || 0) + 1;
		});
		channel.onmessage = (event) => kit.heard[channel.label].push(typeof event.data === 'string'
			? event.data : mark(new Uint8Array(event.data)));
		channel.onclose = () => { kit.closed[channel.label] = true; };
		return channel;
	};
	pc.ondatachannel = (event) => kit.keep(event.channel);
	pc.onicecandidate = (event) => event.candidate && kit.candidates.push(event.candidate.candidate);
	pc.onconnectionstatechange = () => kit.states.push(pc.connectionState);
	// As `offer` in peers.js: the control channel, and one audio transceiver for a voice.
	kit.offer = async () => {
		kit.keep(pc.createDataChannel('hywt'));
		pc.addTransceiver('audio', {direction: 'sendrecv'});
		await pc.setLocalDescription(await pc.createOffer());
		return pc.localDescription.sdp;
	};
	kit.answer = async (sdp) => {
		await pc.setRemoteDescription({type: 'offer', sdp});
		await pc.setLocalDescription(await pc.createAnswer());
		return pc.localDescription.sdp;
	};
	kit.accept = (sdp) => pc.setRemoteDescription({type: 'answer', sdp});
	// Sends `count` binary messages of `size` bytes on a channel, each numbered in its first four
	// bytes and filled from its number, no faster than the channel takes them.
	kit.pour = async (label, count, size, pause = 0) => {
		const channel = kit.channels[label];
		for (let n = 0; n < count; n++) {
			while (channel.bufferedAmount > 1 << 20) await new Promise((done) => setTimeout(done, 5));
			const bytes = new Uint8Array(size);
			new DataView(bytes.buffer).setUint32(0, n);
			for (let i = 4; i < size; i++) bytes[i] = (n * 31 + i * 7) & 255;
			channel.send(bytes);
			if (pause) await new Promise((done) => setTimeout(done, pause));
		}
	};
};

// Whether `bytes` is message `n` as `pour` makes it.
const poured = (bytes, n) => {
	if (bytes.readUInt32BE(0) !== n) return false;
	for (let i = 4; i < bytes.length; i++) if (bytes[i] !== ((n * 31 + i * 7) & 255)) return false;
	return true;
};

// A page with the rig in it.
const open = async (browser) => {
	const page = await browser.newPage();
	await page.goto('about:blank');
	await page.evaluate(rig);
	return page;
};

// Passes the page's candidates on as they come, as signaling does, until `stop` is called.
const trickle = (page, peer) => {
	let sent = 0, done = false;
	const pass = async () => {
		while (!done) {
			const lines = await page.evaluate(() => window.rig.candidates).catch(() => []);
			for (const line of lines.slice(sent)) peer.candidate(line);
			sent = lines.length;
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	};
	pass();
	return () => { done = true; };
};

// A seeded random source, so a rough link is the same on every run.
const seeded = (seed) => () => {
	seed = (seed + 0x6d2b79f5) | 0;
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// Makes a stand-in's link rough both ways: `loss` of its packets never arrive, and `late` of
// them arrive up to `lateMs` after the ones behind them.
const roughen = (peer, {loss = 0, late = 0, lateMs = 30, seed = 1} = {}) => {
	const random = seeded(seed), counts = {sent: 0, lost: 0};
	const through = (pass) => (...args) => {
		counts.sent += 1;
		if (random() < loss) return void (counts.lost += 1);
		if (random() < late) return void setTimeout(() => pass(...args), random() * lateMs);
		pass(...args);
	};
	peer.transmit = through(peer.transmit.bind(peer));
	peer.datagram = through(peer.datagram.bind(peer));
	return counts;
};

const until = async (check, ms = 10000, what = 'the wait') => {
	const end = Date.now() + ms;
	for (;;) {
		const value = await check();
		if (value) return value;
		if (Date.now() > end) throw new Error(`${what} took over ${ms} ms`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
};

// A door between a Roku and the server on this machine's `port`: what comes to the door's
// own port goes on to the server's, until a test says otherwise. Gives:
//   url            the server's address through the door
//   cut()          ends every connection through it. New ones pass
//   shut(on)       the same, and refuses new ones until it is opened again
//   hush()         what passes through it now gets no further, either way, and stays open:
//                  a network that went silent. New connections pass
//   aim(port)      new connections go to the server on `port`
//   close()
const door = (port) => new Promise((resolve, reject) => {
	const pairs = new Set();
	let closed = false;
	const through = net.createServer((near) => {
		if (closed) return void near.destroy();
		const pair = {near, far: net.connect(port, '127.0.0.1'), hushed: false};
		pairs.add(pair);
		for (const [from, onward] of [[pair.near, pair.far], [pair.far, pair.near]]) {
			// A silent network passes on no goodbye either: the other end stays as it is.
			const end = () => {
				from.destroy();
				if (pair.hushed) return;
				onward.destroy();
				pairs.delete(pair);
			};
			from.on('data', (chunk) => { if (!pair.hushed) onward.write(chunk); });
			from.on('error', end);
			from.on('close', end);
		}
	});
	const cut = () => {
		for (const pair of pairs) {
			pair.near.destroy();
			pair.far.destroy();
		}
		pairs.clear();
	};
	through.once('error', reject);
	through.listen(0, '127.0.0.1', () => resolve({
		url: `http://127.0.0.1:${through.address().port}/`,
		cut,
		shut: (on) => {
			closed = on;
			if (on) cut();
		},
		hush: () => { for (const pair of pairs) pair.hushed = true; },
		aim: (next) => { port = next; },
		close: () => new Promise((done) => {
			closed = true;
			cut();
			through.close(done);
		}),
	}));
});

module.exports = {door, launch, load, mark, open, poured, roughen, trickle, until};
