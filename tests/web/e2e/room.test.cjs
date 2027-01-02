// The site, driven the way people use it: several browsers in one room, sharing fake screens
// and microphones through the real server. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	pickLevel,
	create, fakeMic, fakeTabWithSound, join, launch, loudness, person,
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
		// The click that joins a room starts it again, here the room just left, which stays
		// open for a while.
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

scene('the top bar\'s words never run into each other, however wide the window', async () => {
	const ana = await visit();
	await create(ana.page, 'Ana');
	// The bar at its fullest: the longest words each button takes, a count of unread messages,
	// and the notice that the room is being reached again.
	const plain = {lock: 'Set a password', people: 'People · 4'};
	const states = [
		{lock: 'Set a password', people: 'Just you'},
		plain,
		{lock: 'Password protected', people: 'People · 12', unread: '9+'},
		{...plain, lost: true},
		{lock: 'Password protected', people: 'People · 12', unread: '9+', lost: true},
	];
	// Puts the bar in a state and says how far, in pixels, anything in it reaches into its
	// neighbour or past the bar's edge (`over`), and which of the two room buttons' words are
	// cut short (`cut`). `wide` stands in for a computer whose font is wider than this one's.
	const look = (state, wide = false) => ana.page.evaluate(([state, wide]) => {
		const $ = (id) => document.getElementById(id);
		const bar = document.querySelector('.topbar');
		bar.style.letterSpacing = wide ? '.08em' : '';
		$('room-lock-text').textContent = state.lock;
		$('room-people-count').textContent = state.people;
		$('room-connection').hidden = !state.lost;
		$('room-chat-unread').hidden = !state.unread;
		$('room-chat-unread').textContent = state.unread || '';
		const shown = [bar.querySelector('.brand-bar'), bar.querySelector('.room-id-label'),
			$('room-code'), $('room-copy'), $('room-lock'), $('room-connection'), $('room-settings'),
			$('room-people-toggle'), $('room-leave')].filter((each) => each.getClientRects().length);
		const boxes = shown.map((each) => each.getBoundingClientRect());
		let over = boxes[boxes.length - 1].right - bar.getBoundingClientRect().right;
		for (let at = 1; at < boxes.length; at += 1) {
			over = Math.max(over, boxes[at - 1].right - boxes[at].left);
		}
		// An icon or a word that reaches out of its own button counts too.
		for (const button of bar.querySelectorAll('.button')) {
			for (const part of button.children) {
				if (!part.getClientRects().length) continue;
				over = Math.max(over, part.getBoundingClientRect().right
					- button.getBoundingClientRect().right);
			}
		}
		const cut = [...bar.querySelectorAll('.room-id .button span')].filter((span) =>
			span.getClientRects().length && span.scrollWidth > span.clientWidth)
			.map((span) => span.textContent);
		return {over: Math.round(over), cut,
			name: bar.querySelector('.brand-bar').getClientRects().length > 0};
	}, [state, wide]);
	// The same, as what a person sees: whether everything fits, the words cut short, and
	// whether the site's name shows.
	const seen = async (state, wide) => {
		const {over, cut, name} = await look(state, wide);
		return {fits: over <= 0, cut, name};
	};
	// Every width from a small window to a wide one, and each side of the widths the layout
	// changes at, in this computer's font and in a wider one.
	const widths = [860, 861, 1200, 1201];
	for (let width = 600; width <= 1400; width += 24) widths.push(width);
	for (const width of widths.sort((a, b) => a - b)) {
		await ana.page.setViewportSize({width, height: 700});
		for (const state of states) {
			for (const wide of [false, true]) {
				const {over} = await look(state, wide);
				assert.ok(over <= 0, `${over} px over at ${width} px wide${wide ? ', in a wider font,' : ''} `
					+ `with ${JSON.stringify(state)}`);
			}
		}
	}
	// A window with room for them shows the site's name and every word whole.
	await ana.page.setViewportSize({width: 1280, height: 700});
	assert.deepEqual(await seen(plain), {fits: true, cut: [], name: true});
	// Half a screen drops the site's name first and keeps the words whole.
	await ana.page.setViewportSize({width: 960, height: 700});
	assert.deepEqual(await seen(plain), {fits: true, cut: [], name: false});
	// Only a bar with no room left cuts the two room buttons' words short, and nothing else.
	await ana.page.setViewportSize({width: 861, height: 700});
	assert.deepEqual(await seen(states[4], true),
		{fits: true, cut: ['Copy invite link', 'Password protected'], name: false});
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

scene('the owner is asked before the room gets a new owner', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	const page = ana.page, star = page.locator('[aria-label="Make Ben the room owner"]');
	const title = () => page.textContent('#owner-title');
	const gone = () => page.waitForSelector('#owner-dialog', {state: 'hidden'});
	// The star says what it does, in the page's own words and not the browser's, until pressed.
	await star.hover();
	assert.equal(await page.textContent('#tip'), 'Make Ben the room owner');
	assert.ok(!(await star.getAttribute('title')));
	await page.mouse.down();
	assert.ok(!(await page.isVisible('#tip')), 'a press takes its words away');
	await page.mouse.move(400, 300);
	await page.mouse.up();
	// The question names who it is about, and starts on Cancel: Enter there changes nothing.
	await star.focus();
	await page.keyboard.press('Enter');
	assert.equal(await title(), 'Make Ben the room owner?');
	assert.equal(await page.textContent('#owner-text'), 'They will be able to set the room\'s '
		+ 'password and kick other room members.');
	assert.equal(await page.evaluate(() => document.activeElement.id), 'owner-cancel');
	await page.keyboard.press('Enter');
	await gone();
	assert.ok(await star.evaluate((node) => node === document.activeElement), 'back on the star');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Escape');
	await gone();
	// A second click of a double click lands beside the question.
	await star.dblclick();
	assert.ok(await page.isVisible('#owner-dialog'));
	// It follows a change of name, and goes with the person it is about.
	await ben.page.evaluate(() => window.__hywtTest.room().rename('Benny'));
	await page.waitForFunction(() =>
		document.getElementById('owner-title').textContent === 'Make Benny the room owner?');
	await ben.page.click('#room-leave');
	await gone();
	assert.equal(await cy.page.locator('.toast', {hasText: 'owner'}).count(), 0);
	assert.ok(await page.evaluate(() => window.__hywtTest.room().isOwner));
	// Someone whose connection dropped cannot be made the owner until they are back.
	await page.click('[aria-label="Make Cy the room owner"]');
	await cy.page.evaluate(() => {
		const {net} = window.__hywtTest.room();
		net.url = 'ws://127.0.0.1:9/ws';
		net.socket.close();
	});
	await gone();
	await page.locator('.toast', {hasText: 'That person is not here right now'}).waitFor();
	assert.equal(await page.locator('.person-hand:not([hidden])').count(), 0);
});

scene('the owner is asked before someone is kicked from the room', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	const page = ana.page, way = page.locator('[aria-label="Kick Ben from the room"]');
	const gone = () => page.waitForSelector('#kick-dialog', {state: 'hidden'});
	const ways = (where) => where.locator('.person-kick:not([hidden])').evaluateAll((buttons) =>
		buttons.map((button) => button.getAttribute('aria-label')));
	// Only the owner has the way to do it, on everyone's row but their own.
	assert.deepEqual(await ways(page), ['Kick Ben from the room', 'Kick Cy from the room']);
	assert.deepEqual(await ways(ben.page), []);
	await way.hover();
	assert.equal(await page.textContent('#tip'), 'Kick Ben from the room');
	assert.ok(!(await way.getAttribute('title')));
	// The question names who it is about, and starts on Cancel: Enter there changes nothing.
	await way.focus();
	await page.keyboard.press('Enter');
	assert.equal(await page.textContent('#kick-title'), 'Kick Ben from the room?');
	assert.equal(await page.textContent('#kick-text'), 'They will be removed from the room, but '
		+ 'you should set or update the room\'s password to prevent them from joining again.');
	assert.equal(await page.evaluate(() => document.activeElement.id), 'kick-cancel');
	await page.keyboard.press('Enter');
	await gone();
	assert.ok(await way.evaluate((node) => node === document.activeElement), 'back on the button');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Escape');
	await gone();
	// Closed and opened again at once, it still knows whom it is about.
	await page.keyboard.press('Enter');
	await page.keyboard.press('Escape');
	await page.keyboard.press('Enter');
	await page.waitForTimeout(100);
	assert.ok(await page.isVisible('#kick-dialog'));
	// It follows a change of name, and goes with the person it is about.
	await ben.page.evaluate(() => window.__hywtTest.room().rename('Benny'));
	await page.waitForFunction(() =>
		document.getElementById('kick-title').textContent === 'Kick Benny from the room?');
	await ben.page.click('#room-leave');
	await gone();
	assert.equal(await cy.page.locator('.toast', {hasText: 'kicked'}).count(), 0);
	// Someone whose connection dropped cannot be kicked: they are back, or gone, within seconds.
	await page.click('[aria-label="Kick Cy from the room"]');
	await cy.page.evaluate(() => {
		const {net} = window.__hywtTest.room();
		net.url = 'ws://127.0.0.1:9/ws';
		net.socket.close();
	});
	await gone();
	await page.locator('.toast', {hasText: 'so nobody was kicked'}).waitFor();
	assert.deepEqual(await ways(page), []);
});

scene('the owner\'s star is the right-most icon on their row, whatever else it shows', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	// The icons on Ana's row that show, from left to right as they are drawn.
	const icons = (page) => page.locator('.person', {hasText: 'Ana'}).evaluate((row) =>
		[...row.querySelectorAll('.person-end svg')].map((node) => ({
			name: node.querySelector('use').getAttribute('href').slice(3),
			box: node.getBoundingClientRect(),
		})).filter(({box}) => box.width).sort((a, b) => a.box.right - b.box.right)
			.map(({name}) => name));
	const shows = async (expected) => {
		for (const {page} of [ana, ben]) {
			await page.waitForFunction((count) => [...document.querySelectorAll('.person')]
				.find((row) => row.textContent.includes('Ana'))
				.querySelectorAll('.person-tags > *').length === count, expected.length);
			// Ben's page has the flag that reports someone on that row too, left of everything.
			assert.deepEqual(await icons(page), page === ben.page ? ['flag', ...expected] : expected);
		}
	};
	await shows(['star']);
	await ana.page.click('#tool-mic');
	await shows(['mic', 'star']);
	await ana.page.click('#tool-screen');
	await shows(['screen', 'mic', 'star']);
	await ana.page.click('#tool-mic');
	await shows(['screen', 'star']);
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
	await ben.page.locator('.tile .volume input[type=range]').fill('100');
	await sleep(500);
	const normal = await loudness(ben.page);
	// Its percentage takes a number typed over it, and two quick clicks there are no request for
	// full screen.
	await ben.page.locator('.tile .volume-value').dblclick();
	await ben.page.keyboard.press('ControlOrMeta+a');
	await ben.page.keyboard.type('300');
	await ben.page.keyboard.press('Enter');
	assert.equal(await ben.page.evaluate(() => document.fullscreenElement), null);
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
	const value = row.locator('.volume-value');
	const level = () => room(ana.page, () =>
		[...window.__hywtTest.room().streams.watchers.values()][0].level);
	await row.locator('input[type=range]').fill('500');
	assert.equal(await value.inputValue(), '500%');
	assert.equal(await level(), 5);
	// A number typed over the percentage, kept by Enter or by leaving the box.
	await value.click();
	await ana.page.keyboard.type('137');
	await ana.page.keyboard.press('Enter');
	assert.equal(await value.inputValue(), '137%');
	assert.equal(await level(), 1.37);
	await value.click();
	await ana.page.keyboard.type('9000');
	await ana.page.click('.person-name');
	assert.equal(await value.inputValue(), '500%');
	assert.equal(await level(), 5);
	// Escape keeps what was there, and so does anything that is no number.
	await value.click();
	await ana.page.keyboard.type('20');
	await ana.page.keyboard.press('Escape');
	await value.click();
	await ana.page.keyboard.type('loud');
	await ana.page.keyboard.press('Enter');
	assert.equal(await value.inputValue(), '500%');
	assert.equal(await level(), 5);
	// Muting a voice stops receiving it; unmuting brings it back.
	await row.locator('.icon-button').click();
	await ana.page.waitForFunction(() =>
		![...window.__hywtTest.room().streams.watchers.values()][0].link);
	assert.equal(await value.inputValue(), 'Muted');
	// Looking at the number of a muted one leaves it muted.
	await value.click();
	assert.equal(await value.inputValue(), '500%');
	await ana.page.click('.person-name');
	assert.equal(await value.inputValue(), 'Muted');
	// Entering one is asking to hear it: with its sign or without, another or the same, typed or
	// only confirmed.
	for (const [typed, shown] of [['80%', '80%'], ['120', '120%'], ['120%', '120%'], ['', '120%']]) {
		if (await value.inputValue() !== 'Muted') await row.locator('.icon-button').click();
		assert.equal(await value.inputValue(), 'Muted');
		await value.click();
		if (typed) await ana.page.keyboard.type(typed);
		await ana.page.keyboard.press('Enter');
		assert.equal(await value.inputValue(), shown, `typed "${typed}"`);
	}
	await watches(ana.page, 'Ben', 'mic');
	// Turning the microphone off takes its controls away, also while someone types in them.
	await value.click();
	await ana.page.keyboard.type('60');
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
	await pickLevel(ben.page, 'off');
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

// What a page's shared screen goes out at in its full layer, as the share's encoder reports it.
const sending = (sharer) => room(sharer.page, () => {
	const share = window.__hywtTest.room().streams.shares.get('screen');
	const quality = share.stats ? share.stats.quality : {};
	return [quality.rung, quality.width, quality.height, quality.rate];
});
// Waits until `viewer` shows the one screen it watches, `sharer`'s, in the full layer `width` wide.
const showsWide = (viewer, sharer, width) => viewer.page.waitForFunction((wide) => {
	const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
	return watcher.live && watcher.stats.layer === 1 && watcher.canvas.width === wide;
}, width).catch(async () => {
	// What each page had says where it stuck.
	const got = await room(viewer.page, () => {
		const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
		return [watcher.live, watcher.stats.layer, watcher.canvas.width, watcher.stats.frames];
	});
	assert.fail(`The picture never came ${width} wide: sent ${await sending(sharer)}, shown ${got}`);
});

scene('a sharer changes the resolution and frame rate while sharing', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const sent = () => sending(ana), shown = (width) => showsWide(ben, ana, width);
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

// Takes one of the two pictures of a shared screen that Chromium lets a page have open at once,
// and never gives it back. Chromium loses one itself now and then, as a share starts or changes
// its quality.
const losesPicture = () => {
	const pick = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
	navigator.mediaDevices.getDisplayMedia = async (options) => {
		const stream = await pick(options), track = stream.getVideoTracks()[0].clone();
		const reader = new MediaStreamTrackProcessor({track}).readable.getReader();
		window.__hywtLost = (await reader.read()).value;
		track.stop();
		return stream;
	};
};

scene('a share keeps moving, also at a new quality, once the browser has lost a picture', async () => {
	const ana = await visit({init: losesPicture});
	const code = await create(ana.page, 'Ana');
	await pickQuality(ana.page, '540p · 30 fps');
	await ana.page.click('#tool-screen');
	const ben = await visit({hash: code, viewport: {width: 1920, height: 1200}});
	await join(ben.page, 'Ben');
	await watches(ben.page, 'Ana');
	// A share that gets no new pictures repeats its last one twice a second.
	const moves = async (when) => {
		const from = (await watching(ben.page, 'Ana')).frames;
		await sleep(2000);
		const got = (await watching(ben.page, 'Ana')).frames - from;
		assert.ok(got >= 10, `Ben got ${got} pictures in two seconds ${when}`);
	};
	await showsWide(ben, ana, 960);
	await moves('at first');
	await pickQuality(ana.page, '1080p · 60 fps');
	await showsWide(ben, ana, 1920);
	await moves('after the change');
	assert.ok(await ana.page.evaluate(() => window.__hywtLost.format), 'the lost picture is still open');
});

scene('a share\'s sound and preview are set before or during a share, and remembered', async () => {
	const ana = await visit();
	await create(ana.page, 'Ana');
	const {page} = ana;
	// One group holds what belongs to the screen share, and another the microphone.
	assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.tool-group')].map(
		(group) => [group.getAttribute('aria-label'),
			...[...group.querySelectorAll(':is(button.tool, select)')].map((tool) => tool.id)])),
	[['Your screen', 'tool-screen', 'tool-quality', 'tool-audio', 'tool-self'],
		['Your microphone', 'tool-mic']]);
	const pressed = (tool) => page.getAttribute(tool, 'aria-pressed');
	const muted = () => room(page, () => window.__hywtTest.room().streams.shares.get('screen').muted);
	// Nothing is shared yet, and every control takes a click: what is set now is what the
	// next share starts with.
	for (const tool of ['#tool-screen', '#tool-quality', '#tool-audio', '#tool-self', '#tool-mic']) {
		assert.ok(await page.isEnabled(tool), tool);
	}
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
	await pickLevel(page, 'off');
	const storage = await ana.context.storageState();
	const again = await visit({storage});
	await again.page.click('#lobby-create');
	await again.page.waitForSelector('#room:not([hidden])');
	for (const tool of ['#tool-audio', '#tool-self']) {
		assert.equal(await again.page.getAttribute(tool, 'aria-pressed'), 'false', tool);
	}
	assert.ok(await again.page.isChecked('#settings-level-off'), 'noise cancelling');
});

scene('Stream audio turns amber, and says why, while a share has no sound to send', async () => {
	const words = 'Audio wasn\'t enabled for the current screen share, to enable audio restart the '
		+ 'screen share with audio toggled on';
	const {page} = await visit({init: fakeTabWithSound});
	await create(page, 'Ana');
	// The browser's picker, with its own audio switch left off until `__hywtSwitch` is set.
	await page.evaluate(() => {
		const pick = navigator.mediaDevices.getDisplayMedia;
		navigator.mediaDevices.getDisplayMedia = async () => {
			const stream = await pick();
			if (!window.__hywtSwitch) stream.removeTrack(stream.getAudioTracks()[0]);
			return stream;
		};
	});
	const tool = () => page.evaluate(() => {
		const button = document.getElementById('tool-audio');
		return {warns: button.classList.contains('warning'), title: !!button.title,
			icon: document.getElementById('tool-audio-icon').getAttribute('href'),
			on: button.getAttribute('aria-pressed') === 'true'};
	});
	const fine = {warns: false, title: true, icon: '#i-sound', on: true};
	const warned = {warns: true, title: false, icon: '#i-warning', on: true};
	const share = async () => {
		await page.click('#tool-screen');
		await page.waitForFunction(() =>
			document.getElementById('tool-screen-text').textContent === 'Stop sharing');
	};
	// Nothing is shared, so there is nothing to warn of.
	assert.deepEqual(await tool(), fine);
	await page.hover('#tool-audio');
	assert.equal(await tipText(page), '');
	await share();
	assert.deepEqual(await tool(), warned);
	// Its note opens for a pointer and for the keyboard, and closes as they leave.
	assert.equal(await tipText(page), '');
	await page.hover('#tool-audio');
	assert.equal(await tipText(page), words);
	await page.hover('#tool-mic');
	assert.equal(await tipText(page), '');
	await page.focus('#tool-quality');
	await page.keyboard.press('Tab');
	assert.equal(await tipText(page), words);
	assert.equal(await page.getAttribute('#tool-audio', 'aria-describedby'), 'tip');
	await page.keyboard.press('Tab');
	assert.equal(await tipText(page), '');
	// The button still turns the sound off, which is then no mistake, and on again, which says so
	// at once under the pointer.
	await page.click('#tool-audio');
	assert.deepEqual(await tool(), {warns: false, title: true, icon: '#i-sound-off', on: false});
	assert.equal(await tipText(page), '');
	await page.click('#tool-audio');
	assert.deepEqual(await tool(), warned);
	assert.equal(await tipText(page), words);
	// The share ends, and the warning with it.
	await room(page, () => window.__hywtTest.room().stopCapture('screen'));
	await page.waitForFunction(() =>
		document.getElementById('tool-screen-text').textContent === 'Share screen');
	assert.deepEqual(await tool(), fine);
	assert.equal(await tipText(page), '');
	// Shared again with its sound, there is none.
	await page.evaluate(() => { window.__hywtSwitch = true; });
	await share();
	assert.deepEqual(await tool(), fine);
	// The button said it all: no toast did.
	assert.deepEqual((await page.locator('#toasts .toast').allTextContents())
		.filter((text) => /sound|audio/i.test(text)), []);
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
