// Whether this Chrome lets a track itself go to a worker, and whether tabs share the limit of two.
const {chromium} = require('playwright');
const http = require('http');
(async () => {
	const server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<title>Other</title><canvas id=c width=600 height=400></canvas><script>const p=c.getContext("2d");let n=0;setInterval(()=>{p.fillStyle=`hsl(${n+=7} 70% 50%)`;p.fillRect(0,0,600,400)},33)</script>'); }).listen(0, '127.0.0.1');
	await new Promise((r) => server.on('listening', r));
	const browser = await chromium.launch({headless: false, args: [process.env.WHAT === 'tab' ? '--auto-select-tab-capture-source-by-title=Other' : '--auto-select-desktop-capture-source=Entire screen']});
	const url = `http://localhost:${server.address().port}/`;
	const context = await browser.newContext();
	const other = await context.newPage(); await other.goto(url);
	const page = await context.newPage(); await page.goto(url); await page.evaluate(() => { document.title = 'Me'; });
	if (process.env.WHAT === 'tab') await other.bringToFront();
	console.log(process.env.WHAT, await page.evaluate(async () => {
		const stream = await navigator.mediaDevices.getDisplayMedia({video: {width: {ideal: 1280, max: 1280}, height: {ideal: 720, max: 720}, frameRate: {ideal: 30, max: 30}}});
		const track = stream.getVideoTracks()[0], out = {surface: track.getSettings().displaySurface, id: track.getSettings().deviceId};
		const clone = track.clone();
		try { new Worker(URL.createObjectURL(new Blob(['onmessage = () => {}']))).postMessage({clone}, [clone]); out.transfer = 'yes'; } catch (e) { out.transfer = String(e).slice(0, 90); }
		const kept = [], reader = new MediaStreamTrackProcessor({track}).readable.getReader();
		(async () => { for (;;) { const {done, value} = await reader.read(); if (done) return; kept.push(value); } })();
		await new Promise((r) => setTimeout(r, 2500));
		out.openAtOnce = kept.length; out.format = kept[0] && kept[0].format;
		return JSON.stringify(out);
	}));
	await browser.close(); server.close();
})().catch((e) => { console.log(String(e).slice(0, 300)); process.exit(1); });
