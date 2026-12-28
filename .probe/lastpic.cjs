// LastPicture in the real browser: odd sizes, formats, and what it opens looks like what it kept.
const {launch, startServer, person} = require('../tests/web/e2e/helpers.cjs');
(async () => {
	const server = await startServer(), browser = await launch(), {page, close} = await person(browser, server.url);
	console.log(await page.evaluate(async () => {
		const {LastPicture} = await import('/js/engine/last-picture.js');
		const out = [];
		const pixels = (f) => { const c = new OffscreenCanvas(f.displayWidth, f.displayHeight), p = c.getContext('2d'); p.drawImage(f, 0, 0); return p.getImageData(0, 0, c.width, c.height).data; };
		const canvas = document.createElement('canvas'), pen = canvas.getContext('2d');
		for (const [w, h] of [[640, 360], [641, 361], [1279, 719]]) {
			canvas.width = w; canvas.height = h;
			const g = pen.createLinearGradient(0, 0, w, h); g.addColorStop(0, 'red'); g.addColorStop(.5, 'lime'); g.addColorStop(1, 'blue'); pen.fillStyle = g; pen.fillRect(0, 0, w, h);
			for (const how of ['canvas', 'I420', 'NV12']) {
				let f = new VideoFrame(canvas, {timestamp: 1});
				if (how !== 'canvas') {
					const cw = w, ch = h, half = (n) => (n + 1) >> 1, data = new Uint8Array(cw * ch + 2 * half(cw) * half(ch)).map((_, i) => (i * 7) & 255);
					f = new VideoFrame(data, {format: how, codedWidth: cw, codedHeight: ch, timestamp: 1, colorSpace: {matrix: 'bt709', primaries: 'bt709', transfer: 'bt709', fullRange: false}});
				}
				const last = new LastPicture();
				await last.keep(f);
				const again = last.open(), a = pixels(f), b = pixels(again);
				let most = 0; for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
				out.push([how, f.format, `${w}x${h}`, last.kept.frame ? 'CLONE' : 'copy', again.displayWidth, again.displayHeight, 'worst pixel off by', most].join(' '));
				f.close(); again.close(); last.close();
			}
		}
		return out.join('\n');
	}));
	await close(); await browser.close(); await server.stop();
})();
