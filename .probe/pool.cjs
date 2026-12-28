// How many captured frames may be open at once, and what happens to a new clone's reader then.
const {chromium} = require('playwright');
const http = require('http');
(async () => {
	const server = http.createServer((q, r) => { r.setHeader('content-type', q.url === '/w.js' ? 'text/javascript' : 'text/html'); r.end(q.url === '/w.js' ? `
const kept = [];
onmessage = async ({data}) => { const reader = data.readable.getReader(); for (;;) { const {done, value} = await reader.read(); if (done) return postMessage('done'); kept.push(value); postMessage(kept.length); } };` : '<video id=v autoplay muted></video>'); }).listen(0, '127.0.0.1');
	await new Promise((r) => server.on('listening', r));
	const browser = await chromium.launch({executablePath: process.env.HYWT_SHELL || undefined, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']});
	const page = await browser.newPage();
	await page.goto(`http://localhost:${server.address().port}/`);
	console.log(browser.version(), await page.evaluate(async () => {
		const wait = (t) => new Promise((r) => setTimeout(r, t));
		const out = {};
		for (const where of ['page', 'worker']) {
			const stream = await navigator.mediaDevices.getDisplayMedia({video: {width: 960, height: 540, frameRate: 30}});
			const track = stream.getVideoTracks()[0];
			const open = async (kept) => {
				const clone = track.clone(), readable = new MediaStreamTrackProcessor({track: clone}).readable;
				if (where === 'worker') { const w = new Worker('/w.js'); w.onmessage = ({data}) => kept.push(data); w.postMessage({readable}, [readable]); }
				else (async () => { const reader = readable.getReader(); for (;;) { const {done, value} = await reader.read(); if (done) return; kept.push(value); } })();
				await wait(1500);
			};
			const a = [], b = [];
			await open(a);
			const alone = a.length;
			await open(b);
			out[where] = {heldAtOnce: alone, thenANewReaderGot: b.length};
			if (where === 'page') { a[0].close(); await wait(500); out[where].afterClosingOne = [a.length, b.length]; }
			track.stop();
		}
		return JSON.stringify(out);
	}));
	await browser.close(); server.close();
})();
