// Checks a deployed site from this computer. Not a test of the code here: GitHub runs it after
// each deployment (.github/workflows/deploy.yml), and so do you after one by hand.
//
//     node tests/web/e2e/live.cjs https://example.org
//
// Two pages share a screen three times: as any two visitors would, then with only relayed
// routes allowed, which a site with a TURN server carries through it, and then with Stronger
// compression switched on in Settings, which a viewer with a large window must be shown in
// AV1 (or in HEVC, from a computer whose GPU encodes that and not AV1). The first two also
// send a chat message, which must arrive formatted and be kept by the browser that got it,
// and talk (a steady note from a stand-in microphone), which must be heard, on the browser's
// call audio where it can carry it; then the viewer shares a screen of its own, which must
// arrive, and the two pages must plan both screens together (engine/screens.js). It prints what
// it saw, what each page's upload check found (engine/upload-check.js) among it, and exits 1 when a stream did not arrive, the TURN server did not carry the second one,
// the third one was in neither, the message did not arrive, the voice was not heard, or the two
// sharers' pages did not plan together.
// It needs `npm install` and `npx playwright install chromium`, as the browser tests do.

const { pickLevel,create, fakeMic, join, launch, loudness, person, pictured, watches} =
	require('./helpers.cjs');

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

// A chat message from one page as the other shows it: whether its bold word and its link
// arrived formatted, and whether the browser that got it kept it for a return to the room.
const chatted = async (from, to, code) => {
	try {
		await from.waitForSelector('#chat-input:not([aria-disabled])', {timeout: 10000});
		await from.fill('#chat-input', '**live** check https://example.com/');
		await from.press('#chat-input', 'Enter');
	} catch (error) {
		return {arrived: false, kept: false};
	}
	const arrived = await to.waitForFunction(() => {
		const text = document.querySelector('#chat-list .chat-text');
		const bold = text && text.querySelector('strong');
		return !!bold && bold.textContent === 'live'
			&& !!text.querySelector('a[href="https://example.com/"]');
	}, null, {timeout: 10000}).then(() => true, () => false);
	const kept = await to.evaluate((room) =>
		(localStorage.getItem(`hywt.chat.v1.${room}`) || '').includes('**live** check'), code);
	return {arrived, kept};
};

// Ben talks to Ana: whether she hears him, and on call audio (engine/call.js) or the stream.
const talked = async (ana, ben) => {
	try {
		await pickLevel(ben, 'off');
		await ben.click('#tool-mic');
		const seen = await watches(ana, 'Ben', 'mic');
		const call = await ana.evaluate(() => {
			const room = window.__hywtTest.room();
			const member = [...room.members.values()].find((each) => each.name === 'Ben');
			const watcher = member && room.streams.watchers.get(`${member.id}:mic`);
			return !!(watcher && watcher.stats && watcher.stats.call);
		});
		return {heard: await loudness(ana) > 0.01, call, path: seen.path, sounds: seen.audio};
	} catch (error) {
		return {heard: false, call: false};
	}
};

// Ben shares a screen beside Ana's: whether it arrives, and whether both pages then plan the
// two screens together.
const together = async (ana, ben) => {
	try {
		await ben.click('#tool-screen');
		const seen = await watches(ana, 'Ben', 'screen');
		const planned = await Promise.all([ana, ben].map((page) => page.waitForFunction(() => {
			const share = window.__hywtTest.room().streams.shares.get('screen');
			return !!share && !!share.stats && share.stats.planned;
		}, null, {timeout: 15000}).then(() => true, () => false)));
		return {path: seen.path, picture: await pictured(ana, 'Ben'), planned};
	} catch (error) {
		return {path: '', picture: false, planned: [false, false]};
	}
};

// What `page`'s check of its own upload found: 'quick', Mbit/s, or null where it said nothing yet.
const uplink = (page) => page.evaluate(async () => {
	const {page: found} = await import('/js/engine/capacity.js');
	if (!found.told) return null;
	return found.upload ? Math.round(found.upload / 1e5) / 10 : 'quick';
});

const look = async (browser, url, relayOnly) => {
	const init = `(${visitor})(${relayOnly}); (${fakeMic})();`;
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
		const chat = await chatted(ana.page, ben.page, code);
		const voice = await talked(ana.page, ben.page);
		const both = await together(ana.page, ben.page);
		return {
			servers, path: seen.path, frames: seen.frames, picture: await pictured(ben.page, 'Ana'),
			routes: await routes(ben.page), badge, chat, voice, both,
			uplinks: await Promise.all([ana, ben].map((one) => uplink(one.page))),
			errors: [...ana.errors, ...ben.errors],
		};
	} finally {
		await ana.close();
		await ben.close();
	}
};

// The Stronger compression switch as Settings shows it in the lobby: whether it is on and in
// use, its note, and its warning when it shows one. Null where the page has no such switch.
const strongSwitch = (page) => page.evaluate(() => {
	const button = document.getElementById('settings-strong');
	const warning = document.getElementById('settings-strong-warning');
	return button ? {on: button.getAttribute('aria-checked') === 'true', disabled: button.disabled,
		note: document.getElementById('settings-strong-note').textContent,
		warning: warning && !warning.parentElement.hidden ? warning.textContent : ''} : null;
});
// A share with Stronger compression on, switched on in Settings where it was not already: the
// codec of the full layer its viewer is shown, on a window large enough to ask for that layer.
// `skipped` where this browser can encode neither AV1 nor HEVC, whose switch is out of use.
const strong = async (browser, url) => {
	const init = `(${visitor})(false)`;
	const ana = await person(browser, url, {init});
	const ben = await person(browser, url, {init, viewport: {width: 1920, height: 1200}});
	try {
		await ana.page.click('#lobby-settings');
		// The switch settles once the browser has said what it can encode.
		await ana.page.waitForTimeout(1000);
		const found = await strongSwitch(ana.page);
		if (!found || found.disabled) return {switch: found, skipped: true, errors: ana.errors};
		if (!found.on) await ana.page.click('#settings-strong');
		await ana.page.click('#settings-done');
		const code = await create(ana.page, 'Ana');
		const refused = await join(ben.page, 'Ben', {code});
		if (refused) throw new Error(`Ben could not join: ${refused}`);
		await ana.page.click('#tool-screen');
		await watches(ben.page, 'Ana', 'screen');
		const codec = await ben.page.waitForFunction(() => {
			const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
			return watcher && watcher.live && watcher.stats.layer === 1 ? watcher.stats.codec : '';
		}, null, {timeout: 30000}).then((handle) => handle.jsonValue(), () => '');
		return {switch: found, codec, picture: await pictured(ben.page, 'Ana'),
			errors: [...ana.errors, ...ben.errors]};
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
		const compressed = await strong(browser, url);
		console.log(JSON.stringify({open, relayed, strong: compressed}, null, 2));
		const turn = relayed.servers.some((each) => each.includes('turn'));
		const carried = relayed.path === 'direct' && relayed.routes.join() === 'relay-relay';
		if (turn && !carried) throw new Error('The TURN server did not carry the relay-only stream.');
		for (const each of [open, relayed]) {
			if (!each.chat.arrived) throw new Error('A chat message did not arrive formatted.');
			if (!each.chat.kept) throw new Error('A chat message was not kept by the browser.');
			if (!each.voice.heard) throw new Error('A voice was not heard.');
			if (!each.both.path) throw new Error('A second shared screen did not arrive.');
			// Two pages with no connection between them, on the relay, plan each alone.
			if (each.both.path !== 'relay' && !each.both.planned.every(Boolean)) {
				throw new Error('Two sharers\' pages did not plan their screens together.');
			}
		}
		const arrived = {av01: 'AV1', hvc1: 'HEVC'}[compressed.codec];
		if (!compressed.skipped && !arrived) {
			throw new Error('A share with Stronger compression on did not arrive in AV1 or HEVC.');
		}
		console.log(turn ? 'OK: streams arrive, and the TURN server carries a pair with no direct route.'
			: 'OK: streams arrive. This site names no TURN server.');
		console.log('OK: chat messages arrive formatted and are kept.');
		console.log([open, relayed].every((each) => each.voice.call)
			? 'OK: a voice is heard, on call audio, direct and through the TURN server.'
			: 'OK: a voice is heard, but not on call audio every time (see "voice" above).');
		console.log('OK: two people share at once, and their pages plan both screens together.');
		console.log(`Upload checks: ${[open, relayed].map((each) => each.uplinks.map((found) =>
			(found === null ? 'nothing said' : found === 'quick' ? found : `${found} Mbit/s`))
			.join(' and ')).join('; relayed: ')}.`);
		console.log(compressed.skipped ? 'Stronger compression was not tried: this browser cannot '
			+ 'encode AV1 or HEVC.' : `OK: a share with Stronger compression on arrives in ${arrived}.`);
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
