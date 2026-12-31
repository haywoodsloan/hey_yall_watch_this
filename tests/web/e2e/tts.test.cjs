// `/tts` messages (ui/speech.js): read aloud on every page as they arrive, their code only with
// `/code-aloud`, at the volume set, and not at all where the person turned that off. The
// browser's speech is stood in for, and what it was asked to say is noted. Run with
// `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, join, launch, person, startServer} = require('./helpers.cjs');

// Notes each utterance in `__hywtSaid` and ends it at once.
const listening = () => {
	// The computer's voice, whose words can be read back; the robot voice has its own scene.
	localStorage.setItem('hywt.settings.v1', JSON.stringify({voiceId: 'system'}));
	window.__hywtSaid = [];
	window.SpeechSynthesisUtterance = class {
		constructor(text) { this.text = text; }
	};
	Object.defineProperty(window, 'speechSynthesis', {value: {
		getVoices: () => [],
		addEventListener: () => {},
		cancel: () => {},
		speak(utterance) {
			window.__hywtSaid.push({text: utterance.text, volume: utterance.volume});
			setTimeout(() => utterance.onend && utterance.onend(), 0);
		},
	}});
};

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), {init: listening, ...options});
	open.push(visitor);
	return visitor;
};

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

const send = async (page, text) => {
	await page.fill('#chat-input', text);
	await page.press('#chat-input', 'Enter');
};
const said = (page) => page.evaluate(() => window.__hywtSaid.map((each) => each.text));
const shown = (page, count) => page.waitForFunction((wanted) =>
	document.querySelectorAll('#chat-list .chat-text').length === wanted, count);

test('a /tts message is read on every page, and its code only with /code-aloud', async () => {
	try {
		const ana = await visit();
		const code = await create(ana.page, 'Ana');
		const ben = await visit({hash: code});
		assert.equal(await join(ben.page, 'Ben'), '');
		await send(ana.page, 'quiet words');
		await send(ana.page, '/tts hello there');
		await shown(ben.page, 2);
		await ben.page.waitForFunction(() => window.__hywtSaid.length === 2);
		await ana.page.waitForFunction(() => window.__hywtSaid.length === 2);
		assert.deepEqual(await said(ben.page), ['Ana says:', 'hello there']);
		assert.deepEqual(await said(ana.page), ['Ana says:', 'hello there'], 'its writer hears it too');
		assert.equal(await ben.page.locator('#chat-list .chat-text').nth(1).textContent(),
			'hello there', 'the command is not shown');
		// With Ben's /tts messages off, only Ana hears the next one.
		await ben.page.click('#room-settings');
		await ben.page.click('#settings-tts-play');
		await ben.page.click('#settings-done');
		await send(ana.page, '/tts /code-aloud look\n```\nlet x = 1;\n```');
		await shown(ben.page, 3);
		await ana.page.waitForFunction(() => window.__hywtSaid.some((each) =>
			each.text === 'end code block'));
		assert.deepEqual((await said(ana.page)).slice(2),
			['Ana says:', 'look', 'code block', 'let x = 1;', 'end code block']);
		assert.equal((await said(ben.page)).length, 2);
		// The button still reads it, at the volume set.
		await ben.page.click('#room-settings');
		await ben.page.fill('#settings-tts-volume', '50');
		await ben.page.click('#settings-done');
		await ben.page.locator('#chat-list .chat-line').nth(1).hover();
		await ben.page.locator('#chat-list .chat-speak').nth(1).click();
		await ben.page.waitForFunction(() => window.__hywtSaid.length === 4);
		assert.equal(await ben.page.evaluate(() => window.__hywtSaid[3].volume), 0.4);
	} finally {
		const errors = open.flatMap((visitor) => visitor.errors);
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		assert.deepEqual(errors, [], 'no page threw');
	}
});

test('the robot voice reads a /tts message from the page\'s own sound, from its own program',
	async () => {
		try {
			// Notes how long each sound it plays is and when it starts, when the hum that keeps the
			// speakers awake starts, and whether the computer's voice was used.
			const sounds = () => {
				window.__hywtPlayed = [];
				window.__hywtStarts = [];
				window.__hywtHums = [];
				window.__hywtSystem = 0;
				const start = window.AudioBufferSourceNode.prototype.start;
				window.AudioBufferSourceNode.prototype.start = function (...args) {
					if (this.buffer.sampleRate === 16000) {
						window.__hywtPlayed.push(this.buffer.duration);
						window.__hywtStarts.push(this.context.currentTime);
					} else if (this.loop) window.__hywtHums.push(this.context.currentTime);
					return start.apply(this, args);
				};
				window.speechSynthesis.speak = () => { window.__hywtSystem++; };
			};
			const ana = await visit({init: sounds});
			await create(ana.page, 'Ana');
			const program = ana.page.waitForResponse((response) =>
				response.url().endsWith('/vendor/flite/flite.wasm.gz.bin') && response.ok());
			await send(ana.page, '/tts hello zorbit');
			await program;
			// "Ana says:" and then the message.
			await ana.page.waitForFunction(() => window.__hywtPlayed.length === 2);
			assert.ok(await ana.page.evaluate(() => window.__hywtPlayed.every((each) => each > 0.3)));
			assert.equal(await ana.page.evaluate(() => window.__hywtSystem), 0);
			// The room's hum started once, and the first word waited for speakers that doze off.
			const [hums, starts] = await ana.page.evaluate(() => [window.__hywtHums, window.__hywtStarts]);
			assert.equal(hums.length, 1);
			assert.ok(starts[0] - hums[0] >= 0.99, `the first word came ${starts[0] - hums[0]} s in`);
		} finally {
			const errors = open.flatMap((visitor) => visitor.errors);
			await Promise.all(open.splice(0).map((visitor) => visitor.close()));
			assert.deepEqual(errors, [], 'no page threw');
		}
	});

test('a message\'s speaker button stays in sight as a stop while it reads', async () => {
	try {
		// A voice that reads until it is cut off.
		const ana = await visit({init: () => {
			window.speechSynthesis.speak = () => {};
		}});
		await create(ana.page, 'Ana');
		await send(ana.page, 'a long story');
		await shown(ana.page, 1);
		const button = ana.page.locator('#chat-list .chat-speak');
		const state = () => button.evaluate((node) => ({title: node.title,
			icon: node.querySelector('use').getAttribute('href'),
			reading: node.classList.contains('reading')}));
		const seen = (opacity) => ana.page.waitForFunction((wanted) => getComputedStyle(
			document.querySelector('#chat-list .chat-speak')).opacity === wanted, opacity);
		// Out of sight until the pointer is on the message.
		await ana.page.hover('#room-code');
		await seen('0');
		await ana.page.hover('#chat-list .chat-line');
		await seen('1');
		await button.click();
		assert.deepEqual(await state(), {title: 'Stop reading', icon: '#i-stop', reading: true});
		await ana.page.hover('#room-code');
		// The pointer's leaving takes a moment to show, and must change nothing.
		await ana.page.waitForTimeout(400);
		await seen('1');
		await button.click();
		assert.deepEqual(await state(), {title: 'Read aloud', icon: '#i-sound', reading: false});
		await ana.page.hover('#room-code');
		await seen('0');
	} finally {
		const errors = open.flatMap((visitor) => visitor.errors);
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		assert.deepEqual(errors, [], 'no page threw');
	}
});

test('Settings says where one of the computer\'s voices plays, only while one is chosen',
	async () => {
		try {
			// These pages start with the computer's default voice chosen.
			const ana = await visit();
			await ana.page.click('#lobby-settings');
			const note = ana.page.locator('#settings-voice-note');
			assert.equal(await note.textContent(),
				'This voice plays on the computer\'s default output, not the speakers chosen above.');
			assert.ok(await note.isVisible());
			await ana.page.selectOption('#settings-voice', '');
			assert.ok(await note.isHidden(), 'the robot voice plays on the speakers chosen');
			await ana.page.selectOption('#settings-voice', 'system');
			assert.ok(await note.isVisible());
		} finally {
			const errors = open.flatMap((visitor) => visitor.errors);
			await Promise.all(open.splice(0).map((visitor) => visitor.close()));
			assert.deepEqual(errors, [], 'no page threw');
		}
	});
