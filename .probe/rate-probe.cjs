// How many different pictures a second does a browser's screen capture hand a page, and which of
// the shared window's own pictures are they? One plain Chrome (or Edge) driven over its
// debugging pipe captures a window this opens itself ("HYWT rate", which draws a new picture each
// screen refresh and writes that picture's number into it as a row of black and white cells), at
// each frame rate asked for. Nothing leaves this computer, and no picture is kept: a pass keeps
// only each picture's time and number.
//
//     node rate-probe.cjs --root <checkout> [--chrome <exe>] [--passes w60,w120,...]
//          [--seconds 10] [--size 1920x1080] [--box 1920x1080] [--if-idle] [--awake]
//          [--log <file>] [--out file.json] [--hz 120]
//
// A pass is <what><rate>[r]: w a window, s the whole screen, t a tab of the same browser (one of
// the three a run, since the browser is told at its start which to pick for itself); the
// frame rate given as ideal and max, 0 for none; r reads the numbers (which costs CPU of its own,
// so a pass without it is the one to compare costs by). `idle` captures nothing.
// `--hz` (Windows) runs the main screen at that refresh rate meanwhile, where it lists it at its
// size: a temporary mode, which Windows takes back by itself when the helper that asked goes.
// Prints a PASS line each, then RATE_PROBE_DONE.

const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const {execFile, spawn} = require('node:child_process');

const arg = (name, fallback) => {
	const at = process.argv.indexOf(`--${name}`);
	return at < 0 ? fallback : process.argv[at + 1];
};
const has = (name) => process.argv.includes(`--${name}`);
const ROOT = path.resolve(arg('root', process.cwd()));
const PASSES = arg('passes', 'idle,w60r,w120r,w60,w120').split(',').filter(Boolean);
const SECONDS = Number(arg('seconds', '10'));
const [W, H] = arg('size', '1920x1080').split('x').map(Number);
const [BOX_W, BOX_H] = arg('box', '1920x1080').split('x').map(Number);
const LOG = arg('log', '');
// What the passes of one run capture: the browser picks one kind of source by itself.
const KIND = (PASSES.find((each) => each !== 'idle') || 'w')[0];
if (PASSES.some((each) => each !== 'idle' && each[0] !== KIND)) throw new Error('One kind of source a run');
const {chromium} = require(require.resolve('playwright', {paths: [process.cwd(), __dirname, ROOT]}));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TITLE = 'HYWT rate', TAB = 'HYWT tab rate', CELLS = 16;

const browserPath = () => {
	const given = arg('chrome', '');
	if (given) return given;
	if (process.platform !== 'win32') return chromium.executablePath();
	for (const root of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'],
		process.env.LOCALAPPDATA]) {
		const at = root && path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe');
		if (at && fs.existsSync(at)) return at;
	}
	return '';
};

const launch = (exe, profile) => {
	const child = spawn(exe, ['--remote-debugging-pipe', `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', '--window-position=40,40',
		'--window-size=900,600', '--disable-backgrounding-occluded-windows',
		KIND === 's' ? '--auto-select-screen-capture-source'
			: KIND === 't' ? `--auto-select-tab-capture-source-by-title=${TAB}`
				: `--auto-select-window-capture-source-by-title=${TITLE}`,
		...(LOG ? ['--enable-logging', `--log-file=${path.resolve(LOG)}`,
			'--vmodule=*desktop_capture*=1,*fallback_desktop*=1,*wgc_*=1'] : []),
		...(/msedge/i.test(exe) ? ['--disable-extensions', '--disable-sync',
			'--disable-features=msImplicitSignin,msForceBrowserSignIn'] : []),
		...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'about:blank'],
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

// The moving picture: scrolling stripes, and along the bottom tenth the picture's number, its
// lowest bit first, one cell a bit, white for 1.
const MOVING = (title) => `<!doctype html><title>${title}</title>
<style>html,body{margin:0;overflow:hidden;background:#000}canvas{display:block;width:100vw;height:100vh}</style>
<canvas width=${W} height=${H}></canvas><script>
const pen = document.querySelector('canvas').getContext('2d');
const W = ${W}, H = ${H}, tile = document.createElement('canvas');
tile.width = W + 256; tile.height = H; const ink = tile.getContext('2d');
for (let x = 0; x < W + 256; x += 32) for (let y = 0; y < H; y += 32) {
ink.fillStyle = 'hsl(' + ((x * 7 + y * 13) % 256) + ' 60% ' + (25 + (x * y / 1024) % 40) + '%)';
ink.fillRect(x, y, 32, 32); }
window.__drawn = 0;
const draw = (now) => { const n = ++window.__drawn;
pen.drawImage(tile, -Math.floor(now / 3) % 256, 0);
const cell = W / ${CELLS}, top = H * 0.86;
for (let bit = 0; bit < ${CELLS}; bit++) { pen.fillStyle = (n >> bit) & 1 ? '#fff' : '#000';
pen.fillRect(bit * cell, top, cell + 1, H - top); }
requestAnimationFrame(draw); };
requestAnimationFrame(draw);</script>`;

// The page under test. The frames are read in a worker, as the site's share does.
const WORKER = `onmessage = async ({data}) => {
	const {readable, seconds, read, cells} = data;
	const reader = readable.getReader(), times = [], arrived = [], numbers = [];
	let size = '', format = '';
	const lens = read ? new OffscreenCanvas(cells * 4, 1).getContext('2d', {willReadFrequently: true}) : null;
	const end = performance.now() + seconds * 1000;
	setTimeout(() => reader.cancel().catch(() => {}), seconds * 1000 + 50);
	while (performance.now() < end) {
		const got = await reader.read().catch(() => ({done: true}));
		if (got.done) break;
		const frame = got.value;
		times.push(frame.timestamp / 1000); arrived.push(performance.now());
		size = frame.displayWidth + 'x' + frame.displayHeight; format = frame.format;
		if (lens) {
			lens.drawImage(frame, 0, Math.floor(frame.displayHeight * 0.95), frame.displayWidth, 2, 0, 0, cells * 4, 1);
			const px = lens.getImageData(0, 0, cells * 4, 1).data;
			let n = 0;
			for (let bit = 0; bit < cells; bit++) {
				const at = (bit * 4 + 2) * 4;
				if (px[at] + px[at + 1] + px[at + 2] > 382) n |= 1 << bit;
			}
			numbers.push(n);
		}
		frame.close();
	}
	postMessage({times, arrived, numbers, size, format});
};`;
const PAGE = `<!doctype html><title>HYWT capture</title><body><script>
window.pass = async (what, rate, seconds, read) => {
	const stream = await navigator.mediaDevices.getDisplayMedia({
		video: {width: {ideal: ${BOX_W}, max: ${BOX_W}}, height: {ideal: ${BOX_H}, max: ${BOX_H}},
			...(rate ? {frameRate: {ideal: rate, max: rate}} : {}),
			displaySurface: what === 's' ? 'monitor' : what === 't' ? 'browser' : 'window'}, audio: false});
	const track = stream.getVideoTracks()[0], settings = track.getSettings();
	const el = document.createElement('video');
	el.muted = true; el.autoplay = true; el.width = 320; el.srcObject = stream;
	document.body.append(el);
	await el.play();
	await new Promise((resolve) => setTimeout(resolve, 1500));
	const clone = track.clone();
	const readable = new MediaStreamTrackProcessor({track: clone}).readable;
	const worker = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(WORKER)}])));
	window.__started && window.__started();
	const out = await new Promise((resolve) => { worker.onmessage = (e) => resolve(e.data);
		worker.postMessage({readable, seconds, read, cells: ${CELLS}}, [readable]); });
	worker.terminate();
	out.settings = settings;
	clone.stop(); track.stop(); el.remove();
	return out;
};</script>`;

const gpuNow = () => new Promise((resolve) => execFile('nvidia-smi',
	['--query-gpu=utilization.gpu,utilization.encoder,power.draw', '--format=csv,noheader,nounits'],
	{timeout: 5000, windowsHide: true}, (error, out) => resolve(error ? null
		: String(out).trim().split('\n')[0].split(',').map(Number))));
const idleS = () => new Promise((resolve) => {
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
			resolve(match ? Math.round(Number(match[1]) / 1000) : null);
		});
});
const locked = () => new Promise((resolve) => {
	execFile('tasklist', ['/FI', 'IMAGENAME eq LogonUI.exe', '/NH'], {timeout: 10000,
		windowsHide: true}, (error, out) => resolve(!error && /LogonUI/i.test(String(out))));
});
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
Start-Sleep -Seconds 600`;
	const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
		{stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true});
	child.stdout.on('data', (said) => console.log(String(said).trim()));
	return child;
};

// Reads the main screen's mode, and with `hz` holds it at that refresh rate until stopped.
const screenMode = (hz) => new Promise((resolve) => {
	const script = `Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class HywtMode {
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct DEVMODE {
[MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
public ushort dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public uint dmFields;
public int dmPositionX, dmPositionY; public uint dmDisplayOrientation, dmDisplayFixedOutput;
public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
[MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
public ushort dmLogPixels; public uint dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags,
dmDisplayFrequency, dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2,
dmPanningWidth, dmPanningHeight; }
[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettingsW(string d, int n, ref DEVMODE m);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsW(ref DEVMODE m, uint f);
[DllImport("user32.dll", EntryPoint = "ChangeDisplaySettingsW")] static extern int Restore(IntPtr m, uint f);
static DEVMODE Now() { DEVMODE m = new DEVMODE(); m.dmSize = (ushort)Marshal.SizeOf(typeof(DEVMODE));
EnumDisplaySettingsW(null, -1, ref m); return m; }
public static string Read() { DEVMODE m = Now(); SortedSet<uint> all = new SortedSet<uint>();
DEVMODE e = new DEVMODE(); e.dmSize = m.dmSize;
for (int i = 0; EnumDisplaySettingsW(null, i, ref e); i++)
if (e.dmPelsWidth == m.dmPelsWidth && e.dmPelsHeight == m.dmPelsHeight) all.Add(e.dmDisplayFrequency);
return m.dmPelsWidth + "x" + m.dmPelsHeight + "@" + m.dmDisplayFrequency + " offers " + string.Join(",", all); }
public static int Set(uint hz) { DEVMODE m = Now(); m.dmDisplayFrequency = hz; m.dmFields = 0x580000;
return ChangeDisplaySettingsW(ref m, 4); }
public static int Back() { return Restore(IntPtr.Zero, 0); } }
'@
Write-Output ("SCREEN " + [HywtMode]::Read())
${hz ? `Write-Output ("SET " + [HywtMode]::Set(${hz}))
Start-Sleep -Seconds 1
Write-Output ("SCREEN " + [HywtMode]::Read())
Write-Output "HELD"
$null = [Console]::In.ReadLine()
Write-Output ("BACK " + [HywtMode]::Back())
Start-Sleep -Seconds 1
Write-Output ("SCREEN " + [HywtMode]::Read())` : ''}`;
	const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
	{stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true});
	const gone = new Promise((done) => child.once('exit', done));
	const stop = async () => {
		if (child.exitCode !== null) return;
		child.stdin.write('\n');
		await Promise.race([gone, sleep(8000)]);
		if (child.exitCode === null) child.kill();
	};
	child.stdout.on('data', (said) => {
		const text = String(said).trim();
		if (text) console.log(text);
		if (/HELD/.test(text)) resolve(stop);
	});
	gone.then(() => resolve(async () => {}));
	setTimeout(() => resolve(stop), 30000);
});

const counted = (list) => {
	const map = {};
	for (const each of list) map[each] = (map[each] || 0) + 1;
	return map;
};
const quantile = (list, q) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * q)];

(async () => {
	const windows = process.platform === 'win32';
	if (windows && await locked()) { console.log('RATE_PROBE_LOCKED'); process.exit(3); }
	if (has('if-idle') && windows) {
		const idle = await idleS(), gpu = await gpuNow();
		console.log(`computer: last input ${idle} s ago, GPU ${gpu ? gpu[0] : '?'}%`);
		if ((idle !== null && idle < 180) || (gpu && gpu[0] > 30)) {
			console.log('RATE_PROBE_BUSY');
			process.exit(2);
		}
	}
	const exe = browserPath();
	if (!exe) throw new Error('No browser found: name it with --chrome');
	const awake = has('awake') && windows ? holdAwake() : null;
	if (awake) await sleep(5000);
	const modeBack = windows ? await screenMode(Number(arg('hz', '0'))) : async () => {};
	if (has('hz')) await sleep(3000);
	const server = http.createServer((req, res) => {
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		res.end(req.url === '/tab' ? MOVING(TAB) : PAGE);
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const url = `http://127.0.0.1:${server.address().port}`;
	const motion = await chromium.launch({headless: false, args: ['--window-position=0,0']});
	const moving = await motion.newPage({viewport: {width: W, height: H}});
	await moving.setContent(MOVING(TITLE));
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-rate-'));
	const browser = launch(exe, profile), {send} = browser;
	const report = {exe, passes: []};
	try {
		let tab = null;
		for (let tries = 0; tries < 60 && !tab; tries++) {
			await sleep(250);
			tab = (await send('Target.getTargets')).targetInfos.find((each) => each.type === 'page');
		}
		if (!tab) throw new Error('the browser opened no tab');
		report.version = (await send('Browser.getVersion')).product;
		const {sessionId} = await send('Target.attachToTarget', {targetId: tab.targetId, flatten: true});
		const evaluate = async (expression) => {
			const answer = await send('Runtime.evaluate', {expression, awaitPromise: true,
				returnByValue: true, userGesture: true}, sessionId);
			if (answer.exceptionDetails) throw new Error(JSON.stringify(
				answer.exceptionDetails.exception || answer.exceptionDetails.text).slice(0, 400));
			return answer.result.value;
		};
		await send('Page.navigate', {url: `${url}/`}, sessionId);
		await sleep(1500);
		if (KIND === 't') {
			await send('Target.createTarget', {url: `${url}/tab`, newWindow: true});
			await sleep(2000);
		}
		// The screen's refresh rate as the page sees it: a second of animation frames.
		report.refresh = await evaluate(`new Promise((done) => { const at = []; const step = (now) => {
			at.push(now); if (now - at[0] < 1500) requestAnimationFrame(step);
			else done((at.length - 1) * 1000 / (now - at[0])); }; requestAnimationFrame(step); })`);
		console.log(`browser ${report.version}, refresh seen ${report.refresh.toFixed(1)} Hz`);
		const cpu = async () => {
			const {processInfo} = await send('SystemInfo.getProcessInfo');
			const sum = {};
			for (const each of processInfo) sum[each.type] = (sum[each.type] || 0) + each.cpuTime;
			return sum;
		};
		for (const name of PASSES) {
			const row = {name};
			report.passes.push(row);
			try {
				const [, what, rate, read] = /^([wst])(\d+)(r?)$/.exec(name) || [null, '', '0', ''];
				const from = await cpu(), at = Date.now(), drawn = await moving.evaluate(() => window.__drawn);
				const gpus = [];
				const reading = setInterval(() => gpuNow().then((each) => each && gpus.push(each)), 1000);
				let out = null;
				if (name === 'idle') await sleep(SECONDS * 1000);
				else out = await evaluate(`pass('${what}', ${rate}, ${SECONDS}, ${!!read})`);
				clearInterval(reading);
				const wall = (Date.now() - at) / 1000, to = await cpu();
				row.source = +((await moving.evaluate(() => window.__drawn) - drawn) / wall).toFixed(1);
				row.cpu = Object.fromEntries(Object.keys(to).map((each) => [each,
					+(((to[each] || 0) - (from[each] || 0)) / wall * 100).toFixed(1)]));
				const mid = gpus.slice(2);
				if (mid.length) row.gpu = ['use', 'encoder', 'watts'].map((each, i) => `${each} ${
					Math.round(mid.reduce((sum, one) => sum + one[i], 0) / mid.length)}`).join(', ');
				if (out) {
					const {times} = out, gaps = times.slice(1).map((each, i) => each - times[i]);
					const span = out.arrived.at(-1) - out.arrived[0];
					row.fps = +((times.length - 1) * 1000 / span).toFixed(1);
					row.size = out.size;
					row.format = out.format;
					row.surface = out.settings.displaySurface;
					row.asked = out.settings.frameRate;
					row.gapMs = {p10: quantile(gaps, 0.1), p50: quantile(gaps, 0.5), p90: quantile(gaps, 0.9)};
					for (const key of Object.keys(row.gapMs)) row.gapMs[key] = +row.gapMs[key].toFixed(2);
					row.gapCounts = counted(gaps.map((each) => Math.round(each)));
					if (out.numbers.length) {
						const steps = out.numbers.slice(1).map((each, i) => (each - out.numbers[i] + 65536) % 65536);
						row.steps = counted(steps.map((each) => each > 12 ? 'more' : each));
						row.different = +(steps.filter((each) => each > 0).length * 1000 / span).toFixed(1);
					}
				}
			} catch (error) {
				row.error = String(error && error.message || error);
			}
			console.log(`PASS ${JSON.stringify(row)}`);
			await sleep(1000);
		}
	} finally {
		await send('Browser.close').catch(() => {});
		await Promise.race([browser.gone, sleep(5000)]);
		if (browser.child.exitCode === null) browser.child.kill();
		await motion.close().catch(() => {});
		server.close();
		await modeBack();
		if (awake) awake.kill();
		await sleep(500);
		try {
			fs.rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 500});
		} catch (e) { console.log(`the temporary profile is still there: ${profile}`); }
	}
	if (arg('out', '')) fs.writeFileSync(arg('out', ''), JSON.stringify(report, null, 1));
	console.log('RATE_PROBE_DONE');
	process.exit(0);
})().catch((error) => {
	console.error(error);
	console.log('RATE_PROBE_FAILED');
	process.exit(1);
});
