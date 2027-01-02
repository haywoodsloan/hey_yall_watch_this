// Two homes with a router each, and an internet between them, for the tests of how a Roku in
// one home reaches a page in another.
//
// Each home is two Linux network namespaces: a computer with a private address, and a router
// that gives everything the computer sends the router's own outside address and a port
// (masquerade), and lets in only answers to what went out, as a home router does. A third
// namespace is the internet: it passes packets between the routers and this machine, where
// the room server and a STUN server run. Nothing outside a home can name the computer in it.
//
// It needs Linux, root, `ip`, and `iptables`. Without them `build` throws: a run that left
// these tests out must not look like a whole one.

const {execFileSync} = require('node:child_process');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

const FLAGS = [
	'--use-fake-ui-for-media-stream',
	'--use-fake-device-for-media-stream',
	'--autoplay-policy=no-user-gesture-required',
];
const NET = 'hywt-r-net', LINK = 'hywt-r-up';
// This machine's address on the internet, and the internet's toward it.
const HERE = '10.210.0.1', UP = '10.210.0.2';
// Each home: its namespaces, the internet's address toward its router, the router's outside
// and inside addresses, and the computer's.
const HOMES = {
	a: {router: 'hywt-r-a-router', pc: 'hywt-r-a-pc', net: '10.211.0.1', outer: '10.211.0.2',
		inner: '192.168.1.1', address: '192.168.1.2'},
	b: {router: 'hywt-r-b-router', pc: 'hywt-r-b-pc', net: '10.212.0.1', outer: '10.212.0.2',
		inner: '192.168.2.1', address: '192.168.2.2'},
};

const run = (command, ...words) => execFileSync(command, words, {stdio: ['ignore', 'pipe', 'pipe']});
const ip = (...words) => run('ip', ...words);
const inside = (name) => (...words) => ip('netns', 'exec', name, ...words);

const remove = () => {
	const held = ip('netns', 'list').toString();
	for (const name of [NET, ...Object.values(HOMES).flatMap((home) => [home.router, home.pc])]) {
		if (new RegExp(`^${name}\\b`, 'm').test(held)) ip('netns', 'del', name);
	}
	// It goes with them, a moment later, but outlives them while a browser of a run that was
	// cut off still holds one.
	const there = () => fs.existsSync(`/sys/class/net/${LINK}`);
	try {
		if (there()) ip('link', 'del', LINK);
	} catch (error) {
		if (there()) throw error;
	}
};

// A STUN server on this machine: it answers a binding request with the address and port the
// request came from, which behind a router are the router's. `deaf(address, count)` has it
// miss the next `count` requests from an address, as a lost packet would.
const stun = () => new Promise((resolve) => {
	const socket = dgram.createSocket('udp4');
	const missing = new Map();
	const served = {socket, asked: [], close: () => new Promise((done) => socket.close(done)),
		deaf: (address, count) => missing.set(address, count)};
	socket.on('message', (message, from) => {
		if (message.length < 20 || message.readUInt16BE(0) !== 1
			|| message.readUInt32BE(4) !== 0x2112a442) return;
		served.asked.push(`${from.address}:${from.port}`);
		if (missing.get(from.address) > 0) return void missing.set(from.address, missing.get(from.address) - 1);
		const answer = Buffer.alloc(32);
		answer.writeUInt16BE(0x0101, 0);
		answer.writeUInt16BE(12, 2);
		message.copy(answer, 4, 4, 20);
		answer.writeUInt16BE(0x0020, 20);
		answer.writeUInt16BE(8, 22);
		answer[25] = 1;
		answer.writeUInt16BE(from.port ^ 0x2112, 26);
		const parts = from.address.split('.').map(Number);
		answer.writeUInt32BE((Buffer.from(parts).readUInt32BE(0) ^ 0x2112a442) >>> 0, 28);
		socket.send(answer, from.port, from.address);
	});
	socket.bind(0, '0.0.0.0', () => {
		served.url = `stun:${HERE}:${socket.address().port}`;
		resolve(served);
	});
});

// Builds the internet and both homes. `here` is this machine's address, which the room server
// and the STUN server are reached at from a home. `browser(name, url)` starts Chromium on home
// `name`'s computer for the site at `url`, and `roku(name)` is what brs-room.cjs needs to run
// a Roku on it.
const build = () => {
	if (process.platform !== 'linux' || process.getuid() !== 0) {
		throw new Error('The router tests need Linux and root: `sudo -E env "PATH=$PATH" npm run test:roku:net`');
	}
	remove();
	try {
		return raise();
	} catch (error) {
		remove();
		throw error;
	}
};

const raise = () => {
	const net = inside(NET);
	ip('netns', 'add', NET);
	ip('link', 'add', 'world', 'netns', NET, 'type', 'veth', 'peer', 'name', LINK);
	// Without IPv6: its address comes a second or two after the network is up, and Chromium
	// drops every request on its way when an address comes or goes.
	const quiet = (within) => {
		if (fs.existsSync('/proc/sys/net/ipv6')) within('sysctl', '-qw', 'net.ipv6.conf.all.disable_ipv6=1');
	};
	if (fs.existsSync('/proc/sys/net/ipv6')) run('sysctl', '-qw', `net.ipv6.conf.${LINK}.disable_ipv6=1`);
	quiet(net);
	ip('addr', 'add', `${HERE}/24`, 'dev', LINK);
	ip('link', 'set', LINK, 'up');
	net('ip', 'addr', 'add', `${UP}/24`, 'dev', 'world');
	net('ip', 'link', 'set', 'world', 'up');
	net('ip', 'link', 'set', 'lo', 'up');
	net('sysctl', '-qw', 'net.ipv4.ip_forward=1');
	for (const [name, home] of Object.entries(HOMES)) {
		const router = inside(home.router), pc = inside(home.pc);
		for (const space of [home.router, home.pc]) ip('netns', 'add', space);
		quiet(router);
		quiet(pc);
		ip('link', 'add', `home-${name}`, 'netns', NET, 'type', 'veth', 'peer', 'name', 'outer', 'netns',
			home.router);
		ip('link', 'add', 'inner', 'netns', home.router, 'type', 'veth', 'peer', 'name', 'eth0',
			'netns', home.pc);
		net('ip', 'addr', 'add', `${home.net}/24`, 'dev', `home-${name}`);
		net('ip', 'link', 'set', `home-${name}`, 'up');
		for (const [link, address] of [['outer', home.outer], ['inner', home.inner]]) {
			router('ip', 'addr', 'add', `${address}/24`, 'dev', link);
			router('ip', 'link', 'set', link, 'up');
		}
		router('ip', 'link', 'set', 'lo', 'up');
		router('ip', 'route', 'add', 'default', 'via', home.net);
		router('sysctl', '-qw', 'net.ipv4.ip_forward=1');
		// A home router: what leaves takes the router's address, and only answers come in.
		router('iptables', '-t', 'nat', '-A', 'POSTROUTING', '-o', 'outer', '-j', 'MASQUERADE');
		router('iptables', '-A', 'INPUT', '-i', 'outer', '-j', 'DROP');
		router('iptables', '-A', 'FORWARD', '-i', 'outer', '-m', 'conntrack', '--ctstate',
			'ESTABLISHED,RELATED', '-j', 'ACCEPT');
		router('iptables', '-A', 'FORWARD', '-i', 'outer', '-j', 'DROP');
		pc('ip', 'addr', 'add', `${home.address}/24`, 'dev', 'eth0');
		pc('ip', 'link', 'set', 'eth0', 'up');
		pc('ip', 'link', 'set', 'lo', 'up');
		pc('ip', 'route', 'add', 'default', 'via', home.inner);
		ip('route', 'replace', `${home.outer}/32`, 'via', UP);
	}
	const folders = [];
	return {
		here: HERE,
		homes: HOMES,
		browser: async (name, url) => {
			const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-homes-'));
			folders.push(folder);
			const starter = path.join(folder, 'browser.sh');
			fs.writeFileSync(starter, `#!/bin/sh\nexec ip netns exec ${HOMES[name].pc} '${
				chromium.executablePath()}' "$@"\n`, {mode: 0o755});
			// Capture and WebCodecs need a page the browser trusts: localhost, which this is not.
			return chromium.launch({executablePath: starter, args: [...FLAGS,
				`--unsafely-treat-insecure-origin-as-secure=${new URL(url).origin}`]});
		},
		roku: (name) => ({within: ['ip', 'netns', 'exec', HOMES[name].pc],
			address: HOMES[name].address, here: HERE}),
		// What a router's table of open ways holds for UDP, for a test that fails.
		ways: (name) => {
			try {
				return inside(HOMES[name].router)('conntrack', '-L', '-p', 'udp').toString();
			} catch {
				return '';
			}
		},
		close: () => {
			for (const folder of folders) fs.rmSync(folder, {recursive: true, force: true});
			remove();
		},
	};
};

module.exports = {build, stun};
