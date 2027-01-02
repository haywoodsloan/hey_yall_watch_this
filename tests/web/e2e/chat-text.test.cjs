// What is written in the room's chat and how it shows, driven through the page the way people
// use it: the box with Enter, Shift+Enter, a paste and its count; markdown and links drawn as the
// allowed elements only; and how a message that arrives is told (the People button's count,
// toasts, a hidden tab's title, "New messages", full screen). The chat between people and the
// same person across visits are chat.test.cjs.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {create, join, launch, person, room, sleep, startServer, watches} = require('./helpers.cjs');

let server, browser;
const open = [];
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

const TITLE = 'Hey Y\'all Watch This';

// The box takes a message once the page is connected and holds the room's keys.
const ready = (page) => page.waitForSelector('#chat-input:not([aria-disabled])');
// Writes `text` in the box and sends it with Enter, then waits for it to come back from the
// server, which is when it shows.
const say = async (page, text) => {
	await ready(page);
	await page.fill('#chat-input', text);
	await page.press('#chat-input', 'Enter');
	await shows(page, text);
};
// Waits until a message saying `text` is in the list.
const shows = (page, text) => page.waitForFunction((words) =>
	[...document.querySelectorAll('#chat-list .chat-text')].some((node) =>
		node.textContent === words), text);
const toasts = (page) => page.locator('#toasts .toast').allTextContents();
const toasted = (page, text) => page.waitForFunction((words) =>
	[...document.querySelectorAll('#toasts .toast')].some((node) => node.textContent === words),
text);
// Waits until `read` (run in the page, and may be async) gives true. Playwright's own wait
// takes a promise for a true answer, so an async check needs this.
const until = async (page, read, arg, ms = 20000) => {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
		if (await page.evaluate(read, arg)) return;
	}
	assert.fail('it did not happen in time');
};

scene('a link is a link, and anything else typed is text', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const text = 'trailer: https://example.com/trailer?t=1. <b>not bold</b> '
		+ '<img src=x onerror="window.__hywtBad = 1"> javascript:alert(1)';
	await say(ana.page, text);
	await shows(ben.page, text);
	const message = await ben.page.evaluate(() => {
		const node = document.querySelector('.chat-text');
		return {elements: [...node.querySelectorAll('*')].map((child) => child.tagName),
			links: [...node.querySelectorAll('a')].map((link) => ({href: link.getAttribute('href'),
				target: link.target, rel: link.rel, text: link.textContent})),
			bad: window.__hywtBad};
	});
	// One paragraph holding the link: the markup is text.
	assert.deepEqual(message.elements, ['P', 'A']);
	assert.deepEqual(message.links, [{href: 'https://example.com/trailer?t=1', target: '_blank',
		rel: 'noopener noreferrer', text: 'https://example.com/trailer?t=1'}]);
	assert.equal(message.bad, undefined);
	// A long address wraps inside the panel instead of widening it.
	await say(ana.page, `https://example.com/${'a'.repeat(300)}`);
	const wide = await ben.page.evaluate(() => {
		const list = document.getElementById('chat-list');
		return list.scrollWidth <= list.clientWidth;
	});
	assert.ok(wide, 'nothing reaches past the panel');
});

scene('Shift+Enter starts a new line, Enter sends, and the box grows to five lines', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ana;
	await ready(page);
	const height = () => page.evaluate(() => document.getElementById('chat-scroll').offsetHeight);
	const one = await height();
	await page.click('#chat-input');
	await page.keyboard.type('line one');
	await page.keyboard.press('Shift+Enter');
	await page.keyboard.type('line two');
	assert.equal(await page.$eval('#chat-input', (box) => box.value), 'line one\nline two');
	assert.ok(await height() > one, 'the box grew a line');
	for (let line = 3; line <= 8; line++) {
		await page.keyboard.press('Shift+Enter');
		await page.keyboard.type(`line ${line}`);
	}
	const five = await height();
	assert.equal(five, one + 4 * 20, 'five lines at the most');
	assert.equal(await page.locator('.chat-text').count(), 0, 'nothing sent yet');
	await page.keyboard.press('Enter');
	const sent = ['line one', 'line two', 'line 3', 'line 4', 'line 5', 'line 6', 'line 7',
		'line 8'].join('\n');
	await shows(ben.page, sent);
	assert.equal(await page.$eval('#chat-input', (box) => box.value), '');
	assert.equal(await height(), one, 'back to one line');
	// The line breaks show as line breaks.
	const lines = await ben.page.evaluate(() => {
		const node = document.querySelector('.chat-text');
		return Math.round(node.offsetHeight / parseFloat(getComputedStyle(node).lineHeight));
	});
	assert.equal(lines, 8);
	// While a composition is under way, Enter belongs to it and sends nothing.
	await page.fill('#chat-input', 'にほ');
	await page.evaluate(() => document.getElementById('chat-input').dispatchEvent(
		new window.KeyboardEvent('keydown', {key: 'Enter', isComposing: true, bubbles: true,
			cancelable: true})));
	await sleep(500);
	assert.equal(await page.$eval('#chat-input', (box) => box.value), 'にほ');
	assert.equal(await ben.page.locator('.chat-text').count(), 1);
	// A paste goes in as plain text, cut at 20,000 characters (past 1,000 its count says it is
	// too long to send), and typing stops there.
	await paste(page, 'x'.repeat(25000));
	assert.equal((await page.$eval('#chat-input', (box) => box.value)).length, 20000);
	await page.keyboard.type('y');
	assert.equal((await page.$eval('#chat-input', (box) => box.value)).length, 20000);
});

scene('with the panel away, what arrives is counted on the People button and shown briefly', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ben;
	await ready(page);
	await page.click('#room-people-toggle');
	assert.ok(await page.isHidden('#people'));
	assert.ok(await page.isHidden('#room-chat-unread'));
	await say(ana.page, 'one');
	await toasted(page, 'Ana: one');
	await say(ana.page, 'two');
	await say(ana.page, 'three');
	await page.waitForFunction(() => document.getElementById('room-chat-unread').textContent === '3');
	assert.ok(await page.isVisible('#room-chat-unread'));
	assert.equal(await page.getAttribute('#room-people-toggle', 'aria-label'),
		'People · 2, 3 unread messages');
	// Long ones are cut, on one line.
	await say(ana.page, `${'word '.repeat(40)}end`);
	await toasted(page, `Ana: ${'word '.repeat(24).trim()}…`);
	// The panel back clears the count.
	await page.click('#room-people-toggle');
	await page.waitForSelector('#room-chat-unread', {state: 'hidden'});
	assert.equal(await page.getAttribute('#room-people-toggle', 'aria-label'), null);
	// The page's own messages count for nothing.
	await page.click('#room-people-toggle');
	await room(page, () => window.__hywtTest.room().chat.send('from Ben'));
	await shows(ana.page, 'from Ben');
	await sleep(300);
	assert.ok(await page.isHidden('#room-chat-unread'));
	await page.click('#room-people-toggle');
	// While the chat is on screen nothing is counted or shown as a toast.
	const before = (await toasts(page)).length;
	await say(ana.page, 'seen at once');
	await shows(page, 'seen at once');
	await sleep(300);
	assert.ok(await page.isHidden('#room-chat-unread'));
	assert.ok(!(await toasts(page)).slice(before).some((text) => text.includes('seen at once')));
	// A hidden tab says how many wait in its title, and shows no toast.
	assert.equal(await page.title(), `${code} · ${TITLE}`);
	await page.evaluate(() => {
		Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'hidden'});
		document.dispatchEvent(new Event('visibilitychange'));
	});
	await say(ana.page, 'while hidden one');
	await say(ana.page, 'while hidden two');
	await page.waitForFunction((title) => document.title === title, `(2) ${code} · ${TITLE}`);
	assert.ok(!(await toasts(page)).some((text) => text.includes('while hidden')));
	await page.evaluate(() => {
		delete document.visibilityState;
		document.dispatchEvent(new Event('visibilitychange'));
	});
	await page.waitForFunction((title) => document.title === title, `${code} · ${TITLE}`);
	assert.ok(await page.isHidden('#room-chat-unread'));
});

scene('scrolled up to read, the list stays put and offers a way down to what is new', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ben;
	await ready(page);
	await ready(ana.page);
	// Enough to scroll, sent from the page as the box would send them.
	await room(ana.page, () => {
		for (let index = 0; index < 30; index++) window.__hywtTest.room().chat.send(`filler ${index}`);
	});
	await shows(page, 'filler 29');
	const atEnd = () => page.evaluate(() => {
		const list = document.getElementById('chat-list');
		return list.scrollHeight - list.scrollTop - list.clientHeight <= 1;
	});
	assert.ok(await atEnd(), 'the list follows the newest');
	await page.evaluate(() => { document.getElementById('chat-list').scrollTop = 0; });
	await sleep(200);
	assert.ok(await page.isHidden('#chat-new'));
	await say(ana.page, 'something new');
	await shows(page, 'something new');
	await page.waitForSelector('#chat-new:not([hidden])');
	assert.equal(await page.textContent('#chat-new'), 'New messages');
	assert.equal(await page.evaluate(() => document.getElementById('chat-list').scrollTop), 0);
	await page.click('#chat-new');
	await page.waitForSelector('#chat-new', {state: 'hidden'});
	assert.ok(await atEnd());
	// Sending one's own goes to the newest too.
	await page.evaluate(() => { document.getElementById('chat-list').scrollTop = 0; });
	await say(page, 'mine');
	await until(page, () => {
		const list = document.getElementById('chat-list');
		return list.scrollHeight - list.scrollTop - list.clientHeight <= 1;
	});
});

scene('the text wraps around Send, which is faint only while scrolled up', async () => {
	const ana = await visit();
	await create(ana.page, 'Ana');
	const {page} = ana;
	// Send's fade is a short transition: without it, what is measured is where it ends.
	await page.emulateMedia({reducedMotion: 'reduce'});
	await ready(page);
	// The box and Send's icon as they are laid out, in CSS pixels. `under` is a letter of the
	// text in sight whose box overlaps the icon's; `rows` how many lines hold letters.
	const look = () => page.evaluate(() => {
		const frame = document.getElementById('chat-box');
		const scroller = document.getElementById('chat-scroll');
		const box = document.getElementById('chat-input');
		const icon = document.querySelector('#chat-send svg').getBoundingClientRect();
		const edges = frame.getBoundingClientRect();
		const shown = scroller.getBoundingClientRect();
		const style = getComputedStyle(box);
		let under = null;
		const rows = new Set();
		const walker = document.createTreeWalker(box, window.NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			for (let at = 0; at < node.data.length; at++) {
				if (/\s/.test(node.data[at])) continue;
				const range = document.createRange();
				range.setStart(node, at);
				range.setEnd(node, at + 1);
				for (const rect of range.getClientRects()) {
					rows.add(Math.round(rect.top));
					if (rect.bottom <= shown.top || rect.top >= shown.bottom) continue;
					if (rect.right > icon.left - 1 && rect.left < icon.right
						&& rect.bottom > icon.top + 1 && rect.top < icon.bottom - 1) under = node.data[at];
				}
			}
		}
		const bottom = shown.bottom - parseFloat(style.paddingBottom);
		const send = document.getElementById('chat-send');
		return {faint: Number(getComputedStyle(send).opacity) < 0.3, frame: frame.offsetHeight,
			box: scroller.offsetHeight, wide: scroller.clientWidth === frame.clientWidth,
			scrolls: scroller.scrollHeight > scroller.clientHeight, under, rows: rows.size,
			inside: icon.left > edges.left && icon.right < edges.right && icon.top > edges.top
				&& icon.bottom < edges.bottom,
			// Level with the last line the box shows (it is 20px tall), and with no other.
			level: icon.top >= bottom - 20 && icon.bottom <= bottom + 1,
			size: Math.round(icon.width)};
	});
	const empty = await look();
	assert.ok(empty.inside && empty.wide && empty.level && !empty.faint,
		'Send is beside the line, in the box, which is the frame\'s width');
	assert.equal(empty.frame, empty.box + 2, 'one line, and the frame\'s border');
	const full = empty.size;
	await page.click('#chat-input');
	// Typed letter by letter, the text wraps around Send's icon: Send stays full size beside
	// the last line, no letter is ever under it, the box is only as tall as its lines, and it
	// never gets shorter while typing.
	let tallest = empty.frame, wrapped = false;
	const words = 'It looks smooth here, no lag at all on my side and the twelve thirteen '
		+ 'fourteen fifteen sixteen numbers came through';
	for (const letter of words) {
		await page.keyboard.type(letter);
		const now = await look();
		if (now.scrolls) break;
		assert.equal(now.under, null, `no letter under Send (${letter})`);
		assert.ok(!now.faint && now.level && now.size === full, 'Send full size beside the last line');
		assert.ok(now.frame >= tallest, `the box never gets shorter while typing (${letter})`);
		assert.equal(now.frame, now.box + 2);
		if (letter !== ' ') assert.equal(now.box, now.rows * 20 + 16, 'no line for Send alone');
		if (now.frame > tallest && tallest > empty.frame) wrapped = true;
		tallest = now.frame;
	}
	assert.ok(wrapped, 'the text ran to more lines');
	// Spaces typed at a line's end stay on that line, past its edge if need be, as in a
	// textarea: typing the space after a word never moves that word down a line.
	await page.fill('#chat-input', '');
	await page.keyboard.type('hi');
	for (let space = 0; space < 60; space++) {
		await page.keyboard.type(' ');
		assert.equal((await look()).frame, empty.frame, `one line (${space + 1} spaces)`);
	}
	await page.fill('#chat-input', '');
	const near = 'It looks smooth here, no lag at all on my';
	for (const letter of near) await page.keyboard.type(letter);
	const before = await look();
	await page.keyboard.type(' ');
	assert.equal((await look()).rows, before.rows, 'the space after a word leaves it where it is');
	// Past five lines the box scrolls. At the end, Send stands beside the last line; scrolled up
	// from it, lines scrolling past run under Send, which is faint.
	// The box's own scroll bar is hidden; a slim thumb above Send shows where the text is.
	// A scroll's event comes with the next frame, so the thumb is read after it.
	const thumb = () => page.evaluate(async () => {
		await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
		const bar = document.querySelector('.chat-thumb');
		const send = document.getElementById('chat-send').getBoundingClientRect();
		const edges = document.getElementById('chat-box').getBoundingClientRect();
		const at = bar.getBoundingClientRect();
		const box = document.getElementById('chat-scroll');
		return {shown: at.height > 0, top: at.top, above: at.bottom < send.top,
			inside: at.top > edges.top && at.right < edges.right,
			bar: box.offsetWidth - box.clientWidth};
	});
	await page.fill('#chat-input', 'short');
	assert.equal((await thumb()).shown, false, 'no thumb while nothing scrolls');
	await page.fill('#chat-input', ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].join('\n'));
	const places = [];
	for (const top of [1e6, 0, 30]) {
		await page.evaluate((to) => { document.getElementById('chat-scroll').scrollTop = to; }, top);
		const bar = await thumb();
		const long = await look();
		assert.ok(long.scrolls && long.inside);
		assert.equal(long.frame, long.box + 2, 'no line for Send alone');
		if (top > 30) {
			assert.ok(!long.faint && long.level, 'at the end, Send is beside the last line');
			assert.equal(long.under, null, 'no letter under Send');
		}
		else assert.ok(long.faint && long.size === full, 'scrolled up, Send is faint');
		assert.ok(bar.shown && bar.above && bar.inside, 'the thumb is in the box, above Send');
		assert.equal(bar.bar, 0, 'no scroll bar of the box\'s own');
		places.push(bar.top);
	}
	assert.ok(places[1] < places[2] && places[2] < places[0], 'the thumb follows the scroll');
	// Under the pointer, the faint Send shows again; away from it, faint.
	const send = await page.locator('#chat-send').boundingBox();
	await page.mouse.move(send.x + send.width / 2, send.y + send.height / 2);
	assert.equal((await look()).faint, false, 'under the pointer, Send shows');
	await page.mouse.move(send.x - 100, send.y - 40);
	assert.ok((await look()).faint);
	// Dragging the thumb scrolls the text and leaves the focus in the box.
	await page.click('#chat-input');
	await page.evaluate(() => { document.getElementById('chat-scroll').scrollTop = 0; });
	await thumb();
	const held = await page.locator('.chat-thumb').boundingBox();
	await page.mouse.move(held.x + held.width / 2, held.y + 4);
	await page.mouse.down();
	await page.mouse.move(held.x + held.width / 2, held.y + 24, {steps: 4});
	await page.mouse.up();
	assert.ok(await page.evaluate(() => document.getElementById('chat-scroll').scrollTop) > 10,
		'dragged down, the text scrolled down');
	assert.equal(await page.evaluate(() => document.activeElement.id), 'chat-input');
	// Typing at the end shows the end again, with Send full size.
	await page.keyboard.press('Control+End');
	await page.keyboard.type('!');
	await thumb();
	const typed = await look();
	assert.ok(!typed.faint && typed.level, 'typing at the end brings Send back beside the last line');
	assert.equal(await page.$eval('#chat-input', (box) => box.value),
		['one', 'two', 'three', 'four', 'five', 'six', 'seven!'].join('\n'));
	// Tab goes from the box to Send.
	await page.keyboard.press('Tab');
	assert.equal(await page.evaluate(() => document.activeElement.id), 'chat-send');
	// Emptied, the box is one line again with Send beside it.
	await page.fill('#chat-input', '');
	const again = await look();
	assert.ok(again.inside && !again.faint && again.level);
	assert.deepEqual([again.box, again.frame], [empty.box, empty.frame]);
});

scene('in full screen a message shows as a toast, and the panel stays out while writing', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana');
	const {page} = ben;
	await ready(page);
	await page.click('#tool-full');
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	await page.mouse.move(640, 300);
	await say(ana.page, 'look at this part');
	await toasted(page, 'Ana: look at this part');
	// The floating panel holds the chat, with a height of its own for it.
	await page.mouse.move(1270, 300);
	await page.waitForFunction(() => document.getElementById('room').classList.contains('show-people'));
	const panel = await page.locator('#people').boundingBox();
	assert.equal(Math.round(panel.height), 640);
	assert.ok(await page.isVisible('#chat-input'));
	// While it is in sight, nothing more is toasted.
	await say(ana.page, 'seen in the panel');
	await shows(page, 'seen in the panel');
	await sleep(300);
	assert.ok(!(await toasts(page)).some((text) => text.includes('seen in the panel')));
	// A click into the box holds the panel out, though the pointer leaves it and rests.
	await page.click('#chat-input');
	await page.mouse.move(640, 300);
	await sleep(3200);
	assert.ok((await page.evaluate(() => document.getElementById('room').className))
		.includes('show-people'));
	await page.keyboard.type('typed in full screen');
	await page.keyboard.press('Enter');
	await shows(ana.page, 'typed in full screen');
	assert.equal(await page.evaluate(() => document.activeElement.id), 'chat-input');
	// A press on Send keeps the box's focus, and the panel with it.
	await page.mouse.move(1270, 300);
	await page.fill('#chat-input', 'sent with the button');
	await page.click('#chat-send');
	await shows(ana.page, 'sent with the button');
	await page.mouse.move(640, 300);
	await sleep(1000);
	assert.ok((await page.evaluate(() => document.getElementById('room').className))
		.includes('show-people'));
	// A click on the picture takes the focus away, and the panel goes.
	await page.mouse.click(640, 300);
	await page.waitForFunction(() => !document.getElementById('room').classList.contains('show-people'));
	assert.notEqual(await page.evaluate(() => document.activeElement.id), 'chat-input');
});

// The newest message in the list, as its elements say it.
const lastMessage = (page) => page.evaluate(() => {
	const node = [...document.querySelectorAll('#chat-list .chat-text')].at(-1);
	const text = (selector) => [...node.querySelectorAll(selector)].map((each) => each.textContent);
	return {
		blocks: [...node.children].map((child) => child.tagName.toLowerCase()
			+ (child.className ? `.${child.className.replace(/ /g, '.')}` : '')),
		strong: text('strong'), em: text('em'), struck: text('s'), code: text('p code'),
		pre: text('pre > code'), bullets: text('ul > li'), numbered: text('ol > li'),
		start: node.querySelector('ol') && node.querySelector('ol').getAttribute('start'),
		quote: text('blockquote'), rules: node.querySelectorAll('hr').length,
		links: [...node.querySelectorAll('a')].map((link) => ({href: link.getAttribute('href'),
			target: link.target, rel: link.rel, title: link.getAttribute('title'),
			text: link.textContent})),
	};
});
// Waits until the newest message in the list holds an element `selector` finds.
const showsFormatted = (page, selector) => page.waitForFunction((wanted) => {
	const node = [...document.querySelectorAll('#chat-list .chat-text')].at(-1);
	return !!node && !!node.querySelector(wanted);
}, selector);
// What a message may be made of, in full.
const ALLOWED = ['P', 'STRONG', 'EM', 'S', 'CODE', 'PRE', 'A', 'BLOCKQUOTE', 'UL', 'OL', 'LI',
	'HR'];
// Pastes `text` over everything in the box, as plain text.
const paste = (page, text) => page.evaluate((value) => {
	const box = document.getElementById('chat-input');
	box.focus();
	window.getSelection().selectAllChildren(box);
	const data = new window.DataTransfer();
	data.setData('text/plain', value);
	box.dispatchEvent(new window.ClipboardEvent('paste', {clipboardData: data, bubbles: true,
		cancelable: true}));
}, text);

const EVERYTHING = [
	'# Movie night',
	'**bold** *italic* ~~struck~~ `code` [the trailer](https://example.com/trailer) and '
		+ 'https://example.com/bare',
	'- popcorn',
	'- drinks',
	'',
	'3. first',
	'4. second',
	'',
	'> a quote',
	'',
	'---',
	'```js',
	'const a = 1;',
	'```',
].join('\n');

scene('markdown shows formatted on every page', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ready(ana.page);
	await paste(ana.page, EVERYTHING);
	await ana.page.press('#chat-input', 'Enter');
	for (const page of [ana.page, ben.page]) {
		await showsFormatted(page, 'pre');
		assert.deepEqual(await lastMessage(page), {
			blocks: ['p.chat-heading.chat-heading-1', 'p', 'ul', 'ol', 'blockquote', 'hr', 'pre'],
			strong: ['bold'], em: ['italic'], struck: ['struck'], code: ['code'],
			pre: ['const a = 1;'], bullets: ['popcorn', 'drinks'], numbered: ['first', 'second'],
			start: '3', quote: ['a quote'], rules: 1,
			links: [
				{href: 'https://example.com/trailer', target: '_blank', rel: 'noopener noreferrer',
					title: 'https://example.com/trailer', text: 'the trailer'},
				{href: 'https://example.com/bare', target: '_blank', rel: 'noopener noreferrer',
					title: null, text: 'https://example.com/bare'}],
		});
	}
	// The heading is a paragraph: the page's heading outline is as it was.
	assert.equal(await ben.page.locator('#chat-list :is(h1, h2, h3, h4, h5, h6)').count(), 0);
	// Blocks sit 6px apart, with none above the first or below the last.
	const spacing = await ben.page.evaluate(() => {
		const node = [...document.querySelectorAll('#chat-list .chat-text')].at(-1);
		const boxes = [...node.children].map((child) => child.getBoundingClientRect());
		const outer = node.getBoundingClientRect();
		return {top: Math.round(boxes[0].top - outer.top),
			bottom: Math.round(outer.bottom - boxes[boxes.length - 1].bottom),
			gap: Math.round(boxes[2].top - boxes[1].bottom)};
	});
	assert.deepEqual(spacing, {top: 0, bottom: 0, gap: 6});
});

scene('a hostile message makes only the allowed elements and http or https links', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const dialogs = [];
	ben.page.on('dialog', (dialog) => {
		dialogs.push(dialog.type());
		dialog.dismiss().catch(() => {});
	});
	const text = [
		'<img src=x onerror="window.__hywtBad = 1"> <script>window.__hywtBad = 2</script>',
		'[x](javascript:window.__hywtBad=3) [https://good.example](https://bad.example)',
		'<a href="javascript:alert(4)">y</a> ![z](data:text/html,hi) <svg onload=alert(5)>',
		'[w](vbscript:x) [v](//evil.example) <style>*{display:none}</style>',
	].join('\n');
	await say(ana.page, text);
	await shows(ben.page, text);
	const message = await ben.page.evaluate(() => {
		const node = [...document.querySelectorAll('#chat-list .chat-text')].at(-1);
		const all = [...document.querySelectorAll('#chat-list .chat-text *')];
		return {elements: [...new Set(all.map((each) => each.tagName))],
			attributes: [...new Set(all.flatMap((each) => [...each.attributes]
				.map((attribute) => `${each.tagName}.${attribute.name}`)))],
			links: [...node.querySelectorAll('a')].map((link) => [link.textContent, link.href]),
			bad: window.__hywtBad};
	});
	assert.ok(message.elements.every((tag) => ALLOWED.includes(tag)), message.elements.join());
	assert.deepEqual(message.attributes.sort(), ['A.href', 'A.rel', 'A.target']);
	// Each address shown is linked to where it says, and nothing else is a link.
	assert.deepEqual(message.links, [['https://good.example', 'https://good.example/'],
		['https://bad.example', 'https://bad.example/']]);
	assert.equal(message.bad, undefined);
	assert.deepEqual(dialogs, []);
});

scene('pasted markdown goes as one message, and shows formatted again after a reload', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ready(ana.page);
	const text = 'Plan for tonight:\n- **pizza** at 7\n- the movie at 8\n\n> bring a blanket';
	await paste(ana.page, text);
	assert.ok(await ana.page.isHidden('#chat-count'));
	await ana.page.press('#chat-input', 'Enter');
	await showsFormatted(ben.page, 'blockquote');
	const read = async (page) => {
		const message = await lastMessage(page);
		return {blocks: message.blocks, strong: message.strong, bullets: message.bullets,
			quote: message.quote};
	};
	const wanted = {blocks: ['p', 'ul', 'blockquote'], strong: ['pizza'],
		bullets: ['pizza at 7', 'the movie at 8'], quote: ['bring a blanket']};
	assert.deepEqual(await read(ben.page), wanted);
	assert.equal(await ben.page.locator('#chat-list .chat-text').count(), 1, 'one message');
	assert.equal(await ana.page.$eval('#chat-input', (box) => box.value), '');
	// What is kept is what was written, and it is drawn again from that.
	assert.equal(await ben.page.evaluate((room) => JSON.parse(localStorage.getItem(
		`hywt.chat.v1.${room}`)).messages[0].text, code), text);
	await ben.page.reload();
	await ben.page.waitForSelector('#room:not([hidden])');
	await showsFormatted(ben.page, 'blockquote');
	await ben.page.waitForSelector('#chat-list .chat-gap');
	const kept = await ben.page.evaluate(() => {
		const node = document.querySelector('#chat-list .chat-text');
		return {blocks: [...node.children].map((child) => child.tagName.toLowerCase()),
			strong: [...node.querySelectorAll('strong')].map((each) => each.textContent)};
	});
	assert.deepEqual(kept, {blocks: ['p', 'ul', 'blockquote'], strong: ['pizza']});
});

scene('the box counts a long text, and does not send one past 1,000 characters', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ana;
	await ready(page);
	const box = () => page.evaluate(() => {
		const count = document.getElementById('chat-count');
		return {count: count.hidden ? null : count.textContent, over: count.classList.contains('over'),
			invalid: document.getElementById('chat-input').getAttribute('aria-invalid'),
			send: !document.getElementById('chat-send').disabled};
	});
	await paste(page, 'x'.repeat(900));
	assert.deepEqual(await box(), {count: null, over: false, invalid: null, send: true});
	await paste(page, 'x'.repeat(940));
	assert.deepEqual(await box(), {count: '940 / 1,000', over: false, invalid: null, send: true});
	// Characters are counted, not UTF-16 units: a thousand emoji fit.
	await paste(page, '😀'.repeat(1000));
	assert.deepEqual(await box(), {count: '1,000 / 1,000', over: false, invalid: null, send: true});
	// A long paste is kept whole, said to be too long, and sent by neither Enter nor Send.
	const long = `${'A long paste, line after line.\n'.repeat(40)}The end.`;
	await paste(page, long);
	assert.deepEqual(await box(), {count: '1,248 / 1,000', over: true, invalid: 'true',
		send: false});
	assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('chat-count'))
		.color), 'rgb(255, 107, 107)');
	await page.press('#chat-input', 'Enter');
	await page.evaluate(() => document.getElementById('chat-form').requestSubmit());
	await sleep(500);
	assert.equal(await page.$eval('#chat-input', (box) => box.value), long);
	assert.equal(await ben.page.locator('#chat-list .chat-text').count(), 0);
	// Shortened to the limit, it goes.
	const fits = 'y'.repeat(1000);
	await paste(page, fits);
	assert.deepEqual(await box(), {count: '1,000 / 1,000', over: false, invalid: null, send: true});
	await page.press('#chat-input', 'Enter');
	await shows(ben.page, fits);
	assert.deepEqual(await box(), {count: null, over: false, invalid: null, send: true});
});

scene('Enter inside an open code block adds a line, and after its closing fence sends', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ana;
	await ready(page);
	await page.click('#chat-input');
	await page.keyboard.type('try this:');
	await page.keyboard.press('Shift+Enter');
	await page.keyboard.type('```py');
	await page.keyboard.press('Enter');
	await page.keyboard.type('def f():');
	await page.keyboard.press('Enter');
	await page.keyboard.type('    return 1');
	await page.keyboard.press('Enter');
	assert.equal(await page.$eval('#chat-input', (box) => box.value), 'try this:\n```py\ndef f():\n    return 1\n');
	await page.keyboard.type('```');
	await page.keyboard.press('Enter');
	await showsFormatted(ben.page, 'pre');
	assert.deepEqual((await lastMessage(ben.page)).pre, ['def f():\n    return 1']);
	assert.equal(await page.$eval('#chat-input', (box) => box.value), '');
	// Ana's page shows it once the server's echo is back, which may be after Ben has it.
	await showsFormatted(page, 'pre');
	assert.equal(await page.locator('#chat-list .chat-text').count(), 1);
});

scene('a preview of a formatted message shows its words without the markers', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {page} = ben;
	await ready(page);
	await page.click('#room-people-toggle');
	assert.ok(await page.isHidden('#people'));
	await ready(ana.page);
	await paste(ana.page, '**ok** starting [the movie](https://example.com/m)\n- with `subtitles`');
	await ana.page.press('#chat-input', 'Enter');
	await toasted(page, 'Ana: ok starting the movie with subtitles');
});

scene('a message sent too fast comes back into the box, with the reason under it', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ready(ana.page);
	await ready(ben.page);
	// Messages at the longest, each costing its bytes for every page it reaches, until the
	// server takes no more.
	const flood = await ana.page.evaluate(async () => {
		const chat = window.__hywtTest.room().chat;
		const error = document.getElementById('chat-error');
		const fill = '😀'.repeat(980);
		for (let index = 0; index < 400; index++) {
			const text = `flood ${index} ${fill}`;
			if (chat.send(text) !== '') return {index: -1};
			for (const end = Date.now() + 5000; Date.now() < end;) {
				await new Promise((resolve) => setTimeout(resolve, 10));
				if (!error.hidden) return {index, text};
				if (!chat.waiting.length) break;
			}
		}
		return {index: -2};
	});
	assert.ok(flood.index > 0, `refused after ${flood.index} messages`);
	assert.equal(await ana.page.textContent('#chat-error'),
		'You are sending messages too fast. Wait a moment and try again.');
	assert.equal(await ana.page.$eval('#chat-input', (box) => box.value), flood.text);
	assert.ok(!(await ana.page.locator('.chat-text').allTextContents()).includes(flood.text));
	assert.ok(!(await ben.page.locator('.chat-text').allTextContents()).includes(flood.text));
	// Ben's page saw every message that was taken, and stays in the room.
	await shows(ben.page, `flood ${flood.index - 1} ${'😀'.repeat(980)}`);
	assert.ok(await ana.page.isVisible('#room'));
	// The reason goes with the next change to the box, and a short message soon goes through.
	await ana.page.fill('#chat-input', 'sorry');
	assert.ok(await ana.page.isHidden('#chat-error'));
	await ana.page.press('#chat-input', 'Enter');
	await shows(ben.page, 'sorry');
});

scene('a slash lists the commands, letters narrow the list, and Tab, Enter or a press writes one',
	async () => {
		const ana = await visit();
		const {page} = ana;
		await create(page, 'Ana');
		await ready(page);
		const listed = () => page.locator('.chat-command-name').allTextContents();
		const text = () => page.$eval('#chat-input', (box) => box.value);
		const marked = () => page.locator('.chat-command[aria-selected="true"] .chat-command-name')
			.textContent();
		const opened = () => page.waitForSelector('#chat-commands:not([hidden])');
		const closed = () => page.waitForSelector('#chat-commands', {state: 'hidden'});
		await page.click('#chat-input');
		await page.keyboard.type('/');
		await opened();
		assert.deepEqual(await listed(), ['/tts', '/code-aloud', '/poll', '/away', '/bathroom', '/eating',
			'/busy', '/noisy', '/status', '/here']);
		assert.equal(await marked(), '/tts');
		// The list looks as the toolbar's menus do: one's name, and a line on what it does.
		const look = (selector) => page.$eval(selector, (node) => {
			const style = getComputedStyle(node);
			return [style.padding, style.borderRadius, style.fontSize, style.fontWeight, style.color,
				style.lineHeight].join(' ');
		});
		await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div id="plain-menu" '
			+ 'class="menu"><button class="menu-item"><span class="menu-item-name">n</span>'
			+ '<span class="menu-item-note">n</span></button></div>'));
		assert.equal(await look('.chat-command'), await look('#plain-menu .menu-item'));
		assert.equal(await look('.chat-command-name'), await look('#plain-menu .menu-item-name'));
		assert.equal(await look('.chat-command-note'), await look('#plain-menu .menu-item-note'));
		assert.equal(await look('#chat-commands'), await look('#plain-menu'));
		await page.keyboard.press('ArrowDown');
		assert.equal(await marked(), '/code-aloud');
		assert.equal(await page.getAttribute('#chat-input', 'aria-activedescendant'),
			await page.getAttribute('.chat-command[aria-selected="true"]', 'id'));
		await page.keyboard.type('t');
		assert.deepEqual(await listed(), ['/tts']);
		// Enter writes the command and sends nothing; the message then goes as ever.
		await page.keyboard.press('Enter');
		await closed();
		assert.equal(await text(), '/tts ');
		assert.equal(await page.locator('#chat-list .chat-text').count(), 0);
		await page.keyboard.type('/');
		await opened();
		assert.deepEqual(await listed(), ['/code-aloud']);
		await page.keyboard.press('Tab');
		assert.equal(await text(), '/tts /code-aloud ');
		await page.keyboard.type('hello');
		await page.keyboard.press('Enter');
		await shows(page, 'hello');
		assert.equal(await text(), '');
		// Escape puts it away until the text changes, and a press picks with the focus kept.
		await page.keyboard.type('/');
		await opened();
		await page.keyboard.press('Escape');
		await closed();
		assert.equal(await text(), '/');
		await page.keyboard.type('c');
		await opened();
		await page.click('.chat-command');
		assert.equal(await text(), '/tts /code-aloud ');
		assert.equal(await page.evaluate(() => document.activeElement.id), 'chat-input');
		await page.keyboard.press('Control+z');
		assert.equal(await text(), '/c', 'and it can be undone');
		// What is no command goes as it is written.
		await page.fill('#chat-input', '/shrug');
		await closed();
		await page.press('#chat-input', 'Enter');
		await shows(page, '/shrug');
	});

scene('only a message\'s first line makes room for its speaker button', async () => {
	const ana = await visit();
	const {page} = ana;
	await create(page, 'Ana');
	// One long word, which wraps wherever a line is full.
	await say(page, 'x'.repeat(200));
	const laid = await page.evaluate(() => {
		const line = document.querySelector('#chat-list .chat-line');
		const text = line.querySelector('.chat-text');
		// The words themselves: one box for each line they take.
		const range = document.createRange();
		range.selectNodeContents(document.createTreeWalker(text, window.NodeFilter.SHOW_TEXT).nextNode());
		const lines = [...range.getClientRects()].map((box) => box.right);
		const list = document.getElementById('chat-list');
		return {lines, button: line.querySelector('.chat-speak').getBoundingClientRect().left,
			text: text.getBoundingClientRect().right,
			edge: list.getBoundingClientRect().right - parseFloat(getComputedStyle(list).paddingRight)};
	});
	assert.ok(laid.lines.length > 2, 'the message takes a few lines');
	assert.ok(laid.lines[0] <= laid.button, 'the first line stops short of the button');
	assert.equal(laid.text, laid.edge, 'the message is as wide as the list');
	for (const right of laid.lines.slice(1, -1)) {
		assert.ok(right > laid.edge - 12, 'a line after the first runs the full width');
	}
});

scene('pasted code goes in with a fence around it, which one undo takes off again', async () => {
	const ana = await visit();
	const {page} = ana;
	await ana.context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await create(page, 'Ana');
	await ready(page);
	const text = () => page.$eval('#chat-input', (box) => box.value);
	// The browser's own paste, from its clipboard.
	const press = async (value) => {
		await page.evaluate((words) => navigator.clipboard.writeText(words), value);
		await page.keyboard.press('Control+v');
	};
	const code = 'def greet(name):\n    message = "hi " + name\n    print(message)';
	await page.click('#chat-input');
	await press(code);
	assert.equal(await text(), `\`\`\`\n${code}\n\`\`\`\n`);
	await page.keyboard.press('Control+z');
	assert.equal(await text(), code, 'as it was copied');
	await page.keyboard.press('Control+z');
	assert.equal(await text(), '', 'and then not there');
	// Behind words it starts a line of its own, and what is typed next stands under it.
	await page.keyboard.type('/tts /code-aloud ');
	await press(code);
	await page.keyboard.type('done');
	assert.equal(await text(), `/tts /code-aloud \n\`\`\`\n${code}\n\`\`\`\ndone`);
	await page.keyboard.press('Enter');
	await page.waitForFunction((words) => {
		const block = document.querySelector('#chat-list .chat-text pre');
		return block && block.textContent === words;
	}, code);
	// In a block already open, and for anything that is not code, a paste is as it was copied.
	await page.fill('#chat-input', '');
	await page.keyboard.type('```');
	await page.keyboard.press('Shift+Enter');
	await press(code);
	assert.equal(await text(), `\`\`\`\n${code}`);
	await page.fill('#chat-input', '');
	await press('one thing\nand another');
	assert.equal(await text(), 'one thing\nand another');
	// Over part of the text, and where only the editor says that it is code.
	await page.keyboard.press('Control+a');
	await page.evaluate((words) => {
		const data = new window.DataTransfer();
		data.setData('text/plain', words);
		data.setData('vscode-editor-data', JSON.stringify({version: 1, mode: 'sql'}));
		document.getElementById('chat-input').dispatchEvent(new window.ClipboardEvent('paste',
			{clipboardData: data, bubbles: true, cancelable: true}));
	}, 'SELECT name\r\nFROM people');
	assert.equal(await text(), '```\nSELECT name\nFROM people\n```\n');
});
