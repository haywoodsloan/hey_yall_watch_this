// The marks drawn over one tile's picture (ui/tiles.js): lines as SVG, a ring and a name for
// each point, the names beside lines, and the keyboard's crosshair. Its wrapper takes no
// presses and is hidden from screen readers. Drawn anew each frame from what marks.js holds, by
// changing only what differs.

import {COLORS} from '../marks-board.js';
import {set} from './dom.js';
import {labelPlace, toFrame} from './marks-place.js';

const SVG = 'http://www.w3.org/2000/svg';

const div = (doc, className) => {
	const node = doc.createElement('div');
	node.className = className;
	return node;
};

const style = (node, name, value) => {
	if (node.style[name] !== value) node.style[name] = value;
};
const attribute = (node, name, value) => {
	if (node.getAttribute(name) !== value) node.setAttribute(name, value);
};

export class MarksLayer {
	constructor() {
		this.node = div(document, 'tile-marks');
		this.node.dataset.theme = 'dark';
		this.node.setAttribute('aria-hidden', 'true');
		this.svg = document.createElementNS(SVG, 'svg');
		this.cross = div(document, 'marks-cross');
		this.cross.hidden = true;
		this.node.append(this.svg, this.cross);
		// What is drawn, by key, kept so that a ring's animation runs once.
		this.drawn = new Map();
	}

	// The node kept under `key`, made by `make` the first time and marked as still in use.
	keep(key, make, used) {
		let node = this.drawn.get(key);
		if (!node) {
			node = make();
			this.drawn.set(key, node);
		}
		used.add(key);
		return node;
	}

	path(className) {
		const node = document.createElementNS(SVG, 'path');
		node.setAttribute('class', className);
		return node;
	}

	label(key, anchor, color, words, view, taken, used) {
		const node = this.keep(key, () => {
			const made = div(document, 'marks-label');
			this.node.append(made);
			return made;
		}, used);
		if (node.textContent !== words) {
			node.textContent = words;
			node.wide = 0;
		}
		style(node, 'backgroundColor', color);
		if (!node.wide) {
			set(node, 'hidden', false);
			node.wide = node.offsetWidth;
			node.tall = node.offsetHeight;
		}
		const size = {width: node.wide, height: node.tall};
		const at = labelPlace(anchor, size, view, taken);
		set(node, 'hidden', !at);
		if (!at) return;
		style(node, 'left', `${Math.round(at.x)}px`);
		style(node, 'top', `${Math.round(at.y)}px`);
		taken.push({...at, ...size});
	}

	// Draws `marks` (marks.js's `view`, or null) on the picture in `box` of a `frame`.
	// `words(from)` names a mark's person, `still` is set where motion is to be reduced, and
	// `cross` is the crosshair's {u, v} while it shows.
	draw({marks, box, frame, words, still, cross}) {
		const used = new Set(), taken = [];
		const view = {left: 0, top: 0, width: frame.width, height: frame.height};
		const at = ([u, v]) => toFrame(u, v, box);
		if (marks && box.width > 0) {
			const newest = new Map();
			for (const line of marks.lines) {
				const points = line.points.map(at);
				const d = points.map((point, index) =>
					`${index ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join('')
					// One point alone still draws its round end.
					+ (points.length === 1 ? 'l0 0' : '');
				const group = this.keep(`l:${line.from}:${line.m}`, () => {
					const made = document.createElementNS(SVG, 'g');
					made.append(this.path('marks-edge'), this.path('marks-line'));
					this.svg.append(made);
					return made;
				}, used);
				for (const path of group.children) attribute(path, 'd', d);
				style(group.lastChild, 'stroke', COLORS[line.c]);
				style(group, 'opacity', still || line.left >= 1 ? '' : String(line.left));
				attribute(group, 'data-from', String(line.from));
				newest.set(line.from, {line, points});
			}
			for (const point of marks.points) {
				const place = at([point.u, point.v]);
				const node = this.keep(`p:${point.from}:${point.m}`, () => {
					const made = div(document, 'marks-point');
					made.append(div(document, 'marks-ring'));
					made.dataset.from = point.from;
					this.node.append(made);
					return made;
				}, used);
				style(node, 'left', `${place.x.toFixed(1)}px`);
				style(node, 'top', `${place.y.toFixed(1)}px`);
				style(node.firstChild, 'borderColor', COLORS[point.c]);
				this.label(`P:${point.from}`, place, COLORS[point.c], words(point.from), view, taken,
					used);
			}
			for (const [from, {line, points}] of newest) {
				const anchor = points.reduce((best, point) => (point.x > best.x ? point : best));
				this.label(`L:${from}`, anchor, COLORS[line.c], words(from), view, taken, used);
			}
		}
		for (const [key, node] of this.drawn) {
			if (used.has(key)) continue;
			node.remove();
			this.drawn.delete(key);
		}
		set(this.cross, 'hidden', !cross);
		if (cross) {
			const place = at([cross.u, cross.v]);
			style(this.cross, 'left', `${place.x.toFixed(1)}px`);
			style(this.cross, 'top', `${place.y.toFixed(1)}px`);
		}
	}
}
