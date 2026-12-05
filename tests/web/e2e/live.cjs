// Checks a deployed site from this computer. Not a test: run it by hand after a deployment.
//
//     node tests/web/e2e/live.cjs https://example.org
//
// Two pages share a screen twice: as any two visitors would, and then with only relayed
// routes allowed, which a site with a TURN server carries through it. It prints what it saw
// and exits 1 when a stream did not arrive or the TURN server did not carry the second one.
// It needs `npm install` and `npx playwright install chromium`, as the browser tests do.

const {create, join, launch, person, pictured, watches} = require('./helpers.cjs');

// Runs in each page before the site does: a moving picture stands in for the screen picker,
// every connection is kept for a look at its route, and `relayOnly` forbids direct routes.
const visitor = (relayOnly) => {
	const Real = window.RTCPeerConnection;
	window.__hywtConnections = [];
	window.RTCPeerConnection = function Watched(settings) {
		const made = new Real(relayOnly ? {...settings, iceTransportPolicy: 'relay'} : settings);
		window.__hywtConnections.push(made);
		return made;
	};
	window.RTCPeerConnection.prototype = Real.prototype;
	navigator.mediaDevices.getDisplayMedia = async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 1280;
		canvas.height = 720;
		const pen = canvas.getContext('2d');
		let step = 0;
		setInterval(() => {
			pen.fillStyle = `hsl(${step % 360} 70% 40%)`;
			pen.fillRect(0, 0, canvas.width, canvas.height);
			pen.fillStyle = '#fff';
			pen.fillRect((step * 9) % 1200, 300, 80, 80);
			step++;
		}, 33);
		return canvas.captureStream(30);
	};
};

const routes = (page) => page.evaluate(async () => {
	const found = [];
	for (const connection of window.__hywtConnections) {
		const stats = [...(await connection.getStats()).values()];
		const transport = stats.find((each) => each.type === 'transport');
		const pair = transport && stats.find((each) => each.id === transport.selectedCandidatePairId);
		if (!pair) continue;
		const kind = (id) => stats.find((each) => each.id === id).candidateType;
		found.push(`${kind(pair.localCandidateId)}-${kind(pair.remoteCandidateId)}`);
	}
	return [...new Set(found)];
});

const look = async (browser, url, relayOnly) => {
	const init = `(${visitor})(${relayOnly})`;
	const ana = await person(browser, url, {init});
	const ben = await person(browser, url, {init});
	try {
		const code = await create(ana.page, 'Ana');
		const refused = await join(ben.page, 'Ben', {code});
		if (refused) throw new Error(`Ben could not join: ${refused}`);
		const servers = await ben.page.evaluate(() => window.__hywtTest.room().ice
			.map((each) => [].concat(each.urls).map((address) => address.split(':')[0]).join(' ')));
		await ana.page.click('#tool-screen');
		const seen = await watches(ben.page, 'Ana', 'screen');
		const badge = await ben.page.waitForSelector('.relay-badge:not([hidden])',
			{timeout: relayOnly ? 15000 : 1000}).then(() => true, () => false);
		return {
			servers, path: seen.path, frames: seen.frames, picture: await pictured(ben.page, 'Ana'),
			routes: await routes(ben.page), badge, errors: [...ana.errors, ...ben.errors],
		};
	} finally {
		await ana.close();
		await ben.close();
	}
};

const main = async (url) => {
	const browser = await launch();
	try {
		const open = await look(browser, url, false);
		const relayed = await look(browser, url, true);
		console.log(JSON.stringify({open, relayed}, null, 2));
		const turn = relayed.servers.some((each) => each.includes('turn'));
		const carried = relayed.path === 'direct' && relayed.routes.join() === 'relay-relay';
		if (turn && !carried) throw new Error('The TURN server did not carry the relay-only stream.');
		console.log(turn ? 'OK: streams arrive, and the TURN server carries a pair with no direct route.'
			: 'OK: streams arrive. This site names no TURN server.');
	} finally {
		await browser.close();
	}
};

if (!/^https?:\/\//.test(process.argv[2] || '')) {
	console.error('Give the site\'s address, such as https://example.org');
	process.exit(2);
}
main(process.argv[2].replace(/\/+$/, '') + '/').catch((error) => {
	console.error(String(error && error.message || error));
	process.exit(1);
});
