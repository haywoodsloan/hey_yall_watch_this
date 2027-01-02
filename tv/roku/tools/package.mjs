// Packs the app (tv/roku/app) as the one file a Roku takes: a zip with the manifest at its
// top. `node tv/roku/tools/package.mjs [file]` writes it, to tv/roku/out/hywt-roku.zip unless
// told otherwise. The same app always packs to the same bytes.

import {Buffer} from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import zlib from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP = path.join(HERE, '..', 'app');

const TABLE = Array.from({length: 256}, (_, n) => {
	for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
	return n >>> 0;
});
const crc32 = (bytes) => {
	let crc = 0xffffffff;
	for (const byte of bytes) crc = TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
};

// A zip of `files` ([{name, data}]), in the order given. Every file is dated 1980-01-01, so
// the zip says nothing of when it was made.
export const zip = (files) => {
	const parts = [], entries = [];
	let at = 0;
	for (const {name, data} of files) {
		const packed = zlib.deflateRawSync(data, {level: 9});
		const shrunk = packed.length < data.length, body = shrunk ? packed : data;
		const label = Buffer.from(name);
		// What the file's own header and its entry in the directory share.
		const common = Buffer.alloc(26);
		common.writeUInt16LE(20, 0);
		common.writeUInt16LE(0x0800, 2);
		common.writeUInt16LE(shrunk ? 8 : 0, 4);
		common.writeUInt16LE(0, 6);
		common.writeUInt16LE(0x21, 8);
		common.writeUInt32LE(crc32(data), 10);
		common.writeUInt32LE(body.length, 14);
		common.writeUInt32LE(data.length, 18);
		common.writeUInt16LE(label.length, 22);
		const head = Buffer.concat([Buffer.from('504b0304', 'hex'), common, label]);
		const entry = Buffer.alloc(46);
		entry.write('504b0102', 0, 'hex');
		entry.writeUInt16LE(20, 4);
		common.copy(entry, 6);
		entry.writeUInt32LE(at, 42);
		entries.push(entry, label);
		parts.push(head, body);
		at += head.length + body.length;
	}
	const directory = Buffer.concat(entries), end = Buffer.alloc(22);
	end.write('504b0506', 0, 'hex');
	end.writeUInt16LE(files.length, 8);
	end.writeUInt16LE(files.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(at, 16);
	return Buffer.concat([...parts, directory, end]);
};

// Every file under `folder`, by name, with the manifest first.
const filesOf = (folder, under = '') => fs.readdirSync(path.join(folder, under), {withFileTypes: true})
	.sort((a, b) => (a.name < b.name ? -1 : 1))
	.flatMap((entry) => (entry.isDirectory() ? filesOf(folder, `${under}${entry.name}/`)
		: [{name: under + entry.name, data: fs.readFileSync(path.join(folder, under, entry.name))}]));

// The app as a package. `leaveOut(name)` says which files stay behind.
export const pack = (leaveOut = () => false) => {
	const files = filesOf(APP).filter(({name}) => !leaveOut(name));
	files.sort((a, b) => (b.name === 'manifest') - (a.name === 'manifest'));
	return zip(files);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const file = path.resolve(process.argv[2] || path.join(HERE, '..', 'out', 'hywt-roku.zip'));
	fs.mkdirSync(path.dirname(file), {recursive: true});
	const bytes = pack();
	fs.writeFileSync(file, bytes);
	console.log(`${file}: ${bytes.length} bytes`);
}
