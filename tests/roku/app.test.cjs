// The Roku app, whole: the package a Roku would install (tv/roku/app), run in the simulator
// and worked with the remote alone, in rooms that real pages made through the real server.
// A room's code is typed on the app's grid, and where the app says its player reads the
// share, ffmpeg reads it.
//
// The simulator is not a Roku and ffmpeg is not Roku's player: whether a Roku plays the
// stream, and how fast it runs any of this, only a Roku says.
// Run with `node --test tests/roku/app.test.cjs`.
const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {after, afterEach, before, test} = require('node:test');
const {promisify} = require('node:util');
const {
	closeAll, create, fakeTabWithSound, join, launch, person, sleep, startServer,
} = require('../web/e2e/helpers.cjs');
const {door, until} = require('./helpers.cjs');
const roku = require('./app.cjs');

const exec = promisify(execFile);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-roku-app-test-'));
let server, browser;
const open = [];
before(async () => {
	[server, browser] = await Promise.all([startServer(), launch(), roku.pack()]);
});
afterEach(async () => {
	for (const thing of open.splice(0).reverse()) await thing.close();
});
after(async () => {
	fs.rmSync(dir, {recursive: true, force: true});
	await closeAll(browser, server);
});

// Stands in for the browser's picker with a small moving picture that has no sound.
const smallTab = () => {
	navigator.mediaDevices.getDisplayMedia = async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 640;
		canvas.height = 360;
		const pen = canvas.getContext('2d');
		let step = 0;
		setInterval(() => {
			pen.fillStyle = `hsl(${step % 360} 70% 40%)`;
			pen.fillRect(0, 0, canvas.width, canvas.height);
			pen.fillStyle = '#fff';
			pen.fillRect((step * 5) % 600, 150, 40, 40);
			step++;
		}, 33);
		return new MediaStream([canvas.captureStream(30).getVideoTracks()[0]]);
	};
};

const visit = async (options = {}) => {
	const one = await person(browser, server.url + (options.hash ? `#${options.hash}` : ''),
		{init: options.init || fakeTabWithSound});
	open.push(one);
	return one;
};
const app = async () => {
	const one = await roku.launch({site: server.url});
	open.push(one);
	return one;
};
// The names of the others in the page's room.
const others = (page) => page.evaluate(() => window.__hywtTest.room().others()
	.map((member) => member.name));
// Reads `seconds` of the stream at `address` as a player would. Gives what it holds.
const read = async (address, name, seconds = 3) => {
	const file = path.join(dir, `${name}.mkv`);
	await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-analyzeduration', '500000',
		'-i', address, '-t', String(seconds), '-c', 'copy', file], {timeout: 30000});
	const {streams} = JSON.parse((await exec('ffprobe', ['-v', 'error', '-of', 'json',
		'-show_streams', '-count_packets', file])).stdout);
	const video = streams.find((stream) => stream.codec_type === 'video');
	const audio = streams.find((stream) => stream.codec_type === 'audio');
	await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-xerror', '-i', file, '-f', 'null',
		'-'], {timeout: 30000});
	return {codec: video.codec_name, width: video.width, height: video.height,
		pictures: Number(video.nb_read_packets), sound: audio ? audio.codec_name : '',
		sounds: audio ? Number(audio.nb_read_packets) : 0};
};
// The address the app plays once its room shows a share, which is the large picture's.
const PLAYS = /^told view=room reason= shares=(\d) showing=(\d) size=(\d+)x(\d+) address=(http\S+)$/;

test('a code typed on the grid joins the room, and the share plays from the app', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	const tv = await app();
	await tv.code(code);
	await tv.key('Select');
	await tv.heard(/^told view=joining/);
	await tv.heard(/^told view=room reason= shares=1 showing=1 /);
	const [, , , width, height, address] = await tv.heard(PLAYS, 40000);
	assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/live-\d+\.mkv$/);
	// The player is started on that address, and on no other before it: the small picture
	// that comes first is not played for the moment it would last.
	await tv.heard(/^play /);
	assert.deepEqual(tv.lines.filter((line) => line.startsWith('play ')), [`play ${address}`]);
	assert.deepEqual([width, height], ['1280', '720']);
	const got = await read(address, 'typed');
	assert.deepEqual([got.codec, got.width, got.height, got.sound], ['h264', 1280, 720, 'opus']);
	assert.ok(got.pictures > 60 && got.sounds > 120, JSON.stringify(got));
	// To the room it is someone called Roku, and Back takes it out again.
	assert.deepEqual(await others(ana.page), ['Roku']);
	await tv.key('Back');
	await until(async () => !(await others(ana.page)).length, 5000, 'the Roku to leave');
	await tv.heard(/^told view=idle/);
});

test('a code no room has says so, and one too short is not tried', async () => {
	const tv = await app();
	for (const char of 'ABCD') await tv.key(`Lit_${char}`);
	await tv.key('Play');
	assert.ok(await tv.quiet(/^told view=joining/, 1500), 'four letters were tried');
	// A letter a code never holds is not typed, so this is ABCDE.
	for (const char of 'oE') await tv.key(`Lit_${char}`);
	await tv.key('Play');
	await tv.heard(/^told view=refused reason=room_not_found /);
});

test('a room with a password asks for it, and joins with it', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.evaluate(() => window.__hywtTest.room().setPassword('k7m4q'));
	await until(() => ana.page.evaluate(() => window.__hywtTest.room().locked), 5000, 'the lock');
	await ana.page.click('#tool-screen');
	const tv = await app();
	for (const char of code) await tv.key(`Lit_${char}`);
	await tv.key('Play');
	await tv.heard(/^told view=refused reason=password_required /);
	// Roku's own keyboard comes up. Its letters are typed as a phone types them, and Join is
	// under its four rows.
	const answer = async (word) => {
		await sleep(800);
		for (const char of word) await tv.key(`Lit_${char}`);
		for (let i = 0; i < 4; i++) await tv.key('Down');
		await tv.key('Select');
	};
	await answer('k7m4x');
	await tv.heard(/^told view=refused reason=wrong_password /, 90000);
	await answer('k7m4q');
	await tv.heard(/^told view=room /, 90000);
	const [, , , , , address] = await tv.heard(PLAYS, 40000);
	const got = await read(address, 'password');
	assert.ok(got.pictures > 60, JSON.stringify(got));
	assert.deepEqual(await others(ana.page), ['Roku']);
});

test('with two screens shared, Right shows the other, and the one left plays when that ends', async () => {
	// Ana's screen is large and has sound. Ben's is small and has none.
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: smallTab});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await ben.page.click('#tool-screen');
	await until(() => ana.page.evaluate(() => window.__hywtTest.room().streams.watchers.size), 10000,
		'Ben\'s share');
	const tv = await app();
	for (const char of code) await tv.key(`Lit_${char}`);
	await tv.key('Play');
	const first = await tv.heard(PLAYS, 60000);
	assert.deepEqual([first[1], first[2]], ['2', '1']);
	const large = first[3] === '1280';
	assert.deepEqual([first[3], first[4]], large ? ['1280', '720'] : ['640', '360']);
	await tv.key('Right');
	const second = await tv.heard(/^told view=room reason= shares=2 showing=2 size=(\d+)x(\d+) address=(http\S+)$/, 40000);
	assert.deepEqual([second[1], second[2]], large ? ['640', '360'] : ['1280', '720']);
	assert.notEqual(second[3], first[5]);
	const other = await read(second[3], 'second');
	assert.deepEqual([other.width, other.height, other.sound], large ? [640, 360, ''] : [1280, 720, 'opus']);
	assert.ok(other.pictures > 60, JSON.stringify(other));
	// The first share's address is the server's no more.
	await assert.rejects(read(first[5], 'gone', 1));
	// Whoever is shown stops sharing, and the other's screen plays by itself.
	await (large ? ben : ana).page.click('#tool-screen');
	const third = await tv.heard(/^told view=room reason= shares=1 showing=1 size=(\d+)x(\d+) address=(http\S+)$/, 40000);
	assert.deepEqual([third[1], third[2]], [first[3], first[4]]);
	assert.ok((await read(third[3], 'third')).pictures > 60);
});

test('a share that ends leaves the room on the screen, and the next share plays', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const tv = await app();
	for (const char of code) await tv.key(`Lit_${char}`);
	await tv.key('Play');
	await tv.heard(/^told view=room reason= shares=0 showing=0 /);
	await ana.page.click('#tool-screen');
	const [, , , , , address] = await tv.heard(PLAYS, 40000);
	assert.ok((await read(address, 'before')).pictures > 60);
	await ana.page.click('#tool-screen');
	await tv.heard(/^told view=room reason= shares=0 showing=0 size=0x0 address=$/);
	await ana.page.click('#tool-screen');
	const [, , , , , again] = await tv.heard(PLAYS, 40000);
	assert.notEqual(again, address);
	assert.ok((await read(again, 'after')).pictures > 60);
});

test('with the server out of reach the app keeps playing, says so, and carries on after', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	await ana.page.click('#tool-screen');
	// The app finds the site, and through it the server, behind a door that can be shut.
	const way = await door(Number(new URL(server.url).port));
	open.push(way);
	const tv = await roku.launch({site: way.url});
	open.push(tv);
	await tv.code(code);
	await tv.key('Select');
	const [, , , , , address] = await tv.heard(PLAYS, 40000);
	await tv.heard(/^play /);

	way.shut(true);
	const [away] = await tv.heard(/^told view=room .* away$/, 5000);
	assert.ok(away.includes(` address=${address} `), away);
	// The share comes from Ana's page, not through the server, so it plays on.
	const got = await read(address, 'away');
	assert.ok(got.pictures > 60 && got.sounds > 120, JSON.stringify(got));
	assert.ok(await tv.quiet(/^told view=(closed|refused|idle)/, 500), 'the room was given up');

	way.shut(false);
	const [back] = await tv.heard(/^told view=room .*\S(?<! away)$/, 10000);
	assert.ok(back.endsWith(` address=${address}`), back);
	// The same place, and the same program: the player was never started again.
	assert.deepEqual(tv.lines.filter((line) => line.startsWith('play ')), [`play ${address}`]);
	assert.deepEqual(await others(ana.page), ['Roku']);
	const after = await read(address, 'back');
	assert.ok(after.pictures > 60, JSON.stringify(after));
});

test('kicked by the room\'s owner, the app is back at the code and says why', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const tv = await app();
	for (const char of code) await tv.key(`Lit_${char}`);
	await tv.key('Play');
	await tv.heard(/^told view=room /);
	await until(async () => (await others(ana.page)).length, 5000, 'the Roku');
	await ana.page.click('[aria-label="Kick Roku from the room"]');
	await ana.page.click('#kick-save');
	await tv.heard(/^told view=closed reason=kicked /);
});

test('a server that takes sockets from its own site alone takes the app\'s', async () => {
	// On the machine the site runs on, the server turns away a socket whose Origin is not the
	// site's (HYWT_ALLOWED_ORIGINS). The app states the site's, as it is the site's own.
	const port = await new Promise((resolve) => {
		const probe = net.createServer();
		probe.listen(0, '127.0.0.1', () => {
			const found = probe.address().port;
			probe.close(() => resolve(found));
		});
	});
	const strict = await startServer({HYWT_PORT: String(port),
		HYWT_ALLOWED_ORIGINS: `http://127.0.0.1:${port}`});
	open.push({close: () => strict.stop()});
	const bare = await new Promise((resolve) => {
		const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
		socket.onopen = () => resolve('taken');
		socket.onerror = () => resolve('turned away');
	});
	assert.equal(bare, 'turned away');
	const ana = await person(browser, strict.url, {init: fakeTabWithSound});
	open.push(ana);
	const code = await create(ana.page, 'Ana');
	const tv = await roku.launch({site: strict.url});
	open.push(tv);
	for (const char of code) await tv.key(`Lit_${char}`);
	await tv.key('Play');
	await tv.heard(/^told view=room /);
	assert.deepEqual(await others(ana.page), ['Roku']);
});

test('Test this Roku measures it and gives its player the test clip', async () => {
	const tv = await app();
	// The button is under the grid's last two columns.
	for (const name of ['Down', 'Down', 'Down', 'Down', 'Right', 'Select']) await tv.key(name);
	await tv.heard(/^test started$/);
	// The simulator's player plays nothing, so the clip is tried with its sound and then
	// without, and ffmpeg reads each where the player would.
	const [, first] = await tv.heard(/^play (http\S+)$/, 90000);
	const loud = await read(first, 'clip', 5);
	assert.deepEqual([loud.codec, loud.width, loud.height, loud.sound], ['h264', 1280, 720, 'opus']);
	// Five seconds of a clip that lasts four: it goes round without a break.
	assert.ok(loud.pictures > 130 && loud.sounds > 220, JSON.stringify(loud));
	const [, second] = await tv.heard(/^play (http\S+)$/, 30000);
	assert.notEqual(second, first);
	const silent = await read(second, 'silent', 3);
	assert.deepEqual([silent.codec, silent.sound], ['h264', '']);
	assert.ok(silent.pictures > 70, JSON.stringify(silent));
	await tv.heard(/^test done$/, 40000);
	const lines = tv.lines.filter((line) => line.startsWith('test: ')).map((line) => line.slice(6));
	assert.equal(lines.length, 9, lines.join('\n'));
	assert.ok(!lines.some((line) => line.includes('failed')), lines.join('\n'));
	assert.match(lines[0], /^Roku \S+ \(.+\), OS \d+\.\d+\.\d+, showing /);
	assert.match(lines[3], /^Keys for a connection: a key pair \d+\.\d s, a shared secret \d+\.\d s, a signature checked \d+\.\d s\.$/);
	assert.match(lines[4], /^A room's password: about \d+\.\d s to join\.$/);
	assert.match(lines[5], /^Opening a stream: \d+ kilobits a second\. A checked piece: \d+ ms\. Roku's own GCM: (yes|no)\.$/);
	assert.match(lines[6], /^The site: page read in \d+\.\d s, and the server took the socket in \d+\.\d s\.$/);
	assert.match(lines[7], /^Roku's player, picture and sound: still \w+ after 1\d\.\d s\.$/);
	assert.match(lines[8], /^Roku's player, picture alone: still \w+ after 1\d\.\d s\.$/);
	// Back leaves the test, and the app joins a room as before.
	await tv.key('Back');
	for (const char of 'ABCDE') await tv.key(`Lit_${char}`);
	await tv.key('Play');
	await tv.heard(/^told view=refused reason=room_not_found /);
});
