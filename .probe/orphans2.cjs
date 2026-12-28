// The same question as orphans.cjs, asked of the browser's own count: after a reader ended with every
// picture it gave closed, how many may a new one hold (2 when nothing is left over)?
const {chromium} = require('playwright');
const http = require('http');
const MS = Number(process.env.MS || 40000), HOW = process.env.HOW || 'stop', APPLY = process.env.APPLY !== '0', HOLD = process.env.HOLD !== '0';
const worker = `
const hold = ${HOLD};
let reader = null, resting = false, asked = false, held = null, busy = [], late = 0;
const rest = () => { if (resting && !asked) { resting = false; postMessage(['resting']); } };
const pull = async (from) => { const mine = reader = from.getReader(); let first = true; resting = false;
	for (;;) { if (resting && reader === mine) { asked = false; rest(); break; } asked = true; let got; try { got = await mine.read(); } catch (e) { break; } if (got.done) break; if (first) { first = false; postMessage(['first']); }
		const v = got.value; if (hold) { const c = v.clone(); if (held) held.close(); held = c; }
		const made = Promise.allSettled([createImageBitmap(v, {resizeWidth: 640, resizeHeight: 360}), createImageBitmap(v)]).then((a) => { a.forEach((o) => o.value && o.value.close()); v.close(); }); busy.push(made); if (busy.length > 4) busy.shift(); }
	asked = false; postMessage(['over']); };
const count = async (from) => { const r = from.getReader(), kept = []; let on = true;
	(async () => { while (on) { const got = await r.read(); if (got.done) return; kept.push(got.value); } })();
	await new Promise((d) => setTimeout(d, 160)); const n = kept.length; on = false; postMessage(['counted', n]); await new Promise((d) => setTimeout(d, 5)); for (const k of kept) k.close(); const m = kept.length; await new Promise((d) => setTimeout(d, 60)); for (const k of kept.slice(m)) k.close(); postMessage(['closed']); };
onmessage = async ({data}) => {
	if (data.readable) return data.count ? count(data.readable) : pull(data.readable);
	if (data === 'cancel') { await reader.cancel(); postMessage(['resting']); }
	if (data === 'quiet') { resting = true; rest(); }
	if (data === 'clear') { await Promise.all(busy); if (held) held.close(); held = null; postMessage(['clear']); }
	if (data === 'gc') { gc(); setTimeout(() => { gc(); postMessage(['gone']); }, 20); }
};`;
(async () => {
	const server = http.createServer((q, r) => { r.setHeader('content-type', q.url === '/w.js' ? 'text/javascript' : 'text/html'); r.end(q.url === '/w.js' ? worker : '<video id=v autoplay muted></video>'); }).listen(0, '127.0.0.1');
	await new Promise((r) => server.on('listening', r));
	const browser = await chromium.launch({executablePath: process.env.HYWT_SHELL || undefined, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--js-flags=--expose-gc']});
	const page = await browser.newPage();
	await page.goto(`http://localhost:${server.address().port}/`);
	const got = await page.evaluate(async ([ms, how, apply]) => {
		const wait = (t) => new Promise((r) => setTimeout(r, t));
		const box = (w, h, f) => ({width: {ideal: w, max: w}, height: {ideal: h, max: h}, frameRate: {ideal: f, max: f}});
		const stream = await navigator.mediaDevices.getDisplayMedia({video: box(960, 540, 30)});
		const track = stream.getVideoTracks()[0];
		document.getElementById('v').srcObject = stream;
		const w = new Worker('/w.js');
		const hear = {};
		w.onmessage = ({data: [what, value]}) => { if (hear[what]) { hear[what](value); delete hear[what]; } };
		const said = (what) => Promise.race([new Promise((r) => { hear[what] = r; }), wait(1500)]);
		const read = (count) => { const clone = track.clone(), readable = new MediaStreamTrackProcessor({track: clone}).readable; w.postMessage({readable, count}, [readable]); return clone; };
		const counted = async () => { const n = said('counted'), c = said('closed'); const clone = read(true); const got = await n; await c; clone.stop(); return got; };
		const end = performance.now() + ms, tally = {tries: 0, room: {}, afterGc: {}, restMs: 0};
		while (performance.now() < end) {
			const first = said('first');
			const clone = read(false);
			await first;
			await wait(20 + Math.random() * 40);
			if (how !== 'stop') { const at = performance.now(), rested = said('resting'); w.postMessage(how); await rested; tally.restMs = Math.max(tally.restMs, Math.round(performance.now() - at)); }
			clone.stop();
			if (apply) await track.applyConstraints(tally.tries % 2 ? box(960, 540, 30) : box(1280, 720, 60));
			const clear = said('clear'); w.postMessage('clear'); await clear;
			const n = await counted();
			tally.room[n] = (tally.room[n] || 0) + 1;
			const gone = said('gone'); w.postMessage('gc'); await gone;
			if (n !== 2) { const m = await counted(); tally.afterGc[m] = (tally.afterGc[m] || 0) + 1; }
			tally.tries++;
		}
		return tally;
	}, [MS, HOW, APPLY]);
	console.log(browser.version(), HOW, 'apply', APPLY, 'hold', HOLD, JSON.stringify(got));
	await browser.close(); server.close();
})();
