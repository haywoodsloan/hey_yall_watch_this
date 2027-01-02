// What the Roku app makes of a stream for Roku's player (tv/roku/app/lib/feed.brs, mkv.brs,
// and h264.brs, run in the simulator): a live Matroska stream, held here to ffmpeg. The
// pictures are x264's and the sound is libopus's, cut up and stamped as a watch brings them.
//
// Whether a Roku's player takes such a stream, and how far behind it plays, only a Roku says.
// Run with `node --test tests/roku/media.test.cjs`.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {after, test} = require('node:test');
const {run} = require('./brs.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-roku-media-'));
after(() => fs.rmSync(dir, {recursive: true, force: true}));
const ffmpeg = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
	...args], {maxBuffer: 1 << 28});
const probe = (args) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', ...args],
	{maxBuffer: 1 << 28}));
// The hash of each picture of a file as a decoder shows it.
const shown = (file) => ffmpeg(['-i', file, '-map', '0:v', '-fps_mode', 'passthrough', '-f',
	'framemd5', '-']).toString().split('\n').filter((line) => line && !line.startsWith('#'))
	.map((line) => line.split(',').pop().trim());
const packets = (file, stream) => probe(['-select_streams', stream, '-show_packets',
	'-show_data_hash', 'md5', file]).packets;

// Where a picture's sharer's clock starts: far enough along that a stamp needs all its digits.
const T0 = 1234567890123;
// A sharer's clock is 48,000 ticks a second, and a picture comes 30 times a second.
const pictureAt = (n) => T0 + Math.round(n * 1e6 / 30), soundAt = (n) => T0 + n * 20000;
// A body as a watch opens it: the stamp, then the picture or the sound.
const body = (stamp, data) => {
	const head = Buffer.alloc(8);
	head.writeDoubleLE(stamp);
	return Buffer.concat([head, data]).toString('hex');
};

// A moving picture as a page encodes one: H.264 in the Annex B form, no picture that waits
// for a later one, and a keyframe every `gop`. Its pictures are {key, data}, and `shown`
// the hash of each as a decoder shows it. `bare` takes x264's delimiters out, as a browser's
// encoder writes none.
const film = (name, {size = '320x180', count = 90, gop = 30, profile = 'high', bare = false} = {}) => {
	const file = path.join(dir, `${name}.h264`);
	ffmpeg(['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30`, '-frames:v', String(count),
		'-c:v', 'libx264', '-profile:v', profile, '-pix_fmt', 'yuv420p', '-bf', '0', '-g', String(gop),
		'-x264-params', `aud=1:keyint=${gop}:min-keyint=${gop}:scenecut=0`, '-f', 'h264', file]);
	const bytes = fs.readFileSync(file);
	// Each picture starts at a delimiter (a unit of kind 9).
	const starts = [];
	for (let i = 0; i + 3 < bytes.length; i++) {
		if (bytes[i] || bytes[i + 1] || bytes[i + 2] !== 1 || (bytes[i + 3] & 31) !== 9) continue;
		starts.push(i && !bytes[i - 1] ? i - 1 : i);
	}
	const pictures = starts.map((at, n) => {
		let data = bytes.subarray(at, starts[n + 1] === undefined ? bytes.length : starts[n + 1]);
		// The delimiter is its start code and two bytes.
		if (bare) data = data.subarray(data[2] === 1 ? 5 : 6);
		let key = false;
		for (let i = 0; i + 3 < data.length; i++) {
			if (!data[i] && !data[i + 1] && data[i + 2] === 1 && (data[i + 3] & 31) === 5) key = true;
		}
		return {key, data};
	});
	assert.equal(pictures.length, count);
	const [width, height] = size.split('x').map(Number);
	return {file, pictures, width, height, shown: shown(file)};
};

// A sound as a page encodes one: Opus, 20 ms a packet. `source` is ffmpeg's name for it.
const sound = (name, source) => {
	const file = path.join(dir, `${name}.mka`);
	ffmpeg(['-f', 'lavfi', '-i', source, '-ac', '2', '-c:a', 'libopus', '-frame_duration', '20',
		'-b:a', '96k', file]);
	return probe(['-show_packets', '-show_data', file]).packets.map((packet) => Buffer.from(
		packet.data.split('\n').map((line) => line.slice(10, 50).replace(/\s/g, '')).join(''), 'hex'));
};
const md5 = (bytes) => `MD5:${crypto.createHash('md5').update(bytes).digest('hex')}`;

const config = (layer, {width, height}, audio = true) => ({layer, config: {
	video: {codec: 'avc1.640028', width, height, framerate: 30},
	audio: audio ? {codec: 'opus', sampleRate: 48000, numberOfChannels: 2} : null, epoch: 0}});
// Pictures and sounds as items, each arriving 5 ms after its stamp, in the order they arrive.
const arriving = (items) => items.sort((a, b) => a.stamp - b.stamp).map((item) => ({...item,
	now: Math.floor((item.stamp - T0) / 1000) + 5}));
const picturesOf = (movie, layer = 0, from = 0, first = 0) => movie.pictures.map((picture, n) => ({
	stamp: pictureAt(first + n), layer, key: picture.key,
	picture: body(pictureAt(first + n), picture.data)})).slice(from);
const soundsOf = (list, first = 0) => list.map((data, n) => ({stamp: soundAt(first + n),
	sound: body(soundAt(first + n), data)}));

// Runs items through the feed. Gives each reader's stream as a file, and the feed's counts.
const feed = async (name, items, readers = []) => {
	const answers = await run('media', {items, readers});
	const done = answers.pop();
	const files = new Map();
	for (const piece of answers) {
		if (!files.has(piece.reader)) files.set(piece.reader, {...piece, parts: []});
		files.get(piece.reader).parts.push(Buffer.from(piece.base64, 'base64'));
	}
	return {...done, readers: [...files.values()].map((reader) => {
		const file = path.join(dir, `${name}-${reader.reader}.mkv`);
		fs.writeFileSync(file, Buffer.concat(reader.parts));
		return {...reader, file};
	})};
};

test("a picture's units are found wherever its start codes are, and nowhere else", async () => {
	// A picture's units as Node finds them a byte at a time.
	const units = (data, from) => {
		const found = [];
		let first = -1;
		const close = (limit) => {
			while (limit > first && !data[limit - 1]) limit--;
			if (first >= 0 && limit > first) found.push([first, limit - first, data[first] & 31]);
		};
		for (let i = from; i + 2 < data.length; i++) {
			if (data[i] || data[i + 1] || data[i + 2] !== 1) continue;
			close(i);
			first = i + 3;
			i += 2;
		}
		close(data.length);
		return found;
	};
	const sample = (data, found) => Buffer.concat(found.filter(([, , kind]) => kind !== 9)
		.map(([at, size]) => {
			const out = Buffer.alloc(4 + size);
			out.writeUInt32BE(size);
			data.copy(out, 4, at, at + size);
			return out;
		})).toString('hex');
	const cases = [
		// Start codes of three bytes and of four, and a delimiter that is left out.
		'0000000109f0 00000001 6742c01e 000001 68ce3c80 00000001 6588840a',
		// The digits of a start code between two bytes: 10 00 00 1f holds "000001".
		'000001 41e0 1000001f 2000 0010 f0 000001 419a 0000 0300 0003 01',
		// Zeros after a unit, a unit that is one byte, and a start code at the very end.
		'000001 6588 0000 000001 0c 00000001 41ff 000001',
		// The eight bytes before the picture are a stamp, which may hold a start code's bytes.
		'0000010000010000 000001 65aa',
		// No start code at all, and nothing at all.
		'6588840a', '',
	].map((text) => Buffer.from(text.replace(/ /g, ''), 'hex'));
	const from = [0, 0, 0, 8, 0, 0];
	for (let n = 0; n < cases.length; n++) {
		const [told] = await run('media', {split: [cases[n].toString('hex')], from: from[n]});
		const found = units(cases[n], from[n]);
		assert.deepEqual(told.units, found, `case ${n}`);
		assert.equal(told.sample, sample(cases[n], found), `case ${n}`);
	}
	// The cases hold what they are there for.
	assert.deepEqual(units(cases[1], 0).map(([, size]) => size), [11, 9]);
	assert.deepEqual(units(cases[2], 0), [[3, 2, 5], [10, 1, 12], [15, 2, 1]]);
	assert.deepEqual(units(cases[3], 8), [[11, 2, 5]]);
});

let movie, tone;
const sources = () => {
	movie = movie || film('movie');
	tone = tone || sound('tone', 'sine=frequency=440:sample_rate=48000:duration=3');
};

test('a stream comes out as one a player reads, picture and sound', async () => {
	sources();
	const items = [config(0, movie), ...arriving([...picturesOf(movie), ...soundsOf(tone)])];
	const {readers, counts, programs} = await feed('whole', items);
	assert.equal(programs, 1);
	assert.equal(readers.length, 1);
	assert.deepEqual([counts.pictures, counts.sounds, counts.waiting], [90, tone.length, 0]);
	const {file} = readers[0];

	// ffmpeg reads it as a picture of the size the page said and Opus in stereo.
	const {streams} = probe(['-show_streams', file]);
	const video = streams.find((stream) => stream.codec_type === 'video');
	const audio = streams.find((stream) => stream.codec_type === 'audio');
	assert.deepEqual([video.codec_name, video.width, video.height], ['h264', 320, 180]);
	assert.deepEqual([audio.codec_name, audio.sample_rate, audio.channels], ['opus', '48000', 2]);

	// Every picture decodes to what the encoder's own stream decodes to, at its time.
	assert.deepEqual(shown(file), movie.shown);
	assert.deepEqual(packets(file, 'v').map((packet) => packet.pts),
		movie.pictures.map((_, n) => Math.floor((pictureAt(n) - T0) / 1000)));
	assert.deepEqual(packets(file, 'v').map((packet) => packet.flags.startsWith('K')),
		movie.pictures.map((picture) => picture.key));
	// Every packet of sound is there as it was made, 20 ms after the one before.
	const heard = packets(file, 'a');
	assert.deepEqual(heard.map((packet) => packet.data_hash), tone.map(md5));
	assert.deepEqual(heard.map((packet) => packet.pts), tone.map((_, n) => n * 20));
});

test('a reader that comes late gets the last keyframe on, timed just before the newest', async () => {
	sources();
	const items = [config(0, movie), ...arriving([...picturesOf(movie), ...soundsOf(tone)])];
	// It joins before the 50th picture arrives: 20 pictures after the keyframe it needs.
	const at = items.findIndex((item) => item.stamp === pictureAt(50));
	const {readers} = await feed('late', items, [at]);
	const late = readers.find((reader) => reader.late);
	assert.deepEqual(shown(late.file), movie.shown.slice(30));
	const times = packets(late.file, 'v').map((packet) => packet.pts);
	// Pictures 30 to 49 are there to be decoded: a millisecond apart, ending at the newest.
	const newest = Math.floor((pictureAt(49) - T0) / 1000);
	assert.deepEqual(times.slice(0, 20), Array.from({length: 20}, (_, n) => newest - 19 + n));
	assert.equal(times[20], Math.floor((pictureAt(50) - T0) / 1000));
	// The sound starts where the reader came in, and not before.
	const first = packets(late.file, 'a')[0].pts;
	assert.ok(Math.abs(first - newest) <= 60, `sound from ${first}, picture at ${newest}`);
});

test('a silence the sharer sends a few packets of comes out whole', async () => {
	sources();
	const quiet = sound('quiet', 'anullsrc=r=48000:cl=stereo:d=1')[5];
	assert.equal(quiet.length, 3);
	// Half a second of tone, two seconds of silence of which a page sends the first two
	// packets and then every twentieth, and the tone again.
	const sounds = [];
	for (let n = 0; n < 150; n++) {
		const silent = n >= 25 && n < 125, run = n - 24;
		if (silent && run > 2 && (run - 2) % 20) continue;
		sounds.push({stamp: soundAt(n), sound: body(soundAt(n), silent ? quiet : tone[n])});
	}
	// The app's thread looks at the clock every few milliseconds.
	const ticks = Array.from({length: 300}, (_, n) => ({tick: n * 10}));
	const items = [config(0, movie), ...arriving([...picturesOf(movie), ...sounds]), ...ticks]
		.sort((a, b) => (a.now ?? a.tick ?? -1) - (b.now ?? b.tick ?? -1));
	const {readers, counts} = await feed('quiet', items);
	const heard = packets(readers[0].file, 'a');
	assert.deepEqual(heard.map((packet) => packet.pts), Array.from({length: 150}, (_, n) => n * 20));
	assert.deepEqual(heard.map((packet) => packet.data_hash), Array.from({length: 150},
		(_, n) => md5(n >= 25 && n < 125 ? quiet : tone[n])));
	assert.equal(counts.filled, 150 - sounds.length);
	// A fill is written before the pictures of its time are long past: a player that waits
	// for the sound never waits a tenth of a second.
	const order = probe(['-show_packets', readers[0].file]).packets;
	let late = 0, seen = 0;
	for (const packet of order) {
		if (packet.codec_type === 'video') seen = Math.max(seen, packet.pts);
		else late = Math.max(late, seen - packet.pts);
	}
	assert.ok(late <= 100, `a sound came ${late} ms behind the pictures`);
});

test('a keyframe of another size begins a new program', async () => {
	sources();
	const larger = film('larger', {size: '480x270', count: 60, profile: 'baseline', bare: true});
	// The small picture for a second and a half, and then the large one, from its keyframe.
	const items = [config(0, movie), config(1, larger), ...arriving([
		...picturesOf(movie).slice(0, 45), ...picturesOf(larger, 1, 0, 45), ...soundsOf(tone)])];
	const {readers, programs} = await feed('layers', items);
	assert.equal(programs, 2);
	assert.deepEqual(readers.map((reader) => [reader.program, reader.finished]), [[1, true], [2, false]]);
	assert.deepEqual(shown(readers[0].file), movie.shown.slice(0, 45));
	assert.deepEqual(shown(readers[1].file), larger.shown);
	const video = probe(['-show_streams', '-select_streams', 'v', readers[1].file]).streams[0];
	assert.deepEqual([video.width, video.height, video.profile], [480, 270, 'Constrained Baseline']);
	// Each program's sound is the sound of its own time.
	const heard = readers.map((reader) => packets(reader.file, 'a').map((packet) => packet.data_hash));
	assert.deepEqual(heard[0], tone.slice(0, heard[0].length).map(md5));
	assert.deepEqual(heard[1], tone.slice(tone.length - heard[1].length).map(md5));
	assert.ok(heard[0].length > 70 && heard[1].length > 70);
});

test('the other layer at the same size carries the program on from its keyframe', async () => {
	sources();
	// The small picture up to its 50th, and then the full one, which a page starts at its last
	// keyframe: the 31st picture's time, two thirds of a second back.
	const items = [config(0, movie), config(1, movie), ...arriving([
		...picturesOf(movie).slice(0, 50), ...soundsOf(tone)])];
	const at = items.findIndex((item) => item.stamp > pictureAt(49));
	items.splice(at, 0, ...picturesOf(movie, 1, 30).map((item) => ({...item, now: items[at].now})));
	const {readers, programs, counts} = await feed('alias', items);
	assert.equal(programs, 1);
	assert.equal(counts.waiting, 0);
	assert.deepEqual(shown(readers[0].file), [...movie.shown.slice(0, 50), ...movie.shown.slice(30)]);
	// Pictures 31 to 50 again are a millisecond apart, right after the newest, and the ones
	// after them are at their own times.
	const times = packets(readers[0].file, 'v').map((packet) => packet.pts);
	const newest = Math.floor((pictureAt(49) - T0) / 1000);
	assert.deepEqual(times.slice(50, 70), Array.from({length: 20}, (_, n) => newest + 1 + n));
	assert.deepEqual(times.slice(71), movie.pictures.slice(51).map((_, n) =>
		Math.floor((pictureAt(51 + n) - T0) / 1000)));
	assert.ok(times.every((time, n) => !n || time > times[n - 1]), 'in order');
});

test('a stream with no sound is a picture alone', async () => {
	sources();
	const items = [config(0, movie, false), ...arriving(picturesOf(movie))];
	const {readers} = await feed('silent', items);
	const {streams} = probe(['-show_streams', readers[0].file]);
	assert.deepEqual(streams.map((stream) => stream.codec_type), ['video']);
	assert.deepEqual(shown(readers[0].file), movie.shown);
});
