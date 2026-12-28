// How often a reader's start loses one of the browser's two pictures, and which side's garbage
// collection gives it back. HOW: `now` hands the stream over at once, `after` right after a picture.
const {chromium} = require('playwright');
const http = require('http');
const MS = Number(process.env.MS || 45000), HOW = process.env.HOW || 'now';
const worker = `
let reader = null, on = false;
const count = async (from) => { const mine = reader = from.getReader(), kept = []; on = true;
	const end = (async () => { while (on) { const got = await mine.read(); if (got.done) return; if (!on) { got.value.close(); return; } kept.push(got.value); if (kept.length === 1) postMessage(['first']); if (kept.length === 2) postMessage(['room', 2]); } })();
	const till = setTimeout(() => postMessage(['room', kept.length]), 260);
	await new Promise((r) => { over = r; }); clearTimeout(till); on = false; for (const k of kept) k.close(); await end; postMessage(['closed']); };
let over = null;
onmessage = ({data}) => { if (data.readable) count(data.readable); else if (data === 'over') over(); else if (data === 'gc') { gc(); setTimeout(() => { gc(); postMessage(['gone']); }, 10); } };`;
(async () => {
	const server = http.createServer((q, r) => { r.setHeader('content-type', q.url === '/w.js' ? 'text/javascript' : 'text/html'); r.end(q.url === '/w.js' ? worker : '<video id=v autoplay muted></video>'); }).listen(0, '127.0.0.1');
	await new Promise((r) => server.on('listening', r));
	const browser = await chromium.launch({executablePath: process.env.HYWT_SHELL || undefined, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--js-flags=--expose-gc']});
	const page = await browser.newPage();
	await page.goto(`http://localhost:${server.address().port}/`);
	const got = await page.evaluate(async ([ms, how]) => {
		const wait = (t) => new Promise((r) => setTimeout(r, t));
		const stream = await navigator.mediaDevices.getDisplayMedia({video: {width: {ideal: 960, max: 960}, height: {ideal: 540, max: 540}, frameRate: {ideal: 30, max: 30}}});
		const track = stream.getVideoTracks()[0];
		const w = new Worker('/w.js'), hear = {};
		w.onmessage = ({data: [what, value]}) => { if (hear[what]) { hear[what](value); delete hear[what]; } };
		const said = (what, t = 700) => Promise.race([new Promise((r) => { hear[what] = r; }), wait(t).then(() => 0)]);
		const look = async (safe) => {
			const clone = track.clone(), readable = new MediaStreamTrackProcessor({track: clone}).readable;
			if (safe) { const r = readable.getReader(); const {value} = await r.read(); value.close(); r.releaseLock(); }
			const room = said('room'); w.postMessage({readable}, [readable]);
			const n = await room, closed = said('closed'); clone.stop(); w.postMessage('over'); await closed; return n; };
		const out = {tries: 0, room: {}, workerGc: 0, pageGc: 0, neither: 0};
		const end = performance.now() + ms;
		while (performance.now() < end) {
			await wait(Math.random() * 50);
			const n = await look(how === 'after');
			out.tries++; out.room[n] = (out.room[n] || 0) + 1;
			if (n === 2) continue;
			if (await look(true) === 2) { out.byItself = (out.byItself || 0) + 1; continue; }
			let gone = said('gone'); w.postMessage('gc'); await gone;
			if (await look(true) === 2) { out.workerGc++; continue; }
			gc(); await wait(20); gc(); await wait(20);
			if (await look(true) === 2) { out.pageGc++; continue; }
			out.neither++; break;
		}
		return out;
	}, [MS, HOW]);
	console.log(browser.version(), HOW, JSON.stringify(got));
	await browser.close(); server.close();
})();
