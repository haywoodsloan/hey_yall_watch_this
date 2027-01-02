// Shared scaffolding for the browser tests: the real server on a free port, one Chromium with
// a fake screen and microphone, and a page per person.
//
// Chromium's fake capture devices stand in for the picker: a moving test picture for the
// screen and a beeping tone for the microphone. Everything else is the real thing: the real
// server, real WebCodecs, real WebRTC between pages, real encryption.

const {spawn, spawnSync} = require('node:child_process');
const path = require('node:path');
const {chromium} = require('playwright');
const {attach} = require('./recorder.cjs');

const ROOT = path.resolve(__dirname, '../../..');
const PYTHON = process.env.HYWT_PYTHON || path.join(ROOT, '.venv',
	process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const WAIT_MS = 20000;
const SETUP = path.join(ROOT, 'infra', 'azure-vm', 'host', 'setup.sh');

// The TURN server the tests run: the coturn release the virtual machine builds and runs
// (`COTURN_VERSION` in its setup script), named by HYWT_TURNSERVER or found as `turnserver`
// on the PATH. Without it (no bash, no coturn, or a coturn of another release, whose options
// are not the machine's) this throws, so the file fails and says why: a run that left the TURN
// tests out must not look like a whole one. HYWT_NO_TURN=1 leaves them out on purpose, with
// `skip` as the reason they show.
const turnServer = () => {
	if (process.env.HYWT_NO_TURN) return {program: '', skip: 'HYWT_NO_TURN is set', setup: SETUP};
	const program = process.env.HYWT_TURNSERVER || 'turnserver';
	const said = (command, words) => {
		const done = spawnSync(command, words, {encoding: 'utf8'});
		return done.error || done.status !== 0 ? '' : done.stdout.trim();
	};
	const wanted = said('bash', [SETUP, 'turn-version']);
	const found = said(program, ['--version']);
	const how = 'build it with `bash infra/azure-vm/host/setup.sh turn-build <folder>` and set '
		+ 'HYWT_TURNSERVER to <folder>/bin/turnserver, or set HYWT_NO_TURN=1 to leave the TURN '
		+ 'tests out';
	const missing = !wanted ? 'bash is not installed'
		: !found ? `coturn is not installed: ${how}`
			: found !== wanted ? `coturn here is ${found} and the machine runs ${wanted}: ${how}` : '';
	if (missing) throw new Error(`The TURN tests cannot run: ${missing}`);
	return {program, skip: false, setup: SETUP};
};

// What the server refuses a page that went past a visitor's allowance (`limits.py`), as
// `/healthz` counts it. No test here means to: a page refused a file or a room only looks broken.
const REFUSED = ['requests', 'page_bytes', 'new_rooms', 'signaling', 'signal_sockets',
	'media_sockets', 'marks'];

// Runs one server process; resolves once it listens.
const spawnServer = (env) => new Promise((resolve, reject) => {
	const child = spawn(PYTHON, ['-m', 'hywt'], {
		cwd: path.join(ROOT, 'server'),
		// No STUN: the pages reach each other on this machine, and the tests stay offline.
		env: {...process.env, HYWT_PORT: '0', HYWT_BIND_ADDRESS: '127.0.0.1', HYWT_STUN_URLS: '',
			HYWT_PROXY_HOPS: '1', ...env},
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	let output = '', logged = '';
	child.stderr.on('data', (chunk) => {
		logged += chunk;
		process.stderr.write(chunk);
	});
	const timer = setTimeout(() => {
		child.kill();
		reject(new Error(`The server did not start: ${output}`));
	}, 15000);
	child.stdout.on('data', (chunk) => {
		output += chunk;
		const match = /listening on port (\d+)/.exec(output);
		if (!match) return;
		clearTimeout(timer);
		resolve({child, url: `http://127.0.0.1:${match[1]}/`, logged: () => logged});
	});
	child.once('error', reject);
	child.once('exit', (code) => {
		clearTimeout(timer);
		reject(new Error(`The server exited with ${code}: ${output}`));
	});
});

// Starts the server; resolves with {url, stop, restart, kill}. It is told it stands behind one
// proxy, as on the virtual machine, so `person` can give each page an address of its own.
// `restart` stops it as a deployment does and starts it again on the same port, with `next`
// added to its settings; on Windows that stop is a kill. `kill` ends it without a word, and
// `restart` then starts it. Each end throws if the server refused a page anything in `REFUSED`,
// which would be why a test in the file failed, or logged an error of its own, which the pages
// may have hidden by trying again.
const startServer = async (env = {}) => {
	let settings = env, run = await spawnServer(settings);
	const url = run.url;
	const end = async (signal) => {
		if (!run) return;
		const {child, logged} = run;
		run = null;
		const counts = await fetch(`${url}healthz`).then((answer) => answer.json(), () => ({}));
		await new Promise((stopped) => {
			child.once('exit', stopped);
			child.kill(signal);
		});
		const refused = REFUSED.filter((kind) => counts[`refused_${kind}`])
			.map((kind) => `${kind} ${counts[`refused_${kind}`]} times`);
		if (refused.length) {
			throw new Error(`A page went past its allowance (limits.py): refused ${
				refused.join(', ')}`);
		}
		const errors = logged().split('\n').filter((line) => /^(ERROR|CRITICAL)\b/.test(line));
		if (errors.length) throw new Error(`The server logged ${errors.join(' | ')}`);
	};
	return {url,
		stop: () => end('SIGTERM'),
		kill: () => end('SIGKILL'),
		restart: async (next = {}) => {
			await end('SIGTERM');
			settings = {...settings, ...next};
			run = await spawnServer({...settings, HYWT_PORT: new URL(url).port});
		},
	};
};

// Closes everything a test file opened, in this order, and then throws what went wrong first. One
// that fails must not leave the next open: a server or a browser still there keeps the file's
// process, and with it the whole run, waiting for good. What was never opened may be undefined.
const closeAll = async (...things) => {
	let failed = null;
	for (const thing of things) {
		try {
			if (thing) await (thing.close ? thing.close() : thing.stop());
		} catch (error) {
			failed = failed || error;
		}
	}
	if (failed) throw failed;
};

const launch = () => chromium.launch({args: [
	'--use-fake-ui-for-media-stream',
	'--use-fake-device-for-media-stream',
	'--autoplay-policy=no-user-gesture-required',
]});

// How many people have had a page, which numbers their addresses.
let people = 0;

// One person's page. On the test server each person comes from an address of their own, as
// friends in a room do on the site, and so has the allowances of one visitor (`limits.py`): with
// one address for them all, a long file ran out of them and a late page loaded blank. The header
// is the one the machine's proxy adds, and a deployed site (live.cjs) is never sent it.
// `options.init` runs before the site's scripts (to lower a limit, or take WebRTC away);
// `options.storage` carries a browser's remembered settings to another visit; `options.touch`
// gives the page a touch screen to tap; `options.address` is shared with other pages that should
// count as one visitor; `options.clock` lets the test move the page's clock (`page.clock`);
// `options.rough` names what the page is put through on
// purpose, which would otherwise fail the test (recorder.cjs, which watches every page).
const person = async (browser, url, options = {}) => {
	const context = await browser.newContext({
		viewport: options.viewport || {width: 1280, height: 800},
		storageState: options.storage,
		hasTouch: !!options.touch,
		extraHTTPHeaders: /^(127|10)\./.test(new URL(url).hostname)
			? {'X-Forwarded-For': options.address || `10.0.${++people >> 8}.${people & 255}`} : {},
	});
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(String(error && error.stack || error)));
	if (options.clock) await page.clock.install();
	await page.addInitScript(() => { window.__hywtTest = {}; });
	await attach(context, page, options);
	if (options.init) await page.addInitScript(options.init);
	await page.goto(url);
	page.setDefaultTimeout(WAIT_MS);
	return {page, context, errors, close: () => context.close()};
};

// Picks a noise cancelling level ('standard', 'advanced', or 'off') in the room's Settings.
const pickLevel = async (page, level) => {
	await page.click('#room-settings');
	await page.click(`#settings-level-${level} + span`);
	await page.click('#settings-done');
};

// Creates a room and returns its code.
const create = async (page, name) => {
	await page.fill('#lobby-name', name);
	await page.click('#lobby-create');
	await page.waitForSelector('#room:not([hidden])');
	return (await page.textContent('#room-code')).trim();
};

// Submits the join form; resolves once in the room, or with the lobby's error text.
const join = async (page, name, {code = '', password = ''} = {}) => {
	await page.fill('#lobby-name', name);
	if (code) await page.fill('#lobby-code', code);
	if (password) await page.fill('#lobby-password', password);
	await page.click('#lobby-join');
	await page.waitForFunction(() => !document.getElementById('room').hidden
		|| !document.getElementById('lobby-error').hidden
		|| !document.getElementById('lobby-password-field').hidden
			&& !document.getElementById('lobby-join').disabled);
	if (await page.isVisible('#room')) return '';
	return (await page.textContent('#lobby-error')) || 'password';
};

// What this page's watch of `name`'s `kind` stream is doing.
const watching = (page, name, kind = 'screen') => page.evaluate(([who, what]) => {
	const room = window.__hywtTest.room();
	const member = room && [...room.members.values()].find((each) => each.name === who);
	const watcher = member && room.streams.watchers.get(`${member.id}:${what}`);
	if (!watcher) return null;
	const stats = watcher.stats || {};
	return {path: watcher.path, live: watcher.live, full: watcher.full, peer: watcher.peer,
		frames: stats.frames || 0, audio: stats.audio || 0, unopened: stats.unopened || 0,
		state: stats.state || '', layer: stats.layer || 0, width: watcher.canvas
			? watcher.canvas.width : 0};
}, [name, kind]);

// Waits until the watch of `name`'s stream shows, over `route` if given; returns its state.
const watches = async (page, name, kind = 'screen', route = '') => {
	await page.waitForFunction(([who, what, how]) => {
		const room = window.__hywtTest.room();
		const member = room && [...room.members.values()].find((each) => each.name === who);
		const watcher = member && room.streams.watchers.get(`${member.id}:${what}`);
		if (!watcher || !watcher.live || !watcher.stats) return false;
		if (how && watcher.path !== how) return false;
		return what === 'mic' ? watcher.stats.audio > 5 : watcher.stats.frames > 5;
	}, [name, kind, route], {timeout: WAIT_MS});
	return watching(page, name, kind);
};

// Whether the picture drawn for `name`'s screen is a picture at all (not one flat colour).
const pictured = (page, name) => page.evaluate((who) => {
	const room = window.__hywtTest.room();
	const member = [...room.members.values()].find((each) => each.name === who);
	const canvas = room.streams.watchers.get(`${member.id}:screen`).canvas;
	const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
	const seen = new Set();
	for (let at = 0; at < data.length; at += 4 * 997) {
		seen.add((data[at] >> 4) << 8 | (data[at + 1] >> 4) << 4 | data[at + 2] >> 4);
	}
	return seen.size > 1;
}, name);

// The loudest sample this page played in the next second, 0 to 1: measured after the limiter
// every stream plays through, where the speakers would be.
const loudness = (page) => page.evaluate(async () => {
	const {audioContext, output} = await import('/js/engine/audio.js');
	const context = audioContext();
	if (!window.__hywtMeter) {
		window.__hywtMeter = context.createAnalyser();
		window.__hywtMeter.fftSize = 2048;
		output(context).connect(window.__hywtMeter);
	}
	const samples = new Float32Array(2048);
	let peak = 0;
	for (let look = 0; look < 20; look++) {
		await new Promise((resolve) => setTimeout(resolve, 50));
		window.__hywtMeter.getFloatTimeDomainData(samples);
		for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
	}
	return peak;
});

// Measures what leaves the page's last sound stage (engine/audio.js's `stageEnd`), where the
// speakers would be, each ear apart: the loudest samples from `meterStage` to each `stagePeaks`
// ([left, right]) or `stagePeak` (the louder of the two), which forget them. Measure again after
// the speakers are moved, which remakes the stage's last connection.
const meterStage = (page) => page.evaluate(async () => {
	const {audioContext, stageEnd} = await import('/js/engine/audio.js');
	const context = audioContext();
	if (window.__hywtSplit) {
		try { stageEnd(context).disconnect(window.__hywtSplit); } catch (e) { /* cut already */ }
	}
	const split = context.createChannelSplitter(2);
	const meters = [0, 1].map((ear) => {
		const meter = context.createAnalyser();
		meter.fftSize = 2048;
		split.connect(meter, ear);
		return meter;
	});
	stageEnd(context).connect(split);
	window.__hywtSplit = split;
	const samples = new Float32Array(2048);
	clearInterval(window.__hywtStageTimer);
	window.__hywtStagePeaks = [0, 0];
	window.__hywtStageTimer = setInterval(() => {
		for (const [ear, meter] of meters.entries()) {
			meter.getFloatTimeDomainData(samples);
			for (const sample of samples) {
				window.__hywtStagePeaks[ear] = Math.max(window.__hywtStagePeaks[ear],
					Math.abs(sample));
			}
		}
	}, 15);
});
const stagePeaks = (page) => page.evaluate(() => {
	const peaks = window.__hywtStagePeaks;
	window.__hywtStagePeaks = [0, 0];
	return peaks;
});
const stagePeak = async (page) => Math.max(...await stagePeaks(page));

// Stands in for the browser's picker with a moving picture that has a steady tone for its
// sound, as a shared tab playing something would.
const fakeTabWithSound = () => {
	navigator.mediaDevices.getDisplayMedia = async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 1280;
		canvas.height = 720;
		const pen = canvas.getContext('2d');
		let step = 0;
		setInterval(() => {
			pen.fillStyle = `hsl(${step % 360} 70% 40%)`;
			pen.fillRect(0, 0, canvas.width, canvas.height);
			pen.fillStyle = '#fff';
			pen.fillRect((step * 9) % 1200, 300, 80, 80);
			step++;
		}, 33);
		const sound = new AudioContext();
		const tone = sound.createOscillator(), level = sound.createGain();
		const out = sound.createMediaStreamDestination();
		level.gain.value = 0.25;
		// A test turns the sound down to nothing and back up here.
		window.__hywtTone = level.gain;
		tone.connect(level).connect(out);
		tone.start();
		return new MediaStream([canvas.captureStream(30).getVideoTracks()[0],
			out.stream.getAudioTracks()[0]]);
	};
};

// Stands in for the browser's picker with a picture whose detail keeps changing, as a game's or a
// video's does, so the encoder spends about all the bits it plans to, and a steady tone for its
// sound. The person takes two seconds to pick it.
const fakeGame = () => {
	navigator.mediaDevices.getDisplayMedia = async () => {
		await new Promise((picked) => setTimeout(picked, 2000));
		const canvas = document.createElement('canvas'), small = document.createElement('canvas');
		canvas.width = 1280;
		canvas.height = 720;
		small.width = 160;
		small.height = 90;
		const pen = canvas.getContext('2d'), dots = small.getContext('2d');
		const image = dots.createImageData(160, 90);
		for (let i = 0; i < image.data.length; i++) image.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
		pen.imageSmoothingEnabled = false;
		// Each picture renews one block in 25: many more, and no plan for the bits holds.
		setInterval(() => {
			for (let n = 0; n < 576; n++) {
				const i = Math.floor(Math.random() * 160 * 90) * 4;
				for (let of = 0; of < 3; of++) image.data[i + of] = Math.random() * 255;
			}
			dots.putImageData(image, 0, 0);
			pen.drawImage(small, 0, 0, canvas.width, canvas.height);
		}, 33);
		const sound = new AudioContext();
		const tone = sound.createOscillator(), level = sound.createGain();
		const out = sound.createMediaStreamDestination();
		level.gain.value = 0.25;
		tone.connect(level).connect(out);
		tone.start();
		return new MediaStream([canvas.captureStream(30).getVideoTracks()[0],
			out.stream.getAudioTracks()[0]]);
	};
};

// Stands in for the microphone with a steady tone, as someone holding a note would sound. A
// test sets how loud it is through `__hywtVoice` (a quarter of full scale to start with).
const fakeMic = (hz = 440) => {
	navigator.mediaDevices.getUserMedia = async () => {
		const sound = new AudioContext();
		const tone = sound.createOscillator(), level = sound.createGain();
		const out = sound.createMediaStreamDestination();
		tone.frequency.value = hz;
		level.gain.value = 0.25;
		window.__hywtVoice = level.gain;
		window.__hywtVoiceClock = sound;
		tone.connect(level).connect(out);
		tone.start();
		return out.stream;
	};
};

// Stands in for a browser that is not Chromium: it gives Firefox's name and no list of
// brands. Underneath it is still Chromium, so it can watch, as a current Firefox can.
// Stands in for the microphone with a steady hiss, the kind of noise noise cancelling takes
// out, and notes what each opening of it asked for in `__hywtAsked`. A test sets how loud the
// latest opening's hiss is through `__hywtVoice` (a quarter of full scale to start with).
const fakeNoisyMic = () => {
	window.__hywtAsked = [];
	navigator.mediaDevices.getUserMedia = async (constraints) => {
		window.__hywtAsked.push(constraints.audio);
		const sound = new AudioContext({sampleRate: 48000});
		const hiss = sound.createBuffer(1, sound.sampleRate, sound.sampleRate);
		const samples = hiss.getChannelData(0);
		for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
		const noise = sound.createBufferSource(), level = sound.createGain();
		noise.buffer = hiss;
		noise.loop = true;
		const out = sound.createMediaStreamDestination();
		level.gain.value = 0.25;
		window.__hywtVoice = level.gain;
		noise.connect(level).connect(out);
		noise.start();
		return out.stream;
	};
};

const asFirefox = () => {
	const browser = Object.getPrototypeOf(navigator);
	Object.defineProperty(browser, 'userAgentData', {get: () => undefined});
	Object.defineProperty(browser, 'userAgent', {get: () =>
		'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0'});
};

// Gives the page Firefox's way with speakers: the sound clock cannot be moved, only an <audio>
// element, and the browser is asked about each speaker (`selectAudioOutput`). `__hywtAsks`
// lists the ids asked about. `__hywtAnswer` is what the person answers next: 'refuse', 'later'
// for an asking that no click allowed, another device's id for a different pick in the
// browser's prompt, and anything else for a yes. `__hywtPlayer` is the element last moved.
const firefoxSpeakers = () => {
	delete AudioContext.prototype.setSinkId;
	window.__hywtAsks = [];
	window.__hywtAnswer = '';
	navigator.mediaDevices.selectAudioOutput = async ({deviceId} = {}) => {
		const answer = window.__hywtAnswer;
		window.__hywtAsks.push(deviceId);
		const refusal = (name) => Object.assign(new Error(name), {name});
		if (answer === 'refuse') throw refusal('NotAllowedError');
		if (answer === 'later') throw refusal('InvalidStateError');
		return {deviceId: answer || deviceId, kind: 'audiooutput', label: '', groupId: ''};
	};
	const move = HTMLMediaElement.prototype.setSinkId;
	HTMLMediaElement.prototype.setSinkId = function setSinkId(id) {
		window.__hywtPlayer = this;
		return move.call(this, id);
	};
};

// Gives the page a GPU's way with decoded pictures, in software: a decoder lends out at most
// `size` at a time and decodes no more until the page closes one, as Chromium's GPU decoders do
// (ten for H.264 at 1080p, twelve for HEVC, fourteen for AV1). What waits for a picture to
// come back counts in `decodeQueueSize`, as it does there.
const pooled = (size) => {
	const Real = window.VideoDecoder;
	const lenders = new WeakMap();
	const close = VideoFrame.prototype.close;
	VideoFrame.prototype.close = function closeFrame() {
		const lender = lenders.get(this);
		lenders.delete(this);
		close.call(this);
		if (lender) {
			lender.lent--;
			lender.lend();
		}
	};
	window.VideoDecoder = class extends Real {
		constructor(init) {
			super({
				error: init.error,
				output: (frame) => {
					this.flying--;
					this.lent++;
					lenders.set(frame, this);
					init.output(frame);
				},
			});
			Object.assign(this, {waiting: [], lent: 0, flying: 0});
		}

		get decodeQueueSize() {
			return super.decodeQueueSize + this.waiting.length;
		}

		lend() {
			while (this.state === 'configured' && this.waiting.length
				&& this.lent + this.flying < size) {
				this.flying++;
				super.decode(this.waiting.shift());
			}
		}

		decode(chunk) {
			this.waiting.push(chunk);
			this.lend();
		}

		// A new configuration starts at a keyframe: what waited for the old one is not decoded.
		configure(config) {
			this.waiting = [];
			super.configure(config);
		}

		reset() {
			this.waiting = [];
			this.flying = 0;
			super.reset();
		}

		close() {
			this.waiting = [];
			super.close();
		}
	};
};

// Picks the quality named `label` (as `540p · 30 fps`) from the toolbar's Quality menu.
const pickQuality = async (page, label) => {
	await page.click('#tool-quality');
	await page.waitForSelector('#quality-menu:not([hidden])');
	const exact = label.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
	await page.locator('#quality-items [data-level]').filter({
		has: page.locator('.menu-item-name', {hasText: new RegExp(`^${exact}$`)}),
	}).click();
	await page.waitForSelector('#quality-menu', {state: 'hidden'});
};

const room = (page, read) => page.evaluate(read);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A computed color as [r, g, b] in 0 to 255: Chromium writes a `color-mix` as `color(srgb ...)`.
const rgb = (color) => {
	const srgb = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)/.exec(color);
	if (srgb) return srgb.slice(1).map((part) => Math.round(part * 255));
	return /^rgba?\((\d+), (\d+), (\d+)/.exec(color).slice(1).map(Number);
};

module.exports = {WAIT_MS, asFirefox, closeAll, create, fakeGame, fakeMic, fakeNoisyMic, fakeTabWithSound,
	firefoxSpeakers, join, launch, loudness, meterStage, person, pickLevel, pickQuality, pictured, pooled,
	rgb, room, sleep,
	stagePeak, stagePeaks, startServer, turnServer, watches, watching};
