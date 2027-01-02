// A Roku in a real room: it joins through the real server, is handed the room's keys by a real
// page, and takes that page's screen share over a connection of its own making. The stand-in
// (`tv/roku/ref`, stream.test.cjs) and the app's own BrightScript (`tv/roku/app/lib`,
// brs-stream.test.cjs) are held to the same tests.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {after, afterEach, before, test} = require('node:test');
const {
	closeAll, create, fakeTabWithSound, join, launch, person, sleep, startServer, watches,
} = require('../web/e2e/helpers.cjs');
const helpers = require('./helpers.cjs');

// `make({url, name, onStream})` gives a Roku's place in a room, as the stand-in's `Room` is
// one. `patience` is how many times longer than the stand-in it may take over anything.
module.exports = (make, {patience = 1} = {}) => {
let server, browser;
const open = [];
const until = (check, ms, what) => helpers.until(check, ms * patience, what);
before(async () => {
	[server, browser] = await Promise.all([startServer(), launch()]);
});
afterEach(async () => {
	for (const thing of open.splice(0)) await (thing.close ? thing.close() : thing.leave());
});
after(() => closeAll(browser, server));

const visit = async (options = {}) => {
	const visitor = await person(browser, options.hash ? `${server.url}#${options.hash}`
		: server.url, options);
	open.push(visitor);
	return visitor;
};
// A stand-in in room `code`, and what its watch of each stream has brought.
const roku = async (code, password, options = {}) => {
	const streams = [], room = await make({url: `${server.url.replace('http', 'ws')}ws`,
		name: 'Roku', onStream: (sharer, kind, on) => streams.push({sharer, kind, on})});
	open.push(room);
	const welcome = await room.join(code, password);
	const take = (sharer, kind = 'screen') => {
		const got = {configs: [], pictures: [], sounds: []};
		got.watch = room.watch(sharer, kind, {...options,
			onConfig: (layer, config) => got.configs.push({layer, config}),
			onPicture: (picture) => got.pictures.push(picture),
			onSound: (sound) => got.sounds.push(sound)});
		return got;
	};
	return {room, welcome, streams, take};
};
// The NAL unit types in an Annex B picture.
const units = (data) => {
	const types = [];
	for (let i = 0; i + 3 < data.length; i++) {
		if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) types.push(data[i + 3] & 31);
	}
	return types;
};
// What ffprobe makes of pictures written out as an H.264 stream.
const probe = (pictures) => {
	const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'roku-')), 'stream.h264');
	fs.writeFileSync(file, Buffer.concat(pictures.map((picture) => picture.data)));
	const out = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0',
		'-show_entries', 'stream=codec_name,width,height,nb_read_frames', '-of', 'json', file]);
	fs.rmSync(path.dirname(file), {recursive: true});
	return JSON.parse(out).streams[0];
};

test('a Roku joins a room and takes a screen share', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const {room, welcome, streams, take} = await roku(code);
	assert.equal(welcome.members.find((member) => member.id === room.me).tv, true);
	await until(() => room.current, 5000, 'the keys');

	await ana.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	assert.deepEqual(streams[0], {sharer: welcome.owner, kind: 'screen', on: true});
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 90 && got.sounds.length > 20, 20000, 'the stream');

	// It came direct, on a connection the stand-in made, and opened with the room's keys.
	assert.equal(got.watch.state, 'live');
	assert.equal(got.watch.source, welcome.owner);
	assert.equal(got.watch.counts.unopened, 0);
	// Where the test can tell (brs-room.cjs), every stamp was read as the sharer wrote it.
	assert.ok(!room.misread, 'the stamps');
	const {config} = got.configs[0];
	assert.match(config.video.codec, /^avc1\./);
	assert.equal(config.audio.codec, 'opus');

	// The first picture is a keyframe with its parameter sets, and the stream is one a decoder
	// plays from there.
	assert.equal(got.pictures[0].key, true);
	assert.ok([7, 8, 5].every((type) => units(got.pictures[0].data).includes(type)));
	// A change of layer starts again at that layer's last keyframe, a little back in time.
	// Within a layer the pictures come in order.
	const layer = got.pictures[got.pictures.length - 1].layer;
	const run = got.pictures.slice(got.pictures.findLastIndex((picture) => picture.layer !== layer)
		+ 1);
	assert.equal(run[0].key, true);
	assert.ok(run.every((picture, i) => !i || picture.stamp > run[i - 1].stamp), 'in order');
	const seen = probe(run);
	assert.equal(seen.codec_name, 'h264');
	assert.equal(Number(seen.nb_read_frames), run.length);

	// The page counts the Roku as a viewer like any other, and still shares.
	assert.equal(await ana.page.evaluate(() =>
		window.__hywtTest.room().streams.shares.get('screen').stats.viewers), 1);
	await sleep(500);
	assert.deepEqual(ana.errors, []);
});

test('a Roku takes the full picture in H.264', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const {welcome, take} = await roku(code);
	await ana.page.click('#tool-screen');
	const got = take(welcome.owner);
	await until(() => got.configs.some(({layer}) => layer === 1), 20000, 'the full layer');
	const full = got.configs.find(({layer}) => layer === 1).config;
	assert.match(full.video.codec, /^avc1\./);
	await until(() => got.pictures.filter((picture) => picture.layer === 1).length > 30, 20000,
		'full pictures');
	const first = got.pictures.findIndex((picture) => picture.layer === 1);
	assert.equal(got.pictures[first].key, true);
	const seen = probe(got.pictures.slice(first));
	assert.deepEqual([seen.width, seen.height], [full.video.width, full.video.height]);
});

test('a Roku keeps to the small picture when told to', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const {welcome, take} = await roku(code, '', {full: false});
	await ana.page.click('#tool-screen');
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 60, 20000, 'the stream');
	assert.ok(got.pictures.every((picture) => picture.layer === 0));
});

test('a Roku joins a room with a password', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	await ana.page.evaluate(() => window.__hywtTest.room().setPassword('k7m4q-x9p2w'));
	await until(() => ana.page.evaluate(() => window.__hywtTest.room().locked), 5000, 'the lock');
	await assert.rejects(roku(code), /password_required/);
	await assert.rejects(roku(code, 'k7m4q-x9p2x'), /wrong_password/);
	const {room, welcome, take} = await roku(code, 'k7m4q-x9p2w');
	await until(() => room.current, 5000, 'the keys');
	await ana.page.click('#tool-screen');
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 30, 20000, 'the stream');
	assert.equal(got.watch.counts.unopened, 0);
});

test("a Roku keeps its stream when the room's keys change", async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const {room, welcome, take} = await roku(code);
	await ana.page.click('#tool-screen');
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 30, 20000, 'the stream');
	const before = room.current;
	// Someone leaves, so the owner makes a new key, and the share moves to it a moment later.
	await ben.page.click('#room-leave');
	await until(() => room.current !== before, 5000, 'the new key');
	const from = got.pictures.length;
	await sleep(4000);
	assert.ok(got.pictures.length > from + 60, 'the stream carried on');
	assert.equal(got.watch.counts.unopened, 0);
});

test('a Roku offers the connection to someone who joined after it', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const {room, streams, take} = await roku(code);
	const ben = await visit({hash: code, init: fakeTabWithSound});
	await join(ben.page, 'Ben');
	await ben.page.click('#tool-screen');
	await until(() => streams.length, 10000, 'the share');
	assert.ok(streams[0].sharer > room.me);
	const got = take(streams[0].sharer);
	await until(() => got.pictures.length > 30, 20000, 'the stream');
	// The other viewer is not disturbed by a Roku beside it.
	await watches(ana.page, 'Ben');
});

test('a Roku finds the stream again after its sharer stops and starts', async () => {
	const ana = await visit({init: fakeTabWithSound});
	const code = await create(ana.page, 'Ana');
	const {welcome, streams, take} = await roku(code);
	await ana.page.click('#tool-screen');
	let got = take(welcome.owner);
	await until(() => got.pictures.length > 30, 20000, 'the stream');
	await ana.page.click('#tool-screen');
	await until(() => streams.some((stream) => !stream.on), 10000, 'the end');
	assert.equal(got.watch.state, 'stopped');
	await ana.page.click('#tool-screen');
	await until(() => streams.filter((stream) => stream.on).length === 2, 10000, 'the share');
	got = take(welcome.owner);
	await until(() => got.pictures.length > 30, 20000, 'the stream again');
});

test('a Roku takes the stream from a viewer when the sharer has no seat', async () => {
	// The sharer serves one viewer itself, so a second is sent to the first.
	const limit = 'window.__hywtMediaDirectLimit = 1;';
	const ana = await visit({init: `${limit}(${fakeTabWithSound})()`});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: limit});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	const {room, welcome, take} = await roku(code);
	const got = take(welcome.owner);
	await until(() => got.pictures.length > 30, 20000, 'the stream');
	const benId = welcome.members.find((member) => member.name === 'Ben').id;
	assert.equal(got.watch.source, benId);
	assert.equal(got.watch.counts.unopened, 0);

	// Its forwarder leaves, and the Roku finds the stream again at the sharer.
	await ben.page.click('#room-leave');
	const from = got.pictures.length;
	await until(() => got.watch.source === welcome.owner && got.pictures.length > from + 30, 20000,
		'the stream from the sharer');
	assert.equal(room.members.has(benId), false);
});
};
