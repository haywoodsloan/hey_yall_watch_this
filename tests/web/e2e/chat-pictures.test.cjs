// Pasted pictures driven through the page: the paste, the tray, the copy that is sent, and the
// cover over one that arrived, with the real server passing the sealed boxes along. A paste is a
// synthetic `ClipboardEvent` holding a `DataTransfer`, and a picture is drawn in the page.

const assert = require('node:assert/strict');
// Named for the functions that run in the page.
/* global CanvasRenderingContext2D, ClipboardEvent, DataTransfer, File */
const {after, before, test} = require('node:test');
const {create, join, launch, person, sleep, startServer} = require('./helpers.cjs');

let server, browser;
const open = [];
// Counts what the page decodes.
const counting = () => {
	window.__decoded = [];
	const real = window.createImageBitmap;
	window.createImageBitmap = (source, ...rest) => {
		window.__decoded.push(source.size);
		return real(source, ...rest);
	};
};
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), {init: counting, ...options});
	open.push(visitor);
	if (options.prepare) await options.prepare(visitor.page);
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

const ready = (page) => page.waitForSelector('#chat-input:not([aria-disabled])');
const pair = async (options = {}) => {
	const ana = await visit(options.ana);
	const code = await create(ana.page, 'Ana');
	await ready(ana.page);
	const ben = await visit({hash: code, ...options.ben});
	assert.equal(await join(ben.page, 'Ben'), '');
	await ready(ben.page);
	return {ana, ben, code};
};

// Pastes, into the box, a picture drawn in the page and perhaps text. `kind` is a MIME type;
// `bytes` gives a file's bytes as they are; `exif` splices a location and a turn into a JPEG.
const paste = (page, spec = {}) => page.evaluate(async ({width = 300, height = 200,
	kind = 'image/png', text, bytes, size, exif, color = '#c83232', noise = false}) => {
	let file;
	if (size) file = new File([new Uint8Array(size)], 'big.png', {type: kind});
	else if (bytes) file = new File([new Uint8Array(bytes)], 'given', {type: kind});
	else {
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const pen = canvas.getContext('2d');
		pen.fillStyle = color;
		pen.fillRect(0, 0, width, height);
		pen.fillStyle = '#223344';
		pen.fillRect(0, 0, width / 4, height / 4);
		if (noise) {
			const data = pen.getImageData(0, 0, width, height);
			for (let i = 0; i < data.data.length; i += 4) {
				data.data[i] = Math.random() * 255;
				data.data[i + 1] = Math.random() * 255;
				data.data[i + 2] = Math.random() * 255;
			}
			pen.putImageData(data, 0, 0);
		}
		let blob = await new Promise((resolve) => canvas.toBlob(resolve, kind, 0.95));
		if (exif) {
			const text2 = (value) => [...value].map((char) => char.charCodeAt(0));
			const tiff = [...text2('MM'), 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1,
				0, 6, 0, 0, 0, 0, 0, 0, ...text2('GPSLOCATION51.5N')];
			const data = [...text2('Exif'), 0, 0, ...tiff];
			const jpeg = new Uint8Array(await blob.arrayBuffer());
			blob = new Blob([jpeg.slice(0, 2), new Uint8Array([0xff, 0xe1, (data.length + 2) >> 8,
				(data.length + 2) & 255, ...data]), jpeg.slice(2)], {type: kind});
		}
		file = new File([blob], 'shot', {type: blob.type});
	}
	const data = new DataTransfer();
	if (text) data.setData('text/plain', text);
	data.items.add(file);
	const input = document.getElementById('chat-input');
	input.focus();
	input.dispatchEvent(new ClipboardEvent('paste',
		{clipboardData: data, bubbles: true, cancelable: true}));
}, spec);

const inTray = (page) => page.waitForSelector('#chat-tray-canvas:not([hidden])');
const pictures = (page) => page.evaluate(() => window.__hywtTest.room().chat.messages
	.filter((message) => message.picture).map(({picture}) => (picture === true || picture.broken
		? picture : {type: picture.type, width: picture.width, height: picture.height,
			bytes: picture.file.length, head: String.fromCharCode(...picture.file)})));
const got = async (page, count = 1) => {
	await page.waitForFunction((n) => window.__hywtTest.room().chat.messages
		.filter((message) => message.picture).length >= n, count);
	return pictures(page);
};
const errorSays = (page, words) => page.waitForFunction((wanted) => {
	const error = document.getElementById('chat-error');
	return !error.hidden && error.textContent === wanted;
}, words);

// A page's room connection: what it sends, and a welcome or a refusal of its own.
const wire = ({welcome = (message) => message} = {}) => {
	const line = {sent: [], sockets: [], up: () => true, down: false,
		prepare: (page) => page.routeWebSocket(/\/ws$/, (socket) => {
			if (line.down) {
				socket.close();
				return;
			}
			const onward = socket.connectToServer();
			line.sockets.push(socket);
			line.page = socket;
			socket.onMessage((message) => {
				if (typeof message === 'string') line.sent.push(message);
				if (line.up(message) !== false) onward.send(message);
			});
			onward.onMessage((message) => {
				if (typeof message === 'string' && JSON.parse(message).type === 'welcome') {
					socket.send(JSON.stringify(welcome(JSON.parse(message))));
				} else {
					socket.send(message);
				}
			});
		}),
		chats: () => line.sent.filter((message) => JSON.parse(message).type === 'chat'),
		refuse: () => line.page.send(JSON.stringify({type: 'error', reason: 'chat_too_fast'})),
		async drop(ms = 1500) {
			line.down = true;
			line.sockets.at(-1).close();
			await sleep(ms);
			line.down = false;
		},
	};
	return line;
};

scene('a paste sends nothing until Enter, and Remove empties the tray', async () => {
	const line = wire();
	const {ana, ben} = await pair({ana: {prepare: line.prepare}});
	await paste(ana.page);
	await inTray(ana.page);
	await sleep(300);
	assert.equal(line.chats().length, 0);
	assert.equal(await ana.page.getAttribute('#chat-tray-remove', 'aria-label'),
		'Remove the picture');
	await ana.page.click('#chat-tray-remove');
	await ana.page.waitForSelector('#chat-tray', {state: 'hidden'});
	assert.equal(await ana.page.evaluate(() => document.activeElement.id), 'chat-input');
	await paste(ana.page);
	await paste(ana.page, {width: 120, height: 90});
	await inTray(ana.page);
	await ana.page.press('#chat-input', 'Enter');
	const [sent] = await got(ben.page);
	assert.deepEqual([sent.width, sent.height], [120, 90], 'the later paste replaced it');
	await ana.page.waitForSelector('#chat-tray', {state: 'hidden'});
});

scene('text with a picture goes in alone, and text typed with one follows it', async () => {
	const {ana, ben} = await pair();
	await paste(ana.page, {text: 'from a document'});
	assert.equal(await ana.page.$eval('#chat-input', (box) => box.value), 'from a document');
	assert.ok(await ana.page.isHidden('#chat-tray'));
	await ana.page.fill('#chat-input', '');
	// Code keeps its fence, and one undo takes it off.
	await paste(ana.page, {text: 'const a = 1;\nconst b = 2;'});
	assert.match(await ana.page.$eval('#chat-input', (box) => box.value), /^```/);
	await ana.page.keyboard.press('Control+z');
	assert.equal(await ana.page.$eval('#chat-input', (box) => box.value),
		'const a = 1;\nconst b = 2;');
	await ana.page.fill('#chat-input', '');
	await paste(ana.page);
	await inTray(ana.page);
	// A command only runs, and the picture stays.
	await ana.page.fill('#chat-input', '/away');
	await ana.page.press('#chat-input', 'Enter');
	await ana.page.waitForFunction(() => window.__hywtTest.room().statusOf(
		window.__hywtTest.room().me) !== '');
	assert.ok(await ana.page.isVisible('#chat-tray-canvas'));
	await ana.page.fill('#chat-input', 'look at this');
	await ana.page.press('#chat-input', 'Enter');
	await got(ben.page);
	await ben.page.waitForFunction(() => window.__hywtTest.room().chat.messages.length >= 2);
	assert.deepEqual(await ben.page.evaluate(() => window.__hywtTest.room().chat.messages
		.filter((message) => !message.note).map((message) => message.text)),
	['Picture', 'look at this']);
});

scene('a 12 megapixel photo is shrunk within what a room of any size allows', async () => {
	const line = wire();
	const {ana, ben} = await pair({ana: {prepare: line.prepare}});
	for (const [index, present] of [2, 16, 64, 2].entries()) {
		await ana.page.evaluate((count) => {
			window.__hywtTest.room().chat.present = () => count;
		}, present);
		await paste(ana.page, {width: 4000, height: 3000, noise: true, kind: 'image/jpeg'});
		await inTray(ana.page);
		await ana.page.press('#chat-input', 'Enter');
		await got(ben.page, index + 1);
		const box = line.chats().at(-1);
		assert.ok(box.length * present <= 240000, `${box.length} x ${present}`);
	}
	const seen = await pictures(ben.page);
	assert.ok(seen.every((each) => Math.max(each.width, each.height) <= 800));
	// A vote and a close right after four in a row are taken.
	const id = await ana.page.evaluate(() => window.__hywtTest.room().chat.postPoll(
		{question: 'q', choices: ['a', 'b'], others: false}));
	await ana.page.waitForSelector('.chat-poll');
	await ana.page.locator('.chat-choice').first().click();
	await ana.page.click('.chat-poll-close');
	await ben.page.waitForFunction((poll) => {
		const message = window.__hywtTest.room().chat.pollOf(poll);
		return message && message.poll.closed && Object.keys(message.poll.votes).length === 1;
	}, id);
	assert.ok(await ana.page.isHidden('#chat-error'));
});

scene('nothing else in the file is sent, and a turned photo arrives upright', async () => {
	const {ana, ben} = await pair();
	await paste(ana.page, {width: 400, height: 200, kind: 'image/jpeg', exif: true});
	await inTray(ana.page);
	await ana.page.press('#chat-input', 'Enter');
	const [sent] = await got(ben.page);
	assert.deepEqual([sent.width, sent.height], [200, 400]);
	for (const held of ['Exif', 'EXIF', 'XMP', 'GPSLOCATION', 'http://ns.adobe.com']) {
		assert.ok(!sent.head.includes(held), held);
	}
	await paste(ana.page, {width: 20, height: 10, kind: 'image/jpeg', exif: true});
	await inTray(ana.page);
	await ana.page.press('#chat-input', 'Enter');
	const small = (await got(ben.page, 2))[1];
	assert.ok(!small.head.includes('GPSLOCATION'));
});

scene('a picture that cannot be read or is too large says so, and sends nothing', async () => {
	const line = wire();
	const {ana} = await pair({ana: {prepare: line.prepare}});
	const png = (width, height) => [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13,
		0x49, 0x48, 0x44, 0x52, 0, 0, width >> 8, width & 255, 0, 0, height >> 8, height & 255, 8,
		6, 0, 0, 0];
	const cases = [
		[{bytes: [...'<svg xmlns="http://www.w3.org/2000/svg"/>'].map((char) => char.charCodeAt(0)),
			kind: 'image/svg+xml'}, "That picture can't be read."],
		[{bytes: png(30, 30)}, "That picture can't be read."],
		[{size: 50 * 1024 * 1024 + 1}, 'That picture is too large.'],
		[{bytes: png(20000, 20000)}, 'That picture is too large.'],
	];
	for (const [spec, words] of cases) {
		await ana.page.evaluate(() => { window.__decoded = []; });
		await paste(ana.page, spec);
		await errorSays(ana.page, words);
		assert.ok(await ana.page.isHidden('#chat-tray'), words);
		if (words.includes('large')) assert.deepEqual(await ana.page.evaluate(() =>
			window.__decoded), []);
		await ana.page.fill('#chat-input', 'x');
		await ana.page.fill('#chat-input', '');
	}
	assert.equal(line.chats().length, 0);
});

scene('a canvas that reads back other pixels sends no picture', async () => {
	const line = wire();
	const {ana} = await pair({ana: {prepare: line.prepare, init: () => {
		const read = CanvasRenderingContext2D.prototype.getImageData;
		CanvasRenderingContext2D.prototype.getImageData = function (...args) {
			const data = read.apply(this, args);
			data.data[0] ^= 1;
			return data;
		};
	}}});
	await paste(ana.page);
	await errorSays(ana.page, "That picture can't be read.");
	assert.equal(line.chats().length, 0);
});

scene('with a server that takes no pictures, a paste of one does nothing, and polls work',
	async () => {
		const line = wire({welcome: ({pictures: _, ...message}) => message});
		const {ana, ben} = await pair({ana: {prepare: line.prepare}});
		await paste(ana.page);
		await sleep(500);
		assert.ok(await ana.page.isHidden('#chat-tray'));
		await ana.page.fill('#chat-input', '/poll');
		await ana.page.press('#chat-input', 'Enter');
		await ana.page.waitForSelector('#poll-dialog[open]');
		await ana.page.fill('#poll-question', 'q');
		await ana.page.fill('#poll-choices input >> nth=0', 'a');
		await ana.page.fill('#poll-choices input >> nth=1', 'b');
		await ana.page.click('#poll-post');
		await ben.page.waitForSelector('.chat-poll');
	});

scene('a refused picture is back in the tray, and the page does not send it again', async () => {
	const line = wire();
	const {ana} = await pair({ana: {prepare: line.prepare}});
	await paste(ana.page);
	await inTray(ana.page);
	line.up = (message) => JSON.parse(message).type !== 'chat';
	await ana.page.press('#chat-input', 'Enter');
	await ana.page.waitForSelector('#chat-tray', {state: 'hidden'});
	line.refuse();
	await inTray(ana.page);
	assert.match(await ana.page.textContent('#chat-error'), /too fast/);
	line.up = () => true;
	const before = line.chats().length;
	await sleep(1500);
	await line.drop();
	await ready(ana.page);
	await sleep(1000);
	assert.equal(line.chats().length, before);
});

const send = async (page, spec) => {
	await paste(page, spec);
	await inTray(page);
	await page.press('#chat-input', 'Enter');
};
const canvases = (page) => page.locator('.chat-canvas').count();
// Where every message stands in the list.
const places = (page) => page.$$eval('#chat-list .chat-line', (lines) => lines.map((line) => {
	const box = line.getBoundingClientRect();
	return [Math.round(box.top * 100), Math.round(box.height * 100)];
}));
const say = async (page, text) => {
	await page.fill('#chat-input', text);
	await page.press('#chat-input', 'Enter');
};

scene('a picture arrives covered, the sender too, and is decoded only when shown', async () => {
	const {ana, ben} = await pair();
	await send(ana.page);
	await ben.page.waitForSelector('.chat-cover');
	await ana.page.waitForSelector('.chat-cover');
	await say(ana.page, 'below');
	await ben.page.waitForFunction(() => document.querySelectorAll('.chat-line').length === 2);
	assert.equal(await ben.page.evaluate(() => window.__decoded.length), 0);
	assert.equal(await canvases(ben.page), 0);
	assert.equal(await ben.page.getAttribute('.chat-cover', 'aria-label'),
		'Picture · click to show, from Ana');
	assert.equal(await ben.page.textContent('.chat-cover'), 'Picture · click to show');
	assert.equal(await ben.page.locator('.chat-speak').count(), 1, 'none for the picture');
	const before = await places(ben.page);
	await ben.page.focus('.chat-cover');
	await ben.page.keyboard.press('Enter');
	await ben.page.waitForFunction(() => document.querySelector('.chat-canvas')?.width > 0);
	assert.equal(await ben.page.evaluate(() => document.activeElement.textContent), 'Hide');
	assert.equal(await ben.page.getAttribute('.chat-canvas', 'aria-label'), 'Picture from Ana');
	assert.equal(await ben.page.getAttribute('.chat-picture-hide', 'aria-label'),
		'Hide Ana\'s picture');
	assert.deepEqual(await places(ben.page), before);
	assert.equal(await canvases(ana.page), 0, 'only here');
	await ben.page.keyboard.press('Enter');
	assert.equal(await canvases(ben.page), 0);
	assert.equal(await ben.page.evaluate(() => document.activeElement.className), 'chat-cover');
	assert.deepEqual(await places(ben.page), before);
});

scene('a canvas goes when its picture is out of sight, and is drawn again as it comes back',
	async () => {
		const {ana, ben} = await pair();
		await send(ana.page);
		await ben.page.waitForSelector('.chat-cover');
		await ben.page.click('.chat-cover');
		await ben.page.waitForFunction(() => document.querySelector('.chat-canvas')?.width > 0);
		const height = await ben.page.$eval('.chat-picture', (node) => node.offsetHeight);
		for (let i = 0; i < 30; i++) {
			await ana.page.evaluate((n) => window.__hywtTest.room().chat.send(`line ${n}`), i);
			await sleep(60);
		}
		await ben.page.waitForFunction(() => !document.querySelector('.chat-canvas'));
		assert.equal(await ben.page.$eval('.chat-picture', (node) => node.offsetHeight), height);
		await ben.page.$eval('#chat-list', (list) => { list.scrollTop = 0; });
		await ben.page.waitForFunction(() => document.querySelector('.chat-canvas')?.width > 0);
		// The message leaving the list lets it go too.
		await ben.page.evaluate(() => {
			const chat = window.__hywtTest.room().chat;
			chat.messages = chat.messages.slice(1);
			chat.changed();
		});
		await ben.page.waitForFunction(() => !document.querySelector('.chat-picture'));
		assert.equal(await canvases(ben.page), 0);
	});

scene('the smallest and thinnest pictures have a whole cover, and show and hide', async () => {
	const {ana, ben} = await pair();
	await send(ana.page, {width: 1, height: 1});
	await send(ana.page, {width: 4, height: 800});
	await ben.page.waitForFunction(() => document.querySelectorAll('.chat-cover').length === 2);
	for (const cover of await ben.page.$$('.chat-cover')) {
		const size = await cover.evaluate((node) => [node.offsetWidth, node.offsetHeight,
			node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight]);
		assert.ok(size[0] >= 180 && size[1] >= 64 && size[2], String(size));
	}
	await ben.page.click('.chat-cover >> nth=0');
	await ben.page.waitForFunction(() => document.querySelector('.chat-canvas')?.width > 0);
	await ben.page.click('.chat-picture-hide.on');
	assert.equal(await canvases(ben.page), 0);
});

scene('after a reload a picture is not kept, and none is in storage', async () => {
	const {ana, ben, code} = await pair();
	await send(ana.page);
	await ben.page.waitForSelector('.chat-cover');
	const storage = await ben.context.storageState();
	const kept = await ben.page.evaluate(() => JSON.stringify([{...localStorage},
		{...sessionStorage}]));
	assert.ok(!/255,216|82,73,70,70|RIFF/.test(kept));
	await ben.page.click('#room-leave');
	const again = await visit({hash: code, storage});
	await again.page.waitForSelector('.chat-picture-words');
	assert.equal(await again.page.textContent('.chat-picture-words'),
		'Picture, not kept after a reload.');
});

scene('bytes that are not as they say are never decoded', async () => {
	const {ana, ben} = await pair();
	await ana.page.evaluate(() => {
		const chat = window.__hywtTest.room().chat;
		chat.sendPicture({type: 2, width: 900, height: 900, color: [1, 2, 3],
			file: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)});
	});
	await ben.page.waitForSelector('.chat-picture-words');
	assert.equal(await ben.page.textContent('.chat-picture-words'),
		"This picture can't be shown.");
	assert.equal(await ben.page.evaluate(() => window.__decoded.length), 0);
});

scene('a picture sent again after a resume makes no sound and is not announced', async () => {
	const line = wire();
	const {ana, ben} = await pair({ben: {prepare: line.prepare}});
	await ben.page.evaluate(() => {
		window.__heard = 0;
		window.__hywtTest.room().chat.onHeard = () => { window.__heard++; };
	});
	await line.drop();
	await send(ana.page);
	await ready(ben.page);
	await ben.page.waitForSelector('.chat-cover');
	await sleep(300);
	assert.equal(await ben.page.evaluate(() => window.__heard), 0);
	assert.deepEqual(await ben.page.$$eval('#chat-said p', (nodes) => nodes.map((node) =>
		node.textContent)), []);
	await say(ana.page, 'after');
	await ben.page.waitForFunction(() => document.getElementById('chat-list').textContent
		.includes('after'));
	assert.equal(await ben.page.evaluate(() => window.__heard), 1);
});

scene('a new picture is one unread, a toast, and said once', async () => {
	const {ana, ben} = await pair();
	await ben.page.click('#room-people-toggle');
	await send(ana.page);
	await ben.page.waitForSelector('#toasts .toast:has-text("Ana: Picture")');
	assert.equal(await ben.page.textContent('#room-chat-unread'), '1');
	assert.deepEqual(await ben.page.$$eval('#chat-said p', (nodes) => nodes.map((node) =>
		node.textContent)), ['Ana sent a picture']);
});

scene('showing and hiding never scroll the list, with Hide or the cover out of view', async () => {
	const {ana, ben} = await pair();
	await send(ana.page, {width: 600, height: 800});
	await ben.page.waitForSelector('.chat-cover');
	await say(ana.page, 'below');
	await ben.page.waitForFunction(() => document.querySelectorAll('.chat-line').length === 2);
	await ben.page.setViewportSize({width: 1280, height: 500});
	// The top of the list, so that Hide, under a tall picture, is out of view. A press by script,
	// since a click by the mouse would scroll to what it presses.
	const press = (selector) => ben.page.evaluate(async (what) => {
		const list = document.getElementById('chat-list');
		list.scrollTop = 0;
		await new Promise((resolve) => setTimeout(resolve, 100));
		document.querySelector(what).click();
		await new Promise((resolve) => setTimeout(resolve, 300));
		return list.scrollTop;
	}, selector);
	// The smaller window takes the list to its end a frame later: only then to the top.
	await ben.page.waitForFunction(() => {
		const list = document.getElementById('chat-list');
		return list.scrollTop > 0 && list.scrollHeight - list.scrollTop - list.clientHeight < 2;
	});
	await ben.page.$eval('#chat-list', (list) => new Promise((done) => {
		list.addEventListener('scroll', done, {once: true});
		list.scrollTop = 0;
	}));
	assert.ok(await ben.page.$eval('.chat-picture-hide', (node) => node.getBoundingClientRect()
		.bottom > document.getElementById('chat-list').getBoundingClientRect().bottom));
	assert.equal(await press('.chat-cover'), 0, 'showing');
	await ben.page.waitForFunction(() => document.querySelector('.chat-canvas')?.width > 0);
	assert.equal(await press('.chat-picture-hide'), 0, 'hiding');
});

scene('an error about a picture goes once a good one is in the tray, and once it is sent',
	async () => {
		const {ana, ben} = await pair();
		await paste(ana.page, {bytes: [1, 2, 3]});
		await errorSays(ana.page, "That picture can't be read.");
		await paste(ana.page);
		await inTray(ana.page);
		assert.ok(await ana.page.isHidden('#chat-error'), 'in the tray');
		await ana.page.evaluate(() => {
			const error = document.getElementById('chat-error');
			error.textContent = 'stale';
			error.hidden = false;
		});
		await ana.page.press('#chat-input', 'Enter');
		await got(ben.page);
		assert.ok(await ana.page.isHidden('#chat-error'), 'sent');
	});

scene('a picture that will not decode leaves the focus on its place, and is decoded once',
	async () => {
		const {ana, ben} = await pair();
		await send(ana.page);
		await ben.page.waitForSelector('.chat-cover');
		await ben.page.click('.chat-cover');
		await ben.page.waitForFunction(() => document.querySelector('.chat-canvas')?.width > 0);
		await sleep(300);
		assert.equal(await ben.page.evaluate(() => window.__decoded.length), 1);
		// A frame header and nothing to decode.
		await ana.page.evaluate(() => window.__hywtTest.room().chat.sendPicture({type: 2,
			width: 40, height: 30, color: [1, 2, 3], file: Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0,
				11, 8, 0, 30, 0, 40, 1, 1, 17, 0, 0xff, 0xd9)}));
		await ben.page.waitForFunction(() => document.querySelectorAll('.chat-cover').length === 2);
		await ben.page.click('.chat-cover >> nth=1');
		await ben.page.waitForSelector('.chat-picture-words');
		assert.equal(await ben.page.evaluate(() => document.activeElement.className),
			'chat-picture');
	});

scene('a shown picture stays shown through a rejoin', async () => {
	const {ana, ben} = await pair();
	await send(ana.page);
	await ben.page.waitForSelector('.chat-cover');
	await ben.page.click('.chat-cover');
	await ben.page.waitForFunction(() => document.querySelector('.chat-canvas')?.width > 0);
	await ben.page.evaluate(() => {
		const room = window.__hywtTest.room();
		window.__old = document.querySelector('.chat-picture');
		room.chat.begin(room.code, false);
	});
	await ben.page.waitForFunction(() => !window.__old.isConnected);
	await ben.page.waitForFunction(() => document.querySelector('.chat-canvas')?.width > 0);
	assert.equal(await ben.page.isVisible('.chat-cover'), false);
	assert.equal(await ben.page.evaluate(() => document.activeElement.textContent), 'Hide');
});
