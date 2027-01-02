// The Android TV app (tv/android) on a real or emulated TV: the remote's keys through Android, the
// TV's own keyboard, and a screen shared from Chromium on this computer playing in the app's
// WebView. Needs `adb` with one device, and a debug build:
//
//     tv/android/build.sh debug out/hywt-tv-debug.apk
//     HYWT_TV_APK=out/hywt-tv-debug.apk node --test --test-concurrency=1 tests/tv/app.test.cjs
//
// HYWT_TV_SHOTS names a folder for pictures of the TV's screen. GitHub runs this on an emulator
// (.github/workflows/tv.yml). What an emulator can't show is how fast a real stick's chip plays.

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const {after, before, test} = require('node:test');
const {closeAll, create, join, person, pickQuality, sleep, startServer} = require('../web/e2e/helpers.cjs');
const {chromium} = require('playwright');

const APP = 'hywt.tv';
const {HYWT_TV_APK: APK, HYWT_TV_SHOTS: SHOTS, HYWT_TV_BUNDLED: BUNDLED} = process.env;
const WAIT_MS = 30000, ANSWER_MS = 10000, GONE_MS = 2000;
const CENTER = 23, UP = 19, DOWN = 20, LEFT = 21, RIGHT = 22, BACK = 4, HOME = 3, ENTER = 66;

const adb = (...args) => execFileSync('adb', args, {encoding: 'utf8', timeout: 120000,
	maxBuffer: 1 << 26}).trim();
const shell = (...args) => adb('shell', ...args);
const press = (...keys) => {
	for (const key of keys) shell('input', 'keyevent', String(key));
};
const shot = (name) => {
	if (!SHOTS) return;
	fs.mkdirSync(SHOTS, {recursive: true});
	fs.writeFileSync(path.join(SHOTS, `${name}.png`), execFileSync('adb',
		['exec-out', 'screencap', '-p'], {maxBuffer: 1 << 26}));
};
const until = async (what, ask, most = WAIT_MS) => {
	const end = Date.now() + most;
	for (;;) {
		let found = null, error = null;
		try {
			found = await ask();
		} catch (e) {
			error = e;
		}
		if (found) return found;
		if (Date.now() > end) {
			shot(`failed-${what.replace(/\W+/g, '-')}`);
			const at = await focused().catch((e) => e.message);
			// The keys the page heard last, where a test listens for them (`__keys`).
			const keys = await inApp(() => (window.__keys || []).slice(-6).join(', ')).catch(() => '');
			throw new Error(`Never ${what}${error ? ` (${error.message})` : ''}: the focus is on ${
				at || 'nothing'}, and the keyboard is ${typing() ? 'up' : 'down'}${
				keys ? `. The page heard: ${keys}` : ''}`);
		}
		await sleep(300);
	}
};
const running = () => shell('dumpsys', 'activity', 'activities').split('\n')
	.some((line) => /ResumedActivity/.test(line) && line.includes(`${APP}/`));

// Asks the app's page something over the WebView's debugging port, which a debug build opens.
// `answered` false is for a question that takes the page away, so that nothing answers.
const debug = async (method, params, answered = true) => {
	const pid = shell('pidof', APP);
	const port = adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${pid}`);
	try {
		const pages = await fetch(`http://127.0.0.1:${port}/json`).then((answer) => answer.json());
		const page = pages.find((each) => each.type === 'page');
		const socket = new WebSocket(page.webSocketDebuggerUrl);
		await new Promise((resolve, reject) => {
			socket.onopen = resolve;
			socket.onerror = () => reject(new Error('the page did not answer'));
		});
		const answer = await new Promise((resolve, reject) => {
			// A page that is taken away meanwhile never answers.
			setTimeout(answered ? reject : resolve, answered ? ANSWER_MS : GONE_MS,
				new Error('the page took too long')).unref();
			socket.onclose = () => (answered ? reject(new Error('the page went away')) : resolve());
			socket.onmessage = (event) => resolve(JSON.parse(event.data));
			socket.send(JSON.stringify({id: 1, method, params}));
		});
		socket.close();
		return answer;
	} finally {
		adb('forward', '--remove', `tcp:${port}`);
	}
};
// Evaluates in the app's page.
const inApp = async (run, ...args) => {
	const answer = await debug('Runtime.evaluate', {
		expression: `(${run})(${args.map((each) => JSON.stringify(each)).join(',')})`,
		awaitPromise: true, returnByValue: true});
	const {result, exceptionDetails} = answer.result;
	if (exceptionDetails) {
		throw new Error((exceptionDetails.exception || {}).description || exceptionDetails.text);
	}
	return result.value;
};
const visible = (id) => inApp((which) => {
	const node = document.getElementById(which);
	return !!node && node.getClientRects().length > 0;
}, id);
const focused = () => inApp(() => document.activeElement.id);
// How the app's watch of the one screen goes.
const watch = () => inApp(() => {
	const [video] = [...document.querySelectorAll('#grid canvas')];
	return {shown: !!video && !video.hidden && video.clientWidth >= window.innerWidth - 2,
		says: document.querySelector('.tv-playing') && document.querySelector('.tv-playing').textContent};
});

let server, browser, ana, code, port;
// With the menu open, down to People and into it. An emulated TV falls behind, so Try the best
// quality again may be on the way there, and may go again while the remote is on it, which puts
// the remote back on Keep watching.
const toPeople = async () => {
	for (let presses = 0; await focused() !== 'tv-who'; presses++) {
		assert.ok(presses < 8, `Down never reached People: the focus is on ${await focused()}`);
		const from = await focused();
		press(DOWN);
		await until(`moved down from ${from}`, async () => await focused() !== from);
	}
	press(CENTER);
	await until('listed the people', () => visible('tv-panel'));
};
// What the People page showing says: its title, its text, and the button the remote is on.
const paged = () => inApp(() => [document.getElementById('tv-panel-title').textContent,
	document.getElementById('tv-panel-text').textContent, document.activeElement.textContent]);
const start = (...extra) => shell('am', 'start', '-W', '-n', `${APP}/.MainActivity`, ...extra);
const people = () => ana.page.evaluate(() => window.__hywtTest.room().others()
	.filter((member) => !member.away).map((member) => member.name));
// What Android says is on the TV's screen.
const screen = () => {
	shell('uiautomator', 'dump', '/sdcard/screen.xml');
	return shell('cat', '/sdcard/screen.xml');
};
const typing = () => /mInputShown=true/.test(shell('dumpsys', 'input_method'));
// Whether the app keeps the TV from its screen saver now.
const awake = () => /KEEP_SCREEN_ON/.test(
	shell('dumpsys', 'window', 'windows').split(`${APP}/`).slice(1).join(''));
// Ends the page's process, as Android does to one that takes too much memory.
const crash = () => debug('Page.crash', {}, false);

before(async () => {
	assert.ok(APK && fs.existsSync(APK), 'HYWT_TV_APK names the app to test');
	server = await startServer();
	port = new URL(server.url).port;
	// The app in the emulator reaches this computer, and never the other way round, so the sharer
	// gives its address as it is instead of a name only its own network can look up.
	browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream',
		'--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
		'--disable-features=WebRtcHideLocalIpsWithMdns']});
	ana = await person(browser, server.url);
	code = await create(ana.page, 'Ana');
	await pickQuality(ana.page, '720p · 30 fps');
	await ana.page.click('#tool-screen');
	adb('install', '-r', APK);
	adb('reverse', `tcp:${port}`, `tcp:${port}`);
});
after(async () => {
	if (SHOTS) {
		fs.mkdirSync(SHOTS, {recursive: true});
		fs.writeFileSync(path.join(SHOTS, 'logcat.txt'), adb('logcat', '-d'));
	}
	await closeAll(ana, browser, server);
});

test('the app opens on the lobby, and the chip answers the page', async () => {
	start('--es', 'address', `http://localhost:${port}/?tv`);
	await until('showed the lobby', () => visible('lobby-code'));
	assert.equal(await focused(), 'lobby-code');
	const found = await inApp(async () => {
		const plays = (type, ...size) => window.HywtTV.plays(type, ...size);
		const {reach} = await import('/js/engine/reach.js');
		const {engine} = await import('/js/engine/index.js');
		return {browser: navigator.userAgent, drawn: [window.innerWidth, window.innerHeight,
			window.devicePixelRatio], h264: plays('video/avc', 1920, 1080, 60),
		hevc: plays('video/hevc', 1920, 1080, 60), av1: plays('video/av01', 1920, 1080, 60), reach,
		watches: engine.supported, strong: await engine.decodesStrong()};
	});
	console.log(JSON.stringify(found));
	assert.ok(found.watches, 'this WebView has what the page needs');
	for (const answer of ['h264', 'hevc', 'av1']) assert.equal(typeof found[answer], 'boolean', answer);
	shot('1-lobby');
});

test('OK brings the keyboard up, and a code typed on it joins the room once the rules are agreed to', async () => {
	press(CENTER);
	await until('showed the keyboard', typing);
	shell('input', 'text', code);
	await until('took the code', async () =>
		await inApp(() => document.getElementById('lobby-code').value) === code);
	shot('2-typing');
	press(BACK);
	await until('put the keyboard away', () => !typing());
	assert.ok(await visible('lobby-code'), 'Back closed the keyboard alone');
	press(DOWN);
	await until('moved down', async () => await focused() === 'lobby-name');
	press(DOWN);
	await until('moved down', async () => await focused() === 'lobby-join');
	// A new TV: the room rules come first. Back closes them and keeps the app, with no room joined.
	press(CENTER);
	await until('showed the rules', () => visible('tv-rules'));
	assert.equal(await focused(), 'tv-rules-agree');
	// The rules' first line says the age, the button agrees, and all of it is inside the part of
	// the screen that every TV shows, in this TV's own font.
	assert.deepEqual(await inApp(() => [document.querySelector('#tv-rules h2').textContent,
		document.querySelector('#tv-rules .rules-words p').textContent,
		document.getElementById('tv-rules-agree').textContent]),
	['Rules', 'You must be 18 or older to join a room.', 'Agree']);
	const ends = await inApp(() => document.querySelector('#lobby .card').getBoundingClientRect().bottom
		/ window.innerHeight);
	assert.ok(ends <= 0.95, `the rules end at ${Math.round(ends * 100)}% of the screen`);
	shot('2-rules');
	press(BACK);
	await until('closed the rules', async () => !(await visible('tv-rules')));
	assert.ok(running(), 'Back closed the rules alone');
	assert.equal(await focused(), 'lobby-join');
	assert.deepEqual(await people(), []);
	press(RIGHT);
	await until('moved right', async () => await focused() === 'lobby-rules');
	press(LEFT, CENTER);
	await until('showed the rules again', () => visible('tv-rules'));
	press(CENTER);
	await until('joined', async () => (await people()).includes('TV'));
});

test('the shared screen plays, edge to edge, and the menu opens and closes', async () => {
	if (!(await people()).includes('TV')) {
		// A keyboard that went wrong is the last test's to report.
		shell('am', 'force-stop', APP);
		start('--es', 'address', `http://localhost:${port}/?tv#${code}`);
	}
	await until('showed the screen', async () => (await watch()).shown);
	// OK held a moment too long is one press: the menu opens, and stays open.
	await inApp(() => {
		window.__keys = [];
		for (const type of ['keydown', 'keypress', 'keyup']) {
			window.addEventListener(type, (event) => {
				window.__keys.push(`${type} ${event.key}${event.repeat ? ' again' : ''} at `
					+ `${Math.round(event.timeStamp)} (heard at ${Math.round(performance.now())})`);
			}, true);
		}
	});
	shell('input', 'keyevent', '--longpress', String(CENTER));
	console.log(`A held OK reaches the page as: ${await inApp(() => window.__keys.join(', '))}`);
	await until('opened the menu', () => visible('tv-menu'));
	await sleep(1000);
	assert.ok(await visible('tv-menu'), 'the held key did not press the menu\'s first button');
	const says = await until('counted pictures', async () => {
		const {says: words} = await watch();
		return /\d+ fps/.test(words || '') && !/, 0 fps/.test(words) && words;
	});
	console.log(`The menu says ${says}`);
	shot('3-menu');
	assert.ok(awake(), 'the TV stays awake while it shows a screen');
	// Down to People: Ana's page, and Back a page at a time.
	await toPeople();
	press(CENTER);
	await until('showed Ana\'s page', () => inApp(() =>
		document.getElementById('tv-panel-title').textContent === 'Ana'));
	shot('3-person');
	press(BACK);
	await until('went back to the list', () => inApp(() =>
		document.getElementById('tv-panel-title').textContent === 'People'));
	press(BACK);
	await until('went back to the menu', async () => !(await visible('tv-panel')));
	assert.equal(await focused(), 'tv-who');
	press(BACK);
	await until('closed the menu', async () => !(await visible('tv-menu')));
	assert.deepEqual(await people(), ['TV']);
	shot('4-watching');
	console.log(`Ana's page: ${JSON.stringify(await ana.page.evaluate(() => {
		const {stats} = window.__hywtTest.room().streams.shares.get('screen');
		return {viewers: stats.viewers, direct: stats.direct, codec: stats.codec, width: stats.width};
	}))}`);
});

test('People reports someone to the room\'s owner, who is told on their computer', async () => {
	// Ben joins from this computer: someone the TV can report who doesn't own the room.
	const ben = await person(browser, `${server.url}#${code}`);
	try {
		assert.equal(await join(ben.page, 'Ben'), '');
		await until('saw Ben', async () => (await people()).length === 2);
		press(CENTER);
		await until('opened the menu', () => visible('tv-menu'));
		await toPeople();
		// Ana, Ben, and Back: Ben is one down. On his page Report is under Block.
		press(DOWN);
		await until('moved to Ben', async () => (await paged())[2] === 'Ben');
		press(CENTER);
		await until('showed Ben\'s page', async () => (await paged())[0] === 'Ben');
		press(DOWN);
		await until('moved to Report', async () => (await paged())[2] === 'Report Ben');
		press(CENTER);
		await until('said what a report does', async () =>
			/^This tells Ana, the room's owner, /.test((await paged())[1]));
		shot('5-report');
		press(CENTER);
		await until('told the owner', () => ana.page.evaluate(() =>
			[...document.querySelectorAll('#toasts .toast')].some((node) => node.textContent
				=== 'TV reported Ben for breaking the room rules. You can kick Ben from the room in People.')));
		await until('said the report arrived', async () => /reached/.test((await paged())[1]));
		assert.deepEqual((await paged()).slice(1), ['Your report of Ben reached Ana, the room\'s owner. '
			+ 'You can also block Ben on this TV.', 'Back']);
		shot('5-reported');
		// The page for child abuse material is one up from Back. It says how to reach the
		// authorities, inside the part of the screen that every TV shows. Nothing more is sent.
		press(UP);
		await until('moved to the graver report', async () =>
			(await paged())[2] === 'Report child abuse material');
		press(CENTER);
		await until('said how to reach the authorities', () => visible('tv-panel-more'));
		const help = await inApp(() => {
			const {top, bottom} = document.getElementById('tv-menu').getBoundingClientRect();
			return {words: document.getElementById('tv-panel-more').textContent,
				top: top / window.innerHeight, bottom: bottom / window.innerHeight};
		});
		assert.match(help.words, /^If a child is in danger right now, call 911 or your local emergency number\. /);
		assert.match(help.words, /report\.cybertip\.org or 1-800-843-5678\. For other abuse, /);
		assert.ok(help.top >= 0.05 && help.bottom <= 0.95, `the page runs from ${
			Math.round(help.top * 100)}% to ${Math.round(help.bottom * 100)}% of the screen`);
		shot('5-child');
		press(BACK);
		await until('went back to the report', async () => !(await visible('tv-panel-more')));
		// Back a page at a time: Ben's page, the list, the menu, and the screen.
		for (const title of ['Ben', 'People']) {
			press(BACK);
			await until(`went back to ${title}`, async () => (await paged())[0] === title);
		}
		press(BACK);
		await until('went back to the menu', async () => !(await visible('tv-panel')));
		press(BACK);
		await until('closed the menu', async () => !(await visible('tv-menu')));
	} finally {
		await ben.close();
	}
	await until('saw Ben leave', async () => (await people()).join() === 'TV');
});

test('Home leaves the room, and coming back goes back in', async () => {
	press(HOME);
	await until('left the room', async () => (await people()).length === 0);
	shot('7-home');
	// The TV's list of its apps, where the app's banner is.
	press(UP, RIGHT);
	await sleep(1500);
	shot('7-apps');
	start();
	await until('came back', async () => (await people()).includes('TV'));
	await until('showed the screen again', async () => (await watch()).shown);
});

test('a page whose process dies comes back to its room, and one that dies again asks first', async () => {
	await inApp(() => {
		window.__old = true;
	});
	await crash();
	await until('started again', () => inApp(() => !window.__old));
	await until('showed the screen again', async () => (await watch()).shown);
	await crash();
	await until('asked', () => /stopped working/.test(screen()) && /Try again/i.test(screen()));
	shot('6-stopped');
	assert.ok(!awake(), 'a page that is gone keeps no TV awake');
	await until('left the room', async () => (await people()).length === 0);
	press(CENTER);
	await until('came back', async () => (await people()).includes('TV'));
	await until('showed the screen again', async () => (await watch()).shown);
});

test('a page whose process dies while the app is away still comes back to its room', async () => {
	press(HOME);
	await until('left the room', async () => (await people()).length === 0);
	await crash();
	await sleep(1000);
	start();
	await until('came back', async () => (await people()).includes('TV'));
	await until('showed the screen again', async () => (await watch()).shown);
});

test('with no screen to show, the TV may go to its screen saver', async () => {
	assert.ok(awake());
	console.log(`The WebView has a screen lock of its own to give: ${await inApp(() =>
		!!navigator.wakeLock && typeof navigator.wakeLock.request === 'function')}`);
	await ana.page.click('#tool-screen');
	await until('let the TV sleep', () => !awake()).catch((error) => {
		// What still holds the screen, for whoever reads the failure.
		console.log(shell('dumpsys', 'window', 'windows').split('\n')
			.filter((line) => /KEEP_SCREEN_ON|Window #|mHoldScreen/.test(line))
			.map((line) => line.trim().slice(0, 300)).join('\n'));
		throw error;
	});
	assert.deepEqual(await people(), ['TV'], 'still in the room');
	await ana.page.click('#tool-screen');
	await until('kept the TV awake again', awake);
	await until('showed the screen again', async () => (await watch()).shown);
});

test('Back twice leaves the room, the keyboard\'s Enter joins, and Back closes the app', async () => {
	const leave = async () => {
		press(BACK);
		await until('asked', () => inApp(() => document.getElementById('toasts').textContent
			.includes('Press Back again to leave the room.')));
		shot('8-back');
		assert.deepEqual(await people(), ['TV']);
		press(BACK);
		await until('left', () => visible('lobby-code'));
		assert.deepEqual(await people(), []);
		assert.ok(running());
	};
	await leave();
	// The code is still in its box: the keyboard comes up for it, and its Enter sends the form.
	press(CENTER);
	await until('showed the keyboard', typing);
	press(ENTER);
	await until('joined', async () => (await people()).includes('TV'));
	await until('put the keyboard away', () => !typing());
	await leave();
	press(BACK);
	await until('closed', () => !running());
});

test('a site that cannot be reached is said, with a button to try again', async () => {
	shell('am', 'force-stop', APP);
	adb('reverse', '--remove', `tcp:${port}`);
	start('--es', 'address', `http://localhost:${port}/?tv`);
	await until('said so', () => /can.{1,6}t reach/.test(screen()) && /Try again/i.test(screen()));
	shot('5-unreachable');
	adb('reverse', `tcp:${port}`, `tcp:${port}`);
	press(CENTER);
	await until('tried again', () => visible('lobby-code'));
});

test('a site whose certificate this TV does not trust is said, with a button to try again', async () => {
	// A certificate nobody vouches for, as the site's own looks to a TV whose clock is wrong.
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-tv-'));
	const key = path.join(folder, 'key.pem'), certificate = path.join(folder, 'certificate.pem');
	execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
		'-subj', '/CN=localhost', '-keyout', key, '-out', certificate], {stdio: 'ignore'});
	const unsafe = https.createServer({key: fs.readFileSync(key), cert: fs.readFileSync(certificate)},
		(request, answer) => answer.end('A page the app must not show.'));
	await new Promise((resolve) => unsafe.listen(0, '127.0.0.1', resolve));
	const at = unsafe.address().port;
	adb('reverse', `tcp:${at}`, `tcp:${at}`);
	try {
		shell('am', 'force-stop', APP);
		start('--es', 'address', `https://localhost:${at}/?tv`);
		await until('said so', () => /safe connection/.test(screen()) && /Try again/i.test(screen()));
		shot('9-unsafe');
		assert.ok(!/must not show/.test(screen()));
	} finally {
		adb('reverse', '--remove', `tcp:${at}`);
		unsafe.close();
		fs.rmSync(folder, {recursive: true, force: true});
	}
});

// Google Play, which this emulated TV has as a Google TV does, and whether Android was asked to
// show something of its: by its own log, or by a screen of Play's being there.
const PLAY = 'com.android.vending';
const asked = () => (adb('logcat', '-d', '-s', 'ActivityTaskManager')
	.match(/START u0 \{act=android\.intent\.action\.VIEW[^}]*pkg=com\.android\.vending/g) || []).length;
const playUp = () => shell('dumpsys', 'activity', 'activities').split('\n')
	.filter((line) => /ActivityRecord\{[^}]*com\.android\.vending\//.test(line));
// What Android shows now, for the log.
const top = () => shell('dumpsys', 'activity', 'activities').split('\n')
	.filter((line) => /ResumedActivity/.test(line)).map((line) => line.trim()).join(' | ');

test('the page can ask for Google Play\'s page of the TV\'s WebView, and coming back opens the site again', async () => {
	shell('am', 'force-stop', APP);
	shell('am', 'force-stop', PLAY);
	start('--es', 'address', `http://localhost:${port}/?tv`);
	await until('showed the lobby', () => visible('lobby-code'));
	// What this TV has, and which of Play's two addresses it takes.
	console.log(shell('dumpsys', 'webviewupdate').split('\n')
		.filter((line) => /Current WebView package/.test(line)).join('').trim());
	for (const address of ['market://details?id=', 'https://play.google.com/store/apps/details?id=']) {
		let answer;
		try {
			answer = shell('cmd', 'package', 'resolve-activity', '--brief', '-a',
				'android.intent.action.VIEW', '-d', `${address}com.google.android.webview`, '-p', PLAY);
		} catch (e) {
			answer = e.message;
		}
		console.log(`${address}: ${answer.split('\n').pop()}`);
	}
	assert.equal(await inApp(() => window.HywtTV.updates()), true, 'the app has the way there');
	const before = asked();
	await inApp(() => window.HywtTV.update());
	await until('left for Google Play', () => !running() && (asked() > before || playUp().length > 0));
	await sleep(4000);
	console.log(`On the screen: ${top()}`);
	console.log(`Google Play's: ${playUp().map((line) => line.trim()).join(' | ')}`);
	shot('10-play');
	start('--es', 'address', `http://localhost:${port}/?tv`);
	await until('showed the lobby again', () => visible('lobby-code'));
});

test('a TV with no working WebView is said so, with the way to it in Google Play', async () => {
	shell('am', 'force-stop', APP);
	shell('am', 'force-stop', PLAY);
	start('--ez', 'no_webview', 'true');
	await until('said so', () => /is missing the required Android System WebView/.test(screen())
		&& /Install or update it in Google Play/.test(screen()));
	// The words of the button the remote is on.
	const on = () => (screen().match(/<node[^>]*focused="true"[^>]*>/g) || [])
		.map((node) => (/text="([^"]*)"/.exec(node) || [])[1]).join();
	await until('put the remote on the way there', () => on() === 'Open Google Play');
	shot('11-no-webview');
	press(RIGHT);
	await until('moved to Try again', () => on() === 'Try again');
	// Trying again finds the same, and the remote is where it started.
	press(CENTER);
	await until('said so again', () => on() === 'Open Google Play');
	const before = asked();
	press(CENTER);
	await until('left for Google Play', () => !running() && (asked() > before || playUp().length > 0));
	console.log(`On the screen: ${top()}`);
});

// An app that is not the debug build: signed with another key, so it can't go over that one.
const opens = async (file) => {
	adb('uninstall', APP);
	adb('install', file);
	start();
	// It shows the live site, or that this TV can't reach it.
	await until('opened', () => running() && /android\.webkit\.WebView|Try again/i.test(screen()));
	await sleep(3000);
	assert.ok(running(), 'it stays open');
};

test('the signed app on the site installs and opens', () => opens(path.join(__dirname, '../../web/tv.apk')));

// HYWT_TV_BUNDLED names the app as a store would make it from the bundle (build.sh bundle).
if (BUNDLED) test('the app a store makes from the bundle installs and opens', () => opens(BUNDLED));
