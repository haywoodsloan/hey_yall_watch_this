// A box to write plain text in that is not a textarea: an element the browser edits
// (`contenteditable`, plain text only where the browser offers that). Text in it can flow
// around something beside its lines, which a textarea's cannot: chat-view.js keeps the chat's
// text clear of Send that way.
//
// What it holds is read back as plain text, the way it shows. Browsers keep a line break as a
// line feed, as a `<br>`, or as a line of its own (`<div>`), each in their own way, and add one
// more at the end of a line so that an empty line shows; the last line break of a line of its
// own never shows, so it is not counted (`plainOf`). A paste goes in as plain text, cut to
// `most` characters as a textarea's `maxlength` would, and typing stops there too.
//
// The element gets a `value` of its own, as a textarea has, so code and tests read and set the
// text the same way.

// Elements that are a line of their own.
const BLOCKS = new Set(['DIV', 'P']);

// The text under `node` (an element or a fragment), with every line break as a line feed.
// `whole` drops the last line break of each line of its own, which does not show; the text
// up to the caret keeps it, so that its length is the caret's place in the whole.
export const plainOf = (node, whole = true) => {
	const lines = [];
	let run = null;
	const close = () => {
		if (run === null) return;
		lines.push(whole && run.endsWith('\n') ? run.slice(0, -1) : run);
		run = null;
	};
	for (const child of node.childNodes) {
		if (child.nodeType === 3) run = (run ?? '') + child.data;
		else if (child.nodeName === 'BR') run = (run ?? '') + '\n';
		else if (BLOCKS.has(child.nodeName)) {
			close();
			lines.push(plainOf(child, whole));
		} else if (child.nodeType === 1 || child.nodeType === 11) {
			// Anything else (formatting a browser added) is read for its text, its lines joined.
			run = (run ?? '') + plainOf(child, false);
		}
	}
	close();
	return lines.join('\n');
};

export class PlainBox {
	// `rework(text, data, before, after)` may give a paste another form ('' leaves it): `data`
	// is the clipboard's, and `before` and `after` what the box holds on either side.
	// `onPicture(file)` is given the first picture of a paste that has no text.
	constructor(element, {most, rework = () => '', onPicture = () => {}}) {
		this.element = element;
		this.most = most;
		this.rework = rework;
		this.onPicture = onPicture;
		// Plain text only where the browser offers it (all current ones do); elsewhere, rich
		// editing with every way to format turned away below.
		this.mode = 'plaintext-only';
		try {
			element.contentEditable = this.mode;
			if (element.contentEditable !== this.mode) throw new Error();
		} catch {
			this.mode = 'true';
		}
		this.on = false;
		const box = this;
		Object.defineProperty(element, 'value', {
			configurable: true,
			get: () => box.value,
			set: (text) => { box.value = text; },
		});
		element.addEventListener('beforeinput', (event) => this.guard(event));
		element.addEventListener('paste', (event) => this.paste(event));
	}

	get value() {
		return plainOf(this.element);
	}

	set value(text) {
		this.element.textContent = String(text);
	}

	// Whether the box takes text: off, it can be neither written in nor focused.
	set on(on) {
		this.enabled = on;
		this.element.contentEditable = on ? this.mode : 'false';
		if (on) this.element.removeAttribute('aria-disabled');
		else this.element.setAttribute('aria-disabled', 'true');
	}

	get on() {
		return this.enabled;
	}

	// The caret's place in `value` (the start of a selection), or -1 with no caret in the box.
	get caret() {
		const selection = document.getSelection();
		if (!selection.rangeCount) return -1;
		const range = selection.getRangeAt(0);
		if (!this.element.contains(range.startContainer)) return -1;
		const before = document.createRange();
		before.selectNodeContents(this.element);
		before.setEnd(range.startContainer, range.startOffset);
		return plainOf(before.cloneContents(), false).length;
	}

	// Whether the caret stands at the end of the text, with nothing selected.
	get atEnd() {
		const selection = document.getSelection();
		return selection.isCollapsed && this.caret === this.value.length;
	}

	// The text before the caret.
	get before() {
		const caret = this.caret;
		return caret < 0 ? '' : this.value.slice(0, caret);
	}

	// Focuses the box, with the caret at the end unless it already stands in it.
	focus() {
		this.element.focus();
		const selection = document.getSelection();
		if (selection.rangeCount && this.element.contains(selection.anchorNode)) return;
		selection.selectAllChildren(this.element);
		selection.collapseToEnd();
	}

	// Writes `text` in place of everything before the caret, as typing would: it can be undone.
	complete(text) {
		const selection = document.getSelection();
		if (this.caret < 0) return;
		const {endContainer, endOffset} = selection.getRangeAt(0);
		selection.setBaseAndExtent(this.element, 0, endContainer, endOffset);
		document.execCommand('insertText', false, text);
	}

	// How many characters the selection holds (none when it is outside the box).
	selected() {
		const selection = document.getSelection();
		if (!selection.rangeCount || selection.isCollapsed) return 0;
		const range = selection.getRangeAt(0);
		if (!this.element.contains(range.commonAncestorContainer)) return 0;
		return plainOf(range.cloneContents(), false).length;
	}

	// Formatting is turned away where the browser would allow it, and typing stops at `most`.
	guard(event) {
		const type = event.inputType || '';
		if (type.startsWith('format')) {
			event.preventDefault();
			return;
		}
		if (type === 'insertText' && event.data && !event.isComposing
			&& this.value.length - this.selected() + event.data.length > this.most) {
			event.preventDefault();
		}
	}

	// A paste goes in as plain text, cut to what fits under `most`. Where `rework` gives it
	// another form, that is a second edit, so one undo brings back what was pasted.
	paste(event) {
		const data = event.clipboardData;
		if (!data) return;
		event.preventDefault();
		const value = this.value, selected = this.selected(), caret = this.caret;
		const room = Math.max(0, this.most - value.length + selected);
		const pasted = data.getData('text/plain');
		// Word processors and spreadsheets copy a picture with the text: the text goes in.
		if (!pasted) {
			const picture = [...data.files || []].find((file) => file.type.startsWith('image/'));
			if (picture) this.onPicture(picture);
		}
		const text = pasted.replace(/\r\n?/g, '\n').slice(0, room);
		if (!text) return;
		const other = caret < 0 ? ''
			: this.rework(text, data, value.slice(0, caret), value.slice(caret + selected));
		const selection = document.getSelection();
		// Marks where the paste starts: a range stays put while text goes in at its end.
		const start = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
		if (start) start.collapse(true);
		document.execCommand('insertText', false, text);
		if (!other || !start || other.length > room) return;
		selection.setBaseAndExtent(start.startContainer, start.startOffset,
			selection.focusNode, selection.focusOffset);
		// Only over exactly what was pasted, however the browser keeps it.
		if (this.selected() === text.length) document.execCommand('insertText', false, other);
		else selection.collapseToEnd();
	}
}
