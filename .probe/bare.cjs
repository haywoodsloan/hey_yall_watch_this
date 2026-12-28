// The capture alone, as share.js and its worker use it: a worker reads a clone's frames, holds a
// copy of the newest and makes bitmaps of them, while the page moves the capture again and again.
const {chromium} = require('playwright');
const http = require('http');
const MS = Number(process.env.HYWT_BARE_MS || 40000), PAGES = Number(process.env.HYWT_BARE_PAGES || 1);
const HOLD = process.env.HYWT_BARE_HOLD !== '0', SPAN = Number(process.env.HYWT_BARE_SPAN || 400);
const worker = `
let held = null, now = null, ids = 0, reading = 0;
const hold = ${HOLD};
const open = new Map(), ends = [];
onmessage = async ({data}) => {
	if (data.dump) return postMessage({dump: JSON.stringify({held: held && held.format, open: [...open.values()], reading, ends: ends.slice(-3)})});
	if (data.drop) { if (held) held.close(); held = null; return; }
	if (data.gc) { gc(); return; }
	if (data.busy) { const till = performance.now() + data.busy; while (performance.now() < till); return; }
	const reader = now = data.readable.getReader();
	const id = data.id; let first = true, n = 0;
	for (;;) {
		reading++;
		let got;
		try { got = await reader.read(); } catch (e) { ends.push([id, String(e)]); reading--; break; }
		reading--;
		const {done, value} = got;
		if (done) { ends.push([id, 'done after ' + n]); break; }
		n++;
		const at = ++ids, entry = {at, id, bitmaps: 0};
		open.set(at, entry);
		if (now === reader) { postMessage({first: id, n, w: value.displayWidth}); }
		if (hold) { const copy = value.clone(); if (held) held.close(); held = copy; }
		const one = (options) => createImageBitmap(value, options).finally(() => { entry.bitmaps++; });
		Promise.allSettled([one({resizeWidth: 640, resizeHeight: 360}), one()]).then((all) => { all.forEach((one) => one.value && one.value.close()); value.close(); open.delete(at); });
	}
	postMessage({ended: id});
};`;
(async () => {
	const server = http.createServer((q, r) => { r.setHeader('content-type', q.url === '/w.js' ? 'text/javascript' : 'text/html'); r.end(q.url === '/w.js' ? worker : '<video id=v autoplay muted></video>'); }).listen(0, '127.0.0.1');
	await new Promise((r) => server.on('listening', r));
	const browser = await chromium.launch({executablePath: process.env.HYWT_SHELL || undefined, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--js-flags=--expose-gc']});
	const one = async (n) => {
		const page = await (await browser.newContext()).newPage();
		await page.goto(`http://localhost:${server.address().port}/`);
		const got = await page.evaluate(async ([ms, span, keep, gc, busy]) => {
			const out = {tries: 0, hung: 0, silent: 0, refused: 0, notes: []}, times = [];
			const box = (w, h, f) => ({width: {ideal: w, max: w}, height: {ideal: h, max: h}, frameRate: {ideal: f, max: f}});
			const boxes = [box(960, 540, 30), box(1920, 1080, 60), box(1280, 720, 30)];
			const wait = (t) => new Promise((r) => setTimeout(r, t, 'late'));
			const end = performance.now() + ms;
			while (performance.now() < end) {
				const stream = await navigator.mediaDevices.getDisplayMedia({video: boxes[0]});
				const el = document.getElementById('v');
				el.srcObject = stream;
				await el.play();
				const track = stream.getVideoTracks()[0];
				const worker = new Worker('/w.js');
				let id = 0, first = null;
				worker.onmessage = ({data}) => { if (data.first === id && first) first('ok'); };
				let clone = null;
				const offload = () => { clone = track.clone(); id++; const came = new Promise((r) => { first = r; }); if (busy) worker.postMessage({busy}); const p = new MediaStreamTrackProcessor({track: clone}); const readable = p.readable; if (keep) window.__kept = [p, readable]; worker.postMessage({id, readable}, [readable]); if (gc) window.gc({type: 'major', execution: 'async'}); return came; };
				const look = (t) => [t.readyState, t.muted, `${t.getSettings().width}@${t.getSettings().frameRate}`, t.stats && t.stats.deliveredFrames].join(' ');
				if (await Promise.race([offload(), wait(5000)]) === 'late') { out.silent++; out.notes.push('start silent'); }
				for (let n = 1; n < 12; n++) {
					await wait(Math.random() * span);
					clone.stop();
					const from = performance.now();
					const how = await Promise.race([track.applyConstraints(boxes[n % 3]).then(() => 'ok', (e) => e.name), wait(5000)]);
					out.tries++;
					if (how === 'late') { out.hung++; out.notes.push(['HUNG', look(track)]); break; }
					if (how !== 'ok') { out.refused++; out.notes.push(how); }
					if (await Promise.race([offload(), wait(5000)]) === 'late') {
						const q = el.getVideoPlaybackQuality().totalVideoFrames; const a = look(clone), b = look(track);
						await wait(1500);
						const dump = await new Promise((r) => { worker.addEventListener('message', ({data}) => data.dump && r(data.dump)); worker.postMessage({dump: 1}); }); let came = 0; worker.onmessage = ({data}) => { if (data.first) came++; };
						const order = out.silent % 2 ? ['gc', 'drop'] : ['drop', 'gc'];
						const after = [];
						for (const what of order) { worker.postMessage({[what]: 1}); await wait(700); after.push(`${what}:${came ? 'FLOWS' : 'still stuck'}${came}`); }
						out.silent++; out.notes.push(['SILENT', dump, after.join(' '), a, look(clone), b, look(track), 'preview', el.getVideoPlaybackQuality().totalVideoFrames - q]); break;
					}
					times.push(performance.now() - from);
				}
				clone.stop(); stream.getTracks().forEach((t) => t.stop()); worker.terminate();
			}
			times.sort((a, b) => a - b);
			out.median = Math.round(times[times.length >> 1]); out.worst = Math.round(times.at(-1));
			return out;
		}, [MS, SPAN, !!process.env.HYWT_BARE_KEEP, !!process.env.HYWT_BARE_GC, Number(process.env.HYWT_BARE_BUSY || 0)]);
		console.log(process.env.HYWT_BARE_TAG || n, JSON.stringify(got).slice(0, 1500));
	};
	await Promise.all(Array.from({length: PAGES}, (_, n) => one(n)));
	await browser.close(); server.close();
})();
