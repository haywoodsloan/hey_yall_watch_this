import {MAX_CHAT_BOX_LENGTH} from './net/protocol.js';

// A pasted picture as bytes: the size a file says it is, before anything decodes it; the header a
// sealed picture starts with; the walk through a received WebP or JPEG, so a small file cannot
// unpack into a huge picture; and how many bytes one may take.
//
// A picture box's plaintext is [1][id, 12 bytes][type: 1 WebP, 2 JPEG][width u16 LE]
// [height u16 LE][red][green][blue][file]. A JSON box starts with `{`, so its first byte never
// reads as a picture's.

export const WEBP = 1, JPEG = 2;
export const PICTURE_MARK = 1, HEADER_BYTES = 21;
// The longest side of a copy that is sent, and the shortest it is brought down to.
export const LONGEST = 800, SHORTEST = 80;
// A pasted file and the picture it holds may be no larger.
export const MAX_FILE_BYTES = 50 * 1024 * 1024, MAX_PIXELS = 100e6;
// What a picture may use of the saved-up chat allowance (CHAT_BURST), counting every copy:
// four fit at once, and CHAT_PER_SECOND brings one back within a minute, which the unit tests
// check. And the bytes of the message around its box.
export const PICTURE_BUDGET = 240000, ENVELOPE = 48;

const ascii = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length));
const be16 = (bytes, at) => (bytes[at] << 8) | bytes[at + 1];
const le16 = (bytes, at) => bytes[at] | (bytes[at + 1] << 8);
const le24 = (bytes, at) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
const le32 = (bytes, at) => le24(bytes, at) + bytes[at + 3] * 0x1000000;
const be32 = (bytes, at) => (be16(bytes, at) * 0x10000) + be16(bytes, at + 2);

// The markers that start a JPEG frame: SOF0 to SOF15, but not DHT, JPG, or DAC.
const isFrame = (marker) => marker >= 0xc0 && marker <= 0xcf
	&& marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

// A JPEG's segments, one by one: {marker, at, length}, `at` where its data starts. Entropy-coded
// data is passed over. Ends after EOI (`eoi`, the offset just past it), or with `bad`.
const jpegWalk = (bytes, each) => {
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return {bad: true};
	let at = 2;
	for (;;) {
		if (bytes[at] !== 0xff) return {bad: true};
		while (bytes[at] === 0xff) at++;
		const marker = bytes[at++];
		if (marker === undefined) return {bad: true};
		if (marker === 0xd9) return {eoi: at};
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
		if (at + 2 > bytes.length) return {bad: true};
		const length = be16(bytes, at);
		if (length < 2 || at + length > bytes.length) return {bad: true};
		if (each(marker, at + 2, length - 2) === false) return {stop: true};
		at += length;
		if (marker !== 0xda) continue;
		// The scan's data, until a marker that is not a stuffed byte or a restart.
		while (at + 1 < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] !== 0x00
			&& !(bytes[at + 1] >= 0xd0 && bytes[at + 1] <= 0xd7))) at++;
		if (at + 1 >= bytes.length) return {bad: true};
	}
};

// A WebP's chunks as {name, at, size}, or null where its lengths do not add up.
const webpChunks = (bytes) => {
	if (bytes.length < 20 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') {
		return null;
	}
	const chunks = [];
	for (let at = 12; at < bytes.length;) {
		if (at + 8 > bytes.length) return null;
		const size = le32(bytes, at + 4);
		if (at + 8 + size > bytes.length) return null;
		chunks.push({name: ascii(bytes, at, 4), at: at + 8, size});
		at += 8 + size + (size & 1);
	}
	return chunks;
};

// A WebP frame's size, from its VP8 or VP8L chunk, or null.
const frameSize = (bytes, {name, at, size}) => {
	if (name === 'VP8 ') {
		// A key frame: its tag's low bit clear, and then the start code.
		if (size < 10 || (bytes[at] & 1) || bytes[at + 3] !== 0x9d || bytes[at + 4] !== 0x01
			|| bytes[at + 5] !== 0x2a) return null;
		return {width: le16(bytes, at + 6) & 0x3fff, height: le16(bytes, at + 8) & 0x3fff};
	}
	if (size < 5 || bytes[at] !== 0x2f) return null;
	const bits = le32(bytes, at + 1);
	return {width: (bits % 0x4000) + 1, height: (Math.floor(bits / 0x4000) % 0x4000) + 1};
};
const canvasSize = (bytes, {at, size}) => (size < 10 ? null
	: {width: le24(bytes, at + 4) + 1, height: le24(bytes, at + 7) + 1});

const gifSize = (bytes) => {
	if (bytes.length < 13) return null;
	const screen = {width: le16(bytes, 6), height: le16(bytes, 8)};
	let at = 13;
	if (bytes[10] & 0x80) at += 3 * (2 << (bytes[10] & 7));
	// Extensions, up to the first frame.
	while (bytes[at] === 0x21) {
		at += 2;
		while (bytes[at]) at += bytes[at] + 1;
		at++;
	}
	if (bytes[at] !== 0x2c || at + 9 > bytes.length) return null;
	return {width: Math.max(screen.width, le16(bytes, at + 5)),
		height: Math.max(screen.height, le16(bytes, at + 7))};
};

// What a pasted file is and the size it says it is, {type, width, height}, or null for one that
// is not PNG, JPEG, WebP, GIF, or BMP.
export const sizeOf = (bytes) => {
	let found = null, type = '';
	if (bytes.length >= 24 && bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG'
		&& ascii(bytes, 12, 4) === 'IHDR') {
		type = 'png';
		found = {width: be32(bytes, 16), height: be32(bytes, 20)};
	} else if (bytes[0] === 0xff && bytes[1] === 0xd8) {
		type = 'jpeg';
		jpegWalk(bytes, (marker, at) => {
			if (!isFrame(marker) || at + 5 > bytes.length) return true;
			found = {width: be16(bytes, at + 3), height: be16(bytes, at + 1)};
			return false;
		});
	} else if (bytes.length >= 20 && ascii(bytes, 0, 4) === 'RIFF'
		&& ascii(bytes, 8, 4) === 'WEBP') {
		type = 'webp';
		// Only the first chunks need be whole to say the size.
		const size = le32(bytes, 16), first = {name: ascii(bytes, 12, 4), at: 20, size};
		if (first.name === 'VP8X') found = canvasSize(bytes, first);
		else if (first.name === 'VP8 ' || first.name === 'VP8L') found = frameSize(bytes, first);
	} else if (ascii(bytes, 0, 4) === 'GIF8') {
		type = 'gif';
		found = gifSize(bytes);
	} else if (bytes.length >= 26 && ascii(bytes, 0, 2) === 'BM') {
		type = 'bmp';
		const old = le32(bytes, 14) === 12;
		const signed = (at) => Math.abs(le32(bytes, at) | 0);
		found = old ? {width: le16(bytes, 18), height: le16(bytes, 20)}
			: {width: signed(18), height: signed(22)};
	}
	return found && found.width > 0 && found.height > 0 ? {type, ...found} : null;
};

// Whether `file` is a WebP or JPEG (`type`) of exactly one frame, ending where it says, every
// size it declares `width` by `height`.
export const sound = (type, file, width, height) => {
	const is = (size) => !!size && size.width === width && size.height === height;
	if (width < 1 || height < 1 || width > LONGEST || height > LONGEST) return false;
	if (type === JPEG) {
		let frames = 0, wrong = false;
		const end = jpegWalk(file, (marker, at, length) => {
			// DNL and DHP would change the size later.
			if (marker === 0xdc || marker === 0xde) wrong = true;
			if (isFrame(marker)) {
				frames++;
				if (length < 5 || !is({width: be16(file, at + 3), height: be16(file, at + 1)})) {
					wrong = true;
				}
			}
		});
		return end.eoi === file.length && frames === 1 && !wrong;
	}
	if (type !== WEBP) return false;
	const chunks = webpChunks(file);
	if (!chunks || le32(file, 4) + 8 !== file.length) return false;
	if (chunks.some(({name}) => name === 'ANIM' || name === 'ANMF')) return false;
	const canvases = chunks.filter(({name}) => name === 'VP8X');
	const frames = chunks.filter(({name}) => name === 'VP8 ' || name === 'VP8L');
	return frames.length === 1 && canvases.length <= 1 && is(frameSize(file, frames[0]))
		&& (!canvases.length || is(canvasSize(file, canvases[0])));
};

// A picture box's plaintext. `id` is the message's 12 bytes, `color` [red, green, blue].
export const packPicture = ({id, type, width, height, color, file}) => {
	const bytes = new Uint8Array(HEADER_BYTES + file.length);
	const view = new DataView(bytes.buffer);
	bytes[0] = PICTURE_MARK;
	bytes.set(id, 1);
	bytes[13] = type;
	view.setUint16(14, width, true);
	view.setUint16(16, height, true);
	bytes.set(color, 18);
	bytes.set(file, HEADER_BYTES);
	return bytes;
};

// The picture a plaintext holds, {id, type, width, height, color, file}, or null for a header
// that does not fit. The file is not walked here (`sound`).
export const unpackPicture = (bytes) => {
	if (bytes.length <= HEADER_BYTES || bytes[0] !== PICTURE_MARK) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return {id: bytes.subarray(1, 13), type: bytes[13], width: view.getUint16(14, true),
		height: view.getUint16(16, true), color: [...bytes.subarray(18, 21)],
		file: bytes.slice(HEADER_BYTES)};
};

// The most characters a picture's box may be with `present` people to receive it, and the most
// bytes its file may then have.
export const boxMost = (present) => Math.min(MAX_CHAT_BOX_LENGTH,
	Math.floor(PICTURE_BUDGET / Math.max(1, present)) - ENVELOPE);
export const fileMost = (present) => Math.floor(boxMost(present) * 3 / 4) - 32 - HEADER_BYTES;

// The sizes a copy of a `width` by `height` picture is tried at, largest first: never larger
// than it is, its longest side from LONGEST down to SHORTEST, and no side under a pixel.
export const sizes = (width, height) => {
	const longest = Math.max(width, height);
	const list = [];
	let side = Math.min(LONGEST, longest);
	for (;;) {
		list.push({width: Math.max(1, Math.round(width * side / longest)),
			height: Math.max(1, Math.round(height * side / longest))});
		if (side <= SHORTEST) return list;
		side = Math.max(SHORTEST, Math.floor(side * 0.8));
	}
};

// The most common color of RGBA pixels, [red, green, blue]: the average of the fullest of the
// 4,096 bins that their top four bits make.
export const mainColor = (pixels) => {
	const bins = new Map();
	let most = null;
	for (let at = 0; at + 3 < pixels.length; at += 4) {
		const key = ((pixels[at] >> 4) << 8) | ((pixels[at + 1] >> 4) << 4) | (pixels[at + 2] >> 4);
		let bin = bins.get(key);
		if (!bin) bins.set(key, bin = [0, 0, 0, 0]);
		bin[0]++;
		for (let i = 0; i < 3; i++) bin[i + 1] += pixels[at + i];
		if (!most || bin[0] > most[0]) most = bin;
	}
	return most ? most.slice(1).map((sum) => Math.round(sum / most[0])) : [128, 128, 128];
};
