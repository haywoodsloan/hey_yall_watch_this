// How often a reader that ends leaves a captured picture nobody closed, by how it is ended:
// `stop` the page stops the clone; `cancel` the worker cancels its reader first; `quiet` the worker
// stops asking for pictures, and the page stops the clone once none is asked for.
const {chromium} = require('playwright');
const http = require('http');
const MS = Number(process.env.MS || 40000), HOW = process.env.HOW || 'stop';
const worker = `
let reader = null, resting = false, asked = false;
const rest = () => { if (resting && !asked) { resting = false; postMessage('resting'); } };
const pull = async (from) => { reader = from.getReader(); let first = true; resting = false; const mine = reader;
	for (;;) { if (resting && reader === mine) { asked = false; rest(); break; } asked = true; let got; try { got = await mine.read(); } catch (e) { break; } if (got.done) break; if (first) { first = false; postMessage('first'); }
		const v = got.value; await Promise.allSettled([createImageBitmap(v)]).then((a) => a.forEach((o) => o.value && o.value.close())); v.close(); }
	asked = false; };
onmessage = async ({data}) => {
	if (data.readable) return pull(data.readable);
	if (data === 'cancel') { await reader.cancel(); postMessage('resting'); }
	if (data === 'quiet') resting = true;
	if (data === 'gc') { gc(); setTimeout(() => { gc(); postMessage('gone'); }, 30); }
};`;
(async () => {
	const server = http.createServer((q, r) => { r.setHeader('content-type', q.url === '/w.js' ? 'text/javascript' : 'text/html'); r.end(q.url === '/w.js' ? worker : '<video id=v autoplay muted></video>'); }).listen(0, '127.0.0.1');
	await new Promise((r) => server.on('listening', r));
	const browser = await chromium.launch({executablePath: process.env.HYWT_SHELL || undefined, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--js-flags=--expose-gc']});
	const page = await browser.newPage();
	let orphans = 0;
	page.on('console', (m) => { if (/garbage collected without being closed/.test(m.text())) orphans++; });
	await page.goto(`http://localhost:${server.address().port}/`);
	const tries = await page.evaluate(async ([ms, how]) => {
		const wait = (t) => new Promise((r) => setTimeout(r, t));
		const stream = await navigator.mediaDevices.getDisplayMedia({video: {width: {ideal: 960, max: 960}, height: {ideal: 540, max: 540}, frameRate: {ideal: 30, max: 30}}});
		const track = stream.getVideoTracks()[0];
		document.getElementById('v').srcObject = stream;
		const w = new Worker('/w.js');
		let hear = {};
		w.onmessage = ({data}) => { if (hear[data]) { hear[data](); delete hear[data]; } };
		const said = (what) => Promise.race([new Promise((r) => { hear[what] = r; }), wait(1000)]);
		const end = performance.now() + ms;
		let n = 0;
		while (performance.now() < end) {
			const clone = track.clone(), readable = new MediaStreamTrackProcessor({track: clone}).readable;
			const first = said('first');
			w.postMessage({readable}, [readable]);
			await first;
			await wait(20 + Math.random() * 40);
			if (how !== 'stop') { const rested = said('resting'); w.postMessage(how); await rested; }
			clone.stop();
			await wait(20);
			const gone = said('gone');
			w.postMessage('gc');
			await gone;
			n++;
		}
		await wait(200);
		return n;
	}, [MS, HOW]);
	console.log(browser.version(), HOW, {tries, orphans});
	await browser.close(); server.close();
})();
