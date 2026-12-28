// What a copy of each captured picture costs beside the bitmaps the encoder makes of it.
const {chromium} = require('playwright');
const http = require('http');
const worker = `
onmessage = async ({data}) => { const reader = data.readable.getReader(), t = {}, note = (k, v) => (t[k] = t[k] || []).push(v); let n = 0, info = null, bufs = [null, null], turn = 0; const from = performance.now();
	while (performance.now() - from < 4000) { const {done, value: v} = await reader.read(); if (done) break; n++; if (!info) info = [v.format, v.codedWidth, v.codedHeight, v.displayWidth, v.displayHeight, JSON.stringify(v.colorSpace.toJSON())];
		const all = []; const time = (k, p) => { const at = performance.now(); return p.then((x) => { note(k, performance.now() - at); return x; }); };
		all.push(time('world', createImageBitmap(v, {resizeWidth: 1280, resizeHeight: 720, resizeQuality: 'medium'})).then((b) => b.close()));
		all.push(time('full', createImageBitmap(v, {resizeWidth: v.displayWidth, resizeHeight: v.displayHeight, resizeQuality: 'medium'})).then((b) => b.close()));
		if (data.how === 'copyTo') { const size = v.allocationSize(); turn ^= 1; if (!bufs[turn] || bufs[turn].byteLength !== size) bufs[turn] = new ArrayBuffer(size); all.push(time('copyTo', v.copyTo(bufs[turn]))); }
		if (data.how === 'bitmap') all.push(time('bitmap', createImageBitmap(v)).then((b) => b.close()));
		Promise.allSettled(all).then(() => v.close()); }
	const q = (a, p) => a.sort((x, y) => x - y)[Math.floor(a.length * p)].toFixed(1);
	postMessage([data.how, (n / 4).toFixed(1) + ' fps', info.join(' '), Object.entries(t).map(([k, a]) => k + ' ' + q(a, .5) + '/' + q(a, .95) + ' ms').join(', ')].join(' | ')); };`;
(async () => {
	const server = http.createServer((q, r) => { r.setHeader('content-type', q.url === '/w.js' ? 'text/javascript' : 'text/html'); r.end(q.url === '/w.js' ? worker : '<video id=v autoplay muted></video>'); }).listen(0, '127.0.0.1');
	await new Promise((r) => server.on('listening', r));
	const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream=fps=60', '--autoplay-policy=no-user-gesture-required']});
	const page = await browser.newPage();
	await page.goto(`http://localhost:${server.address().port}/`);
	for (const [w, h] of [[1920, 1080], [2560, 1440]]) for (const how of ['none', 'copyTo', 'bitmap']) console.log(await page.evaluate(async ([w, h, how]) => {
		const stream = await navigator.mediaDevices.getDisplayMedia({video: {width: {ideal: w, max: w}, height: {ideal: h, max: h}, frameRate: {ideal: 60, max: 60}}});
		const track = stream.getVideoTracks()[0], readable = new MediaStreamTrackProcessor({track}).readable, k = new Worker('/w.js');
		const said = new Promise((r) => { k.onmessage = ({data}) => r(data); });
		k.postMessage({readable, how}, [readable]);
		const out = await said; track.stop(); k.terminate(); return out;
	}, [w, h, how]));
	await browser.close(); server.close();
})();
