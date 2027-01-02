// Writes tv/roku/app/test/clip.bin: four seconds of picture and sound as one of the site's
// shares would bring them, for the app's test of a Roku's player (lib/clip.brs plays it
// round and round). It needs ffmpeg, and the file it writes is kept in the repository.
//
//   node tv/roku/tools/clip.mjs
//
// The picture is 1280x720 at 30 a second, H.264 as a page encodes it: Annex B, no picture
// that waits for a later one, a keyframe every two seconds with its parameter sets, and no
// delimiters. A bar crosses the screen every two seconds. The sound is Opus, 20 ms a
// packet, and beeps as the bar sets off, so eyes and ears can tell whether the two agree.
//
// The file: "HYWT", then big-endian u16 width, u16 height, u8 pictures a second, u8 sound
// channels, u32 length in ms, and u32 count. Then each picture or sound in the order it is
// due: u8 kind (0 a sound, 1 a picture, 3 a keyframe), u32 the ms it is due, u32 its size,
// and its bytes.

import {Buffer} from 'node:buffer';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '..', 'app', 'test', 'clip.bin');
const WIDTH = 1280, HEIGHT = 720, RATE = 30, SECONDS = 4, BAR = 48;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-clip-'));
const ffmpeg = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args],
	{maxBuffer: 1 << 28});
try {
	const film = path.join(dir, 'film.h264'), tune = path.join(dir, 'tune.mka');
	ffmpeg(['-f', 'lavfi', '-i', `color=c=0x0e1014:s=${WIDTH}x${HEIGHT}:r=${RATE}:d=${SECONDS}`,
		'-f', 'lavfi', '-i', `color=c=0xffb020:s=${BAR}x${HEIGHT}:r=${RATE}:d=${SECONDS}`,
		'-filter_complex', `[0][1]overlay=x='mod(t,2)/2*(${WIDTH}-${BAR})':y=0`,
		'-frames:v', String(RATE * SECONDS), '-c:v', 'libx264', '-profile:v', 'baseline', '-level',
		'3.1', '-pix_fmt', 'yuv420p', '-bf', '0', '-g', String(RATE * 2), '-b:v', '400k', '-x264-params',
		`aud=1:keyint=${RATE * 2}:min-keyint=${RATE * 2}:scenecut=0:repeat-headers=1`, '-flags',
		'+bitexact', '-f', 'h264', film]);
	ffmpeg(['-f', 'lavfi', '-i', `sine=f=880:r=48000:d=${SECONDS}`, '-af',
		"volume='if(lt(mod(t,2),0.12),0.5,0)':eval=frame", '-ac', '2', '-c:a', 'libopus',
		'-frame_duration', '20', '-b:a', '48k', '-flags', '+bitexact', tune]);

	// Each picture starts at a delimiter (a unit of kind 9), which a page's encoder leaves out.
	const bytes = fs.readFileSync(film), starts = [];
	for (let i = 0; i + 3 < bytes.length; i++) {
		if (bytes[i] || bytes[i + 1] || bytes[i + 2] !== 1 || (bytes[i + 3] & 31) !== 9) continue;
		starts.push(i && !bytes[i - 1] ? i - 1 : i);
	}
	const items = starts.map((at, n) => {
		const whole = bytes.subarray(at, starts[n + 1] === undefined ? bytes.length : starts[n + 1]);
		const data = whole.subarray(whole[2] === 1 ? 5 : 6);
		let key = false;
		for (let i = 0; i + 3 < data.length; i++) {
			if (!data[i] && !data[i + 1] && data[i + 2] === 1 && (data[i + 3] & 31) === 5) key = true;
		}
		return {kind: key ? 3 : 1, ms: Math.round(n * 1000 / RATE), data};
	});
	if (items.length !== RATE * SECONDS) throw new Error(`${items.length} pictures`);
	const sounds = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_packets',
		'-show_data', tune], {maxBuffer: 1 << 28})).packets;
	sounds.slice(0, SECONDS * 50).forEach((packet, n) => items.push({kind: 0, ms: n * 20,
		data: Buffer.from(packet.data.split('\n').map((line) => line.slice(10, 50).replace(/\s/g, ''))
			.join(''), 'hex')}));
	// In the order they are due. A picture goes before a sound of the same moment.
	items.sort((a, b) => a.ms - b.ms || (b.kind > 0) - (a.kind > 0));

	const head = Buffer.alloc(18);
	head.write('HYWT');
	head.writeUInt16BE(WIDTH, 4);
	head.writeUInt16BE(HEIGHT, 6);
	head.writeUInt8(RATE, 8);
	head.writeUInt8(2, 9);
	head.writeUInt32BE(SECONDS * 1000, 10);
	head.writeUInt32BE(items.length, 14);
	const parts = [head];
	for (const {kind, ms, data} of items) {
		const label = Buffer.alloc(9);
		label.writeUInt8(kind, 0);
		label.writeUInt32BE(ms, 1);
		label.writeUInt32BE(data.length, 5);
		parts.push(label, data);
	}
	fs.mkdirSync(path.dirname(OUT), {recursive: true});
	fs.writeFileSync(OUT, Buffer.concat(parts));
	console.log(`${OUT}: ${fs.statSync(OUT).size} bytes, ${items.length} pictures and sounds`);
} finally {
	fs.rmSync(dir, {recursive: true, force: true});
}
