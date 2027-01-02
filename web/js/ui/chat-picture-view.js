// A pasted picture on the page. The tray above the chat box holds it until it is sent. In the
// chat it arrives covered: a flat block of its shape, in the theme's `raised` with a little of the
// picture's main color. It is not decoded until the cover is pressed, its canvas is only as large
// as it shows, and the canvas goes on Hide, out of sight, and with its message.

import {PictureError, UNREADABLE, decodePicture, preparePicture} from '../chat-picture.js';
import {fileMost} from '../chat-picture-file.js';
import {$, el, set} from './dom.js';

export const GETTING_READY = 'Getting the picture ready…';
export const NOT_KEPT = 'Picture, not kept after a reload.';
export const NOT_SHOWN = "This picture can't be shown.";
// The most a shown picture is tall, and the least its cover is, in CSS pixels.
const TALLEST = 320, COVER_WIDE = 180, COVER_TALL = 64;

// The sizes, in CSS pixels, a picture `width` by `height` shows at in `room` pixels of width:
// {frameWidth, frameHeight} of the space it takes, and {width, height} of the picture in it.
export const shownSize = (width, height, room) => {
	const scale = Math.min(1, room / width, TALLEST / height);
	const wide = width * scale, tall = height * scale;
	return {frameWidth: Math.min(room, Math.max(COVER_WIDE, wide)),
		frameHeight: Math.max(COVER_TALL, tall), width: wide, height: tall};
};

export class PictureTray {
	// `present()` is how many are in the room, `say(words)` speaks, `fail(words)` shows why a
	// picture did not go, `changed()` runs when what the tray holds does, and `done()` takes the
	// focus back after Remove.
	constructor({present, say, fail, changed, done}) {
		this.present = present;
		this.say = say;
		this.fail = fail;
		this.changed = changed;
		this.node = $('chat-tray');
		this.canvas = $('chat-tray-canvas');
		this.words = $('chat-tray-words');
		// The pasted file, and its copy once made. `turn` drops what an older one comes to.
		this.source = null;
		this.picture = null;
		this.busy = false;
		this.turn = 0;
		$('chat-tray-remove').addEventListener('click', () => {
			this.clear();
			done();
		});
	}

	get empty() {
		return !this.source;
	}

	// Puts `file` (a Blob) in the tray, shrunk for the room as it is now. Whether it was made.
	async put(file) {
		this.source = file;
		this.picture = null;
		return this.make();
	}

	async make() {
		const turn = ++this.turn;
		this.busy = true;
		this.show(GETTING_READY);
		this.say(GETTING_READY);
		this.changed();
		let picture = null, why = '';
		try {
			picture = await preparePicture(this.source, this.present());
		} catch (error) {
			why = error instanceof PictureError ? error.message : UNREADABLE;
		}
		if (turn !== this.turn) return false;
		this.busy = false;
		if (!picture) {
			this.clear();
			this.fail(why);
			return false;
		}
		this.picture = picture;
		await this.preview(turn);
		return turn === this.turn;
	}

	// The preview is drawn from the copy: the page's Content-Security-Policy takes no blob: URL.
	async preview(turn) {
		const bitmap = await decodePicture(this.picture);
		if (turn !== this.turn) return bitmap.close();
		this.canvas.width = this.picture.width;
		this.canvas.height = this.picture.height;
		this.canvas.getContext('2d').drawImage(bitmap, 0, 0);
		bitmap.close();
		this.show('');
		this.changed();
	}

	show(words) {
		set(this.node, 'hidden', this.empty);
		set(this.words, 'textContent', words);
		set(this.canvas, 'hidden', !this.picture || !!words);
	}

	// The copy that fits the room now, made again where people joined since; null while it
	// cannot be sent.
	async fit() {
		if (this.busy || !this.picture) return null;
		if (this.picture.file.length <= fileMost(this.present())) return this.picture;
		return await this.make() ? this.picture : null;
	}

	// A refused picture comes back, unless another is here.
	restore(source, picture) {
		if (!this.empty) return;
		this.source = source;
		this.picture = picture;
		this.show('');
		this.preview(++this.turn);
	}

	clear() {
		this.turn++;
		this.source = null;
		this.picture = null;
		this.busy = false;
		this.canvas.width = 0;
		this.canvas.height = 0;
		this.show('');
		this.changed();
	}
}

export class PictureView {
	// `name()` is the sender's name now, and `sight` an IntersectionObserver on the list.
	constructor(message, name, sight) {
		this.message = message;
		this.name = name;
		this.sight = sight;
		this.shown = false;
		this.canvas = null;
		this.broken = !!message.picture.broken;
		// Drawing the canvas takes a moment, and a newer press or a release drops it.
		this.turn = 0;
		this.visible = true;
		this.node = el('div', {className: 'chat-picture', 'aria-live': 'off'});
		const picture = message.picture;
		if (picture === true || this.broken) {
			this.node.append(el('p', {className: 'chat-picture-words',
				text: picture === true ? NOT_KEPT : NOT_SHOWN}));
			return;
		}
		this.cover = el('button', {type: 'button', className: 'chat-cover',
			text: 'Picture · click to show', on: {click: () => this.show()}});
		const [r, g, b] = picture.color;
		this.cover.style.background = `color-mix(in srgb, var(--raised) 80%, rgb(${r} ${g} ${b}))`;
		this.frame = el('div', {className: 'chat-frame'}, this.cover);
		this.hide = el('button', {type: 'button', className: 'link chat-picture-hide',
			text: 'Hide', on: {click: () => this.conceal()}});
		this.node.append(this.frame, this.hide);
		this.update();
		new ResizeObserver(() => this.update()).observe(this.node);
	}

	// Brings the sizes and names in line: the width of the chat, or the sender's name, changed.
	update() {
		if (!this.frame) return;
		const name = this.name();
		this.cover.setAttribute('aria-label', `Picture · click to show, from ${name}`);
		this.hide.setAttribute('aria-label', `Hide ${name}'s picture`);
		if (this.canvas) this.canvas.setAttribute('aria-label', `Picture from ${name}`);
		const room = this.node.clientWidth;
		if (!room) return;
		const {width, height} = this.message.picture;
		const size = shownSize(width, height, room);
		this.size = size;
		this.frame.style.width = `${size.frameWidth}px`;
		this.frame.style.height = `${size.frameHeight}px`;
		if (!this.canvas) return;
		const wide = Math.max(1, Math.round(size.width * window.devicePixelRatio));
		const tall = Math.max(1, Math.round(size.height * window.devicePixelRatio));
		this.canvas.style.width = `${size.width}px`;
		this.canvas.style.height = `${size.height}px`;
		if (this.canvas.width !== wide || this.canvas.height !== tall) this.draw();
	}

	// What a rejoin, which makes the picture's nodes anew, keeps: that it shows.
	kept() {
		return this.shown ? {shown: true} : null;
	}

	restore() {
		if (this.frame) this.uncover();
	}

	uncover() {
		this.shown = true;
		this.cover.hidden = true;
		this.hide.classList.add('on');
		this.sight.observe(this.node);
		this.paint();
	}

	show() {
		if (this.shown) return;
		this.uncover();
		// A press never scrolls the list.
		this.hide.focus({preventScroll: true});
	}

	conceal() {
		this.shown = false;
		this.release();
		this.cover.hidden = false;
		this.hide.classList.remove('on');
		this.cover.focus({preventScroll: true});
	}

	// Lets the canvas go: its space stays.
	release() {
		this.turn++;
		if (!this.canvas) return;
		this.canvas.width = 0;
		this.canvas.height = 0;
		this.canvas.remove();
		this.canvas = null;
	}

	// The message left the list.
	gone() {
		this.release();
		if (this.frame) this.sight.unobserve(this.node);
	}

	seen(visible) {
		this.visible = visible;
		if (!this.shown) return;
		if (visible) this.paint();
		else this.release();
	}

	paint() {
		if (this.canvas || !this.visible) return;
		this.canvas = el('canvas', {className: 'chat-canvas', role: 'img'});
		this.canvas.width = 0;
		this.canvas.height = 0;
		this.frame.append(this.canvas);
		// Sizes it, and draws it: out of sight, once it is shown.
		this.update();
	}

	async draw() {
		const turn = ++this.turn, canvas = this.canvas;
		if (!canvas || !this.size) return;
		let bitmap;
		try {
			bitmap = await decodePicture(this.message.picture);
		} catch (e) {
			if (turn === this.turn) this.fail();
			return;
		}
		if (turn === this.turn) {
			canvas.width = Math.max(1, Math.round(this.size.width * window.devicePixelRatio));
			canvas.height = Math.max(1, Math.round(this.size.height * window.devicePixelRatio));
			const pen = canvas.getContext('2d');
			pen.imageSmoothingQuality = 'high';
			pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		}
		bitmap.close();
	}

	fail() {
		this.broken = true;
		this.shown = false;
		const focused = this.node.contains(document.activeElement);
		this.gone();
		this.node.replaceChildren(el('p', {className: 'chat-picture-words', text: NOT_SHOWN}));
		this.frame = null;
		// Its Hide is gone: the focus stays on the picture's place.
		if (focused) {
			this.node.tabIndex = -1;
			this.node.focus({preventScroll: true});
		}
	}
}
