// A pair of browsers with no direct route, connected through a real TURN server.
//
// This starts coturn with the very configuration the virtual machine gets
// (`infra/azure-vm/host/setup.sh turn-config`), the real room server handing out passes to
// it, and two pages that may only use relayed routes. It needs bash and the coturn the
// machine runs, which is not Ubuntu's package but coturn's own release, built by
// `bash infra/azure-vm/host/setup.sh turn-build <folder>` (`turnServer` in helpers.cjs finds
// it), and fails without them.

const assert = require('node:assert/strict');
const {Buffer} = require('node:buffer');
const {spawn, spawnSync} = require('node:child_process');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {after, before, test} = require('node:test');

const {create, join, launch, person, pictured, sleep, startServer, turnServer, watches}
	= require('./helpers.cjs');

const TURN = turnServer();
const SETUP = TURN.setup;
// coturn never relays to a loopback address, so the test needs one of the machine's own.
const ownAddress = () => Object.values(os.networkInterfaces()).flat()
	.find((each) => each && each.family === 'IPv4' && !each.internal)?.address || '';
if (!TURN.skip && !ownAddress()) {
	throw new Error('The TURN tests cannot run: this machine has no network address of its own');
}

const freeUdpPort = (address) => new Promise((resolve, reject) => {
	const socket = dgram.createSocket('udp4');
	socket.once('error', reject);
	socket.bind(0, address, () => {
		const {port} = socket.address();
		socket.close(() => resolve(port));
	});
});

// Whether a STUN request to the server is answered yet.
const answers = (address, port) => new Promise((resolve) => {
	const socket = dgram.createSocket('udp4');
	const done = (answered) => {
		clearTimeout(timer);
		socket.close(() => resolve(answered));
	};
	const timer = setTimeout(() => done(false), 300);
	socket.once('message', () => done(true));
	socket.once('error', () => done(false));
	const request = Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]),
		crypto.randomBytes(12)]);
	socket.send(request, port, address);
});

// Every page here makes its connections with relayed routes only, as two networks that
// cannot reach each other would, and keeps them so the test can ask which route was taken.
const relayOnly = () => {
	const Real = window.RTCPeerConnection;
	window.__hywtConnections = [];
	window.RTCPeerConnection = function RelayOnly(settings) {
		const made = new Real({...settings, iceTransportPolicy: 'relay'});
		window.__hywtConnections.push(made);
		return made;
	};
	window.RTCPeerConnection.prototype = Real.prototype;
};

// The kinds of the two ends of each route this page's connections settled on.
const routes = (page) => page.evaluate(async () => {
	const found = [];
	for (const connection of window.__hywtConnections) {
		const stats = [...(await connection.getStats()).values()];
		const transport = stats.find((each) => each.type === 'transport');
		const pair = transport && stats.find((each) => each.id === transport.selectedCandidatePairId);
		if (!pair) continue;
		const kind = (id) => stats.find((each) => each.id === id).candidateType;
		found.push(`${kind(pair.localCandidateId)}-${kind(pair.remoteCandidateId)}`);
	}
	return found;
});

let folder, turn, server, browser;

before(async () => {
	if (TURN.skip) return;
	const address = ownAddress();
	const port = await freeUdpPort(address);
	const secret = crypto.randomBytes(32).toString('hex');
	folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-turn-'));
	fs.chmodSync(folder, 0o755);
	const made = spawnSync('bash', [SETUP, 'turn-config'], {encoding: 'utf8', env: {
		...process.env, HYWT_HOST: 'turn.test', HYWT_PRIVATE_IP: address, HYWT_PUBLIC_IP: '',
		HYWT_TURN_PORT: String(port), HYWT_TURN_SECRET: secret,
		HYWT_TURN_MIN_PORT: '49160', HYWT_TURN_MAX_PORT: '49999',
	}});
	assert.equal(made.status, 0, made.stderr);
	const settings = path.join(folder, 'turnserver.conf');
	fs.writeFileSync(settings, made.stdout, {mode: 0o644});
	fs.writeFileSync(path.join(folder, 'turn.secret'), `${secret}\n`);
	turn = spawn(TURN.program, ['-c', settings, '--pidfile='], {cwd: folder, stdio: 'pipe'});
	turn.said = '';
	for (const stream of [turn.stdout, turn.stderr]) stream.on('data', (text) => { turn.said += text; });
	for (let tries = 0; tries < 50 && !(await answers(address, port)); tries++) await sleep(100);
	assert.ok(await answers(address, port), `coturn did not start: ${turn.said}`);
	server = await startServer({
		HYWT_TURN_URLS: `turn:${address}:${port}?transport=udp`,
		HYWT_TURN_SECRET_FILE: path.join(folder, 'turn.secret'),
	});
	browser = await launch();
});

after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
	if (turn) {
		await new Promise((done) => {
			turn.once('exit', done);
			turn.kill('SIGKILL');
		});
	}
	if (folder) fs.rmSync(folder, {recursive: true, force: true});
});

test('two people with no direct route share a screen and talk through the TURN server',
	{skip: TURN.skip}, async () => {
		const ana = await person(browser, server.url, {init: relayOnly});
		const ben = await person(browser, server.url, {init: relayOnly});
		const code = await create(ana.page, 'Ana');
		assert.equal(await join(ben.page, 'Ben', {code}), '');

		// Each welcome carried the TURN server and a pass of its own.
		const passes = [];
		for (const each of [ana, ben]) {
			const ice = await each.page.evaluate(() => window.__hywtTest.room().ice);
			const entry = ice.find((server) => String(server.urls).startsWith('turn:'));
			assert.ok(entry && entry.username && entry.credential, JSON.stringify(ice));
			passes.push(entry.username);
		}
		assert.notEqual(passes[0], passes[1]);

		await ana.page.click('#tool-screen');
		await ben.page.click('#tool-mic');
		// The stream comes over the pair's own connection, not the room server's relay.
		const screen = await watches(ben.page, 'Ana', 'screen', 'direct');
		assert.ok(screen.frames > 5);
		assert.ok(await pictured(ben.page, 'Ana'));
		await watches(ana.page, 'Ben', 'mic', 'direct');

		// And that connection runs relay to relay, at both ends.
		for (const each of [ana, ben]) {
			const taken = await routes(each.page);
			assert.ok(taken.length > 0, 'no connection settled');
			assert.deepEqual([...new Set(taken)], ['relay-relay']);
		}
		assert.deepEqual([...ana.errors, ...ben.errors], []);

		// coturn was told to write nothing down, and did not.
		assert.equal(turn.said, '');
		assert.deepEqual(fs.readdirSync(folder).sort(), ['turn.secret', 'turnserver.conf']);
		await ana.close();
		await ben.close();
	});

// The machine tries a coturn or a configuration this way before it replaces the running one, and
// takes coturn's later releases by itself on nothing but this trial. `change` alters the setup
// script's text first; resolves with {status, said}.
const tried = async (change = (text) => text) => {
	const address = ownAddress();
	const port = await freeUdpPort(address);
	const text = fs.readFileSync(SETUP, 'utf8');
	const script = path.join(folder, `setup-${port}.sh`);
	fs.writeFileSync(script, change(text));
	const child = spawn('bash', [script, 'turn-check', TURN.program], {env: {
		...process.env, HYWT_HOST: 'turn.test', HYWT_PRIVATE_IP: address, HYWT_PUBLIC_IP: '',
		HYWT_TURN_PORT: String(port), HYWT_TURN_SECRET: crypto.randomBytes(32).toString('hex'),
	}});
	let said = '';
	for (const stream of [child.stdout, child.stderr]) stream.on('data', (more) => { said += more; });
	const status = await new Promise((done) => { child.once('close', done); });
	fs.rmSync(script);
	return {status, said};
};

test('the machine\'s coturn passes its trial, and one that does more or less than it should fails',
	{skip: TURN.skip}, async () => {
		const passes = tried();
		// Each line stands for a release that no longer does what that line asks.
		const wrong = {
			'\nno-tcp-relay\n': ['\nno-such-option\n', 'it says .*: no-such-option'],
			'\nno-tcp\n': ['\n', 'it listens on TCP'],
			'\ndenied-peer-ip=0.0.0.0-255.255.255.255\n':
				['\n', 'it does not refuse to relay to other addresses'],
			'\nallowed-peer-ip=${HYWT_PRIVATE_IP}\n': ['\n', 'it does not relay to itself'],
			'\nno-stdout-log\n': ['\nverbose\n', 'it writes a log'],
		};
		await Promise.all(Object.entries(wrong).map(async ([line, [instead, why]]) => {
			const {status, said} = await tried((text) => {
				assert.equal(text.split(line).length, 2, line);
				return text.replace(line, () => instead);
			});
			assert.equal(status, 1, `${line}${said}`);
			assert.match(said, new RegExp(`cannot be used: ${why}\n`));
		}));
		const {status, said} = await passes;
		assert.equal(status, 0, said);
	});

test('a pass that is not the room server\'s gets no relay', {skip: TURN.skip}, async () => {
	const forged = (settings) => {
		const Real = window.RTCPeerConnection;
		window.RTCPeerConnection = function Forged(given) {
			const servers = (given.iceServers || []).map((server) => server.credential
				? {...server, credential: 'bm90IHRoZSBwYXNzd29yZA=='} : server);
			return new Real({...given, iceServers: servers, iceTransportPolicy: 'relay'});
		};
		window.RTCPeerConnection.prototype = Real.prototype;
		void settings;
	};
	const ana = await person(browser, server.url, {init: forged, rough: ['start']});
	const ben = await person(browser, server.url, {init: forged, rough: ['start']});
	const code = await create(ana.page, 'Ana');
	assert.equal(await join(ben.page, 'Ben', {code}), '');
	await ana.page.click('#tool-screen');
	// With no relay to be had, the pair cannot form, and the room server's own relay
	// carries the stream instead.
	const screen = await watches(ben.page, 'Ana', 'screen', 'relay');
	assert.ok(screen.frames > 5);
	await ana.close();
	await ben.close();
});
