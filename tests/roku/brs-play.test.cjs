// From a real page's share to a player, through the Roku app's own code (`tv/roku/app/lib`,
// run in the simulator): the app joins the room, takes the share, makes it a live Matroska
// stream (feed.brs), and serves it on its own machine (serve.brs), where Roku's player would
// read it. Here ffmpeg reads it in the player's place.
//
// ffmpeg is not Roku's player, and the simulator is not a Roku. Whether a Roku plays this, and
// how far behind, only a Roku says.
// Run with `node --test tests/roku/brs-play.test.cjs`.
const assert = require('node:assert/strict');
const {execFile, spawn} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {after, afterEach, before, test} = require('node:test');
const {promisify} = require('node:util');
const {
	closeAll, create, fakeTabWithSound, launch, person, sleep, startServer,
} = require('../web/e2e/helpers.cjs');
const {until} = require('./helpers.cjs');
const {start} = require('./brs.cjs');
const {room} = require('./brs-room.cjs');

const exec = promisify(execFile);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-roku-play-'));
let server, browser;
const open = [], readers = new Set(), scripts = new Set();
before(async () => {
	[server, browser] = await Promise.all([startServer(), launch()]);
});
afterEach(async () => {
	// A test that failed may have left a read going.
	for (const reader of readers) reader.kill('SIGKILL');
	for (const script of scripts) await script.stop();
	scripts.clear();
	for (const thing of open.splice(0)) await (thing.close ? thing.close() : thing.leave());
});
after(async () => {
	fs.rmSync(dir, {recursive: true, force: true});
	await closeAll(browser, server);
});

// A page that shares a moving picture with a tone, and a Roku that plays it. Gives the
// address the player is to read once the stream has settled on a size.
const playing = async () => {
	const ana = await person(browser, server.url, {init: fakeTabWithSound});
	open.push(ana);
	const code = await create(ana.page, 'Ana');
	const roku = await room({url: `${server.url.replace('http', 'ws')}ws`, name: 'Roku'});
	open.push(roku);
	const welcome = await roku.join(code);
	await ana.page.click('#tool-screen');
	const watch = roku.watch(welcome.owner, 'screen', {play: true});
	await until(() => watch.programs.length, 60000, 'a program');
	// The full picture may begin another program a moment after the small one's.
	await until(() => Date.now() - watch.programs.at(-1).at > 2500, 20000, 'the last program');
	return {ana, roku, watch, address: watch.programs.at(-1).address};
};
const probe = async (args) => JSON.parse((await exec('ffprobe', ['-v', 'error', '-of', 'json',
	...args], {maxBuffer: 1 << 28})).stdout);
// Reads the address as a player would, into a file: for `seconds` of the stream, or to its
// end. Fails if the read is not over in `within` ms.
const record = (address, name, seconds, within = 30000) => new Promise((resolve, reject) => {
	const file = path.join(dir, `${name}.mkv`);
	const started = Date.now();
	const reader = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-analyzeduration',
		'500000', '-i', address, ...(seconds ? ['-t', String(seconds)] : []), '-c', 'copy', file],
	{stdio: 'ignore'});
	readers.add(reader);
	const timer = setTimeout(() => {
		reader.kill('SIGKILL');
		reject(new Error(`the read of ${name} was not over in ${within} ms`));
	}, within);
	reader.on('error', reject);
	reader.on('close', (code) => {
		clearTimeout(timer);
		readers.delete(reader);
		if (code === 0) resolve({file, took: Date.now() - started});
		else reject(new Error(`the read of ${name} failed (${code})`));
	});
});
// What comes of asking the Roku's server for `path`: its answer's status and how much came
// with it. An answer that is not over in three seconds is a stream (`size` -1).
const ask = (address, path, options = {}) => new Promise((resolve, reject) => {
	const request = http.request(new URL(path, address), options, (response) => {
		let size = 0;
		const timer = setTimeout(() => {
			request.destroy();
			resolve({status: response.statusCode, size: -1});
		}, 3000);
		response.on('data', (chunk) => { size += chunk.length; });
		response.on('end', () => {
			clearTimeout(timer);
			resolve({status: response.statusCode, size});
		});
	});
	request.on('error', reject);
	request.end();
});

test('a player reads a share from the Roku itself, picture and sound, as it happens', async () => {
	const {roku, watch, address} = await playing();
	assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/live-\d+\.mkv$/);
	const {file, took} = await record(address, 'live', 4);
	// Four seconds of the stream took about four seconds to come: it is what is live, and not
	// what was kept.
	assert.ok(took > 3000 && took < 9000, `four seconds came in ${took} ms`);

	const {streams} = await probe(['-show_streams', file]);
	const video = streams.find((stream) => stream.codec_type === 'video');
	const audio = streams.find((stream) => stream.codec_type === 'audio');
	assert.deepEqual([video.codec_name, video.width, video.height], ['h264', 1280, 720]);
	assert.deepEqual([audio.codec_name, audio.sample_rate, audio.channels], ['opus', '48000', 2]);

	const {packets} = await probe(['-show_packets', file]);
	const pictures = packets.filter((packet) => packet.codec_type === 'video');
	const sounds = packets.filter((packet) => packet.codec_type === 'audio');
	// It starts at a keyframe, and the pictures keep the page's pace.
	assert.ok(pictures[0].flags.startsWith('K'));
	assert.ok(pictures.length > 80, `${pictures.length} pictures in four seconds`);
	// The tone never stops, so a packet of sound follows the last every 20 ms.
	assert.ok(sounds.length > 180, `${sounds.length} packets of sound in four seconds`);
	const gaps = sounds.slice(1).map((sound, n) => sound.pts - sounds[n].pts);
	assert.ok(gaps.every((gap) => gap >= 19 && gap <= 21), `gaps of ${[...new Set(gaps)]} ms`);
	// Picture and sound are of the same time, as they are written.
	let apart = 0, heard = sounds[0].pts;
	for (const packet of packets) {
		if (packet.codec_type === 'audio') heard = packet.pts;
		else if (packet.pts > pictures[0].pts + 500) apart = Math.max(apart, Math.abs(packet.pts - heard));
	}
	assert.ok(apart < 400, `picture and sound ${apart} ms apart`);

	// Every picture decodes.
	const decoded = await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-xerror', '-i', file,
		'-f', 'null', '-']);
	assert.equal(decoded.stderr, '');
	await roku.report();
	assert.equal(watch.feed.waiting, 0);
	assert.equal(watch.counts.unopened, 0);
	assert.ok(!roku.misread, 'the stamps');
});

test("the Roku's server gives a player the program that is on, and nothing else", async () => {
	const {watch, address} = await playing();
	const {program} = watch.programs.at(-1);
	assert.deepEqual(await ask(address, `/live-${program + 1}.mkv`), {status: 404, size: 0});
	assert.deepEqual(await ask(address, `/live-${program - 1}.mkv`), {status: 404, size: 0});
	assert.equal((await ask(address, '/')).status, 404);
	assert.equal((await ask(address, `/live-${program}.mkv`, {method: 'POST'})).status, 404);
	// A player that asks for the stream from partway in has lost its place in it.
	assert.equal((await ask(address, `/live-${program}.mkv`, {headers: {Range: 'bytes=4096-'}})).status,
		416);
	// One that only asks what is there is told, and sent nothing.
	assert.deepEqual(await ask(address, `/live-${program}.mkv`, {method: 'HEAD'}), {status: 200, size: 0});
	// It is on this machine's own address alone.
	assert.equal(new URL(address).hostname, '127.0.0.1');
	// After all that, the stream is still there to read.
	const {file} = await record(address, 'after', 1);
	assert.ok((await probe(['-show_packets', file])).packets.length > 40);
});

test('a share that ends ends what the player reads', async () => {
	const {ana, address} = await playing();
	const reading = record(address, 'ended', 0, 15000);
	reading.catch(() => {});
	await sleep(2000);
	await ana.page.click('#tool-screen');
	// The player's read ends by itself, with what it read whole.
	const {file} = await reading;
	const {packets} = await probe(['-show_packets', file]);
	assert.ok(packets.filter((packet) => packet.codec_type === 'video').length > 30);
	const decoded = await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-xerror', '-i', file,
		'-f', 'null', '-']);
	assert.equal(decoded.stderr, '');
});

// Everything the Roku's server sends for an address, to the end of its answer.
const whole = (address, within) => new Promise((resolve, reject) => {
	const parts = [];
	const request = http.get(address, (response) => {
		response.on('data', (chunk) => parts.push(chunk));
		response.on('end', () => resolve(Buffer.concat(parts)));
		response.on('error', reject);
	});
	request.setTimeout(within, () => {
		request.destroy(new Error(`the answer stopped for ${within} ms, ${Buffer.concat(parts).length} bytes in`));
	});
	request.on('error', reject);
});

test('a picture larger than a socket takes at once reaches the player whole', async () => {
	// The server alone, with no room: a first picture of a sharp 1080p share is hundreds of
	// kilobytes, and a socket that is handed that much at once may take none of it.
	const sizes = [400000, 1000, 131072, 40];
	const script = start('serve', {sizes, within: 20000});
	scripts.add(script);
	const {address} = await script.next();
	const started = Date.now();
	const got = await whole(address, 5000);
	const pictures = sizes.map((size) => Buffer.from(Array.from({length: size}, (_, at) => at & 255)));
	const sent = Buffer.concat([Buffer.from('head'), ...pictures]);
	assert.equal(got.length, sent.length);
	assert.ok(got.equals(sent), 'the bytes, in their order');
	assert.ok(Date.now() - started < 3000, `it took ${Date.now() - started} ms`);
	assert.deepEqual(await script.next(), {done: true});
});
