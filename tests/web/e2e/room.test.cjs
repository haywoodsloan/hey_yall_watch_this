// The site, driven the way people use it: several browsers in one room, sharing fake screens
// and microphones through the real server. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const util = require('node:util');
const {
	asFirefox, create, fakeMic, fakeNoisyMic, fakeTabWithSound, join, launch, loudness, person,
	pickQuality, pictured, room, sleep, startServer, watches, watching,
} = require('./helpers.cjs');

let server, browser;
const open = [];
// Opens a page for one more person; every page is closed when its test ends.
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};
const done = async () => {
	const errors = open.flatMap((visitor) => visitor.errors);
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	assert.deepEqual(errors, [], 'no page threw');
};
// The red "Relayed" badges a page shows now, by their text.
const relayBadges = (page, selector = '.relay-badge') =>
	page.locator(`${selector}:not([hidden])`).allTextContents();
// The note a badge opens, once it shows; '' when none is open.
const tipText = (page) => page.evaluate(() => {
	const tip = document.getElementById('tip');
	return tip && !tip.hidden ? tip.textContent : '';
});
// How see-through an element is drawn, 0 to 1, once its fade has settled on `value`.
const fades = (page, selector, value) => page.waitForFunction(([which, wanted]) =>
	Number(getComputedStyle(document.querySelector(which)).opacity) === wanted, [selector, value]);
const classes = (page) => page.evaluate(() => [...document.getElementById('room').classList]);
// How full a microphone icon is drawn, 0 (empty) to 1 (full): the toolbar's own, or with a
// name the one beside it in the people panel. Null where there is no such icon.
const micFill = (who) => {
	const row = !who ? document.getElementById('tool-mic')
		: [...document.querySelectorAll('.person')].find((each) =>
			each.querySelector('.person-name').textContent.startsWith(who));
	const fill = row && row.querySelector('.mic-fill');
	return fill ? Number(fill.getAttribute('height')) / 11 : null;
};
// Waits until that icon is filled between `low` and `high`, and returns how full it is.
const micFilled = async (page, who, low, high) => {
	let fill = null;
	for (const until = Date.now() + 5000; Date.now() < until; await sleep(50)) {
		fill = await page.evaluate(micFill, who);
		if (fill !== null && fill >= low && fill <= high) return fill;
	}
	return assert.fail(`${who || 'the toolbar'}'s microphone is ${fill} full, not ${low} to ${high}`);
};
// These scenes make 38 rooms, which is all the server lets one visitor make in the time they
// take (`new_rooms` in limits.py: 30, then one every 20 seconds): a scene after that is refused
// its room. A new scene that needs a room of its own goes in another file, which has its own
// server.
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		await done();
	}
});

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

scene('a room is created, joined from its invite link, and lists both people', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	assert.match(code, /^[A-Z2-9]{5,12}$/);
	assert.ok((await ana.page.evaluate(() => location.hash)).endsWith(code));
	const ben = await visit({hash: code});
	assert.equal(await ben.page.textContent('#lobby-join'), `Join room ${code}`);
	assert.equal(await join(ben.page, 'Ben'), '');
	await ana.page.waitForFunction(() => document.querySelectorAll('.person').length === 2);
	assert.equal(await ana.page.textContent('#room-people-count'), 'People · 2');
	// Only whoever started the room can set its password.
	assert.ok(await ana.page.isVisible('#room-lock'));
	assert.ok(!(await ben.page.isVisible('#room-lock')));
	await ben.page.click('#room-leave');
	await ben.page.waitForSelector('#lobby:not([hidden])');
	await ana.page.waitForFunction(() => document.querySelectorAll('.person').length === 1);
});

// The headless browser refuses every wake lock, so a stand-in gives them and counts them: what
// the page asked for and how many it holds now. `hide` hides the page as a browser does, which
// takes its locks back first.
const wakeLocks = () => {
	const held = new Set();
	let shown = true;
	Object.defineProperty(document, 'visibilityState', {configurable: true,
		get: () => (shown ? 'visible' : 'hidden')});
	Object.defineProperty(document, 'hidden', {configurable: true, get: () => !shown});
	window.__locks = {asked: [], held: () => held.size, hide(hidden) {
		shown = !hidden;
		if (hidden) for (const lock of [...held]) lock.taken();
		document.dispatchEvent(new Event('visibilitychange'));
	}};
	Object.defineProperty(navigator, 'wakeLock', {configurable: true, value: {async request(type) {
		window.__locks.asked.push(type);
		const lock = Object.assign(new EventTarget(), {type, released: false});
		lock.taken = () => {
			if (lock.released) return;
			lock.released = true;
			held.delete(lock);
			lock.dispatchEvent(new Event('release'));
		};
		lock.release = async () => lock.taken();
		held.add(lock);
		return lock;
	}}});
};

scene('in a room the screen is kept on and the sound device in use, until the person leaves',
	async () => {
		const ana = await visit({init: wakeLocks});
		const kept = (page) => page.evaluate(async () => {
			const {audioContext, steadied} = await import('/js/engine/audio.js');
			return {asked: window.__locks.asked.join(), held: window.__locks.held(),
				sound: steadied() && audioContext().state};
		});
		assert.deepEqual(await kept(ana.page), {asked: '', held: 0, sound: false},
			'the lobby keeps nothing awake');
		const code = await create(ana.page, 'Ana');
		await ana.page.waitForFunction(() => window.__locks.held() === 1);
		assert.deepEqual(await kept(ana.page), {asked: 'screen', held: 1, sound: 'running'});
		// Minimised or behind another tab the browser takes the screen's lock back; the sound
		// device stays in use, which is what keeps the computer itself awake meanwhile.
		await ana.page.evaluate(() => window.__locks.hide(true));
		assert.deepEqual(await kept(ana.page), {asked: 'screen', held: 0, sound: 'running'});
		await ana.page.evaluate(() => window.__locks.hide(false));
		await ana.page.waitForFunction(() => window.__locks.held() === 1);
		assert.deepEqual(await kept(ana.page), {asked: 'screen,screen', held: 1, sound: 'running'});
		await ana.page.click('#room-leave');
		await ana.page.waitForSelector('#lobby:not([hidden])');
		assert.deepEqual(await kept(ana.page), {asked: 'screen,screen', held: 0, sound: false},
			'leaving lets the computer sleep again');
		// The sound clock is stopped as well, which lets the sound device go at once: a clock
		// that runs keeps it in use, silent or not.
		const clock = (page) => page.evaluate(async () => {
			const {audioContext} = await import('/js/engine/audio.js');
			return audioContext().state;
		});
		await ana.page.waitForFunction(() => window.__hywtTest.room() === null);
		assert.equal(await clock(ana.page), 'suspended');
		// The click that joins a room starts it again. It is the room just left, which stays
		// open for a while: one more new room would not fit this file's allowance of them.
		assert.equal(await join(ana.page, 'Ana', {code}), '');
		await ana.page.waitForFunction(() => window.__locks.held() === 1);
		assert.deepEqual(await kept(ana.page),
			{asked: 'screen,screen,screen', held: 1, sound: 'running'});
	});

scene('the people switch says which way it moves the panel, and the choice is kept', async () => {
	// What the switch shows and whether the panel is out.
	const people = (page) => page.evaluate(() => {
		const toggle = document.getElementById('room-people-toggle');
		return {out: !document.getElementById('people').hidden,
			expanded: toggle.getAttribute('aria-expanded'),
			icon: document.getElementById('room-people-icon').getAttribute('href')};
	});
	const out = {out: true, expanded: 'true', icon: '#i-panel-hide'};
	const away = {out: false, expanded: 'false', icon: '#i-panel-show'};
	const ana = await visit();
	await create(ana.page, 'Ana');
	assert.deepEqual(await people(ana.page), out);
	await ana.page.click('#room-people-toggle');
	assert.deepEqual(await people(ana.page), away);
	// The next room opens the way the last was left.
	await ana.page.click('#room-leave');
	await ana.page.waitForSelector('#lobby:not([hidden])');
	await create(ana.page, 'Ana');
	assert.deepEqual(await people(ana.page), away);
	await ana.page.click('#room-people-toggle');
	assert.deepEqual(await people(ana.page), out);
	// A narrow screen, where the panel would cover the pictures, starts with it away.
	const ben = await visit({viewport: {width: 700, height: 700}});
	await create(ben.page, 'Ben');
	assert.deepEqual(await people(ben.page), away);
	await ben.page.click('#room-people-toggle');
	assert.deepEqual(await people(ben.page), out);
});

scene('a room everyone left stays open for a while, for them to come back to', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#room-leave');
	await ana.page.waitForSelector('#lobby:not([hidden])');
	// Its invite link still works, and whoever comes back first runs the room.
	const ben = await visit({hash: code});
	assert.equal(await join(ben.page, 'Ben'), '');
	assert.equal(await ben.page.textContent('#room-people-count'), 'Just you');
	assert.ok(await ben.page.isVisible('#room-lock'));
});

scene('a page back in the lobby becomes the version now deployed, and only then', async () => {
	const ana = await visit();
	await create(ana.page, 'Ana');
	// A mark the page loses when it reloads.
	const marked = () => ana.page.evaluate(() => window.__hywtMarked === true);
	await ana.page.evaluate(() => { window.__hywtMarked = true; });
	// With nothing new deployed, leaving keeps the page as it is.
	await ana.page.click('#room-leave');
	await ana.page.waitForSelector('#lobby:not([hidden])');
	await sleep(500);
	assert.ok(await marked(), 'the same version stays');
	// The site is deployed again: the page is served as another version from now on.
	// (Only the page's own check is answered so: Chromium keeps a document a test answered
	// itself from reaching the server on this machine.)
	let version = '"next"';
	await ana.page.route(server.url, async (route) => {
		if (route.request().resourceType() !== 'fetch') return route.continue();
		const response = await route.fetch();
		return route.fulfill({response, headers: {...response.headers(), etag: version}});
	});
	await create(ana.page, 'Ana');
	await ana.page.evaluate(() => { window.__hywtMarked = true; });
	// A room open during the deployment carries on as it was.
	await sleep(500);
	assert.ok(await marked());
	let reloaded = ana.page.waitForEvent('load');
	await ana.page.click('#room-leave');
	await reloaded;
	await ana.page.waitForSelector('#lobby:not([hidden])');
	assert.ok(!(await marked()), 'the page reloaded');
	assert.equal(await ana.page.inputValue('#lobby-name'), 'Ana');
	assert.ok(!(await ana.page.isVisible('#lobby-error')));
	// A room lost to a deployment (the server restarted) comes back as the new version, still
	// saying why and still holding the room's code to join again.
	const code = await create(ana.page, 'Ana');
	await ana.page.evaluate(() => { window.__hywtMarked = true; });
	version = '"later"';
	reloaded = ana.page.waitForEvent('load');
	await ana.page.evaluate(() => window.__hywtTest.room().net.stop('resume_expired'));
	await reloaded;
	await ana.page.waitForSelector('#lobby:not([hidden])');
	assert.ok(!(await marked()), 'the page reloaded');
	assert.equal((await ana.page.textContent('#lobby-error')).trim(),
		'You were away too long and lost your place in the room.');
	assert.equal((await ana.page.textContent('#lobby-invited-code')).trim(), code);
	// The message is said once. A reload of its own opens the room's link afresh, which with
	// the name remembered joins straight away (Settings), saying nothing of the place lost.
	await ana.page.reload();
	await ana.page.waitForSelector('#room:not([hidden])');
	assert.ok(!(await ana.page.isVisible('#lobby-error')));
});

scene('a shared screen reaches a viewer peer to peer, sealed, and is drawn', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	const watch = await watches(ben.page, 'Ana', 'screen', 'direct');
	assert.equal(watch.unopened, 0);
	assert.ok(watch.width >= 640, 'the picture has its own size');
	assert.ok(await pictured(ben.page, 'Ana'));
	assert.equal(await ben.page.locator('.tile').count(), 1);
	assert.equal((await ben.page.textContent('.tile-name')).trim(), 'Ana');
	// The sharer sees their own screen, and how many watch it.
	await ana.page.waitForFunction(() => {
		const tile = document.querySelector('.tile.mine');
		return tile && /1 person watching/.test(tile.textContent);
	});
	// A shared screen looks like a screen, for the viewer and the sharer: square corners, no
	// outline, and the picture right to the frame's edges.
	for (const page of [ben.page, ana.page]) {
		assert.deepEqual(await page.evaluate(() => {
			const frame = document.querySelector('.tile-frame');
			const picture = frame.querySelector('canvas, video');
			const style = getComputedStyle(frame), box = frame.getBoundingClientRect();
			const drawn = picture.getBoundingClientRect();
			return {corners: style.borderRadius, outline: style.boxShadow, border: style.borderWidth,
				fit: getComputedStyle(picture).objectFit,
				edges: [drawn.left - box.left, box.right - drawn.right, drawn.top - box.top,
					box.bottom - drawn.bottom].map(Math.round)};
		}), {corners: '0px', outline: 'none', border: '0px', fit: 'fill', edges: [0, 0, 0, 0]});
	}
	// Nothing goes through the server, so nobody is shown the relay badge.
	assert.deepEqual(await relayBadges(ben.page), []);
	assert.deepEqual(await relayBadges(ana.page), []);
	// A large tile asks for the full-quality picture.
	await ben.page.waitForFunction(() => {
		const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
		return watcher.full && watcher.stats && watcher.stats.layer === 1;
	});
	// Stopping takes the tile away.
	await ana.page.click('#tool-screen');
	await ben.page.waitForFunction(() => !document.querySelector('.tile'));
	assert.ok(await ben.page.isVisible('#stage-empty'));
	assert.equal(await ben.page.textContent('#stage-empty-title'), 'Nobody is sharing a screen yet');
});

scene('a viewer without WebRTC watches through the server relay, and is told so', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	await ana.page.click('#tool-mic');
	const cy = await visit({hash: code, init: () => { delete window.RTCPeerConnection; }});
	await join(cy.page, 'Cy');
	await watches(cy.page, 'Ana', 'screen', 'relay');
	await watches(cy.page, 'Ana', 'mic', 'relay');
	assert.ok(await pictured(cy.page, 'Ana'));
	// One kind of badge: on the screen's tile, and by the sharer's name in the people panel,
	// which is where a relayed microphone shows.
	await cy.page.waitForFunction(() =>
		document.querySelectorAll('.relay-badge:not([hidden])').length === 2);
	assert.deepEqual(await relayBadges(cy.page, '.tile-relay'), ['Relayed']);
	assert.deepEqual(await relayBadges(cy.page, '.person-relay'), ['Relayed']);
	const [red, green, blue] = await cy.page.$eval('.tile-relay', (node) =>
		getComputedStyle(node).backgroundColor.match(/\d+/g).map(Number));
	assert.ok(red > 150 && green < 80 && blue < 80, 'the badge is red');
	// In the people panel it is a red chip with only its icon, its word kept as its name.
	assert.deepEqual(await cy.page.$eval('.person-relay:not([hidden])', (node) => {
		const box = node.getBoundingClientRect(), word = node.querySelector('span');
		const style = getComputedStyle(node);
		return [box.width, box.height, style.backgroundColor, style.color,
			word.getBoundingClientRect().width];
	}), [22, 22, await cy.page.$eval('.tile-relay', (node) =>
		getComputedStyle(node).backgroundColor), 'rgb(255, 255, 255)', 1]);
	assert.equal(await cy.page.locator('.person').getByRole('button',
		{name: 'Relayed', exact: true}).count(), 1);
	// Resting the pointer on a badge says what it means, why, and what to try. This browser
	// has no WebRTC, so the note says that.
	assert.equal(await tipText(cy.page), '');
	await cy.page.hover('.tile-relay');
	const onTile = await tipText(cy.page);
	assert.match(onTile, /^Relayed through the server/);
	assert.match(onTile, /Ana's screen is reaching you by way of this site's server/);
	assert.match(onTile, /WebRTC is turned off or missing/);
	assert.match(onTile, /What to try.*Chrome or Edge/);
	const fits = await cy.page.evaluate(() => {
		const box = document.getElementById('tip').getBoundingClientRect();
		return box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth
			&& box.bottom <= window.innerHeight && box.width > 200;
	});
	assert.ok(fits, 'the note is inside the window');
	await cy.page.hover('.person-relay:not([hidden])');
	assert.match(await tipText(cy.page), /Ana's screen and mic are reaching you/);
	await cy.page.mouse.move(5, 300);
	assert.equal(await tipText(cy.page), '');
	// The keyboard opens it too, and Escape closes it.
	await cy.page.focus('.tile-relay');
	assert.match(await tipText(cy.page), /^Relayed through the server/);
	await cy.page.keyboard.press('Escape');
	assert.equal(await tipText(cy.page), '');
	// A tile that fills the screen draws nothing outside itself, so the note moves into it.
	await cy.page.click('.tile .icon-button[title="Only this screen, full screen"]');
	await cy.page.waitForFunction(() => !!document.fullscreenElement);
	await cy.page.hover('.tile-relay');
	assert.match(await tipText(cy.page), /^Relayed through the server/);
	assert.ok(await cy.page.evaluate(() =>
		document.fullscreenElement.contains(document.getElementById('tip'))));
	await cy.page.click('.tile .icon-button[title="Only this screen, full screen"]');
	await cy.page.waitForFunction(() => !document.fullscreenElement);
	await cy.page.mouse.move(5, 300);
	// With the whole stage full screen the badge keeps its note, and reaching for it in its
	// corner does not bring the people panel in over it.
	await cy.page.click('#tool-full');
	await cy.page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await cy.page.mouse.move(640, 300);
	await cy.page.hover('.tile-relay');
	assert.match(await tipText(cy.page), /^Relayed through the server/);
	await sleep(3000);
	assert.deepEqual(await classes(cy.page), ['room', 'immersive'], 'no panel, and not at rest');
	assert.match(await tipText(cy.page), /^Relayed through the server/);
	await cy.page.mouse.move(640, 790);
	await fades(cy.page, '#toolbar', 1);
	assert.equal(await tipText(cy.page), '');
	await cy.page.click('#tool-full');
	await cy.page.waitForFunction(() => !document.fullscreenElement);
	await cy.page.mouse.move(5, 300);
	// The sharer is shown nothing: the badge is for whoever is on the relayed end.
	await sleep(1500);
	assert.deepEqual(await relayBadges(ana.page), []);
	// A stream that is muted is not received, so it is not relayed either.
	await cy.page.click('.people button[title="Mute Ana\'s mic"]');
	await cy.page.waitForFunction(() => {
		const room = window.__hywtTest.room();
		return [...room.streams.watchers.values()].some((watcher) =>
			watcher.kind === 'mic' && watcher.path === '');
	});
	await sleep(500);
	await cy.page.mouse.move(5, 300);
	await cy.page.hover('.person-relay:not([hidden])');
	assert.match(await tipText(cy.page), /Ana's screen is reaching you/);
});

scene('a viewer that fell back to the server relay comes back to the direct route', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	// The watch gives its direct route up, as it does when that route fails.
	await ben.page.evaluate(() => {
		const [watcher] = window.__hywtTest.room().streams.watchers.values();
		watcher.endWatch();
		watcher.toRelay(performance.now());
	});
	await watches(ben.page, 'Ana', 'screen', 'relay');
	await ben.page.waitForSelector('.tile-relay:not([hidden])');
	// Its first try at the direct route, ten seconds on, shows the stream and takes the watch
	// over: a try whose pictures were never played would never be seen to show one.
	await ben.page.waitForFunction(() => {
		const [watcher] = window.__hywtTest.room().streams.watchers.values();
		return watcher.live && watcher.path === 'direct' && watcher.stats.frames > 5;
	}, null, {timeout: 30000});
	assert.equal(await ben.page.evaluate(() => {
		const [watcher] = window.__hywtTest.room().streams.watchers.values();
		return watcher.ret.tries;
	}), 1, 'the first try brought it back');
	assert.ok(await pictured(ben.page, 'Ana'));
	await ben.page.waitForSelector('.tile-relay', {state: 'hidden'});
	assert.deepEqual(await relayBadges(ben.page), [], 'the server relays nothing any more');
});

scene('a password set by the owner is needed to join, and its streams open', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	await ana.page.click('#room-lock');
	await ana.page.fill('#password-input', 'correct horse');
	await ana.page.click('#password-save');
	await ana.page.waitForFunction(() =>
		document.getElementById('room-lock-text').textContent === 'Password on');
	const ben = await visit({hash: code});
	// The first try is asked for the password rather than told off.
	assert.equal(await join(ben.page, 'Ben'), 'password');
	assert.ok(await ben.page.isVisible('#lobby-password'));
	assert.match(await join(ben.page, 'Ben', {password: 'wrong'}), /not right/);
	assert.equal(await join(ben.page, 'Ben', {password: 'correct horse'}), '');
	await watches(ben.page, 'Ana');
	assert.ok(await pictured(ben.page, 'Ana'));
	assert.equal(await ben.page.textContent('#room-lock-text'), 'Password protected');
	// Removing it lets the link alone in again.
	await ana.page.click('#room-lock');
	await ana.page.click('#password-remove');
	await ana.page.waitForFunction(() =>
		document.getElementById('room-lock-text').textContent === 'Set a password');
	const cy = await visit({hash: code});
	assert.equal(await join(cy.page, 'Cy'), '');
	await watches(cy.page, 'Ana');
});

scene('a room password is typed as dots into a field no browser offers to save', async () => {
	const ana = await visit();
	// A browser offers to save what goes into type="password", so the page has none.
	assert.equal(await ana.page.locator('input[type="password"]').count(), 0);
	for (const id of ['lobby-password', 'password-input']) {
		assert.deepEqual(await ana.page.evaluate((which) => {
			const field = document.getElementById(which);
			return {type: field.type, dots: getComputedStyle(field).webkitTextSecurity,
				remembers: field.autocomplete, checksSpelling: field.spellcheck};
		}, id), {type: 'text', dots: 'disc', remembers: 'off', checksSpelling: false}, id);
	}
});

scene('a generated password is copied, said so, and lets in whoever is sent it', async () => {
	const ana = await visit();
	await ana.context.grantPermissions(['clipboard-read', 'clipboard-write']);
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#room-lock');
	await ana.page.click('#password-generate');
	// The notice shows inside the dialog, which covers the rest of the page.
	const notice = ana.page.locator('#password-dialog .toast');
	await notice.waitFor();
	assert.match(await notice.textContent(), /generated and copied/);
	const password = await ana.page.inputValue('#password-input');
	assert.match(password, /^[2-9a-z]{5}(-[2-9a-z]{5}){3}$/);
	assert.equal(await ana.page.evaluate(() => navigator.clipboard.readText()), password);
	// Save is one press of Enter away, and nothing is set until then.
	assert.equal(await ana.page.evaluate(() => document.activeElement.id), 'password-save');
	assert.equal(await ana.page.textContent('#room-lock-text'), 'Set a password');
	// Another press makes another password.
	await ana.page.click('#password-generate');
	const second = await ana.page.inputValue('#password-input');
	assert.notEqual(second, password);
	assert.equal(await ana.page.evaluate(() => navigator.clipboard.readText()), second);
	await ana.page.keyboard.press('Enter');
	await ana.page.waitForFunction(() =>
		document.getElementById('room-lock-text').textContent === 'Password on');
	// Copying the invite link next would lose it, so the owner is told to send it first.
	await ana.page.locator('#toasts .toast', {hasText: 'on your clipboard'}).waitFor();
	const ben = await visit({hash: code});
	assert.equal(await join(ben.page, 'Ben'), 'password');
	assert.match(await join(ben.page, 'Ben', {password}), /not right/);
	assert.equal(await join(ben.page, 'Ben', {password: second}), '');
});

scene('a generated password is shown to copy by hand where the clipboard is refused', async () => {
	const ana = await visit({init: () => {
		navigator.clipboard.writeText = () => Promise.reject(new Error('refused'));
	}});
	await create(ana.page, 'Ana');
	await ana.page.click('#room-lock');
	const shown = new Promise((resolve) => ana.page.once('dialog', (dialog) => {
		resolve(dialog.defaultValue());
		dialog.dismiss();
	}));
	await ana.page.click('#password-generate');
	assert.equal(await shown, await ana.page.inputValue('#password-input'));
	assert.equal(await ana.page.locator('#password-dialog .toast').count(), 0);
});

scene('a screen is shared with its sound, and Stream audio turns the sound off', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await ben.page.waitForFunction(() =>
		[...window.__hywtTest.room().streams.watchers.values()][0].stats.audio > 20);
	assert.ok(await loudness(ben.page) > 0.02, 'the viewer hears the screen');
	// The sharer never hears their own share played back.
	assert.ok(await loudness(ana.page) < 0.001, 'the sharer hears nothing');
	// The sharer stops sending the sound; the picture carries on.
	await ana.page.click('#tool-audio');
	assert.equal(await ana.page.getAttribute('#tool-audio', 'aria-pressed'), 'false');
	await sleep(1000);
	assert.ok(await loudness(ben.page) < 0.001, 'the sound stopped');
	const then = await watching(ben.page, 'Ana');
	await sleep(500);
	assert.ok((await watching(ben.page, 'Ana')).frames > then.frames);
	await ana.page.click('#tool-audio');
	await sleep(1000);
	assert.ok(await loudness(ben.page) > 0.02, 'the sound is back');
	// The viewer's own controls on the tile: mute, then the slider.
	await ben.page.hover('.tile-frame');
	await ben.page.locator('.tile .volume .icon-button').click();
	await sleep(500);
	assert.ok(await loudness(ben.page) < 0.001, 'muted here');
	await ben.page.locator('.tile .volume input').fill('100');
	await sleep(500);
	const normal = await loudness(ben.page);
	await ben.page.locator('.tile .volume input').fill('300');
	await sleep(500);
	assert.ok(await loudness(ben.page) > normal * 1.5, 'louder past 100%');
});

scene('anyone can talk: a microphone is heard, muted and turned up to 500%', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	assert.ok(await loudness(ana.page) > 0.01, 'the voice is heard');
	assert.equal(await ana.page.locator('.tile').count(), 0, 'a voice has no tile');
	const row = ana.page.locator('.person', {hasText: 'Ben'}).locator('.person-row');
	await row.locator('input[type=range]').fill('500');
	assert.equal((await row.locator('.volume-value').textContent()).trim(), '500%');
	assert.equal(await room(ana.page, () =>
		[...window.__hywtTest.room().streams.watchers.values()][0].level), 5);
	// Muting a voice stops receiving it; unmuting brings it back.
	await row.locator('.icon-button').click();
	await ana.page.waitForFunction(() =>
		![...window.__hywtTest.room().streams.watchers.values()][0].link);
	assert.equal((await row.locator('.volume-value').textContent()).trim(), 'Muted');
	await row.locator('.icon-button').click();
	await watches(ana.page, 'Ben', 'mic');
	// Turning the microphone off takes its controls away.
	await ben.page.click('#tool-mic');
	await ana.page.waitForFunction(() => !document.querySelector('.person-row'));
});

scene('a microphone\'s icons fill with how loud it is, for its owner and for the room', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeMic});
	await join(ben.page, 'Ben');
	// A microphone that is off has an empty icon in the toolbar and none in the people panel.
	assert.equal(await micFilled(ben.page, '', 0, 0), 0);
	assert.equal(await ben.page.locator('.person .mic-fill').count(), 0);
	// His microphone holds a steady note, which noise cancelling would treat as noise.
	await ben.page.click('#tool-noise');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	const everywhere = [[ben.page, ''], [ben.page, 'Ben'], [ana.page, 'Ben']];
	const voice = (gain) => ben.page.evaluate((value) => { window.__hywtVoice.value = value; }, gain);
	// A loud voice fills most of the icon: his own in the toolbar and beside his name, as the
	// room is sent it, and Ana's beside his name, as it reaches her.
	const loud = [];
	for (const [page, where] of everywhere) loud.push(await micFilled(page, where, 0.75, 0.95));
	// A quiet one fills less of each, and silence empties them, with the microphone still on.
	await voice(0.02);
	for (const [index, [page, where]] of everywhere.entries()) {
		assert.ok(await micFilled(page, where, 0.2, 0.45) < loud[index]);
	}
	await voice(0);
	for (const [page, where] of everywhere) await micFilled(page, where, 0, 0);
	assert.equal(await ben.page.getAttribute('#tool-mic', 'aria-pressed'), 'true');
	// Ana's own microphone is off: nothing of Ben's shows on her toolbar.
	await voice(0.25);
	await micFilled(ana.page, 'Ben', 0.75, 0.95);
	assert.equal(await micFilled(ana.page, '', 0, 0), 0);
	// A voice she mutes is not received, so its icon stays empty for her while his own fills.
	const mute = ana.page.locator('.person', {hasText: 'Ben'}).locator('.person-row .icon-button');
	await mute.click();
	await micFilled(ana.page, 'Ben', 0, 0);
	await micFilled(ben.page, '', 0.75, 0.95);
	await mute.click();
	await micFilled(ana.page, 'Ben', 0.75, 0.95);
	// Turning the microphone off empties the toolbar's icon at once and takes the others away.
	await ben.page.click('#tool-mic');
	assert.equal(await micFilled(ben.page, '', 0, 0), 0);
	await ana.page.waitForFunction(() => !document.querySelector('.person .mic-fill'));
	assert.equal(await ben.page.locator('.person .mic-fill').count(), 0);
});

// The share a page sends its microphone on, marked so a test can tell it is still the same one.
const markMicShare = (page) => page.evaluate(() => {
	globalThis.__hywtTest.room().streams.shares.get('mic').__hywtMarked = true;
});
const sameMicShare = (page) => page.evaluate(() => {
	const share = globalThis.__hywtTest.room().streams.shares.get('mic');
	return !!share && share.__hywtMarked === true;
});
const asked = (page) => page.evaluate(() => window.__hywtAsked.map((each) => each.noiseSuppression));
// The microphone as this page shares it: whether its noise is suppressed now, and by what
// ('advanced', 'standard', 'browser' or 'off').
const suppressing = (page) => page.evaluate(() => {
	const capture = globalThis.__hywtTest.room().captures.get('mic');
	return capture ? {on: capture.noiseCancel, by: capture.suppression} : null;
});
const suppressedBy = (page, by) => page.waitForFunction((wanted) => {
	const capture = globalThis.__hywtTest.room().captures.get('mic');
	return capture && capture.suppression === wanted;
}, by);
// The levels the noise cancelling menu shows as on: checked, or drawn with a mark before them.
const menuMarks = (page) => page.$$eval('#noise-menu [data-level]', (items) => items
	.filter((item) => item.hasAttribute('aria-checked')
		|| getComputedStyle(item, '::before').content !== 'none')
	.map((item) => item.dataset.level));
// Turns noise cancelling on from its menu, at `level`.
const noiseOn = async (page, level) => {
	assert.equal(await page.getAttribute('#tool-noise', 'aria-pressed'), 'false');
	await page.click('#tool-noise');
	await page.waitForSelector('#noise-menu:not([hidden])');
	await page.click(`#noise-menu [data-level="${level}"]`);
	await page.waitForSelector('#noise-menu', {state: 'hidden'});
	assert.equal(await page.getAttribute('#tool-noise', 'aria-pressed'), 'true');
};
// Waits until the icon stays empty: the hiss is out.
const staysEmpty = async (page, who) => {
	await micFilled(page, who, 0, 0);
	for (let check = 0; check < 5; check++) {
		await sleep(100);
		assert.equal(await page.evaluate(micFill, who), 0, `${who || 'the toolbar'} hears hiss`);
	}
};

scene('noise cancelling takes the hiss out of a microphone, and switches while it talks', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeNoisyMic});
	await join(ben.page, 'Ben');
	// It is on to start with, and says what it does in a line.
	assert.equal(await ben.page.getAttribute('#tool-noise', 'aria-pressed'), 'true');
	assert.equal(await ben.page.getAttribute('#tool-noise', 'title'),
		'Removes background noise like fans and typing from your mic. Turn it off for music.');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	// RNNoise runs in his page, so the browser is asked for no suppression of its own, and the
	// hiss never reaches the room: neither his icon nor Ana's fills.
	assert.deepEqual(await suppressing(ben.page), {on: true, by: 'standard'});
	assert.deepEqual(await asked(ben.page), [false]);
	await staysEmpty(ben.page, '');
	await staysEmpty(ana.page, 'Ben');
	// Switched off, the hiss goes out as it is, on the same share and the same microphone.
	await markMicShare(ben.page);
	await ben.page.click('#tool-noise');
	assert.equal(await ben.page.getAttribute('#tool-noise', 'aria-pressed'), 'false');
	await micFilled(ben.page, '', 0.6, 0.95);
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	assert.deepEqual(await suppressing(ben.page), {on: false, by: 'off'});
	// And on again, from its menu.
	await noiseOn(ben.page, 'standard');
	await staysEmpty(ben.page, '');
	await staysEmpty(ana.page, 'Ben');
	assert.ok(await sameMicShare(ben.page));
	assert.deepEqual(await asked(ben.page), [false]);
	await watches(ana.page, 'Ben', 'mic');
	// The choice is remembered, and can be made before the microphone is on.
	await ben.page.click('#tool-mic');
	await ben.page.click('#tool-noise');
	// Reloaded on the room's link with the name remembered, the page joins straight away.
	await ben.page.reload();
	await ben.page.waitForSelector('#room:not([hidden])');
	assert.equal(await ben.page.getAttribute('#tool-noise', 'aria-pressed'), 'false');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	assert.deepEqual(await suppressing(ben.page), {on: false, by: 'off'});
});

scene('where noise cancelling cannot load, the browser\'s own stands in', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeNoisyMic});
	await ben.page.route('**/rnnoise.wasm', (route) => route.fulfill({status: 404}));
	await join(ben.page, 'Ben');
	await ben.page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	// The microphone was opened for RNNoise, then again with the browser's suppression.
	assert.deepEqual(await suppressing(ben.page), {on: true, by: 'browser'});
	assert.deepEqual(await asked(ben.page), [false, true]);
	// Switching it opens the microphone once more, under the same share.
	await markMicShare(ben.page);
	await ben.page.click('#tool-noise');
	await ben.page.waitForFunction(() => window.__hywtAsked.length === 3);
	assert.deepEqual(await asked(ben.page), [false, true, false]);
	assert.deepEqual(await suppressing(ben.page), {on: false, by: 'off'});
	assert.ok(await sameMicShare(ben.page));
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	assert.equal(await ben.page.getAttribute('#tool-mic', 'aria-pressed'), 'true');
});

// The names of Advanced noise cancelling's two large files (its program and its model) that a
// page asks the site for, as it asks.
const advancedFetches = (page) => {
	const fetched = [];
	page.on('request', (request) => {
		const url = request.url();
		if (/\/vendor\/deepfilternet\/[^/]+\.(wasm|bin)$/.test(url)) fetched.push(url.split('/').pop());
	});
	return fetched;
};
const toasted = (page, text) => page.waitForFunction((wanted) =>
	document.getElementById('toasts').textContent.includes(wanted), text);
const noiseLevel = (page, text) => page.waitForFunction((wanted) =>
	document.getElementById('tool-noise-level').textContent === wanted, text);
const remembered = (page) => page.evaluate(() => {
	const stored = JSON.parse(localStorage.getItem('hywt.settings.v1'));
	return [stored.noiseCancel, stored.noiseLevel];
});

scene('noise cancelling asks how hard when turned on; Advanced downloads once and is kept', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeNoisyMic});
	const fetched = advancedFetches(ben.page);
	await join(ben.page, 'Ben');
	const {page} = ben;
	// On, it says at which level, and a click turns it off: no menu.
	assert.equal(await page.textContent('#tool-noise-level'), 'Standard');
	await page.click('#tool-noise');
	assert.equal(await page.getAttribute('#tool-noise', 'aria-pressed'), 'false');
	assert.ok(await page.isHidden('#noise-menu'));
	assert.ok(await page.isHidden('#tool-noise-level'));
	// Off, a click asks at which level to turn it on, with neither marked (neither is on), the
	// last one chosen in focus, and Advanced saying it downloads.
	assert.equal(await page.getAttribute('#tool-noise', 'aria-haspopup'), 'menu');
	await page.click('#tool-noise');
	await page.waitForSelector('#noise-menu:not([hidden])');
	assert.equal(await page.getAttribute('#tool-noise', 'aria-expanded'), 'true');
	assert.deepEqual(await menuMarks(page), []);
	assert.equal(await page.evaluate(() => document.activeElement.dataset.level), 'standard');
	await page.waitForSelector('#noise-download:not([hidden])');
	assert.equal(await page.textContent('#noise-download'), 'Needs a one-time 10 MB download.');
	// Escape, a second click on the button or a click elsewhere closes it, with nothing chosen.
	await page.keyboard.press('ArrowDown');
	assert.equal(await page.evaluate(() => document.activeElement.dataset.level), 'advanced');
	await page.keyboard.press('Escape');
	await page.waitForSelector('#noise-menu', {state: 'hidden'});
	assert.equal(await page.evaluate(() => document.activeElement.id), 'tool-noise');
	await page.click('#tool-noise');
	await page.waitForSelector('#noise-menu:not([hidden])');
	await page.click('#tool-noise');
	await page.waitForSelector('#noise-menu', {state: 'hidden'});
	await page.click('#tool-noise');
	await page.waitForSelector('#noise-menu:not([hidden])');
	await page.mouse.click(640, 300);
	await page.waitForSelector('#noise-menu', {state: 'hidden'});
	assert.equal(await page.getAttribute('#tool-noise', 'aria-pressed'), 'false');
	assert.deepEqual(await remembered(page), [false, 'standard']);
	// Nothing of Advanced is downloaded until it is chosen. Chosen, it downloads at once, before
	// the microphone is on, and the toolbar says how far it has got until it is in.
	assert.deepEqual(fetched, []);
	await noiseOn(page, 'advanced');
	assert.match(await page.textContent('#tool-noise-level'), /^Advanced( \d+%)?$/);
	await noiseLevel(page, 'Advanced');
	assert.deepEqual(fetched.sort(), ['DeepFilterNet3_onnx.bin', 'df_bg.wasm.gz.bin']);
	// The program comes gzipped, so the two are about 10 MB, as the menu said.
	assert.deepEqual(await page.evaluate(() => performance.getEntriesByType('resource')
		.filter((entry) => entry.name.includes('/vendor/deepfilternet/'))
		.map((entry) => [entry.name.split('/').pop(), entry.encodedBodySize]).sort()),
	[['DeepFilterNet3_onnx.bin', 7983136], ['df_bg.wasm.gz.bin', 2161675]]);
	assert.deepEqual(await remembered(page), [true, 'advanced']);
	// The microphone starts with it, and the hiss never reaches the room.
	await page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	await suppressedBy(page, 'advanced');
	assert.deepEqual(await asked(page), [false]);
	await staysEmpty(page, '');
	await staysEmpty(ana.page, 'Ben');
	// Off and on again while it talks, on the same share.
	await markMicShare(page);
	await page.click('#tool-noise');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	assert.deepEqual(await suppressing(page), {on: false, by: 'off'});
	await page.click('#tool-noise');
	await page.waitForSelector('#noise-menu:not([hidden])');
	assert.deepEqual(await menuMarks(page), []);
	assert.equal(await page.evaluate(() => document.activeElement.dataset.level), 'advanced');
	// It is kept now, so it no longer says it downloads.
	assert.ok(await page.isHidden('#noise-download'));
	await page.click('[data-level="advanced"]');
	await suppressedBy(page, 'advanced');
	await staysEmpty(ana.page, 'Ben');
	// Over to Standard (off, so the hiss goes out for a moment, and on), and it is out again.
	await page.click('#tool-noise');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	await noiseOn(page, 'standard');
	await suppressedBy(page, 'standard');
	await staysEmpty(ana.page, 'Ben');
	assert.ok(await sameMicShare(page));
	assert.deepEqual(fetched.sort(), ['DeepFilterNet3_onnx.bin', 'df_bg.wasm.gz.bin']);
	// Another visit remembers both choices, and takes Advanced from the browser's store, not
	// the site. (On the room's link with the name remembered, a reload joins straight away.)
	await page.click('#tool-noise');
	await noiseOn(page, 'advanced');
	await page.click('#tool-mic');
	fetched.length = 0;
	await page.reload();
	await page.waitForSelector('#room:not([hidden])');
	assert.equal(await page.getAttribute('#tool-noise', 'aria-pressed'), 'true');
	assert.equal(await page.textContent('#tool-noise-level'), 'Advanced');
	await page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	await suppressedBy(page, 'advanced');
	await staysEmpty(ana.page, 'Ben');
	assert.deepEqual(fetched, []);
	// A computer that cannot keep up with it is put on Standard, which is then what is chosen.
	await page.evaluate(() => window.__hywtTest.room().captures.get('mic').suppressor.onslow());
	await suppressedBy(page, 'standard');
	await toasted(page, 'too busy for Advanced noise cancelling, so Standard is on');
	await noiseLevel(page, 'Standard');
	assert.deepEqual(await remembered(page), [true, 'standard']);
	// RNNoise lets a breath of hiss by while it starts, so the room hears quiet once that is past.
	await sleep(1000);
	await staysEmpty(ana.page, 'Ben');
	// Chosen again, Advanced is tried again.
	await page.click('#tool-noise');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	await noiseOn(page, 'advanced');
	await suppressedBy(page, 'advanced');
	await staysEmpty(ana.page, 'Ben');
	// Off, another visit leaves Advanced unloaded, and its menu finds it in the browser's store,
	// so it says nothing about a download.
	await page.click('#tool-noise');
	await page.reload();
	await page.waitForSelector('#room:not([hidden])');
	await page.click('#tool-noise');
	await page.waitForSelector('#noise-menu:not([hidden])');
	assert.equal(await page.evaluate(async () =>
		(await import('/js/engine/deepfilter.js')).advancedReady()), false);
	await sleep(500);
	assert.ok(await page.isHidden('#noise-download'));
	assert.deepEqual(fetched, []);
});

scene('where Advanced cannot be downloaded, Standard stays on', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: fakeNoisyMic});
	await ben.page.route('**/vendor/deepfilternet/*', (route) => route.fulfill({status: 404}));
	await join(ben.page, 'Ben');
	const {page} = ben;
	await page.click('#tool-mic');
	await watches(ana.page, 'Ben', 'mic');
	await suppressedBy(page, 'standard');
	await page.click('#tool-noise');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	await noiseOn(page, 'advanced');
	await toasted(page, 'Advanced noise cancelling could not be downloaded, so Standard is on');
	await noiseLevel(page, 'Standard');
	assert.deepEqual(await remembered(page), [true, 'standard']);
	assert.deepEqual(await suppressing(page), {on: true, by: 'standard'});
	await staysEmpty(ana.page, 'Ben');
	// Chosen again, it tries again.
	await page.unroute('**/vendor/deepfilternet/*');
	await page.click('#tool-noise');
	await micFilled(ana.page, 'Ben', 0.6, 0.95);
	await noiseOn(page, 'advanced');
	await suppressedBy(page, 'advanced');
	await staysEmpty(ana.page, 'Ben');
});

scene('several screens tile the stage, and each can be hidden and shown', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await ana.page.click('#tool-screen');
	await ben.page.click('#tool-screen');
	await watches(cy.page, 'Ana');
	await watches(cy.page, 'Ben');
	await watches(ana.page, 'Ben');
	const sizes = () => cy.page.evaluate(() => [...document.querySelectorAll('.tile')].map(
		(tile) => [tile.clientWidth, tile.clientHeight]));
	const two = await sizes();
	assert.equal(two.length, 2);
	assert.deepEqual(two[0], two[1], 'tiles share one size');
	// Ana sees Ben's screen beside her own.
	assert.equal(await ana.page.locator('.tile').count(), 2);
	// Hiding one gives the other the whole stage.
	await cy.page.locator('.person', {hasText: 'Ana'}).locator('.person-row .icon-button')
		.first().click();
	await cy.page.waitForFunction(() => document.querySelectorAll('.tile').length === 1);
	const one = await sizes();
	assert.ok(one[0][0] * one[0][1] > two[0][0] * two[0][1], 'the remaining tile grew');
	assert.match(await cy.page.textContent('#stage-hidden'), /1 screen hidden/);
	// A hidden picture is not decoded, but its sound still plays unless muted too.
	assert.equal((await watching(cy.page, 'Ana')).state, 'live');
	await cy.page.click('#stage-hidden');
	await cy.page.waitForFunction(() => document.querySelectorAll('.tile').length === 2);
	// With every screen hidden the stage says so, not that nobody shares one.
	for (const who of ['Ana', 'Ben']) {
		await cy.page.locator('.person', {hasText: who}).locator('.person-row .icon-button')
			.first().click();
	}
	await cy.page.waitForSelector('#stage-empty:not([hidden])');
	assert.equal(await cy.page.textContent('#stage-empty-title'),
		'You\'ve hidden all 2 screens being shared');
	assert.match(await cy.page.textContent('#stage-empty-hint'), /Show all at the top right/);
	// A sharer who hides the other screen and their own is told how to bring back each.
	await ana.page.click('#tool-self');
	await ana.page.locator('.person', {hasText: 'Ben'}).locator('.person-row .icon-button')
		.first().click();
	await ana.page.waitForSelector('#stage-empty:not([hidden])');
	assert.equal(await ana.page.textContent('#stage-empty-title'),
		'You\'ve hidden every screen, including yours');
	assert.match(await ana.page.textContent('#stage-empty-hint'), /See my screen to see yours/);
	await ana.page.click('#tool-self');
	await ana.page.waitForSelector('#stage-empty', {state: 'hidden'});
});

scene('whether a sharer sees their own screen is a remembered choice', async () => {
	const ana = await visit();
	await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	await ana.page.waitForSelector('.tile.mine');
	await ana.page.click('#tool-self');
	await ana.page.waitForFunction(() => !document.querySelector('.tile.mine'));
	assert.equal(await ana.page.getAttribute('#tool-self', 'aria-pressed'), 'false');
	// Alone and out of sight, the share is not called nobody's.
	assert.ok(await ana.page.isVisible('#stage-empty'));
	assert.equal(await ana.page.textContent('#stage-empty-title'),
		'Nobody else is sharing a screen yet');
	assert.match(await ana.page.textContent('#stage-empty-hint'), /^Yours is shared but not shown/);
	// Still sharing: the preview is only out of sight.
	assert.equal(await ana.page.textContent('#tool-screen-text'), 'Stop sharing');
	const storage = await ana.context.storageState();
	// Another visit, another room: the choice and the name are remembered.
	const again = await visit({storage});
	assert.equal(await again.page.inputValue('#lobby-name'), 'Ana');
	await again.page.click('#lobby-create');
	await again.page.waitForSelector('#room:not([hidden])');
	await again.page.click('#tool-screen');
	await again.page.waitForFunction(() =>
		document.getElementById('tool-screen-text').textContent === 'Stop sharing');
	assert.equal(await again.page.locator('.tile.mine').count(), 0);
	await again.page.click('#tool-self');
	await again.page.waitForSelector('.tile.mine');
});

scene('a sharer changes the resolution and frame rate while sharing', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	// What the full layer goes out at, as the share's encoder reports it.
	const sent = () => room(ana.page, () => {
		const share = window.__hywtTest.room().streams.shares.get('screen');
		const quality = share.stats ? share.stats.quality : {};
		return [quality.rung, quality.width, quality.height, quality.rate];
	});
	const shown = (width) => ben.page.waitForFunction((wide) => {
		const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
		return watcher.live && watcher.stats.layer === 1 && watcher.canvas.width === wide;
	}, width);
	// The smallest quality, chosen before sharing, is what the share starts at.
	await pickQuality(ana.page, '540p · 30 fps');
	await ana.page.click('#tool-screen');
	// A window large enough that the one tile asks for the full layer.
	const ben = await visit({hash: code, viewport: {width: 1920, height: 1200}});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana');
	await shown(960);
	// Up, past the size the share started at: the capture grows, with nothing shared again.
	await pickQuality(ana.page, '1080p · 60 fps');
	await shown(1920);
	assert.deepEqual(await sent(), [2, 1920, 1080, 60]);
	assert.equal(await ana.page.textContent('#tool-screen-text'), 'Stop sharing');
	assert.equal(await ana.page.evaluate(() =>
		window.__hywtTest.room().captures.get('screen').el.videoWidth), 1920, 'the preview grew too');
	// Down, to another frame rate as well.
	await pickQuality(ana.page, '720p · 30 fps');
	await shown(1280);
	assert.deepEqual(await sent(), [5, 1280, 720, 30]);
	// Several choices in a hurry settle on the last one.
	for (const label of ['540p · 60 fps', '1080p · 30 fps', '720p · 60 fps']) {
		await pickQuality(ana.page, label);
	}
	await ana.page.waitForFunction(() => {
		const share = window.__hywtTest.room().streams.shares.get('screen');
		return share.stats && share.stats.quality.rung === 4 && share.stats.quality.rate === 60;
	});
	await shown(1280);
	const then = await watching(ben.page, 'Ana');
	await ben.page.waitForFunction((frames) =>
		[...window.__hywtTest.room().streams.watchers.values()][0].stats.frames > frames + 10,
	then.frames);
	// Nothing told the sharer to stop and share again, and the choice is remembered.
	assert.ok(!(await ana.page.locator('.toast').allTextContents()).some((text) =>
		/share again/i.test(text)));
	assert.equal(await ana.page.evaluate(() =>
		JSON.parse(localStorage.getItem('hywt.settings.v1')).quality), 4);
});

scene('a share\'s sound and preview are set before or during a share, and remembered', async () => {
	const ana = await visit();
	await create(ana.page, 'Ana');
	const {page} = ana;
	// One group holds what belongs to the screen share, and another the microphone with its
	// noise cancelling beside it.
	assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.tool-group')].map(
		(group) => [group.getAttribute('aria-label'),
			...[...group.querySelectorAll(':is(button.tool, select)')].map((tool) => tool.id)])),
	[['Your screen', 'tool-screen', 'tool-quality', 'tool-audio', 'tool-self'],
		['Your microphone', 'tool-mic', 'tool-noise']]);
	const pressed = (tool) => page.getAttribute(tool, 'aria-pressed');
	const muted = () => room(page, () => window.__hywtTest.room().streams.shares.get('screen').muted);
	// Nothing is shared yet, and every control takes a click: what is set now is what the
	// next share starts with.
	for (const tool of ['#tool-screen', '#tool-quality', '#tool-audio', '#tool-self', '#tool-mic',
		'#tool-noise']) assert.ok(await page.isEnabled(tool), tool);
	assert.match(await page.getAttribute('#tool-audio', 'title'), /sound/);
	assert.match(await page.getAttribute('#tool-self', 'title'), /tile/);
	await page.click('#tool-audio');
	await page.click('#tool-self');
	assert.equal(await pressed('#tool-audio'), 'false');
	assert.equal(await pressed('#tool-self'), 'false');
	// So the share starts without its sound and without a tile of its own here.
	await page.click('#tool-screen');
	await page.waitForFunction(() =>
		document.getElementById('tool-screen-text').textContent === 'Stop sharing');
	assert.equal(await muted(), true);
	assert.equal(await page.locator('.tile.mine').count(), 0);
	// During the share each changes at once.
	await page.click('#tool-self');
	await page.waitForSelector('.tile.mine');
	await page.click('#tool-audio');
	assert.equal(await muted(), false);
	// The share ends from outside the page, as with the browser's own "Stop sharing": the
	// controls stay as they were, and still take clicks.
	await room(page, () => window.__hywtTest.room().stopCapture('screen'));
	await page.waitForFunction(() =>
		document.getElementById('tool-screen-text').textContent === 'Share screen');
	for (const tool of ['#tool-audio', '#tool-self']) {
		assert.ok(await page.isEnabled(tool), tool);
		assert.equal(await pressed(tool), 'true');
	}
	// The floating toolbar in full screen is the same one.
	await page.click('#tool-full');
	await page.mouse.move(640, 790);
	await page.waitForFunction(() =>
		document.getElementById('room').classList.contains('show-tools'));
	await page.click('#tool-audio');
	assert.equal(await pressed('#tool-audio'), 'false');
	await page.click('#tool-full');
	await page.waitForFunction(() => !document.getElementById('room').classList.contains('immersive'));
	// Another visit, another room: stream audio, self view and noise cancelling are as left.
	await page.click('#tool-self');
	await page.click('#tool-noise');
	const storage = await ana.context.storageState();
	const again = await visit({storage});
	await again.page.click('#lobby-create');
	await again.page.waitForSelector('#room:not([hidden])');
	for (const tool of ['#tool-audio', '#tool-self', '#tool-noise']) {
		assert.equal(await again.page.getAttribute(tool, 'aria-pressed'), 'false', tool);
	}
});

scene('when someone leaves, the keys change and the stream carries on', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	await watches(cy.page, 'Ana');
	const epoch = () => room(ben.page, () => window.__hywtTest.room().keys.epoch);
	const before = await epoch();
	await cy.page.click('#room-leave');
	await ben.page.waitForFunction((was) => window.__hywtTest.room().keys.epoch > was, before);
	// The share moves to the new key a moment later; pictures keep arriving and opening.
	await sleep(2500);
	const then = await watching(ben.page, 'Ana');
	await sleep(1500);
	const now = await watching(ben.page, 'Ana');
	assert.ok(now.live && now.frames > then.frames, 'pictures still arrive');
	assert.equal(now.unopened, 0);
});

scene('when the owner leaves, the next person owns the room and lets others in', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ben.page.click('#tool-screen');
	await watches(ana.page, 'Ben');
	await ana.page.click('#room-leave');
	await ben.page.waitForSelector('#room-lock:not([hidden])');
	const cy = await visit({hash: code});
	assert.equal(await join(cy.page, 'Cy'), '');
	await watches(cy.page, 'Ben');
	assert.ok(await pictured(cy.page, 'Ben'));
});

scene('a full sharer passes viewers on: one viewer forwards the stream to the next', async () => {
	const limit = () => { window.__hywtMediaDirectLimit = 1; };
	const ana = await visit({init: limit});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code, init: limit});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	const cy = await visit({hash: code, init: limit});
	await join(cy.page, 'Cy');
	const watch = await watches(cy.page, 'Ana', 'screen', 'forwarded');
	const benId = await room(ben.page, () => window.__hywtTest.room().me);
	assert.equal(watch.peer, benId, 'Cy watches through Ben');
	assert.ok(await pictured(cy.page, 'Ana'));
	// The sharer counts everyone the stream reaches, not only the viewers it serves itself.
	await ana.page.waitForFunction(() => /2 people watching/.test(
		document.querySelector('.tile.mine').textContent));
	// The forwarder leaves: its viewer moves to another source and keeps its picture.
	await ben.page.click('#room-leave');
	await sleep(3000);
	const then = await watching(cy.page, 'Ana');
	await sleep(2000);
	const now = await watching(cy.page, 'Ana');
	assert.ok(now.live && now.frames > then.frames, 'pictures still arrive');
});

scene('a share with nothing playing sends next to no sound, and it comes back whole', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	const heard = async (ms) => {
		const then = await watching(ben.page, 'Ana');
		await sleep(ms);
		const now = await watching(ben.page, 'Ana');
		return {audio: now.audio - then.audio, frames: now.frames - then.frames};
	};
	assert.ok((await heard(1000)).audio > 35, 'sound arrives fifty packets a second');
	// The tab goes quiet: once the encoder has caught up, a few packets a second say so.
	await ana.page.evaluate(() => { window.__hywtTone.value = 0; });
	await sleep(2000);
	const quiet = await heard(2000);
	assert.ok(quiet.audio >= 2 && quiet.audio <= 8, `${quiet.audio} packets in two quiet seconds`);
	assert.ok(quiet.frames > 30, 'the picture carries on');
	assert.ok(await loudness(ben.page) < 0.001, 'and nothing is heard');
	// It plays again: every packet is sent, and heard.
	await ana.page.evaluate(() => { window.__hywtTone.value = 0.25; });
	await sleep(1000);
	assert.ok((await heard(1000)).audio > 35, 'the sound is back in full');
	assert.ok(await loudness(ben.page) > 0.02, 'and heard');
});

// Counts the WebRTC connections a page makes.
const countConnections = () => {
	const Real = window.RTCPeerConnection;
	window.__hywtConnections = 0;
	window.RTCPeerConnection = class extends Real {
		constructor(...given) {
			super(...given);
			window.__hywtConnections++;
		}
	};
};
// The connections a page holds to other members now, and the streams on each.
const connections = (page) => page.evaluate(async () => {
	const peers = await import('/js/engine/peers.js');
	return {made: window.__hywtConnections, held: peers.held().map((pair) =>
		({...pair, channels: pair.channels.sort()}))};
});
// Each stream's channel and its sound lane (lane.js), which a direct viewer opens beside it on
// the same connection a moment after the stream's channel.
const withLanes = (labels) => labels.flatMap((label) => [label, `${label}:sound`]).sort();
// The connections once `want` (as `connections` gives them) or 5 seconds have passed.
const connectionsSettle = async (page, want) => {
	const until = Date.now() + 5000;
	let now = await connections(page);
	while (Date.now() < until && !util.isDeepStrictEqual(now, want)) {
		await sleep(100);
		now = await connections(page);
	}
	return now;
};

scene('everything two people share with each other rides one connection', async () => {
	const ana = await visit({init: countConnections});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: countConnections});
	await join(ben.page, 'Ben');
	const [anaId, benId] = await Promise.all([ana, ben].map((each) =>
		room(each.page, () => window.__hywtTest.room().me)));
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	const first = {made: 1, held: [
		{id: anaId, state: 'open', channels: withLanes([`${anaId}:screen`])}]};
	assert.deepEqual(await connectionsSettle(ben.page, first), first);
	// Three more streams between the two, in both directions: no connection is added.
	await ana.page.click('#tool-mic');
	await ben.page.click('#tool-screen');
	await ben.page.click('#tool-mic');
	await watches(ben.page, 'Ana', 'mic', 'direct');
	await watches(ana.page, 'Ben', 'screen', 'direct');
	await watches(ana.page, 'Ben', 'mic', 'direct');
	const all = withLanes([`${anaId}:mic`, `${anaId}:screen`, `${benId}:mic`, `${benId}:screen`]);
	const fromAna = {made: 1, held: [{id: benId, state: 'open', channels: all}]};
	const fromBen = {made: 1, held: [{id: anaId, state: 'open', channels: all}]};
	assert.deepEqual(await connectionsSettle(ana.page, fromAna), fromAna);
	assert.deepEqual(await connectionsSettle(ben.page, fromBen), fromBen);
	// One stream ending leaves the others, and their connection, as they were.
	await ben.page.click('#tool-screen');
	await ana.page.waitForFunction(() => document.querySelectorAll('.tile').length === 1);
	const then = await watching(ben.page, 'Ana');
	await sleep(1500);
	const now = await watching(ben.page, 'Ana');
	assert.ok(now.live && now.frames > then.frames, 'the other screen still arrives');
	const left = {made: 1, held: [{id: benId, state: 'open',
		channels: all.filter((label) => !label.startsWith(`${benId}:screen`))}]};
	assert.deepEqual((await connectionsSettle(ana.page, left)).held, left.held);
});

scene('a viewer that cannot connect to the sharer watches through another viewer', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	const [anaId, benId] = await Promise.all([ana, ben].map((each) =>
		room(each.page, () => window.__hywtTest.room().me)));
	// Nothing gets through between Cy and Ana but the server.
	await cy.page.evaluate((id) => { window.__hywtMediaNoRoute = [id]; }, anaId);
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	// Once the connection to Ana is given up, Cy asks her who else has the stream.
	await cy.page.waitForFunction(([who]) => {
		const watcher = window.__hywtTest.room().streams.watchers.get(`${who}:screen`);
		return watcher && watcher.live && watcher.path === 'forwarded' && watcher.stats.frames > 5;
	}, [anaId], {timeout: 30000});
	const watch = await watching(cy.page, 'Ana');
	assert.equal(watch.peer, benId, 'Cy watches through Ben');
	assert.ok(await pictured(cy.page, 'Ana'));
	assert.deepEqual(await relayBadges(cy.page), [], 'the server relays nothing');
	const held = (await connections(cy.page)).held;
	assert.deepEqual(held.map((pair) => pair.id), [benId], 'and Cy holds no connection to Ana');
});

scene('a dropped connection takes its place back without losing the room', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	const me = await room(ben.page, () => window.__hywtTest.room().me);
	await room(ben.page, () => window.__hywtTest.room().net.socket.close());
	await ben.page.waitForFunction(() => window.__hywtTest.room().connection === 'reconnecting');
	await ben.page.waitForFunction(() => window.__hywtTest.room().connection === 'open');
	assert.equal(await room(ben.page, () => window.__hywtTest.room().me), me);
	const then = await watching(ben.page, 'Ana');
	await sleep(1500);
	const now = await watching(ben.page, 'Ana');
	assert.ok(now.live && now.frames > then.frames, 'the stream never stopped');
	assert.equal(await ana.page.locator('.person').count(), 2);
});

scene('full screen shows only the screens, and the edges bring the controls and people', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	const page = ben.page;
	assert.equal((await page.textContent('#tool-full-text')).trim(), 'Full screen');
	await page.click('#tool-full');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await page.mouse.move(640, 300);
	assert.deepEqual(await classes(page), ['room', 'immersive']);
	// Only the picture: no top bar, no bar on the tile, and the one screen from edge to edge.
	assert.ok(!(await page.isVisible('.topbar')));
	assert.ok(!(await page.isVisible('.tile-bar')));
	const drawn = await page.evaluate(() => {
		const frame = document.querySelector('.tile-frame').getBoundingClientRect();
		return {left: frame.left, width: frame.width, height: frame.height, wide: window.innerWidth,
			tall: window.innerHeight};
	});
	assert.equal(drawn.left, 0);
	assert.ok(drawn.width === drawn.wide || drawn.height === drawn.tall, 'the picture fills');
	await fades(page, '#toolbar', 0);
	await fades(page, '#people', 0);
	// The bottom edge brings the controls, and they stay while the pointer is on them.
	await page.mouse.move(640, 790);
	await fades(page, '#toolbar', 1);
	assert.deepEqual(await classes(page), ['room', 'immersive', 'show-tools']);
	assert.equal((await page.textContent('#tool-full-text')).trim(), 'Exit full screen');
	const bar = await page.locator('#toolbar').boundingBox();
	assert.ok(bar.x > 8 && bar.x + bar.width < drawn.wide - 8, 'the controls float');
	await page.mouse.move(640, bar.y + 4);
	await sleep(600);
	assert.ok((await classes(page)).includes('show-tools'));
	await page.mouse.move(640, 300);
	await fades(page, '#toolbar', 0);
	// The people come once the pointer is three quarters of the way across their panel's box
	// from its right side, at any height, and not before: the panel is 320 wide, 16 from the
	// edge.
	const reach = drawn.wide - 16 - 320 * 0.75;
	// Below the panel, which is 640 tall (for the chat in it), and above where the controls
	// answer.
	await page.mouse.move(reach - 12, 690);
	await sleep(500);
	assert.deepEqual(await classes(page), ['room', 'immersive']);
	await page.mouse.move(reach + 4, 690);
	await fades(page, '#people', 1);
	const panel = await page.locator('#people').boundingBox();
	assert.ok(panel.y > 8 && panel.x + panel.width < drawn.wide - 8, 'the people float');
	assert.ok(Math.abs(panel.x + panel.width * 0.25 - reach) < 1, 'measured by the panel itself');
	assert.ok(panel.y + panel.height + 24 < 690, 'the pointer is beside the panel, not on it');
	// A pointer left lying there does not keep them over the picture: once it rests they go,
	// and the names with them, until it moves again.
	await page.waitForFunction(() => document.getElementById('room').classList.contains('idle'));
	assert.deepEqual(await classes(page), ['room', 'immersive', 'idle']);
	await fades(page, '#people', 0);
	await page.mouse.move(reach + 6, 692);
	await fades(page, '#people', 1);
	// Resting on them keeps them, and so does the gap between them and the screen's edge.
	await page.mouse.move(drawn.wide - 2, panel.y + 30);
	await sleep(3200);
	assert.deepEqual(await classes(page), ['room', 'immersive', 'show-people']);
	// Their controls work from there.
	await page.locator('.person', {hasText: 'Ana'}).locator('input[type=range]').fill('150');
	assert.equal(await room(page, () =>
		[...window.__hywtTest.room().streams.watchers.values()][0].level), 1.5);
	// Reaching for something on the stage near an edge does not bring that edge's panel
	// over it: the chip for hidden screens sits in the corner the people panel floats into.
	await page.locator('.person', {hasText: 'Ana'}).locator('.person-row .icon-button')
		.first().click();
	await page.waitForSelector('#stage-hidden:not([hidden])');
	await page.mouse.move(640, 300);
	await fades(page, '#people', 0);
	const chip = await page.locator('#stage-hidden').boundingBox();
	assert.ok(chip.x + chip.width > drawn.wide - 64, 'the chip is where the edge would answer');
	await page.mouse.move(chip.x + chip.width - 6, chip.y + chip.height / 2);
	await sleep(500);
	assert.deepEqual(await classes(page), ['room', 'immersive']);
	await page.click('#stage-hidden');
	await page.waitForSelector('.tile');
	await page.mouse.move(640, 300);
	// A pointer at rest takes the name off the picture too.
	await fades(page, '.tile-name', 1);
	await page.waitForFunction(() => document.getElementById('room').classList.contains('idle'));
	await fades(page, '.tile-name', 0);
	await page.mouse.move(650, 310);
	await fades(page, '.tile-name', 1);
	// The keyboard reaches the controls as well: focus inside a panel shows it, and leaving
	// full screen from the keyboard keeps the focus where it was.
	await page.keyboard.press('Tab');
	await page.waitForFunction(() => /show-(tools|people)/.test(
		document.getElementById('room').className));
	await page.focus('#tool-full');
	await fades(page, '#toolbar', 1);
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => !document.fullscreenElement);
	assert.equal(await page.evaluate(() => document.activeElement.id), 'tool-full');
	// Coming in by the keyboard, the controls stay out while the focus is on them; coming in
	// by a click, they go, and the click's focus with them.
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await fades(page, '#toolbar', 1);
	assert.equal(await page.evaluate(() => document.activeElement.id), 'tool-full');
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => !document.fullscreenElement);
	await page.click('#tool-full');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await page.mouse.move(640, 300);
	await fades(page, '#toolbar', 0);
	assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BODY');
	// A second screen shares the space, and the button in the controls leaves full screen.
	await page.mouse.move(640, 790);
	await fades(page, '#toolbar', 1);
	await page.click('#tool-screen');
	await page.waitForFunction(() => document.querySelectorAll('.tile').length === 2);
	const tiles = await page.evaluate(() => [...document.querySelectorAll('.tile')].map(
		(tile) => [tile.clientWidth, tile.clientHeight]));
	assert.deepEqual(tiles[0], tiles[1], 'tiles share one size');
	await page.click('#tool-full');
	await page.waitForFunction(() => !document.fullscreenElement);
	assert.deepEqual(await classes(page), ['room']);
	assert.ok(await page.isVisible('.topbar'));
	await fades(page, '#toolbar', 1);
	// The browser's own way out (Esc) ends the mode too, as do two clicks on a picture.
	await page.click('#tool-full');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await page.evaluate(() => document.exitFullscreen());
	await page.waitForFunction(() => !document.getElementById('room').classList.contains('immersive'));
	await page.click('#tool-full');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await page.dblclick('.tile');
	await page.waitForFunction(() => !document.fullscreenElement
		&& !document.getElementById('room').classList.contains('immersive'));
});

scene('with no full screen to give, the same view fills the window and a tap brings the panels', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	// A phone: a touch screen, and a browser without full screen for a page.
	const ben = await visit({hash: code, touch: true,
		init: () => { Object.getPrototypeOf(HTMLElement.prototype).requestFullscreen = undefined; }});
	const page = ben.page;
	await join(page, 'Ben');
	await watches(page, 'Ana');
	await page.tap('#tool-full');
	await page.waitForSelector('.room.immersive');
	assert.equal(await page.evaluate(() => document.fullscreenElement), null);
	assert.ok(!(await page.isVisible('.topbar')));
	const wide = await page.evaluate(() => [document.querySelector('.tile-frame').clientWidth,
		window.innerWidth]);
	assert.equal(wide[0], wide[1], 'the picture fills the window');
	await fades(page, '#toolbar', 0);
	// A tap on the picture brings both panels; the next sends them away.
	await page.tap('.tile-frame');
	await fades(page, '#toolbar', 1);
	await fades(page, '#people', 1);
	await page.tap('.tile-frame');
	await fades(page, '#toolbar', 0);
	await fades(page, '#people', 0);
	// Esc leaves, as it does where the browser's own full screen is behind the view.
	await page.keyboard.press('Escape');
	await page.waitForFunction(() => !document.getElementById('room').classList.contains('immersive'));
	assert.ok(await page.isVisible('.topbar'));
});

scene('a browser that is not Chromium cannot share a screen, and still watches and talks', async () => {
	const tools = ['#tool-screen', '#tool-quality', '#tool-audio', '#tool-self'];
	const reason = 'Screen sharing is only available on Chrome, Edge, or other Chromium based '
		+ 'browsers.';
	const ana = await visit();
	// Chromium is told nothing, and its controls are its own.
	assert.ok(!(await ana.page.isVisible('#lobby-no-screen')));
	const code = await create(ana.page, 'Ana');
	for (const tool of tools) assert.equal(await ana.page.getAttribute(tool, 'aria-disabled'), null);
	await ana.page.hover('#tool-screen');
	assert.equal(await tipText(ana.page), '');
	await ana.page.click('#tool-screen');
	const fox = await visit({hash: code, init: asFirefox});
	const page = fox.page;
	// The front page says so before joining, and joining still works.
	assert.ok(await page.isVisible('#lobby-no-screen'));
	assert.equal((await page.textContent('#lobby-no-screen')).trim(),
		`${reason} You can still join a room here to watch, listen, and talk.`);
	assert.ok(!(await page.isVisible('#lobby-unsupported')));
	assert.equal(await join(page, 'Fox'), '');
	await watches(page, 'Ana');
	assert.ok(await pictured(page, 'Ana'));
	// Every control for sharing a screen looks switched off, and says why when pointed at.
	for (const tool of tools) {
		assert.equal(await page.getAttribute(tool, 'aria-disabled'), 'true');
		assert.ok(Number(await page.$eval(tool, (node) => getComputedStyle(node).opacity)) < 0.6);
	}
	assert.equal(await tipText(page), '');
	for (const tool of tools) {
		await page.hover(tool, {force: true});
		assert.equal(await tipText(page), reason);
		// The note stands clear of the control it explains, and on the page.
		const [note, box] = [await page.locator('#tip').boundingBox(),
			await page.locator(tool).boundingBox()];
		assert.ok(note.y + note.height <= box.y, `above ${tool}`);
		assert.ok(note.x >= 0 && note.x + note.width <= 1280, `on the page for ${tool}`);
		await page.mouse.move(640, 300);
		assert.equal(await tipText(page), '');
	}
	// The keyboard gets the same note.
	await page.focus('#tool-screen');
	assert.equal(await tipText(page), reason);
	// Clicking one shares nothing; the note stays to say why, as it does after a tap.
	await page.click('#tool-screen', {force: true});
	await page.click('#tool-audio', {force: true});
	await page.click('#tool-self', {force: true});
	await page.click('#tool-quality', {force: true});
	assert.equal(await tipText(page), reason);
	await sleep(300);
	assert.ok(await page.isHidden('#quality-menu'), 'no quality to pick');
	assert.equal(await room(page, () => window.__hywtTest.room().captures.size), 0);
	assert.equal((await page.textContent('#tool-screen-text')).trim(), 'Share screen');
	assert.equal(await page.getAttribute('#tool-self', 'aria-pressed'), 'true');
	// The microphone is theirs like anyone's: no note, and the room hears them.
	assert.equal(await page.getAttribute('#tool-mic', 'aria-disabled'), null);
	assert.ok(await page.isEnabled('#tool-mic'));
	assert.equal(await page.getAttribute('#tool-mic', 'title'), 'Talk to the room');
	await page.mouse.click(640, 300);
	await page.hover('#tool-mic');
	assert.equal(await tipText(page), '');
	await page.click('#tool-mic');
	await page.waitForSelector('#tool-mic[aria-pressed="true"]');
	await watches(ana.page, 'Fox', 'mic');
	assert.ok(await loudness(ana.page) > 0.01, 'the voice is heard');
	await page.click('#tool-mic');
	await page.waitForSelector('#tool-mic[aria-pressed="false"]');
	await ana.page.waitForFunction(() => !document.querySelector('.person-row'));
	// Off, it stays open (mic.test.cjs): closed for good here, the next click opens it again.
	await room(page, () => window.__hywtTest.room().stopCapture('mic'));
	// A browser that opens the microphone and cannot take its sound (Firefox before 148, on a
	// computer whose sound runs at another rate) says so, and shares nothing.
	await page.evaluate(() => {
		AudioContext.prototype.createMediaStreamSource = () => {
			throw new Error('different sample-rate');
		};
	});
	await page.click('#tool-mic');
	await page.waitForSelector('.toast.bad');
	assert.equal((await page.textContent('.toast.bad')).trim(),
		'This browser could not use the microphone. Updating the browser may fix it.');
	assert.equal(await page.getAttribute('#tool-mic', 'aria-pressed'), 'false');
	assert.equal(await room(page, () => window.__hywtTest.room().captures.size), 0);
	// Watching in full screen is not sharing, so that control is theirs to use too.
	assert.equal(await page.getAttribute('#tool-full', 'aria-disabled'), null);
	await page.click('#tool-full');
	await page.waitForSelector('.room.immersive');
});
