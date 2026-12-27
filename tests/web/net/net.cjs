// A real network for the browser tests in this folder: one person's browser runs behind a home
// router of their own, so a test can take their network away, lose some of what they send, or
// give them a slow upload, and the real pages meet it as they would at home.
//
// The home is two Linux network namespaces: the person's computer, and the router between it and
// everyone else, who are on this machine with the server. A slow upload is a queue on the
// router's way out that drops what does not fit, as a home router's does. It must be the
// router's: one on the person's own computer holds the browser back and drops nothing.
//
// It needs Linux, root, `ip`, `tc`, and `iptables`. Without them `home` throws: a run that left
// these tests out must not look like a whole one.

const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

const FLAGS = [
	'--use-fake-ui-for-media-stream',
	'--use-fake-device-for-media-stream',
	'--autoplay-policy=no-user-gesture-required',
	// Pages name their plain addresses to each other: nothing here answers for the hidden names.
	'--disable-features=WebRtcHideLocalIpsWithMdns',
];
const PC = 'hywt-pc', ROUTER = 'hywt-router';
// This machine and the router's outer side, and the router's inner side and the person's computer.
const HERE = '10.201.0.1', OUTER = '10.201.0.2', INNER = '10.202.0.1', THERE = '10.202.0.2';

const run = (command, ...words) => execFileSync(command, words, {stdio: ['ignore', 'pipe', 'pipe']});
const ip = (...words) => run('ip', ...words);
const router = (...words) => ip('netns', 'exec', ROUTER, ...words);
const pc = (...words) => ip('netns', 'exec', PC, ...words);

const remove = () => {
	const held = ip('netns', 'list').toString();
	for (const name of [PC, ROUTER]) {
		if (new RegExp(`^${name}\\b`, 'm').test(held)) ip('netns', 'del', name);
	}
	// It goes with them, a moment later, but outlives them while a browser of a run that was cut
	// off still holds one.
	const there = () => fs.existsSync('/sys/class/net/hywt-home');
	try {
		if (there()) ip('link', 'del', 'hywt-home');
	} catch (error) {
		if (there()) throw error;
	}
};

// The browser of everyone who is not in the home, started once the home is built.
const everyoneElse = () => chromium.launch({args: FLAGS});

// Builds the home and starts the browser in it, for the server at `url`. `address` is what the
// page there is opened at. `cut` takes the network away both ways until `mend`; `lose` drops that
// share of what goes either way (0.3 is three in ten); `upload` holds what the person sends to so
// many Mbit/s, with a router's queue of 0.4 seconds.
const home = async (url) => {
	if (process.platform !== 'linux' || process.getuid() !== 0) {
		throw new Error('The network tests need Linux and root: `sudo -E env "PATH=$PATH" npm run test:net`');
	}
	remove();
	for (const name of [PC, ROUTER]) ip('netns', 'add', name);
	ip('link', 'add', 'outer', 'netns', ROUTER, 'type', 'veth', 'peer', 'name', 'hywt-home');
	ip('link', 'add', 'inner', 'netns', ROUTER, 'type', 'veth', 'peer', 'name', 'eth0', 'netns', PC);
	// Without IPv6: its address comes a second or two after the network is up, and Chromium drops
	// every request on its way when an address comes or goes, the site's own files too.
	if (fs.existsSync('/proc/sys/net/ipv6')) {
		run('sysctl', '-qw', 'net.ipv6.conf.hywt-home.disable_ipv6=1');
		for (const within of [router, pc]) within('sysctl', '-qw', 'net.ipv6.conf.all.disable_ipv6=1');
	}
	ip('addr', 'add', `${HERE}/24`, 'dev', 'hywt-home');
	ip('link', 'set', 'hywt-home', 'up');
	for (const [name, address] of [['outer', OUTER], ['inner', INNER]]) {
		router('ip', 'addr', 'add', `${address}/24`, 'dev', name);
		router('ip', 'link', 'set', name, 'up');
	}
	router('sysctl', '-qw', 'net.ipv4.ip_forward=1');
	pc('ip', 'addr', 'add', `${THERE}/24`, 'dev', 'eth0');
	pc('ip', 'link', 'set', 'eth0', 'up');
	pc('ip', 'link', 'set', 'lo', 'up');
	pc('ip', 'route', 'add', 'default', 'via', INNER);
	ip('route', 'replace', '10.202.0.0/24', 'via', OUTER);
	const address = `http://${HERE}:${new URL(url).port}/`;
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-home-'));
	const starter = path.join(folder, 'browser.sh');
	fs.writeFileSync(starter, `#!/bin/sh\nexec ip netns exec ${PC} '${chromium.executablePath()}' "$@"\n`,
		{mode: 0o755});
	// Capture and WebCodecs need a page the browser trusts: localhost, which this is not.
	const browser = await chromium.launch({executablePath: starter,
		args: [...FLAGS, `--unsafely-treat-insecure-origin-as-secure=${address.slice(0, -1)}`]});
	const mend = () => router('iptables', '-F', 'FORWARD');
	return {
		browser, address, mend,
		cut: () => router('iptables', '-I', 'FORWARD', '-j', 'DROP'),
		lose: (share) => router('iptables', '-I', 'FORWARD', '-m', 'statistic', '--mode', 'random',
			'--probability', String(share), '-j', 'DROP'),
		upload: (megabits) => router('tc', 'qdisc', 'replace', 'dev', 'outer', 'root', 'tbf',
			'rate', `${megabits}mbit`, 'burst', '32kb', 'latency', '400ms'),
		close: async () => {
			await browser.close();
			fs.rmSync(folder, {recursive: true, force: true});
			remove();
		},
	};
};

// Follows, 20 times a second, how `page` watches `name`'s streams: which link and route each
// watch has, the pictures it has shown, and whether the voice can be heard.
const follow = (page, name) => page.evaluate(async (who) => {
	const rows = window.__hywtStory = [];
	setInterval(() => {
		const room = window.__hywtTest.room();
		const member = room && [...room.members.values()].find((each) => each.name === who);
		if (!member) return;
		const row = {at: Date.now()};
		for (const kind of ['screen', 'mic']) {
			const watcher = room.streams.watchers.get(`${member.id}:${kind}`);
			row[kind] = watcher && {link: watcher.link, path: watcher.path,
				frames: (watcher.stats && watcher.stats.frames) || 0, loudness: watcher.loudness};
		}
		rows.push(row);
	}, 50);
}, name);

// What `follow` saw since: for each kind, the times something new was seen or heard (`times`), the
// links and the routes the watch had, and when it ended.
const story = async (page, kind, from) => {
	const rows = (await page.evaluate(() => window.__hywtStory)).filter((row) => row.at >= from);
	const times = [], links = new Set(), paths = new Set();
	let last = null;
	for (const {at, [kind]: now} of rows) {
		if (!now) continue;
		// A new link counts its pictures from none.
		const moved = kind === 'mic' ? now.loudness > 0.05
			: last !== null && (now.link === last.link ? now.frames > last.frames : now.frames > 0);
		if (moved) times.push(at);
		if (now.link) links.add(now.link);
		if (now.path) paths.add(now.path);
		last = now;
	}
	return {times, links: links.size, paths: [...paths], end: rows.length ? rows.at(-1).at : from};
};

// How long after `at` something new came again, in seconds (Infinity: never).
const backAfter = ({times}, at) => {
	const next = times.find((time) => time > at);
	return next === undefined ? Infinity : (next - at) / 1000;
};
// The stops of more than `least` seconds between `from` and the end, in seconds.
const stops = ({times, end}, from, least) => {
	const marks = [from, ...times.filter((time) => time > from), end];
	return marks.slice(1).map((time, i) => (time - marks[i]) / 1000).filter((gap) => gap > least);
};

module.exports = {backAfter, everyoneElse, follow, home, stops, story};
