// The site, driven the way people use it: several browsers in one room, sharing fake screens
// and microphones through the real server. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	create, fakeTabWithSound, join, launch, loudness, person, pictured, room, sleep, startServer,
	watches, watching,
} = require('./helpers.cjs');

let server, browser;
const open = [];
// Opens a page for one more person, on `options.server` if the scene runs its own; every
// page is closed when its test ends.
const visit = async (options = {}) => {
	const {url} = options.server || server;
	const visitor = await person(browser, options.hash ? `${url}#${options.hash}` : url, options);
	open.push(visitor);
	return visitor;
};
const done = async () => {
	const errors = open.flatMap((visitor) => visitor.errors);
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	assert.deepEqual(errors, [], 'no page threw');
};
// The red relay markers a page shows now, by their text.
const relayFlags = (page, selector = '.relay-flag') =>
	page.locator(`${selector}:not([hidden])`).allTextContents();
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
	// Nothing goes through the server, so nobody is shown the relay marker.
	assert.deepEqual(await relayFlags(ben.page), []);
	assert.deepEqual(await relayFlags(ana.page), []);
	// A large tile asks for the full-quality picture.
	await ben.page.waitForFunction(() => {
		const watcher = [...window.__hywtTest.room().streams.watchers.values()][0];
		return watcher.full && watcher.stats && watcher.stats.layer === 1;
	});
	// Stopping takes the tile away.
	await ana.page.click('#tool-screen');
	await ben.page.waitForFunction(() => !document.querySelector('.tile'));
	assert.ok(await ben.page.isVisible('#stage-empty'));
});

scene('a viewer without WebRTC watches through the server relay, marked in red', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	await ana.page.click('#tool-mic');
	const cy = await visit({hash: code, init: () => { delete window.RTCPeerConnection; }});
	await join(cy.page, 'Cy');
	await watches(cy.page, 'Ana', 'screen', 'relay');
	await watches(cy.page, 'Ana', 'mic', 'relay');
	assert.ok(await pictured(cy.page, 'Ana'));
	// The viewer is told on the tile, and under each relayed stream's controls.
	await cy.page.waitForFunction(() =>
		document.querySelectorAll('.relay-flag:not([hidden])').length === 3);
	assert.deepEqual(await relayFlags(cy.page, '.tile-relay'), ['Relayed']);
	assert.deepEqual(await relayFlags(cy.page, '.person-relay'),
		['Relayed through the server', 'Relayed through the server']);
	const [red, green, blue] = await cy.page.$eval('.tile-relay', (node) =>
		getComputedStyle(node).backgroundColor.match(/\d+/g).map(Number));
	assert.ok(red > 150 && green < 80 && blue < 80, 'the marker is red');
	// The sharer is told too: on their own tile, and in their own entry for the mic as well.
	await ana.page.waitForFunction(() =>
		document.querySelectorAll('.relay-flag:not([hidden])').length === 2);
	assert.deepEqual(await relayFlags(ana.page, '.tile-relay'), ['Relayed to 1']);
	assert.deepEqual(await relayFlags(ana.page, '.person-relay'),
		['The server relays your screen to 1 person and your mic to 1 person']);
	// The marker goes when the relayed viewer does.
	await cy.close();
	await ana.page.waitForFunction(() =>
		document.querySelectorAll('.relay-flag:not([hidden])').length === 0);
});

scene('a relay held back sends the small picture, then turns viewers away for the day', async () => {
	// What the hosted site sets: no full-quality relay, and a day's allowance (1 MB here).
	const held = await startServer({HYWT_RELAY_FULL_QUALITY: '0', HYWT_RELAY_DAILY_MB: '1'});
	try {
		const health = async () => (await fetch(`${held.url}healthz`)).json();
		const ana = await visit({server: held});
		const code = await create(ana.page, 'Ana');
		await ana.page.click('#tool-screen');
		await ana.page.click('#tool-mic');
		const cy = await visit({server: held, hash: code,
			init: () => { delete window.RTCPeerConnection; }});
		await join(cy.page, 'Cy');
		// The only tile is a large one, which asks for full quality; this relay has none.
		await watches(cy.page, 'Ana', 'screen', 'relay');
		await sleep(1500);
		const watch = await watching(cy.page, 'Ana');
		assert.deepEqual([watch.full, watch.layer], [true, 0]);
		assert.match(await cy.page.getAttribute('.tile-relay', 'title'), /smaller picture/);
		assert.equal((await health()).media_spent, 0);
		// A screen and a mic pass 1 MB in about twelve seconds. Then the viewer is told why
		// the picture stopped, on the tile and under each stream.
		await cy.page.waitForFunction(() =>
			document.querySelectorAll('.relay-flag:not([hidden])').length === 3
			&& [...document.querySelectorAll('.relay-flag:not([hidden])')].every((flag) =>
				flag.textContent === 'Relay limit reached'), null, {timeout: 60000});
		assert.equal(await cy.page.textContent('.tile-wait'),
			'The server has relayed all it allows for today');
		const spent = await health();
		assert.equal(spent.media_spent, 1);
		assert.ok(spent.media_bytes_sent_today >= spent.media_daily_bytes);
		// The sharer keeps sharing, with nobody on the relay any more.
		await ana.page.waitForFunction(() =>
			document.querySelectorAll('.relay-flag:not([hidden])').length === 0);
		assert.equal((await watching(cy.page, 'Ana')).live, false);
		// Someone who arrives now and cannot connect directly is refused a ticket and told
		// the same, with no picture to show.
		const di = await visit({server: held, hash: code,
			init: () => { delete window.RTCPeerConnection; }});
		await join(di.page, 'Di');
		await di.page.waitForFunction(() => {
			const flag = document.querySelector('.tile-relay:not([hidden])');
			return !!flag && flag.textContent === 'Relay limit reached';
		});
		assert.equal(await di.page.textContent('.tile-wait'),
			'The server has relayed all it allows for today');
		// Someone who can connect directly still watches: only the relay is used up.
		const ben = await visit({server: held, hash: code});
		await join(ben.page, 'Ben');
		await watches(ben.page, 'Ana', 'screen', 'direct');
		assert.deepEqual(await relayFlags(ben.page), []);
	} finally {
		// The pages go first, so that none of them sees its server vanish.
		await done().finally(() => held.stop());
	}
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
});

scene('whether a sharer sees their own screen is a remembered choice', async () => {
	const ana = await visit();
	await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	await ana.page.waitForSelector('.tile.mine');
	await ana.page.click('#tool-self');
	await ana.page.waitForFunction(() => !document.querySelector('.tile.mine'));
	assert.equal(await ana.page.getAttribute('#tool-self', 'aria-pressed'), 'false');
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
