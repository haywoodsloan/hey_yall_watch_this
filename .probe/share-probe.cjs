// Does a page in a room keep its share going, and its place in the room, while it is hidden
// for minutes (behind another tab, or its window minimised)? The site's own code from a
// checkout (`--root`) and its own server on a free local port. Each scenario is one plain
// Chrome (or Edge) started by hand and driven over its debugging pipe, as a person's browser is,
// without Playwright's switches that turn background throttling off; the people watching are
// Playwright pages, which are never throttled.
//
//   direct  the hidden page shares; its viewer watches peer to peer (an open data channel).
//   relay   the hidden page shares; its viewer has no WebRTC, so it watches through the server.
//   idle    the hidden page only sits in a room where nobody shares.
//
//     node hidden-probe.cjs --root <checkout> [--chrome <exe>] [--hide tab|minimize]
//          [--hidden-s 240] [--scenarios direct,relay,idle] [--source fake|window]
//          [--out file.json] [--rehearse] [--motion 1920x1080] [--awake]
//
// A copy of ../minimized-share/hidden-probe.cjs that can also share the whole screen
// (`--source screen`, the moving window on it), and says what the capture was asked for and gives
// (`asked=`, `gives=`, capture-rate.js). `--bar hide` (Windows) also hides every window its own
// test browser still has while hidden, the browser's "is sharing your screen" bar, as a person's
// click on its Hide does, so that Windows counts the whole browser as out of sight. `--step 5` is
// the seconds between lines. `--quality 3` picks a rung (ladder.js's index: 2 is 1080p60, 3 is
// 1080p30), and `--ask 60` asks the capture for that rate whatever the site asks for.
//
// `--source fake` shares Chrome's own fake screen (moving test pattern); `--source window`
// shares a real window, which this opens itself: a page drawing a moving picture in a window
// titled "HYWT motion" (Playwright's Chromium, which keeps drawing when covered), `--motion` in
// size and all of it moving, whose own rate is read too (`source=`): a share can be no faster.
// `--awake` (Windows) turns the screen on and holds it on for the run, since Windows draws next
// to nothing while it is off. It prints
// a line every 10 s per scenario, then a summary, and HIDDEN_PROBE_DONE.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFile, spawn} = require('node:child_process');

const arg = (name, fallback) => {
	const at = process.argv.indexOf(`--${name}`);
	return at < 0 ? fallback : process.argv[at + 1];
};
const ROOT = path.resolve(arg('root', process.cwd()));
const OUT = arg('out', '');
const REHEARSE = process.argv.includes('--rehearse');
const HIDE = arg('hide', 'tab');
const HIDDEN_S = Number(arg('hidden-s', '240'));
const SHOWN_S = Number(arg('shown-s', '30'));
const SOURCE = arg('source', 'fake');
const IF_IDLE = process.argv.includes('--if-idle');
const AWAKE = process.argv.includes('--awake');
const [MOTION_W, MOTION_H] = arg('motion', '640x360').split('x').map(Number);
const BAR = arg('bar', ''), STEP = Number(arg('step', '10'));
let motionPage = null;
const SCENARIOS = arg('scenarios', 'direct,relay,idle').split(',').filter(Boolean);
// Script run in each hidden page before the site's own (a diagnosis), from a file.
const QUALITY = arg('quality', ''), ASK = Number(arg('ask', '0'));
const SHARER_INIT = (arg('sharer-init', '') ? fs.readFileSync(arg('sharer-init', ''), 'utf8') : '')
	+ (QUALITY ? `\ntry { localStorage.setItem('hywt.settings.v1', JSON.stringify({quality: ${Number(QUALITY)}})); } catch (e) {}` : '')
	+ (ASK ? `\n(() => {
		const at = (want) => ({...want, frameRate: {ideal: ${ASK}, max: ${ASK}}});
		const media = navigator.mediaDevices, real = media.getDisplayMedia.bind(media);
		media.getDisplayMedia = (options) => real({...options, video: at(options.video)});
		const apply = MediaStreamTrack.prototype.applyConstraints;
		MediaStreamTrack.prototype.applyConstraints = function (want) {
			return apply.call(this, this.kind === 'video' ? at(want) : want);
		};
	})();` : '');
const helpers = require(path.join(ROOT, 'tests/web/e2e/helpers.cjs'));
const {chromium} = require(require.resolve('playwright', {paths: [process.cwd(), __dirname, ROOT]}));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MOTION = 'HYWT motion';

const browserPath = () => {
	const given = arg('chrome', '');
	if (given) return given;
	if (REHEARSE || process.platform !== 'win32') return chromium.executablePath();
	for (const root of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'],
		process.env.LOCALAPPDATA]) {
		const at = root && path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe');
		if (at && fs.existsSync(at)) return at;
	}
	return '';
};

// A browser started as a person's would be, on a profile of its own, and its debugging pipe:
// messages end with a zero byte. On Windows a window opened from the background lies behind
// the desktop's others, which Chrome counts as hidden, so `--disable-backgrounding-occluded-
// windows` keeps it shown until the probe hides it; a minimised window or another tab in front
// still hides it, as for a person.
const launch = (exe, profile) => {
	const source = SOURCE === 'fake'
		? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']
		: SOURCE === 'screen' ? ['--auto-select-screen-capture-source']
			: [`--auto-select-window-capture-source-by-title=${MOTION}`];
	const child = spawn(exe, ['--remote-debugging-pipe', `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', '--window-position=40,40',
		'--window-size=1100,800', '--disable-backgrounding-occluded-windows',
		'--autoplay-policy=no-user-gesture-required', ...source,
		// A fresh Edge profile's own prompts keep its window from minimising.
		...(/msedge/i.test(exe) ? ['--disable-extensions', '--disable-sync',
			'--disable-features=msImplicitSignin,msForceBrowserSignIn'] : []),
		...(REHEARSE || process.platform === 'linux' ? ['--no-sandbox'] : []), 'about:blank'],
	{stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']});
	const [, , , toChrome, fromChrome] = child.stdio;
	const waiting = new Map();
	let buffer = Buffer.alloc(0), next = 0;
	fromChrome.on('data', (chunk) => {
		buffer = Buffer.concat([buffer, chunk]);
		for (let end = buffer.indexOf(0); end >= 0; end = buffer.indexOf(0)) {
			const message = JSON.parse(buffer.subarray(0, end).toString('utf8'));
			buffer = buffer.subarray(end + 1);
			const asked = message.id && waiting.get(message.id);
			if (!asked) continue;
			waiting.delete(message.id);
			if (message.error) asked.reject(new Error(`${asked.method}: ${message.error.message}`));
			else asked.resolve(message.result);
		}
	});
	fromChrome.on('error', () => {});
	toChrome.on('error', () => {});
	const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
		const id = ++next;
		waiting.set(id, {resolve, reject, method});
		toChrome.write(`${JSON.stringify({id, method, params, sessionId})}\0`);
	});
	const gone = new Promise((resolve) => child.once('exit', resolve));
	return {child, send, gone};
};

// What a hidden page counts for itself, without a timer of its own doing the counting: its
// signaling socket's drops and welcomes. `fires` is a once-a-second timer that does nothing
// else, to show how the browser is throttling the page's own timers.
const INSTRUMENT = `(() => {
	const room = window.__hywtTest.room();
	const probe = window.__probe = {drops: 0, welcomes: 0, fires: 0, events: []};
	const at = () => Math.round(performance.now());
	const dropped = room.net.dropped.bind(room.net);
	room.net.dropped = (...args) => {
		probe.drops++;
		probe.events.push([at(), 'drop', args[1]]);
		return dropped(...args);
	};
	const welcomed = room.welcomed.bind(room);
	room.welcomed = (...args) => {
		probe.welcomes++;
		probe.events.push([at(), 'welcome', !!(args[0] && args[0].resumed)]);
		return welcomed(...args);
	};
	probe.ticks = 0;
	const tick = room.tick.bind(room);
	room.tick = (...args) => {
		probe.ticks++;
		return tick(...args);
	};
	setInterval(() => { probe.fires++; }, 1000);
	return true;
})()`;
const SHARER_FACTS = `(async () => {
	const {audioContext} = await import('/js/engine/audio.js');
	const {links} = await import('/js/engine/state.js');
	const ctx = audioContext();
	const room = window.__hywtTest.room();
	const probe = window.__probe;
	const pace = ([...links.values()].find((link) => link.role === 'share' && link.picture) || {}).pace;
	const share = room.streams.shares.get('screen');
	const stats = share && share.stats || {};
	return {shown: document.visibilityState, connection: room.connection, net: room.net.state,
		sound: ctx ? {state: ctx.state, at: ctx.currentTime * 1000, wall: performance.now()} : null,
		drops: probe.drops, welcomes: probe.welcomes, fires: probe.fires, ticks: probe.ticks,
		events: probe.events.slice(-20), extra: window.__probeExtra ? window.__probeExtra() : null,
		share: share ? {state: stats.state || '', frames: stats.frames || 0,
			bytes: stats.bytes || 0, viewers: stats.viewers || 0, direct: stats.direct || 0,
			codec: stats.codec || '', layer: stats.layer || 0, width: stats.width || 0,
			height: stats.height || 0, quality: stats.quality || null,
			capture: (() => {
				const capture = room.captures.get('screen');
				const track = capture && capture.stream.getVideoTracks()[0];
				return track ? {...track.getSettings(), box: capture.box, muted: track.muted,
					asked: capture.rate, trial: capture.trial, pace} : null;
			})()} : null};
})()`;

// The viewer: its watch of the hidden page's screen, and each time the room marked that
// person away or back.
const VIEWER_WATCH = (name) => {
	const room = window.__hywtTest.room();
	if (!window.__awayLog) {
		window.__awayLog = [];
		let last = null;
		setInterval(() => {
			const member = [...room.members.values()].find((each) => each.name === name);
			const away = member ? !!member.away : null;
			if (away !== last) window.__awayLog.push([Math.round(performance.now()), away]);
			last = away;
		}, 50);
	}
	const member = [...room.members.values()].find((each) => each.name === name);
	const watcher = member && room.streams.watchers.get(`${member.id}:screen`);
	const stats = watcher && watcher.stats || {};
	return {away: window.__awayLog.filter((each) => each[1] === true).length,
		path: watcher ? watcher.path : '', live: !!(watcher && watcher.live),
		frames: stats.frames || 0, latency: stats.latency || 0, state: stats.state || ''};
};

const scenario = async (name, exe, server, viewerBrowser, report) => {
	const row = {name, samples: [], notes: []};
	report.scenarios.push(row);
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), `hywt-hidden-${name}-`));
	const browser = launch(exe, profile);
	const {send} = browser;
	let viewer = null;
	const who = `Hid${name[0].toUpperCase()}${name.slice(1)}`;
	try {
		let tab = null;
		for (let tries = 0; tries < 60 && !tab; tries++) {
			await sleep(250);
			const {targetInfos} = await send('Target.getTargets');
			tab = targetInfos.find((each) => each.type === 'page');
		}
		if (!tab) throw new Error('the browser opened no tab');
		const {sessionId} = await send('Target.attachToTarget', {targetId: tab.targetId,
			flatten: true});
		row.version = (await send('Browser.getVersion')).product;
		await send('Page.enable', {}, sessionId);
		await send('Page.addScriptToEvaluateOnNewDocument',
			{source: `window.__hywtTest = {};${name.includes('noaudio') ? ' window.__noShareAudio = true;' : ''}\n${SHARER_INIT}`}, sessionId);
		const evaluate = async (expression, gesture = false) => {
			const answer = await send('Runtime.evaluate', {expression, awaitPromise: true,
				returnByValue: true, userGesture: gesture}, sessionId);
			if (answer.exceptionDetails) {
				throw new Error(`${name}: the page threw: ${JSON.stringify(
					answer.exceptionDetails.exception || answer.exceptionDetails.text)}`);
			}
			return answer.result.value;
		};
		const until = async (expression, what, seconds = 30) => {
			for (let tries = 0; tries < seconds * 4; tries++) {
				if (await evaluate(expression).catch(() => false)) return;
				await sleep(250);
			}
			throw new Error(`${name}: waited ${seconds} s for ${what}`);
		};
		const type = (selector, value) => evaluate(`(() => {
			const box = document.querySelector(${JSON.stringify(selector)});
			box.focus();
			box.value = ${JSON.stringify(value)};
			box.dispatchEvent(new Event('input', {bubbles: true}));
		})()`);
		const press = (selector) => evaluate(
			`document.querySelector(${JSON.stringify(selector)}).click()`, true);

		await send('Page.navigate', {url: server.url}, sessionId);
		await until(`!!document.getElementById('lobby-create')`, 'the lobby');
		await sleep(1500);
		let code = '';
		if (name === 'idle') {
			viewer = await helpers.person(viewerBrowser, server.url);
			code = await helpers.create(viewer.page, 'Watcher');
			await type('#lobby-name', who);
			await type('#lobby-code', code);
			await press('#lobby-join');
		} else {
			await type('#lobby-name', who);
			await press('#lobby-create');
		}
		await until(`!document.getElementById('room').hidden`, 'the room');
		await until('!!(window.__hywtTest.room && window.__hywtTest.room())', 'the test hook');
		if (!code) code = (await evaluate(`document.getElementById('room-code').textContent`)).trim();
		await evaluate(INSTRUMENT);
		if (name !== 'idle') {
			viewer = await helpers.person(viewerBrowser, server.url,
				name.includes('relay') ? {init: 'delete window.RTCPeerConnection;'} : {});
			await helpers.join(viewer.page, 'Watcher', {code});
			await press('#tool-screen');
			await viewer.page.waitForFunction((sharer) => {
				const room = window.__hywtTest.room();
				const member = [...room.members.values()].find((each) => each.name === sharer);
				const watcher = member && room.streams.watchers.get(`${member.id}:screen`);
				return watcher && watcher.live && watcher.stats && watcher.stats.frames > 10;
			}, who, {timeout: 40000});
		}
		const {windowId} = await send('Browser.getWindowForTarget', {targetId: tab.targetId});
		let other = null;
		const hide = async () => {
			if (name.includes('visible')) return;
			if (HIDE === 'minimize') {
				await send('Browser.setWindowBounds', {windowId, bounds: {windowState: 'minimized'}});
			} else {
				other = await send('Target.createTarget', {url: 'about:blank'});
			}
		};
		const show = async () => {
			if (name.includes('visible')) return;
			if (HIDE === 'minimize') {
				await send('Browser.setWindowBounds', {windowId, bounds: {windowState: 'normal'}});
			} else if (other) {
				await send('Target.closeTarget', {targetId: other.targetId});
			}
			await send('Target.activateTarget', {targetId: tab.targetId}).catch(() => {});
		};
		const began = Date.now();
		const sample = async (phase) => {
			const one = {t: Math.round((Date.now() - began) / 100) / 10, phase,
				sharer: await evaluate(SHARER_FACTS),
				viewer: await viewer.page.evaluate(VIEWER_WATCH, who),
				drawn: motionPage ? await motionPage.evaluate(() => window.__drawn) : 0};
			row.samples.push(one);
			return one;
		};
		const run = async (phase, seconds) => {
			const end = Date.now() + seconds * 1000;
			let last = await sample(phase);
			let printed = last;
			while (Date.now() < end) {
				await sleep(2000);
				last = await sample(phase);
				if (last.t - printed.t >= STEP || Date.now() >= end) {
					const dt = last.t - printed.t;
					const s = last.sharer, v = last.viewer;
					const fps = name === 'idle' ? '-' : ((v.frames - printed.viewer.frames) / dt).toFixed(1);
					const drift = s.sound && printed.sharer.sound ? ((s.sound.at - printed.sharer.sound.at)
						- (s.sound.wall - printed.sharer.sound.wall)) / dt : null;
					const sent = s.share ? ((s.share.frames - printed.sharer.share.frames) / dt).toFixed(1) : '-';
					console.log(`[${name}] t=${last.t}s ${phase} page=${s.shown} net=${s.net} `
						+ `drops=${s.drops} welcomes=${s.welcomes} timer=${((s.fires
							- printed.sharer.fires) / dt).toFixed(2)}/s upkeep=${((s.ticks - printed.sharer.ticks)
							/ dt).toFixed(1)}/s encoded=${sent}/s codec=${s.share ? s.share.codec : '-'} `
						+ `size=${s.share ? `${s.share.width}x${s.share.height}` : '-'} source=${((last.drawn - printed.drawn) / dt).toFixed(1)}/s `
						+ `asked=${s.share && s.share.capture ? s.share.capture.asked : '-'} `
						+ `gives=${s.share && s.share.capture && s.share.capture.pace
							? s.share.capture.pace.rate.toFixed(1) : '-'} clock=${drift === null ? '-' : drift.toFixed(2)}ms/s viewer: ${v.path || '-'} ${fps}/s latency=${v.latency}ms away=${v.away}`
						+ (s.extra ? ` extra=${JSON.stringify(s.extra)}` : ''));
					printed = last;
				}
			}
		};
		await run('shown', SHOWN_S);
		await hide();
		await sleep(1500);
		if (BAR === 'hide') console.log(`[${name}] ${await barHidden(browser.child.pid, false)}`);
		if (!name.includes('visible') && await evaluate('document.visibilityState') !== 'hidden') {
			row.notes.push(`the page did not become hidden (${HIDE})`);
		}
		await run('hidden', HIDDEN_S);
		if (BAR === 'hide') console.log(`[${name}] ${await barHidden(browser.child.pid, true)}`);
		await show();
		await run('shown again', SHOWN_S);
	} catch (error) {
		row.error = String(error && error.stack || error);
		console.log(`[${name}] ERROR ${row.error}`);
	} finally {
		if (viewer) await viewer.close().catch(() => {});
		await send('Browser.close').catch(() => {});
		await Promise.race([browser.gone, sleep(5000)]);
		if (browser.child.exitCode === null) browser.child.kill();
		await sleep(500);
		try {
			fs.rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 500});
		} catch (e) {
			row.notes.push(`the temporary profile is still there: ${profile}`);
		}
	}
};

// A window that draws a moving picture for `--source window` to share: Playwright's own
// Chromium, whose switches keep it drawing while other windows cover it.
const motionWindow = async () => {
	const browser = await chromium.launch({headless: false, args: ['--window-position=0,0']});
	const page = await browser.newPage({viewport: {width: MOTION_W, height: MOTION_H}});
	// The whole picture moves each frame, as a game's does: stripes that scroll and a block that
	// jumps, over a still texture, so neither the capture nor the encoder can skip any of it.
	await page.setContent(`<title>${MOTION}</title><style>body{margin:0;overflow:hidden}</style>
		<canvas width=${MOTION_W} height=${MOTION_H}></canvas>
		<script>const pen = document.querySelector('canvas').getContext('2d');
		const W = ${MOTION_W}, H = ${MOTION_H}, tile = document.createElement('canvas');
		tile.width = W + 256; tile.height = H; const ink = tile.getContext('2d');
		for (let x = 0; x < W + 256; x += 32) for (let y = 0; y < H; y += 32) {
		ink.fillStyle = 'hsl(' + ((x * 7 + y * 13) % 256) + ' 60% ' + (25 + (x * y / 1024) % 40) + '%)';
		ink.fillRect(x, y, 32, 32); }
		window.__drawn = 0;
		const draw = (now) => { pen.drawImage(tile, -Math.floor(now / 3) % 256, 0);
		pen.fillStyle = '#fff'; pen.fillRect(now % (W - 80), H / 2, 80, 80);
		window.__drawn++; requestAnimationFrame(draw); };
		requestAnimationFrame(draw);</script>`);
	motionPage = page;
	return browser;
};

const summary = (row) => {
	const phases = {};
	for (const phase of ['shown', 'hidden', 'shown again']) {
		const list = row.samples.filter((each) => each.phase === phase);
		if (list.length < 2) continue;
		const first = list[0], last = list.at(-1), dt = last.t - first.t;
		const lat = list.map((each) => each.viewer.latency).filter((each) => each > 0);
		phases[phase] = {seconds: Math.round(dt),
			drops: last.sharer.drops - first.sharer.drops,
			timerPerS: +((last.sharer.fires - first.sharer.fires) / dt).toFixed(2),
			upkeepPerS: +((last.sharer.ticks - first.sharer.ticks) / dt).toFixed(1),
			soundClockMsPerS: last.sharer.sound && first.sharer.sound ? +(((last.sharer.sound.at
				- first.sharer.sound.at) - (last.sharer.sound.wall - first.sharer.sound.wall))
				/ dt).toFixed(3) : null,
			codec: last.sharer.share ? last.sharer.share.codec : null,
			viewerFps: +((last.viewer.frames - first.viewer.frames) / dt).toFixed(1),
			sourceFps: +((last.drawn - first.drawn) / dt).toFixed(1),
			size: last.sharer.share ? `${last.sharer.share.width}x${last.sharer.share.height}` : null,
			capture: last.sharer.share ? last.sharer.share.capture : null,
			encodedPerS: last.sharer.share ? +((last.sharer.share.frames
				- first.sharer.share.frames) / dt).toFixed(1) : null,
			latencyMs: lat.length ? {min: Math.min(...lat), max: Math.max(...lat)} : null,
			awayMarks: last.viewer.away - first.viewer.away,
			paths: [...new Set(list.map((each) => each.viewer.path))]};
	}
	return phases;
};

// Whether this computer is in use now: the GPU's load (where `nvidia-smi` is there) and the
// seconds since the last key press or mouse move (Windows). Null parts could not be read.
const busyNow = () => new Promise((resolve) => {
	if (process.platform !== 'win32') return resolve({gpu: null, idleS: null});
	execFile('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'],
		{timeout: 5000, windowsHide: true}, (error, out) => {
			const gpu = error ? null : Number(String(out).trim().split('\n')[0]);
			const script = `Add-Type @'
using System; using System.Runtime.InteropServices;
public static class HywtIdle { [StructLayout(LayoutKind.Sequential)] struct LII { public uint cbSize; public uint dwTime; }
[DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII p);
public static uint Ms() { LII l = new LII(); l.cbSize = 8; GetLastInputInfo(ref l); return (uint)Environment.TickCount - l.dwTime; } }
'@
Write-Output ("IDLE " + [HywtIdle]::Ms())`;
			execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
				{timeout: 20000, windowsHide: true}, (err, said) => {
					const match = /IDLE (\d+)/.exec(String(said || ''));
					resolve({gpu: Number.isFinite(gpu) ? gpu : null,
						idleS: match ? Math.round(Number(match[1]) / 1000) : null});
				});
		});
});

// Hides (or with `show`, shows again) the windows of our own test browser, process `pid`, that are
// still on the screen, and says which they were.
let barWindows = [];
const barHidden = (pid, show) => new Promise((resolve) => {
	if (process.platform !== 'win32') return resolve('not Windows');
	const script = `Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class HywtBar { delegate bool Each(IntPtr w, IntPtr l);
[DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr l);
[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint p);
[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
[DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
[DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int c);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder s, int n);
public static string Hide(uint pid) { var said = new List<string>(); EnumWindows((w, l) => { uint p; GetWindowThreadProcessId(w, out p);
if (p == pid && IsWindowVisible(w) && !IsIconic(w)) { var s = new StringBuilder(200); GetWindowText(w, s, 200); ShowWindow(w, 0); said.Add(w.ToInt64() + "=" + s); }
return true; }, IntPtr.Zero); return String.Join("; ", said); }
public static void Show(long w) { ShowWindow(new IntPtr(w), 8); } }
'@
${show ? barWindows.map((each) => `[HywtBar]::Show(${each})`).join('\n') + '\nWrite-Output "BAR shown"'
		: `Write-Output ("BAR " + [HywtBar]::Hide(${pid}))`}`;
	execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
		{timeout: 20000, windowsHide: true}, (error, out) => {
			const said = String(out || '').trim();
			if (!show) barWindows = [...said.matchAll(/(\d+)=/g)].map((each) => each[1]);
			resolve(error ? `failed: ${error.message.slice(0, 200)}` : said);
		});
});

// Turns the screen on and holds it and the computer awake until the probe ends (a helper that
// goes with it, or by itself after 15 minutes): a mouse move of nothing wakes a screen that is
// off, which holding it on alone does not.
const holdAwake = () => {
	const script = `Add-Type @'
using System; using System.Runtime.InteropServices;
public static class HywtAwake { [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e); }
'@
[HywtAwake]::mouse_event(1, 0, 0, 0, [UIntPtr]::Zero)
[HywtAwake]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero)
[HywtAwake]::mouse_event(1, 4294967295, 0, 0, [UIntPtr]::Zero)
Write-Output ("AWAKE " + [HywtAwake]::SetThreadExecutionState(2147483651))
Start-Sleep -Seconds 900`;
	const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
		{stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true});
	child.stdout.on('data', (said) => console.log(String(said).trim()));
	return child;
};
// Whether nobody is signed in at the screen now: Windows' lock screen runs as LogonUI.
const locked = () => new Promise((resolve) => {
	execFile('tasklist', ['/FI', 'IMAGENAME eq LogonUI.exe', '/NH'], {timeout: 10000,
		windowsHide: true}, (error, out) => resolve(!error && /LogonUI/i.test(String(out))));
});

(async () => {
	if (process.platform === 'win32' && SOURCE !== 'fake' && await locked()) {
		console.log('HIDDEN_PROBE_LOCKED');
		process.exit(3);
	}
	if (IF_IDLE) {
		const readings = [];
		for (let at = 0; at < 5; at++) {
			readings.push(await busyNow());
			await sleep(1000);
		}
		const gpus = readings.map((each) => each.gpu).filter((each) => each !== null);
		const gpu = gpus.length ? Math.round(gpus.reduce((a, b) => a + b, 0) / gpus.length) : null;
		const idleS = readings.at(-1).idleS;
		console.log(`computer: GPU ${gpu === null ? 'not read' : `${gpu}%`}, last input ${
			idleS === null ? 'not read' : `${idleS} s ago`}`);
		if ((gpu !== null && gpu > 30) || (idleS !== null && idleS < 180)) {
			console.log(`HIDDEN_PROBE_BUSY gpu=${gpu} idle=${idleS}`);
			process.exit(2);
		}
	}
	const exe = browserPath();
	if (!exe) throw new Error('No browser found: name it with --chrome');
	const report = {root: ROOT, browser: exe, hide: HIDE, hiddenS: HIDDEN_S, source: SOURCE,
		scenarios: []};
	const awake = AWAKE && process.platform === 'win32' ? holdAwake() : null;
	if (awake) await sleep(6000);
	const server = await helpers.startServer();
	const viewerBrowser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
	const motion = SOURCE !== 'fake' ? await motionWindow() : null;
	try {
		await Promise.all(SCENARIOS.map((name, at) => sleep(at * 4000)
			.then(() => scenario(name, exe, server, viewerBrowser, report))));
	} finally {
		await viewerBrowser.close().catch(() => {});
		if (motion) await motion.close().catch(() => {});
		await server.stop().catch(() => {});
		if (awake) awake.kill();
	}
	for (const row of report.scenarios) {
		row.summary = summary(row);
		console.log(`SUMMARY ${row.name} ${row.version || ''} ${JSON.stringify(row.summary)}`
			+ (row.notes.length ? ` notes=${JSON.stringify(row.notes)}` : '')
			+ (row.error ? ' ERROR' : ''));
	}
	if (OUT) fs.writeFileSync(OUT, JSON.stringify(report, null, 1));
	console.log('HIDDEN_PROBE_DONE');
	process.exit(0);
})().catch((error) => {
	console.error(error);
	console.log('HIDDEN_PROBE_FAILED error');
	process.exit(1);
});
