// On a real Chrome and a real screen: what form captured pictures come in, how many may be open at
// once, and what a copy of each costs beside the bitmaps the encoder makes. Nothing is kept or sent.
const {chromium} = require('playwright');
const http = require('http');
const worker = `
onmessage = async ({data}) => { const reader = data.readable.getReader(), t = {}, note = (k, v) => (t[k] = t[k] || []).push(v); let n = 0, info = null, bufs = [null, null], turn = 0;
	if (data.how === 'open') { const kept = []; (async () => { for (;;) { const {done, value} = await reader.read(); if (done) return; kept.push(value); if (kept.length > 20) return; } })(); await new Promise((r) => setTimeout(r, 1500)); postMessage('open at once: ' + kept.length); for (const k of kept) k.close(); return; }
	const from = performance.now();
	while (performance.now() - from < 4000) { const {done, value: v} = await reader.read(); if (done) break; n++; if (!info) info = [v.format, v.codedWidth + 'x' + v.codedHeight, v.displayWidth + 'x' + v.displayHeight, JSON.stringify(v.visibleRect)];
		const all = []; const time = (k, f) => { const at = performance.now(), p = f(); note(k + ' blocks', performance.now() - at); return p.then((x) => { note(k, performance.now() - at); return x; }); };
		if (data.how === 'copy') all.push(time('copy', () => { const size = v.allocationSize(); turn ^= 1; if (!bufs[turn] || bufs[turn].byteLength !== size) bufs[turn] = new ArrayBuffer(size); return v.copyTo(bufs[turn]); }));
		all.push(time('world', () => createImageBitmap(v, {resizeWidth: 1280, resizeHeight: 720, resizeQuality: 'medium'})).then((b) => b.close()));
		all.push(time('full', () => createImageBitmap(v, {resizeWidth: v.displayWidth, resizeHeight: v.displayHeight, resizeQuality: 'medium'})).then((b) => b.close()));
		Promise.allSettled(all).then(() => v.close()); }
	const q = (a, p) => a.sort((x, y) => x - y)[Math.floor(a.length * p)].toFixed(1);
	postMessage([data.how, (n / 4).toFixed(1) + ' fps', info && info.join(' '), Object.entries(t).map(([k, a]) => k + ' ' + q(a, .5) + '/' + q(a, .95) + ' ms').join(', ')].join(' | ')); };`;
(async () => {
	const server = http.createServer((q, r) => { r.setHeader('content-type', q.url === '/w.js' ? 'text/javascript' : 'text/html'); r.end(q.url === '/w.js' ? worker : '<title>Probe</title><canvas id=c width=600 height=400></canvas><script>const p=c.getContext("2d");let n=0;(function f(){p.fillStyle=`hsl(${n+=7} 70% 50%)`;p.fillRect(0,0,c.width,c.height);requestAnimationFrame(f)})()</script>'); }).listen(0, '127.0.0.1');
	await new Promise((r) => server.on('listening', r));
	const browser = await chromium.launch({channel: process.env.CHANNEL || undefined, headless: false, args: ['--auto-select-tab-capture-source-by-title=HywtOther', '--window-size=2560,1440']});
	try {
		const context = await browser.newContext({viewport: null}), page = await context.newPage(), other = await context.newPage();
		await other.goto(`http://localhost:${server.address().port}/`); await other.evaluate(() => { document.title = 'HywtOther'; c.width = innerWidth; c.height = innerHeight; });
		await page.goto(`http://localhost:${server.address().port}/`);
		await other.bringToFront(); console.log(browser.version(), 'a tab');
		for (const [w, h] of [[2560, 1440]]) for (const how of ['open', 'none', 'copy', 'none', 'copy']) console.log(`${h}p60`, await page.evaluate(async ([w, h, how]) => {
			const stream = await navigator.mediaDevices.getDisplayMedia({video: {width: {ideal: w, max: w}, height: {ideal: h, max: h}, frameRate: {ideal: 60, max: 60}}});
			const track = stream.getVideoTracks()[0], readable = new MediaStreamTrackProcessor({track}).readable, k = new Worker('/w.js');
			const said = new Promise((r) => { k.onmessage = ({data}) => r(data); });
			k.postMessage({readable, how}, [readable]);
			const out = await Promise.race([said, new Promise((r) => setTimeout(r, 9000, 'nothing came'))]); track.stop(); k.terminate(); return out;
		}, [w, h, how]));
	} finally { await browser.close(); server.close(); }
})().catch((e) => { console.log(String(e).slice(0, 400)); process.exit(1); });
