// Making the copy of a pasted picture that is sent: the file's size is read before anything
// decodes it, the canvas is checked to read back what was drawn, and the picture is drawn again,
// upright and on white, and encoded as small as it must be. So nothing else in the file, where
// and when a photo was taken least of all, is ever sent.

import {
	JPEG, MAX_FILE_BYTES, MAX_PIXELS, WEBP, fileMost, mainColor, sizeOf, sizes, sound,
} from './chat-picture-file.js';

export const UNREADABLE = "That picture can't be read.";
export const TOO_LARGE = 'That picture is too large.';
export const TOO_BIG_TO_SEND = "That picture can't be made small enough to send.";
const QUALITIES = [0.85, 0.7, 0.55, 0.4];
// Colors whose reading back a browser that adds noise gets wrong.
const KNOWN = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [17, 103, 201]];

export class PictureError extends Error {}
const refuse = (words) => {
	throw new PictureError(words);
};

const canvasOf = (width, height) => {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	return canvas;
};

// Whether the canvas reads back what is drawn on it.
export const canvasHonest = () => {
	const canvas = canvasOf(KNOWN.length, 1);
	const pen = canvas.getContext('2d', {willReadFrequently: true});
	if (!pen) return false;
	KNOWN.forEach(([r, g, b], x) => {
		pen.fillStyle = `rgb(${r} ${g} ${b})`;
		pen.fillRect(x, 0, 1, 1);
	});
	const data = pen.getImageData(0, 0, KNOWN.length, 1).data;
	return KNOWN.every((color, x) => color.every((each, i) => data[x * 4 + i] === each)
		&& data[x * 4 + 3] === 255);
};

// `bitmap` at `size`, on white.
const drawn = (bitmap, {width, height}) => {
	const canvas = canvasOf(width, height);
	const pen = canvas.getContext('2d', {willReadFrequently: true});
	pen.fillStyle = 'white';
	pen.fillRect(0, 0, width, height);
	pen.imageSmoothingQuality = 'high';
	pen.drawImage(bitmap, 0, 0, width, height);
	return canvas;
};

const encoded = (canvas, type, quality) => new Promise((resolve) =>
	canvas.toBlob(resolve, type, quality));

// The copy at `size` and `quality` as {type, file}: WebP, or JPEG where the browser makes none.
const copy = async (canvas, quality) => {
	let blob = await encoded(canvas, 'image/webp', quality);
	if (!blob || blob.type !== 'image/webp') blob = await encoded(canvas, 'image/jpeg', quality);
	if (!blob) return null;
	return {type: blob.type === 'image/webp' ? WEBP : JPEG,
		file: new Uint8Array(await blob.arrayBuffer())};
};

// The picture in `file` (a Blob) ready to send to `present` people: {type, width, height, color,
// file}. Throws a PictureError saying why it cannot be.
export const preparePicture = async (file, present) => {
	if (file.size > MAX_FILE_BYTES) refuse(TOO_LARGE);
	const size = sizeOf(new Uint8Array(await file.arrayBuffer()));
	if (!size) refuse(UNREADABLE);
	if (size.width * size.height > MAX_PIXELS) refuse(TOO_LARGE);
	if (!canvasHonest()) refuse(UNREADABLE);
	let bitmap;
	try {
		bitmap = await createImageBitmap(file, {imageOrientation: 'from-image'});
	} catch (e) {
		return refuse(UNREADABLE);
	}
	try {
		const most = fileMost(present);
		for (const each of sizes(bitmap.width, bitmap.height)) {
			const canvas = drawn(bitmap, each);
			for (const quality of QUALITIES) {
				const made = await copy(canvas, quality);
				if (!made) return refuse(UNREADABLE);
				if (made.file.length > most) continue;
				// A copy this page would not take is not sent.
				if (!sound(made.type, made.file, each.width, each.height)) refuse(UNREADABLE);
				const small = drawn(canvas, {width: 16, height: 16});
				const color = mainColor(small.getContext('2d').getImageData(0, 0, 16, 16).data);
				return {...made, ...each, color};
			}
		}
		return refuse(TOO_BIG_TO_SEND);
	} finally {
		bitmap.close();
	}
};

// Decodes a picture ({type, file}), checked already: the caller closes the bitmap.
export const decodePicture = ({type, file}) => createImageBitmap(new Blob([file],
	{type: type === WEBP ? 'image/webp' : 'image/jpeg'}));
