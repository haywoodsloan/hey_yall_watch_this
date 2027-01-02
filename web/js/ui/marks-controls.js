// The buttons for marks on a tile, one set in its bar and one in its corner for full screen
// (ui/tiles.js), and the note that tells a sharer not looking at their screen that someone marks
// it.

import {$, el, icon, set, swap} from './dom.js';
import {closeTip, tip} from './tip.js';

const button = (name, words, onClick) => {
	const node = el('button', {type: 'button', className: `icon-button mark-button mark-${name}`,
		hidden: true}, icon(name), el('span', {className: 'mark-words'}));
	node.label = '';
	const say = (label) => {
		if (node.label === label) return;
		node.label = label;
		node.title = label;
		node.setAttribute('aria-label', label);
	};
	node.say = say;
	node.words = (text) => set(node.children[1], 'textContent', text);
	node.words(words);
	say(words);
	node.addEventListener('click', (event) => {
		event.stopPropagation();
		onClick();
		// A press leaves the focus on the button, where Safari would not put it.
		if (!node.hidden) node.focus();
	});
	node.addEventListener('dblclick', (event) => event.stopPropagation());
	return node;
};

const pressed = (node, on) => {
	const word = String(on);
	if (node.getAttribute('aria-pressed') !== word) node.setAttribute('aria-pressed', word);
};

// `act` is {draw(), keep(), clearMine(), clearAll(), marks()}.
export const markButtons = (act) => {
	// Why Draw is unavailable, while it is: the words of its note.
	let why = '';
	const draw = button('draw', 'Draw', () => {
		if (!why) act.draw();
	});
	const keep = button('keep', 'Keep lines', act.keep);
	const clearMine = button('clear-mine', 'Clear mine', act.clearMine);
	const clearAll = button('clear-all', 'Clear all', act.clearAll);
	const marks = button('marks', 'Marks: on', act.marks);
	tip(draw, () => (why ? [el('p', {text: why})] : []));
	draw.removeAttribute('aria-expanded');
	const nodes = [draw, keep, clearMine, clearAll, marks];

	return {
		nodes, draw, keep, clearMine, clearAll, marks,
		// `state` is {draw: 'on', 'off', 'gone', or the words of why not, label, keep, clearAll,
		// marks: 'on', 'off', or ''}. `focus()` moves the focus off a button that goes.
		update(state, focus) {
			const held = draw.ownerDocument.activeElement;
			const drawing = state.draw === 'on';
			why = ['on', 'off', 'gone'].includes(state.draw) ? '' : state.draw;
			if (!why) closeTip(draw);
			draw.classList.toggle('unavailable', !!why);
			if (why) draw.setAttribute('aria-disabled', 'true');
			else {
				draw.removeAttribute('aria-disabled');
				draw.removeAttribute('aria-expanded');
			}
			draw.say(state.label);
			swap(draw.firstChild, drawing ? 'check' : 'draw');
			pressed(draw, drawing);
			pressed(keep, state.keep);
			swap(keep.firstChild, state.keep ? 'check' : 'keep');
			const word = state.marks === 'off' ? 'Marks: off' : 'Marks: on';
			marks.words(word);
			marks.say(word);
			set(draw, 'hidden', state.draw === 'gone');
			set(keep, 'hidden', !drawing);
			set(clearMine, 'hidden', !drawing);
			set(clearAll, 'hidden', !state.clearAll);
			set(marks, 'hidden', !state.marks);
			if (nodes.includes(held) && held.hidden) {
				if ((held === keep || held === clearMine) && !draw.hidden) draw.focus();
				else focus();
			}
		},
	};
};

// Someone whose last mark came this long ago is no longer said to be marking.
export const NOTE_MS = 10000;
// A screen reader hears the note at most this often.
const SAID_MS = 30000;

// The words for `writers` ([{name, line, point}]), or '' for no one. A kind Focus quiets
// (`ripples`, `drawings`) is not counted.
export const noteWords = (marked, {ripples, drawings} = {}) => {
	const writers = marked.map(({name, line, point}) =>
		({name, line: line && !drawings, point: point && !ripples}))
		.filter((writer) => writer.line || writer.point);
	if (!writers.length) return '';
	const does = writers.some((writer) => writer.line) ? 'drawing on' : 'pointing at';
	const [first, second] = writers;
	const who = writers.length === 1 ? `${first.name} is`
		: writers.length === 2 ? `${first.name} and ${second.name} are`
			: `${first.name} and ${writers.length - 1} others are`;
	return `${who} ${does} your screen`;
};

// The note at the bottom of the stage. `show()` is its button's; `gone()` moves the focus when
// the note goes from under it; `changed()` says it came, went, or changed its words.
export class SharerNote {
	constructor({show, gone, changed}) {
		this.node = $('stage-note');
		this.words = $('stage-note-words');
		this.button = $('stage-note-show');
		this.said = $('stage-note-said');
		this.saidAt = -Infinity;
		this.gone = gone;
		this.changed = changed;
		this.button.addEventListener('click', show);
	}

	// `words` as they stand now, '' for no note; `end` takes it down whatever holds it.
	update(words, end = false) {
		const {node} = this;
		const held = node.ownerDocument.activeElement === this.button;
		// It stays while the pointer is on it or its button has the keyboard's focus.
		if (!words && !end && !node.hidden
			&& (node.matches(':hover') || this.button.matches(':focus-visible'))) return;
		const was = node.hidden ? '' : this.words.textContent;
		if (words === was) return;
		set(node, 'hidden', !words);
		if (words) {
			set(this.words, 'textContent', words);
			const now = performance.now();
			if (!was && now - this.saidAt >= SAID_MS) {
				this.saidAt = now;
				this.said.textContent = words;
			}
		} else {
			this.said.textContent = '';
			if (held) this.gone();
		}
		this.changed();
	}
}
