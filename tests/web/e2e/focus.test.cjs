// Focus mode (specs/008-focus-mode/spec.md): the section in Settings, and what its switches
// quiet in a room. Marks and motion are in focus-marks.test.cjs. Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	closeAll, create, fakeMic, join, launch, person, sleep, startServer, watches,
} = require('./helpers.cjs');

const KEY = 'hywt.focus';
const NAMES = ['chimes', 'notices', 'ripples', 'drawings', 'reading', 'motion'];
const LABELS = ['Join and chat chimes', 'Pop-up notices', 'Pointing ripples',
	'Drawings on screens', 'Reading messages aloud', 'Motion'];
const INTRO = 'settings-focus-intro';
const QUIETING = 'Focus is quieting this.';
const THEMES = ['dark', 'soft-dark', 'monokai', 'dracula', 'one-dark', 'solarized-dark',
	'solarized-light', 'synthwave', 'forest', 'ocean', 'sunset'];

let server, browser;
const open = [];
before(async () => {
	server = await startServer();
	browser = await launch();
});
after(() => closeAll(browser, server));

const visit = async (options = {}) => {
	const visitor = await person(browser, options.hash ? `${server.url}#${options.hash}`
		: server.url, options);
	open.push(visitor);
	return visitor;
};
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		const errors = open.flatMap((visitor) => visitor.errors);
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		assert.deepEqual(errors, [], 'no page threw');
	}
});

const toggle = (name) => `#settings-focus-${name}`;
const states = (page) => Promise.all(NAMES.map((name) =>
	page.getAttribute(toggle(name), 'aria-checked')));
const OFF = NAMES.map(() => 'false'), ON = NAMES.map(() => 'true');
const allOn = async (page) => {
	for (const name of NAMES) await page.click(toggle(name));
};
const inRoom = (page) => page.waitForSelector('#room:not([hidden])');

scene('Settings has a Focus section between Sound and Streaming, in the lobby and a room', async () => {
	const {page} = await visit();
	const look = async () => {
		assert.deepEqual(await page.locator('.settings-title').allTextContents(),
			['You', 'Appearance', 'Sound', 'Focus', 'Streaming']);
		const section = page.getByRole('group', {name: 'Focus'});
		assert.deepEqual(await section.locator('.switch-label').allTextContents(), LABELS);
		for (const name of LABELS) {
			assert.equal(await section.getByRole('switch', {name, exact: true}).count(), 1, name);
		}
		assert.deepEqual(await section.locator('.settings-note').allTextContents(),
			['Switch on what to quiet, only for you',
				'Your name in chat and problems still get through']);
		assert.equal(await section.getByRole('button', {name: 'All off'}).count(), 1);
		assert.deepEqual(await states(page), OFF, 'each starts off');
		for (const name of NAMES) {
			assert.equal(await page.getAttribute(toggle(name), 'aria-describedby'), INTRO, name);
		}
	};
	await page.click('#lobby-settings');
	await look();
	await page.click('#settings-done');
	await create(page, 'Ana');
	await page.click('#room-settings');
	await look();
	await page.click('#settings-done');
	assert.equal(await page.locator('#room [id*="focus"], .toolbar [title*="Focus"]').count(), 0);
});

scene('a switch holds after a reload and another room, and another tab follows', async () => {
	const ana = await visit();
	const {page, context} = ana;
	await create(page, 'Ana');
	const twin = await context.newPage();
	await twin.goto(server.url);
	await twin.click('#lobby-settings');
	await page.click('#room-settings');
	await page.click(toggle('drawings'));
	const kept = ['false', 'false', 'false', 'true', 'false', 'false'];
	assert.deepEqual(await states(page), kept);
	await twin.waitForSelector(`${toggle('drawings')}[aria-checked="true"]`);
	assert.deepEqual(await states(twin), kept);
	await twin.close();
	await page.click('#settings-done');
	await page.reload();
	await inRoom(page);
	await page.click('#room-settings');
	assert.deepEqual(await states(page), kept);
	await page.click('#settings-done');
	await page.click('#room-leave');
	await create(page, 'Ana');
	await page.click('#room-settings');
	assert.deepEqual(await states(page), kept);
	await page.click('#settings-done');
	await page.evaluate((key) => localStorage.setItem(key, '{"chimes":'), KEY);
	await page.reload();
	await inRoom(page);
	await page.click('#room-settings');
	assert.deepEqual(await states(page), OFF, 'garbled reads as all off');
});

scene('All off turns all six off and nothing else, keeps the focus, and says so', async () => {
	const {page} = await visit();
	await page.click('#lobby-settings');
	await page.click('#settings-chat-sound');
	await page.click('#settings-sounds');
	await allOn(page);
	assert.deepEqual(await states(page), ON);
	const others = () => page.evaluate(() => [localStorage.getItem('hywt.settings.v1'),
		[...document.querySelectorAll('#settings-section-sound [role="switch"]')]
			.map((each) => each.getAttribute('aria-checked'))]);
	const before = await others();
	assert.equal(await page.textContent('#settings-focus-said'), '');
	await page.focus('#settings-focus-off');
	await page.keyboard.press('Enter');
	assert.deepEqual(await states(page), OFF);
	assert.deepEqual(await others(), before);
	assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-focus-off');
	assert.equal(await page.textContent('#settings-focus-said'), 'All Focus switches are off.');
	assert.equal(await page.getAttribute('#settings-focus-said', 'role'), 'status');
	assert.ok(await page.evaluate(() => document.getElementById('settings-dialog').open));
	// Said again the next time.
	await page.click(toggle('motion'));
	assert.equal(await page.textContent('#settings-focus-said'), '');
	await page.click('#settings-focus-off');
	await page.click('#settings-done');
	await page.click('#lobby-settings');
	assert.equal(await page.textContent('#settings-focus-said'), '');
});

scene('a switch Focus overrides keeps its value and says so, as does Motion\'s note', async () => {
	const {page} = await visit();
	await page.click('#lobby-settings');
	const covered = {chimes: ['settings-sounds', 'settings-chat-sound'],
		reading: ['settings-tts-play']};
	const look = (id) => page.evaluate((each) => {
		const button = document.getElementById(each), line = document.getElementById(`${each}-quiet`);
		return {on: button.getAttribute('aria-checked'), line: line.checkVisibility()
			? line.textContent : '', named: button.getAttribute('aria-describedby').split(' ')};
	}, id);
	for (const [name, ids] of Object.entries(covered)) {
		for (const id of ids) {
			const before = await look(id);
			assert.equal(before.line, '');
			await page.click(toggle(name));
			assert.deepEqual(await look(id), {on: before.on, line: QUIETING,
				named: [...before.named, `${id}-quiet`]});
			// It still works as a switch.
			await page.click(`#${id}`);
			assert.notEqual((await look(id)).on, before.on);
			await page.click(`#${id}`);
			await page.click(toggle(name));
			assert.deepEqual(await look(id), before);
		}
	}
	const note = () => page.evaluate(() => {
		const line = document.getElementById('settings-focus-motion-note');
		return [line.checkVisibility() ? line.textContent : '',
			document.getElementById('settings-focus-motion').getAttribute('aria-describedby')];
	});
	assert.deepEqual(await note(), ['', INTRO]);
	await page.emulateMedia({reducedMotion: 'reduce'});
	await page.waitForSelector('#settings-focus-motion-note:not([hidden])');
	assert.deepEqual(await note(), ['Your computer already asks for this.',
		`${INTRO} settings-focus-motion-note`]);
	await page.emulateMedia({reducedMotion: 'no-preference'});
	await page.waitForSelector('#settings-focus-motion-note', {state: 'hidden'});
	assert.deepEqual(await note(), ['', INTRO]);
});

scene('every control works by keyboard and shows a focus ring in every theme and mode', async () => {
	const {page} = await visit();
	await page.click('#lobby-settings');
	await page.focus(toggle('chimes'));
	const ids = [...NAMES.map((name) => `settings-focus-${name}`), 'settings-focus-off'];
	const at = () => page.evaluate(() => {
		const node = document.activeElement, style = getComputedStyle(node);
		return {id: node.id, ring: [style.outlineStyle, parseFloat(style.outlineWidth) >= 2]};
	});
	// Space turns each on, and Tab moves to the next.
	for (const id of ids.slice(0, -1)) {
		assert.equal((await at()).id, id);
		await page.keyboard.press('Space');
		assert.equal(await page.getAttribute(`#${id}`, 'aria-checked'), 'true');
		await page.keyboard.press('Tab');
	}
	assert.equal((await at()).id, 'settings-focus-off');
	await page.keyboard.press('Space');
	assert.deepEqual(await states(page), OFF);
	const ringed = async (words) => {
		await page.focus(toggle('chimes'));
		// A key first, so the focus that follows counts as the keyboard's.
		await page.keyboard.press('Shift+Tab');
		await page.keyboard.press('Tab');
		for (const id of ids) {
			assert.deepEqual(await at(), {id, ring: ['solid', true]}, `${words}: ${id}`);
			if (id !== ids.at(-1)) await page.keyboard.press('Tab');
		}
	};
	for (const theme of THEMES) {
		await page.evaluate((each) => window.hywtTheme.set(each), theme);
		await ringed(theme);
		await page.emulateMedia({contrast: 'more'});
		await ringed(`${theme}, more contrast`);
		await page.emulateMedia({contrast: 'no-preference'});
	}
	await page.emulateMedia({forcedColors: 'active'});
	await ringed('forced colors');
});

scene('at 360 pixels wide nothing in the section is clipped', async () => {
	const {page} = await visit();
	await page.click('#lobby-settings');
	await page.setViewportSize({width: 360, height: 700});
	await allOn(page);
	const outside = await page.evaluate(() => {
		const section = document.getElementById('settings-section-focus');
		const dialog = document.getElementById('settings-dialog').getBoundingClientRect();
		const wrong = [...section.querySelectorAll('h3, p:not(.visually-hidden), button, label, span')]
			.filter((node) => node.checkVisibility()).filter((node) => {
				const box = node.getBoundingClientRect();
				return box.left < dialog.left || box.right > dialog.right
					|| node.scrollWidth > Math.ceil(box.width) + 1;
			}).map((node) => node.outerHTML);
		const form = document.getElementById('settings-dialog');
		if (form.scrollWidth > form.clientWidth) wrong.push('the dialog scrolls sideways');
		return wrong;
	});
	assert.deepEqual(outside, []);
});

// Notes in `__hywtTones` the frequency of every tone the page starts (sounds.test.cjs).
function listen() {
	window.__hywtTones = [];
	const tone = window.OscillatorNode.prototype, start = tone.start;
	tone.start = function startTone(...args) {
		window.__hywtTones.push(Math.round(this.frequency.value));
		return start.apply(this, args);
	};
}
// The notes of each sound, as whole hertz (chimes.js's SOUNDS).
const JOIN = [587, 880], SCREEN = [392, 494, 587], CHAT = [784];
// Longer than chimes.js's GAP_MS, so a sound not made is not just the wait between two.
const PAST_GAP_MS = 2500;
const tones = (page) => page.evaluate(() => window.__hywtTones.splice(0));
const toned = (page, count) => page.waitForFunction((least) => window.__hywtTones.length >= least,
	count);

// Sets Focus's switches named on, and the others off, as another tab would.
const focusOn = (page, ...names) => page.evaluate(async (on) => {
	const {NAMES: all, focusMode} = await import('/js/focus.js');
	for (const name of all) focusMode.set(name, on.includes(name));
}, names);
const say = async (page, text) => {
	await page.fill('#chat-input', text);
	await page.press('#chat-input', 'Enter');
};
const shown = (page, text) => page.waitForFunction((words) =>
	[...document.querySelectorAll('#chat-list .chat-text')].some((node) =>
		node.textContent === words), text);
const chatSoundOn = async (page) => {
	await page.click('#room-settings');
	await page.click('#settings-chat-sound');
	await page.click('#settings-done');
};
// Ana and Ben in one room, Ana first.
const two = async (options = {init: listen}) => {
	const ana = await visit(options);
	const code = await create(ana.page, 'Ana');
	const ben = await visit({...options, hash: code});
	assert.equal(await join(ben.page, 'Ben'), '');
	await ana.page.waitForFunction(() => window.__hywtTest.room().members.size === 2);
	return {ana, ben, code};
};

scene('with chimes quiet a join, a screen and a message make no sound, and do again after',
	async () => {
		const {ana, ben, code} = await two();
		await chatSoundOn(ana.page);
		await toned(ana.page, JOIN.length);
		await focusOn(ana.page, 'chimes');
		await sleep(PAST_GAP_MS);
		await tones(ana.page);
		const cat = await visit({hash: code, init: listen});
		await join(cat.page, 'Cat');
		await ben.page.click('#tool-screen');
		await watches(ana.page, 'Ben');
		await say(ben.page, 'hello');
		await shown(ana.page, 'hello');
		await sleep(PAST_GAP_MS);
		assert.deepEqual(await tones(ana.page), []);
		await focusOn(ana.page);
		await ben.page.click('#tool-screen');
		await ben.page.waitForSelector('#tool-screen[aria-pressed="false"]');
		const dee = await visit({hash: code, init: listen});
		await join(dee.page, 'Dee');
		await toned(ana.page, JOIN.length);
		assert.deepEqual(await tones(ana.page), JOIN);
		await cat.page.click('#tool-screen');
		await toned(ana.page, SCREEN.length);
		assert.deepEqual(await tones(ana.page), SCREEN);
		await say(ben.page, 'hello again');
		await toned(ana.page, CHAT.length);
		assert.deepEqual(await tones(ana.page), CHAT);
	});

scene('turning chimes back on leaves joins silent where your own switch is off', async () => {
	const ana = await visit({init: listen});
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#room-settings');
	await ana.page.click('#settings-sounds');
	await ana.page.click(toggle('chimes'));
	await ana.page.click(toggle('chimes'));
	await ana.page.click('#settings-done');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.waitForFunction(() => window.__hywtTest.room().members.size === 2);
	await sleep(PAST_GAP_MS);
	assert.deepEqual(await tones(ana.page), []);
});

scene('a message naming you sounds just after a quieted one, and not with your chat sound off',
	async () => {
		const {ana, ben} = await two();
		await toned(ana.page, JOIN.length);
		await focusOn(ana.page, 'chimes');
		await tones(ana.page);
		await say(ben.page, 'Ana, no sound yet');
		await shown(ana.page, 'Ana, no sound yet');
		await sleep(PAST_GAP_MS);
		assert.deepEqual(await tones(ana.page), [], 'the chat sound is off of your own choice');
		await chatSoundOn(ana.page);
		await say(ben.page, 'not for you');
		await say(ben.page, 'hey @ana');
		await shown(ana.page, 'hey @ana');
		await toned(ana.page, CHAT.length);
		assert.deepEqual(await tones(ana.page), CHAT, 'the quieted one started no wait');
	});

// Keeps in `__hywtToasts` the words of every toast the page adds, in order.
function notices() {
	window.__hywtToasts = [];
	new window.MutationObserver((records) => {
		for (const record of records) {
			for (const node of record.addedNodes) {
				if (node.classList && node.classList.contains('toast')) {
					window.__hywtToasts.push(node.textContent);
				}
			}
		}
	}).observe(document, {childList: true, subtree: true});
}
const said = (page) => page.evaluate(() => window.__hywtToasts);
const toasted = (page, words) => page.waitForFunction((text) =>
	window.__hywtToasts.includes(text), words);
// Forgets the toasts so far.
const forget = (page) => page.evaluate(() => { window.__hywtToasts.length = 0; });
const listed = (page, name) => page.waitForFunction((who) =>
	[...document.querySelectorAll('.person-name')].some((node) => node.textContent.startsWith(who)),
name);
const unlisted = (page, name) => page.waitForFunction((who) =>
	![...document.querySelectorAll('.person-name')].some((node) => node.textContent.startsWith(who)),
name);
const OPENING = 'Focus is on. You can change it in Settings.';

scene('with notices quiet, news about others shows no toast and the panel still updates', async () => {
	const init = {init: notices};
	const ana = await visit(init);
	const code = await create(ana.page, 'Ana');
	const [ben, cy] = [await visit({...init, hash: code}), await visit({...init, hash: code})];
	assert.equal(await join(ben.page, 'Ben'), '');
	assert.equal(await join(cy.page, 'Cy'), '');
	const owner = ana.page, quiet = ben.page, control = cy.page;
	for (const page of [owner, quiet]) await focusOn(page, 'notices');
	await listed(owner, 'Cy');
	for (const page of [owner, quiet, control]) await forget(page);
	// A join, a rename, and someone leaving.
	const dee = await visit({hash: code});
	await join(dee.page, 'Dee');
	await toasted(control, 'Dee joined.');
	await listed(owner, 'Dee');
	await dee.page.evaluate(() => window.__hywtTest.room().rename('Dora'));
	await toasted(control, 'Dee is now Dora.');
	await listed(owner, 'Dora');
	await dee.page.click('#room-leave');
	await toasted(control, 'Dora left.');
	await unlisted(owner, 'Dora');
	// A raised hand, which only the owner hears of.
	await control.click('#tool-hand');
	await owner.waitForSelector('[aria-label="Lower Cy\'s hand"]');
	await control.click('#tool-hand');
	// Someone kicked by another person.
	const eve = await visit({hash: code});
	await join(eve.page, 'Eve');
	await listed(owner, 'Eve');
	await owner.click('[aria-label="Kick Eve from the room"]');
	await owner.click('#kick-save');
	await toasted(control, 'Ana kicked Eve from the room.');
	await toasted(owner, 'You kicked Eve from the room.');
	await unlisted(quiet, 'Eve');
	// A message with the panel closed is counted, with no preview.
	await quiet.click('#room-people-toggle');
	await control.click('#room-people-toggle');
	await say(owner, 'look at this');
	await toasted(control, 'Ana: look at this');
	await quiet.waitForFunction(() => document.getElementById('room-chat-unread').textContent === '1');
	await control.click('#room-people-toggle');
	// The owner changes between two other people.
	await owner.click('[aria-label="Make Cy the room owner"]');
	await owner.click('#owner-save');
	await toasted(owner, 'Cy is the room owner now.');
	await toasted(control, 'Ana made you the room owner. You can set its password now.');
	await quiet.waitForFunction(() => {
		const room = window.__hywtTest.room();
		return room.members.get(room.owner).name === 'Cy';
	});
	assert.deepEqual(await said(quiet), []);
	assert.deepEqual((await said(owner)).filter((each) => each !== 'You kicked Eve from the room.'
		&& each !== 'Cy is the room owner now.'), []);
});

scene('with notices quiet, problems, news about you, and your own answers still show', async () => {
	const init = {init: notices};
	const ana = await visit(init);
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: `(${notices})(); (${fakeMic})();`});
	assert.equal(await join(ben.page, 'Ben'), '');
	const page = ben.page;
	await focusOn(page, 'notices', 'chimes');
	await forget(page);
	await page.click('#tool-hand');
	await ana.page.click('[aria-label="Lower Ben\'s hand"]');
	await toasted(page, 'Ana lowered your hand.');
	await ana.page.click('[aria-label="Make Ben the room owner"]');
	await ana.page.click('#owner-save');
	await toasted(page, 'Ana made you the room owner. You can set its password now.');
	await ben.context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.click('#room-copy');
	await page.waitForFunction(() => window.__hywtToasts.some((each) =>
		each.startsWith('Invite link copied.')));
	await page.evaluate(() => {
		window.__hywtShare = navigator.mediaDevices.getDisplayMedia;
		navigator.mediaDevices.getDisplayMedia = async () => {
			throw new DOMException('no', 'NotReadableError');
		};
	});
	await page.click('#tool-screen');
	await toasted(page, 'That could not be shared. Try another window or tab.');
	await page.evaluate(() => {
		navigator.mediaDevices.getDisplayMedia = window.__hywtShare;
	});
	await page.click('#tool-screen');
	await page.waitForFunction(() => window.__hywtTest.room().streams.shares.has('screen'));
	await page.evaluate(() =>
		window.__hywtTest.room().streams.shares.get('screen').auto.onLowered(0, 'upload'));
	await page.waitForFunction(() => window.__hywtToasts.some((each) =>
		each.includes('could not keep up')));
	await page.click('#tool-mic');
	await page.waitForSelector('#tool-mic[aria-pressed="true"]');
	await page.click('#tool-mic');
	await toasted(page, 'Your mic is off, so nobody can hear you.');
});

scene('a room entered with a switch on says so, after a reload too, and not after a reconnect',
	async () => {
		const ana = await visit({init: notices});
		const {page} = ana;
		await create(page, 'Ana');
		await toasted(page, 'Your mic is currently muted.');
		assert.ok(!(await said(page)).includes(OPENING), 'all off');
		await focusOn(page, 'notices');
		await page.reload();
		await inRoom(page);
		await toasted(page, OPENING);
		assert.equal((await said(page)).at(-1), OPENING, 'the last of the opening messages');
		await forget(page);
		await page.evaluate(() => window.__hywtTest.room().net.socket.close());
		await page.waitForFunction(() => window.__hywtTest.room().connection !== 'open');
		await page.waitForFunction(() => window.__hywtTest.room().connection === 'open');
		await sleep(1000);
		assert.ok(!(await said(page)).includes(OPENING));
		await page.click('#room-leave');
		await forget(page);
		await create(page, 'Ana');
		await toasted(page, OPENING);
	});

// The browser's speech stood in for (tts.test.cjs): each utterance noted in `__hywtSaid` and
// ended at once, unless `__hywtHold` keeps it going.
function speech() {
	localStorage.setItem('hywt.settings.v1', localStorage.getItem('hywt.settings.v1')
		|| JSON.stringify({voiceId: 'system'}));
	window.__hywtSaid = [];
	window.SpeechSynthesisUtterance = class {
		constructor(text) { this.text = text; }
	};
	Object.defineProperty(window, 'speechSynthesis', {value: {
		getVoices: () => [],
		addEventListener: () => {},
		cancel: () => {},
		speak(utterance) {
			window.__hywtSaid.push(utterance.text);
			if (!window.__hywtHold) setTimeout(() => utterance.onend && utterance.onend(), 0);
		},
	}});
}
const heard = (page) => page.evaluate(() => window.__hywtSaid);
const everything = `(${listen})(); (${notices})(); (${speech})();`;
// Forgets the tones, toasts and words spoken so far.
const fresh = (page) => page.evaluate(() => {
	window.__hywtTones.length = 0;
	window.__hywtToasts.length = 0;
	window.__hywtSaid.length = 0;
});
const got = (page) => page.evaluate(() => ({tones: window.__hywtTones, said: window.__hywtSaid,
	previews: window.__hywtToasts.filter((each) => each.startsWith('Ben: '))}));
const NOTHING = {tones: [], said: [], previews: []};
const speakerOf = (page, index) => page.locator('#chat-list .chat-speak').nth(index);

scene('with reading quiet a /tts message is not read, and its button still reads it', async () => {
	const {ana, ben} = await two({init: speech});
	const page = ana.page;
	await say(ben.page, '/tts before');
	await page.waitForFunction(() => window.__hywtSaid.includes('before'));
	await focusOn(page, 'reading');
	await page.evaluate(() => { window.__hywtSaid.length = 0; });
	await say(ben.page, '/tts quiet one');
	await shown(page, 'quiet one');
	await sleep(500);
	assert.deepEqual(await heard(page), []);
	await page.locator('#chat-list .chat-line').nth(1).hover();
	await speakerOf(page, 1).click();
	await page.waitForFunction(() => window.__hywtSaid.includes('quiet one'));
});

scene('turning reading quiet on stops a reading and drops what waits', async () => {
	const {ana, ben} = await two({init: speech});
	const page = ana.page;
	// A pressed reading, with an ordinary one and one naming Ana waiting behind it.
	for (const pressed of [true, false]) {
		await focusOn(page);
		await page.evaluate(() => {
			window.__hywtHold = true;
			window.__hywtSaid.length = 0;
		});
		if (pressed) {
			await say(ben.page, 'press me');
			await shown(page, 'press me');
			await page.locator('#chat-list .chat-line').last().hover();
			await page.locator('#chat-list .chat-speak').last().click();
		} else {
			await say(ben.page, '/tts Ana, listen');
		}
		const waiting = pressed ? 'waits' : 'waits too';
		await say(ben.page, `/tts ${waiting}`);
		await shown(page, waiting);
		await page.waitForFunction(() => document.querySelector('[title="Stop reading"]'));
		// Another switch stops nothing.
		await focusOn(page, 'motion');
		assert.equal(await page.locator('[title="Stop reading"]').count(), 1);
		await focusOn(page, 'reading');
		assert.equal(await page.locator('[title="Stop reading"]').count(), 0);
		await page.evaluate(() => { window.__hywtHold = false; });
		await sleep(500);
		assert.ok(!(await heard(page)).includes(waiting));
	}
});

scene('a message naming you gets past every switch: it sounds, previews and is read', async () => {
	const {ana, ben} = await two({init: everything});
	const page = ana.page;
	await chatSoundOn(page);
	await page.click('#room-people-toggle');
	await focusOn(page, 'chimes', 'notices', 'reading');
	await sleep(PAST_GAP_MS);
	await fresh(page);
	await say(ben.page, '/tts for nobody, Anabel');
	await page.waitForFunction(() => document.getElementById('room-chat-unread').textContent === '1');
	await sleep(1000);
	assert.deepEqual(await got(page), NOTHING);
	await say(ben.page, '/tts over to you @ana');
	await page.waitForFunction(() => window.__hywtSaid.includes('over to you @ana'));
	await toned(page, CHAT.length);
	assert.deepEqual(await got(page), {tones: CHAT, said: ['Ben says:', 'over to you @ana'],
		previews: ['Ben: over to you @ana']});
});

scene('your own message, a status note and history set off nothing, and a resent one does not sound',
	async () => {
		const {ana, ben} = await two({init: everything});
		const page = ana.page;
		await chatSoundOn(page);
		await page.click('#room-people-toggle');
		await focusOn(page, 'chimes', 'notices', 'reading');
		await sleep(PAST_GAP_MS);
		await fresh(page);
		await page.evaluate(() => window.__hywtTest.room().chat.send('/tts I am Ana'));
		await page.evaluate(() => { window.__hywtTest.room().chat.send('resting'); });
		await ben.page.evaluate(() => window.__hywtTest.room().chat.send('/tts waiting for Ana', {note: true}));
		await page.waitForFunction(() => window.__hywtTest.room().chat.messages.length === 3);
		await sleep(1000);
		assert.deepEqual(await got(page), NOTHING);
		// Away while Ben writes, and sent again on the way back.
		await page.evaluate(() => {
			const {net} = window.__hywtTest.room();
			window.__hywtUrl = net.url;
			net.url = 'ws://127.0.0.1:9/ws';
			net.socket.close();
		});
		await page.waitForFunction(() => window.__hywtTest.room().connection !== 'open');
		await say(ben.page, '/tts Ana, you there?');
		await shown(ben.page, 'Ana, you there?');
		await page.evaluate(() => { window.__hywtTest.room().net.url = window.__hywtUrl; });
		await page.waitForFunction(() => window.__hywtSaid.includes('Ana, you there?'));
		await sleep(PAST_GAP_MS);
		assert.deepEqual(await got(page), {tones: [], said: ['Ben says:', 'Ana, you there?'],
			previews: ['Ben: Ana, you there?']});
		await fresh(page);
		await page.reload();
		await inRoom(page);
		await shown(page, 'Ana, you there?');
		await sleep(1000);
		assert.deepEqual(await got(page), NOTHING);
	});

scene('after a rename the new name gets through and the old one does not', async () => {
	const {ana, ben} = await two({init: speech});
	const page = ana.page;
	await focusOn(page, 'reading');
	await page.evaluate(() => window.__hywtTest.room().rename('Annie'));
	await ben.page.waitForFunction(() => [...window.__hywtTest.room().members.values()]
		.some((each) => each.name === 'Annie'));
	await say(ben.page, '/tts old Ana');
	await shown(page, 'old Ana');
	await say(ben.page, '/tts new Annie');
	await page.waitForFunction(() => window.__hywtSaid.includes('new Annie'));
	assert.deepEqual(await heard(page), ['Ben says:', 'new Annie']);
});

// Notes what the page sends, and what its security policy turned away.
function wire() {
	window.__hywtSent = [];
	window.__hywtViolations = [];
	document.addEventListener('securitypolicyviolation',
		(event) => window.__hywtViolations.push(event.violatedDirective));
	for (const kind of [window.WebSocket, window.RTCDataChannel]) {
		const send = kind.prototype.send;
		kind.prototype.send = function (data) {
			if (typeof data === 'string') window.__hywtSent.push(data);
			else if (kind === window.WebSocket) window.__hywtSent.push('binary');
			return send.call(this, data);
		};
	}
}
const violations = (page) => page.evaluate(() => window.__hywtViolations);

scene('switching Focus sends nothing but keep-alives, and breaks no security policy', async () => {
	const {ana, ben} = await two({init: wire});
	const page = ana.page;
	// What joining sends is over before the count starts.
	await sleep(3000);
	await page.click('#room-settings');
	await page.evaluate(() => { window.__hywtSent.length = 0; });
	await allOn(page);
	await page.click('#settings-focus-off');
	await allOn(page);
	await sleep(6000);
	const sent = await page.evaluate(() => window.__hywtSent);
	assert.ok(sent.length > 0, 'a keep-alive at least');
	assert.deepEqual([...new Set(sent.map((each) => JSON.parse(each).type))], ['ping']);
	assert.ok(!sent.some((each) => /focus/i.test(each)));
	for (const each of [ana, ben]) assert.deepEqual(await violations(each.page), []);
});

scene('beside a page with every switch on, one with none behaves as it always did', async () => {
	const ana = await visit({init: everything});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({init: everything, hash: code});
	assert.equal(await join(ben.page, 'Ben'), '');
	const page = ben.page;
	await focusOn(ana.page, ...NAMES);
	await chatSoundOn(page);
	await page.click('#room-people-toggle');
	assert.equal(await page.evaluate((key) => localStorage.getItem(key), KEY), null);
	assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-still')), false);
	await sleep(PAST_GAP_MS);
	await fresh(page);
	await fresh(ana.page);
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await toasted(page, 'Cy joined.');
	await toned(page, JOIN.length);
	assert.deepEqual(await tones(page), JOIN);
	await say(cy.page, '/tts hello both');
	await toasted(page, 'Cy: hello both');
	await page.waitForFunction(() => window.__hywtSaid.includes('hello both'));
	await toned(page, CHAT.length);
	await shown(ana.page, 'hello both');
	await sleep(1000);
	assert.deepEqual(await got(ana.page), NOTHING);
	assert.deepEqual(await said(ana.page), []);
});
