// Does a browser's screen capture slow down when the browser is out of sight, in which of the ways
// it can be, and does asking for more help? One plain Chrome (or Edge) shares the whole screen
// once, a page of this kit draws a new picture each screen refresh, and in every state the capture
// is asked for each rate in turns there and back (60, 120, 30, 30, 120, 60), so that a drift over
// time shows as spread and not as a difference. The states are taken in order, then in reverse.
// Nothing leaves this computer and no picture is kept, only each picture's time.
//
//     node sight-probe.cjs --root <checkout> [--chrome <exe>] [--awake] [--wait-idle 0]
//          [--states view,cover,cover-bar,min,min-bar] [--asks 60,120,30] [--rounds 2]
//          [--fix-in min-bar,cover-bar] [--fixes plain,timers,sound,pip,video,floor]
//          [--fix-rounds 1] [--last min-bar-still,min-bar-floor-still] [--seconds 4] [--out file.json]
//
//   view   the browser's window in front
//   cover  a full-screen window over it, its "is sharing your screen" bar still showing
//   min    minimised, the bar showing
//   -bar   the same with the bar minimised, as its Hide does
//   -gone  the same with the bar's window hidden outright (SW_HIDE), which no person can do: how
//          this kit's first probes hid it
//
// `--low 40`: a state whose 60 came at less than that on average is entered again with Windows told
// not to slow the browser's timers, there and back (plain, -timers, -timers, plain). `--hold min-bar
// --hold-s 60`: one state kept that long before it is measured, for a slowdown that comes late.
//
// Then, asked for 60 only and in each state of --fix-in, what might bring the rate back, again
// there and back:
//
//   -timers  Windows told not to slow this browser's timers (SetProcessInformation, from outside,
//            on this test's own browser): the proof of the cause, and what Chrome itself could do
//   -sound   the page plays a faint tone (Windows also goes by what is heard)
//   -pip     a small window of the page stays on top (document picture-in-picture), in magenta;
//            `pipSeen` is how much of the captured screen is magenta
//   -video   the same with a playing video (video picture-in-picture)
//   -floor   the capture asked for at least 60 (`frameRate: {min: 60}`), not only for 60 at best
//   -still   the screen's moving picture stopped, in --last only: what a floor costs
//
// `--switch disable-backgrounding-occluded-windows` starts the browser with one more switch (the
// kit's other probes have that one, a person's browser does not).
//
// Every state is checked by asking Windows which window lies on top at points over the browser's
// windows (STATE lines: shown points of 81). `--wait-idle 240` waits up to that many minutes for
// nobody to have used the computer for 5, its GPU at 30% or less. Prints a PASS line each (`cpu`:
// percent of one core, the browser's own process and its pages), a SUMMARY line for each state and
// rate (passes, least, mean, most), then SIGHT_PROBE_DONE.

const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const readline = require('node:readline');
const {execFile, spawn} = require('node:child_process');

const arg = (name, fallback) => {
	const at = process.argv.indexOf(`--${name}`);
	return at < 0 ? fallback : process.argv[at + 1];
};
const has = (name) => process.argv.includes(`--${name}`);
const ROOT = path.resolve(arg('root', process.cwd()));
const STATES = arg('states', 'view,cover,cover-bar,min,min-bar').split(',');
const ASKS = arg('asks', '60,120,30').split(',').map(Number);
const ROUNDS = Number(arg('rounds', '2')), SECONDS = Number(arg('seconds', '4'));
const FIX_IN = arg('fix-in', 'min-bar,cover-bar').split(',').filter(Boolean);
const FIXES = arg('fixes', 'plain,timers,sound,pip,video,floor').split(',').filter(Boolean);
const FIX_ROUNDS = Number(arg('fix-rounds', '1'));
const LAST = arg('last', 'min-bar-still,min-bar-floor-still').split(',').filter(Boolean);
const LOW = Number(arg('low', '0')), HOLD = arg('hold', ''), HOLD_S = Number(arg('hold-s', '60'));
const WAIT_IDLE = Number(arg('wait-idle', '0'));
const W = 1920, H = 1080, KIND = 's', CELLS = 16, TITLE = 'HYWT rate', TAB = '';
const LOG = '';
const WINDOWS = process.platform === 'win32';
const {chromium} = require(require.resolve('playwright', {paths: [process.cwd(), __dirname, ROOT]}));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
		'--window-size=900,600',
		KIND === 's' ? '--auto-select-screen-capture-source'
			: KIND === 't' ? `--auto-select-tab-capture-source-by-title=${TAB}`
				: `--auto-select-window-capture-source-by-title=${TITLE}`,
		...(arg('switch', '') ? [`--${arg('switch', '')}`] : []),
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
const draw = (now) => { if (window.__still) { requestAnimationFrame(draw); return; }
const n = ++window.__drawn;
pen.drawImage(tile, -Math.floor(now / 3) % 256, 0);
const cell = W / ${CELLS}, top = H * 0.86;
for (let bit = 0; bit < ${CELLS}; bit++) { pen.fillStyle = (n >> bit) & 1 ? '#fff' : '#000';
pen.fillRect(bit * cell, top, cell + 1, H - top); }
requestAnimationFrame(draw); };
requestAnimationFrame(draw);</script>`;


const WORKER = `onmessage = async ({data}) => {
	const reader = data.readable.getReader(), times = [], arrived = [];
	setTimeout(() => reader.cancel().catch(() => {}), data.seconds * 1000);
	let magenta = null;
	for (;;) {
		const got = await reader.read().catch(() => ({done: true}));
		if (got.done) break;
		if (data.look && magenta === null) {
			const pen = new OffscreenCanvas(480, 270).getContext('2d', {willReadFrequently: true});
			pen.drawImage(got.value, 0, 0, 480, 270);
			const px = pen.getImageData(0, 0, 480, 270).data;
			magenta = 0;
			for (let i = 0; i < px.length; i += 4) {
				if (px[i] > 200 && px[i + 1] < 60 && px[i + 2] > 200) magenta++;
			}
			magenta = +(magenta / 480 / 270 * 100).toFixed(1);
		}
		times.push(got.value.timestamp / 1000); arrived.push(performance.now());
		got.value.close();
	}
	postMessage({times, arrived, magenta});
};`;
const PAGE = `<!doctype html><title>HYWT capture</title><body><script>
let track = null, tone = null, over = null, clip = null;
const box = (rate, floor) => ({width: {ideal: ${W}, max: ${W}}, height: {ideal: ${H}, max: ${H}},
	frameRate: {...(floor ? {min: rate} : {}), ideal: rate, max: rate}});
window.begin = async (rate) => {
	const stream = await navigator.mediaDevices.getDisplayMedia({video: {...box(rate),
		displaySurface: 'monitor'}, audio: false});
	track = stream.getVideoTracks()[0];
	const el = document.createElement('video');
	el.muted = true; el.autoplay = true; el.width = 320; el.srcObject = stream;
	document.body.append(el);
	await el.play();
	return track.getSettings();
};
window.measure = async (rate, seconds, floor, look) => {
	await track.applyConstraints(box(rate));
	await new Promise((resolve) => setTimeout(resolve, 700));
	// A floor stays with its track for good, so only this pass's own copy gets one.
	const clone = track.clone();
	if (floor) await clone.applyConstraints(box(rate, true));
	const worker = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(WORKER)}])));
	const readable = new MediaStreamTrackProcessor({track: clone}).readable;
	const out = await new Promise((resolve) => { worker.onmessage = (e) => resolve(e.data);
		worker.postMessage({readable, seconds, look}, [readable]); });
	clone.stop(); worker.terminate();
	return {...out, asked: track.getSettings().frameRate, shown: document.visibilityState};
};
window.sound = async (on) => {
	if (tone) { await tone.close(); tone = null; }
	if (!on) return 'off';
	tone = new AudioContext();
	const from = tone.createOscillator(), level = tone.createGain();
	from.frequency.value = 220; level.gain.value = 0.004;
	from.connect(level).connect(tone.destination); from.start();
	await tone.resume();
	return tone.state;
};
window.small = async (kind) => {
	if (over) { over.close(); over = null; }
	if (document.pictureInPictureElement) await document.exitPictureInPicture();
	if (kind === 'pip') {
		over = await documentPictureInPicture.requestWindow({width: 320, height: 180});
		over.document.body.style.cssText = 'margin:0;background:#f0f';
		return over.innerWidth + 'x' + over.innerHeight;
	}
	if (kind !== 'video') return 'none';
	if (!clip) {
		const canvas = document.createElement('canvas');
		canvas.width = 320; canvas.height = 180;
		const pen = canvas.getContext('2d');
		pen.fillStyle = '#f0f'; pen.fillRect(0, 0, 320, 180);
		clip = document.createElement('video');
		clip.muted = true; clip.srcObject = canvas.captureStream(5);
		document.body.append(clip);
		pen.fillRect(0, 0, 320, 180);
		await clip.play();
	}
	const shown = await clip.requestPictureInPicture();
	return shown.width + 'x' + shown.height;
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
Start-Sleep -Seconds 1200`;
	const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
		{stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true});
	child.stdout.on('data', (said) => console.log(String(said).trim()));
	return child;
};


// A helper that acts on windows for as long as the probe runs, one command a line: `list <pid>` the
// windows of a process still on the screen (handle, whether minimised, at how many of 81 points
// over it it lies on top, title), `find <title>` the handle of a window by its title, `hide`
// and `show <handle>` minimise and restore it without activating it, `top <handle>` puts it above
// the others that do not stay on top, and `timers <pid> 1|0` tells Windows not to slow that
// process's timers, or to decide by itself again (its answer: what Windows then says is set).
const windowsHelper = () => {
	const script = `Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class HywtSight {
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
[StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
delegate bool Each(IntPtr w, IntPtr l);
[DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr l);
[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint p);
[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
[DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
[DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int c);
[DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out RECT r);
[DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
[DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr w, uint f);
[DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int cx, int cy, uint f);
[StructLayout(LayoutKind.Sequential)] public struct POWER { public uint Version, Control, State; }
[DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint a, bool i, uint pid);
[DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
[DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessInformation(IntPtr h, int c, ref POWER p, uint n);
[DllImport("kernel32.dll", SetLastError = true)] static extern bool SetProcessInformation(IntPtr h, int c, ref POWER p, uint n);
public static string Timers(uint pid, bool keep) { IntPtr h = OpenProcess(0x600, false, pid);
if (h == IntPtr.Zero) return "not opened " + Marshal.GetLastWin32Error();
POWER p = new POWER(); p.Version = 1; GetProcessInformation(h, 4, ref p, 12); p.Version = 1;
p.Control = keep ? (p.Control | 4) : (p.Control & ~4u); p.State &= ~4u;
bool ok = SetProcessInformation(h, 4, ref p, 12); int why = Marshal.GetLastWin32Error();
POWER q = new POWER(); q.Version = 1; GetProcessInformation(h, 4, ref q, 12); CloseHandle(h);
return (ok ? "set" : "refused " + why) + " control=" + q.Control + " state=" + q.State; }
[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder s, int n);
static string Text(IntPtr w) { StringBuilder s = new StringBuilder(200); GetWindowText(w, s, 200); return s.ToString(); }
static int OnTop(IntPtr w) { RECT r; if (!GetWindowRect(w, out r)) return -1; int n = 0;
for (int i = 1; i <= 9; i++) for (int j = 1; j <= 9; j++) { POINT p = new POINT();
p.X = r.L + (r.R - r.L) * i / 10; p.Y = r.T + (r.B - r.T) * j / 10;
if (GetAncestor(WindowFromPoint(p), 2) == w) n++; } return n; }
public static string List(uint pid) { List<string> said = new List<string>(); EnumWindows(delegate(IntPtr w, IntPtr l) {
uint p; GetWindowThreadProcessId(w, out p); if (p == pid && IsWindowVisible(w)) said.Add(w.ToInt64() + "|"
+ (IsIconic(w) ? 1 : 0) + "|" + OnTop(w) + "|" + Text(w).Replace("|", " ").Replace(";", " ")); return true; }, IntPtr.Zero);
return String.Join(";", said.ToArray()); }
public static string Find(string title) { string found = ""; EnumWindows(delegate(IntPtr w, IntPtr l) {
if (found == "" && IsWindowVisible(w) && Text(w).StartsWith(title)) found = w.ToInt64().ToString(); return true; }, IntPtr.Zero);
return found; }
public static void Show(long w, int how) { ShowWindow(new IntPtr(w), how); }
public static void Top(long w) { SetWindowPos(new IntPtr(w), new IntPtr(-1), 0, 0, 0, 0, 0x13);
SetWindowPos(new IntPtr(w), new IntPtr(-2), 0, 0, 0, 0, 0x13); } }
'@
Write-Output "= ready"
while ($true) { $line = [Console]::In.ReadLine(); if ($line -eq $null) { break }
$verb, $rest = $line.Split(' ', 2); $said = 'ok'
if ($verb -eq 'list') { $said = [HywtSight]::List([uint32]$rest) }
elseif ($verb -eq 'find') { $said = [HywtSight]::Find($rest) }
elseif ($verb -eq 'hide') { [HywtSight]::Show([int64]$rest, 7) }
elseif ($verb -eq 'gone') { [HywtSight]::Show([int64]$rest, 0) }
elseif ($verb -eq 'show') { [HywtSight]::Show([int64]$rest, 4) }
elseif ($verb -eq 'top') { [HywtSight]::Top([int64]$rest) }
elseif ($verb -eq 'timers') { $who, $on = $rest.Split(' '); $said = [HywtSight]::Timers([uint32]$who, $on -eq '1') }
Write-Output ("= " + $said) }`;
	const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
		{stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true});
	const waiting = [];
	readline.createInterface({input: child.stdout}).on('line', (line) => {
		if (line.startsWith('= ') && waiting.length) waiting.shift()(line.slice(2).trim());
	});
	const answer = () => new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('the windows helper did not answer')), 30000);
		waiting.push((said) => { clearTimeout(timer); resolve(said); });
	});
	const ready = answer();
	return {ready, ask: (line) => { const said = answer(); child.stdin.write(`${line}\n`); return said; },
		stop: () => child.kill()};
};

const quantile = (list, q) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * q)];

(async () => {
	if (WAIT_IDLE && WINDOWS) {
		const end = Date.now() + WAIT_IDLE * 60000;
		for (;;) {
			const idle = await idleS(), gpu = await gpuNow(), away = await locked();
			if (!away && idle !== null && idle >= 300 && !(gpu && gpu[0] > 30)) break;
			if (Date.now() > end) {
				console.log(`SIGHT_PROBE_BUSY idle=${idle} gpu=${gpu && gpu[0]} locked=${away}`);
				process.exit(2);
			}
			await sleep(20000);
		}
	}
	if (WINDOWS && await locked()) { console.log('SIGHT_PROBE_LOCKED'); process.exit(3); }
	const exe = browserPath();
	if (!exe) throw new Error('No browser found: name it with --chrome');
	const awake = has('awake') && WINDOWS ? holdAwake() : null;
	if (awake) await sleep(5000);
	const helper = WINDOWS ? windowsHelper() : null;
	const server = http.createServer((req, res) => {
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		res.end(PAGE);
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const motion = await chromium.launch({headless: false, args: ['--window-position=0,0']});
	const moving = await motion.newPage({viewport: null});
	await moving.setContent(MOVING(TITLE));
	const paint = await moving.context().newCDPSession(moving);
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-rate-'));
	const browser = launch(exe, profile), {send} = browser;
	const report = {exe, passes: [], states: []};
	try {
		if (helper) await helper.ready;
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
		await send('Page.navigate', {url: `http://127.0.0.1:${server.address().port}/`}, sessionId);
		await sleep(1500);
		const settings = await evaluate(`begin(${ASKS[0]})`);
		console.log(`browser ${report.version}, shares ${settings.displaySurface}, last input ${
			WINDOWS ? await idleS() : '?'} s ago`);
		await sleep(1500);
		const {windowId} = await send('Browser.getWindowForTarget', {targetId: tab.targetId});
		const {windowId: paintId} = await paint.send('Browser.getWindowForTarget');
		const listed = async () => (await helper.ask(`list ${browser.child.pid}`)).split(';')
			.filter(Boolean).map((each) => each.split('|'))
			.map(([handle, small, top, title]) => ({handle, small: small === '1', top: Number(top), title}));
		// The browser's own windows: the one with the page, and the bar.
		const main = helper ? (await listed()).find((each) => /HYWT capture/.test(each.title)) : null;
		const bar = helper ? (await listed()).find((each) => /shar/i.test(each.title)) : null;
		const over = helper ? await helper.ask(`find ${TITLE}`) : null;
		if (helper && (!main || !bar || !over)) {
			throw new Error(`windows not found: ${JSON.stringify(await listed())} ${over}`);
		}
		const cpu = async () => {
			const {processInfo} = await send('SystemInfo.getProcessInfo');
			const sum = {browser: 0, renderer: 0, GPU: 0};
			for (const each of processInfo) if (each.type in sum) sum[each.type] += each.cpuTime;
			return sum;
		};
		let kept = '';
		const enter = async (state) => {
			const covered = state.startsWith('cover'), small = state.startsWith('min');
			const flags = state.split('-');
			await evaluate(`sound(${flags.includes('sound')})`);
			await evaluate(`small('${flags.includes('pip') ? 'pip' : flags.includes('video') ? 'video' : ''}')`);
			await moving.evaluate((still) => { window.__still = still; }, flags.includes('still'));
			if (helper) {
				kept = await helper.ask(`timers ${browser.child.pid} ${flags.includes('timers') ? 1 : 0}`);
				await helper.ask(`${flags.includes('gone') ? 'gone' : flags.includes('bar') ? 'hide' : 'show'} ${bar.handle}`);
			}
			await paint.send('Browser.setWindowBounds', {windowId: paintId,
				bounds: {windowState: covered ? 'fullscreen' : 'normal'}});
			await send('Browser.setWindowBounds', {windowId,
				bounds: {windowState: small ? 'minimized' : 'normal'}});
			await sleep(500);
			if (helper && !small) await helper.ask(`top ${covered ? over : main.handle}`);
			await sleep(2000);
		};
		const seen = async () => (helper ? (await listed()).map((each) =>
			`${each.handle === bar.handle ? 'bar' : each.handle === main.handle ? 'page' : each.title || 'other'
			} ${each.small ? 'minimised' : `${each.top}/81`}`).join(', ') || 'no window' : '-');
		const measure = async (round, state, asks, hold = 0) => {
			await enter(state);
			if (hold) await sleep(hold * 1000);
			const before = await seen(), flags = state.split('-');
			const floor = flags.includes('floor'), look = flags.includes('pip') || flags.includes('video');
			for (const ask of asks) {
				const row = {round, state, ask};
				report.passes.push(row);
				try {
					const from = await cpu(), at = Date.now(), drawn = await moving.evaluate(() => window.__drawn);
					const {arrived, times, ...out} = await evaluate(`measure(${ask}, ${SECONDS}, ${floor}, ${look})`);
					const wall = (Date.now() - at) / 1000, to = await cpu();
					const gaps = times.slice(1).map((each, i) => each - times[i]);
					row.fps = arrived.length < 2 ? 0 : +((arrived.length - 1) * 1000 / (arrived.at(-1) - arrived[0])).toFixed(1);
					row.pictures = arrived.length;
					row.gaps = [0.1, 0.5, 0.9].map((q) => +(quantile(gaps, q) || 0).toFixed(1));
					row.source = Math.round((await moving.evaluate(() => window.__drawn) - drawn) / wall);
					row.cpu = Object.keys(to).map((each) => Math.round((to[each] - from[each]) / wall * 100)).join('/');
					row.asked = out.asked;
					row.page = out.shown;
					if (look) row.pipSeen = out.magenta;
				} catch (error) { row.error = String(error && error.message || error); }
				console.log(`PASS ${JSON.stringify(row)}`);
			}
			const line = {round, state, before, after: await seen(), timers: kept};
			report.states.push(line);
			console.log(`STATE ${JSON.stringify(line)}`);
		};
		const thereAndBack = (list) => [...list, ...[...list].reverse()];
		for (let round = 1; round <= ROUNDS; round++) {
			for (const state of round % 2 ? STATES : [...STATES].reverse()) {
				await measure(round, state, thereAndBack(ASKS));
			}
		}
		const mean = (state) => {
			const list = report.passes.filter((each) => each.state === state && each.ask === 60 && each.fps);
			return list.reduce((a, b) => a + b.fps, 0) / (list.length || 1);
		};
		for (const base of LOW ? STATES.filter((each) => mean(each) < LOW) : []) {
			for (const state of thereAndBack([base, `${base}-timers`])) await measure('fix-low', state, [60]);
		}
		if (HOLD) await measure('fix-hold', HOLD, [60, 60], HOLD_S);
		for (let round = 1; round <= FIX_ROUNDS; round++) {
			for (const base of FIX_IN) {
				for (const fix of thereAndBack(FIXES)) {
					await measure(`fix${round}`, fix === 'plain' ? base : `${base}-${fix}`, [60]).catch((error) => {
						console.log(`NOT ENTERED ${base}-${fix}: ${String(error && error.message || error).slice(0, 300)}`);
					});
				}
			}
		}
		for (const state of LAST) await measure('fix-last', state, [60]);
		const kinds = [...new Set(report.passes.map((each) => `${String(each.round).startsWith('fix') ? 'fix' : 'turns'
		} ${each.state} ask ${each.ask}`))];
		for (const kind of kinds) {
			const list = report.passes.filter((each) => !each.error && kind === `${String(each.round).startsWith('fix')
				? 'fix' : 'turns'} ${each.state} ask ${each.ask}`).map((each) => each.fps);
			console.log(`SUMMARY ${kind}: ${list.length} passes, ${Math.min(...list)} / ${
				(list.reduce((a, b) => a + b, 0) / list.length).toFixed(1)} / ${Math.max(...list)}  [${list.join(' ')}]`);
		}
		if (WINDOWS) console.log(`last input ${await idleS()} s ago`);
	} finally {
		await send('Browser.close').catch(() => {});
		await Promise.race([browser.gone, sleep(5000)]);
		if (browser.child.exitCode === null) browser.child.kill();
		await motion.close().catch(() => {});
		server.close();
		if (helper) helper.stop();
		if (awake) awake.kill();
		await sleep(500);
		try {
			fs.rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 500});
		} catch (e) { console.log(`the temporary profile is still there: ${profile}`); }
	}
	if (arg('out', '')) fs.writeFileSync(arg('out', ''), JSON.stringify(report, null, 1));
	console.log('SIGHT_PROBE_DONE');
	process.exit(0);
})().catch((error) => {
	console.error(error);
	console.log('SIGHT_PROBE_FAILED');
	process.exit(1);
});
