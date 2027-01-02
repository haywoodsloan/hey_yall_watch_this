// Draws the app's pictures (tv/roku/app/images) from the site's icon (web/favicon.svg), in
// a browser: the tile on Roku's home screen at its two sizes, and the picture shown while
// the app starts. They match the TV app's banner (tv/android). Run it after the icon
// changes: `node tv/roku/tools/art.cjs`. It needs Playwright, as the site's tests do.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const ROOT = path.join(__dirname, '..', '..', '..');
const OUT = path.join(__dirname, '..', 'app', 'images');
const svg = fs.readFileSync(path.join(ROOT, 'web', 'favicon.svg'), 'utf8');
const icon = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
// The banner as drawn 640 wide and 360 tall.
const BANNER = `<style>*{margin:0;box-sizing:border-box}html{background:#0e1014}
body{width:640px;height:360px;color:#e9ebf0;font-family:Inter,system-ui,sans-serif;display:flex;
align-items:center;justify-content:center;gap:36px;transform-origin:0 0}
b{display:block;color:#ffb020;font-size:34px;letter-spacing:.08em;text-transform:uppercase;
font-weight:700}strong{font-size:66px;line-height:1.02;font-weight:800;letter-spacing:-.02em;
display:block}</style><img src="${icon}" width="190" height="190">
<div><b>Hey Y'all</b><strong>Watch<br>This</strong></div>`;

(async () => {
	const browser = await chromium.launch();
	// The banner scaled to fit `width` by `height`, in the middle of it.
	const draw = async (name, width, height, fill = 1) => {
		const page = await browser.newPage({viewport: {width, height}});
		const scale = Math.min(width / 640, height / 360) * fill;
		await page.setContent(BANNER);
		await page.addStyleTag({content: `body{transform:translate(${(width - 640 * scale) / 2}px,`
			+ `${(height - 360 * scale) / 2}px) scale(${scale})}`});
		await page.screenshot({path: path.join(OUT, name)});
		await page.close();
	};
	await draw('icon-fhd.png', 540, 405, 0.82);
	await draw('icon-hd.png', 290, 218, 0.82);
	await draw('splash-fhd.png', 1920, 1080, 0.6);
	await browser.close();
})();
