// A pasted picture on the page. The tray above the chat box holds it until it is sent.

import {PictureError, UNREADABLE, decodePicture, preparePicture} from '../chat-picture.js';
import {fileMost} from '../chat-picture-file.js';
import {$, set} from './dom.js';

export const GETTING_READY = 'Getting the picture ready…';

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
