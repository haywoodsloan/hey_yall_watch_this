// A floating note for a small element that needs more words than fit on it. It opens while
// the pointer rests on the element or the keyboard's focus is on it, and a click or tap pins
// it open until the next one. Only one is open at a time.
//
// The note is placed with `element.style` (the page's CSP allows no style attributes), and
// it lives inside whatever is full screen, or nothing outside that element would be drawn.
// With the whole page full screen (ui/immersive.js) that is the page's body as usual.

import {el} from './dom.js';

const GAP = 8, EDGE = 8, CHECK_MS = 250;
const note = el('div', {className: 'tip', id: 'tip', role: 'tooltip', hidden: true});
let anchor = null, pinned = false, timer = 0;

// Under the anchor if there is room, else above it; along it from whichever of its sides is
// nearer the window's edge, and always inside the window.
const place = () => {
	const box = anchor.getBoundingClientRect();
	const width = note.offsetWidth, height = note.offsetHeight;
	const middle = (box.left + box.right) / 2;
	const along = middle > window.innerWidth / 2 ? box.right - width : box.left;
	const left = Math.max(EDGE, Math.min(along, window.innerWidth - width - EDGE));
	const below = box.bottom + GAP, above = box.top - GAP - height;
	const top = below + height + EDGE <= window.innerHeight || above < EDGE ? below : above;
	note.style.left = `${Math.round(left)}px`;
	note.style.top = `${Math.round(Math.max(EDGE, top))}px`;
};

// Closes the note if it is `from`'s (or whoever's, with no `from`).
export const closeTip = (from) => {
	if (!anchor || (from && from !== anchor)) return;
	anchor.removeAttribute('aria-describedby');
	anchor.setAttribute('aria-expanded', 'false');
	anchor = null;
	pinned = false;
	clearInterval(timer);
	note.hidden = true;
};

const open = (node, content) => {
	if (anchor !== node) closeTip();
	anchor = node;
	note.replaceChildren(...content());
	const full = document.fullscreenElement;
	const home = full && full !== document.documentElement ? full : document.body;
	if (note.parentNode !== home) home.append(note);
	note.hidden = false;
	node.setAttribute('aria-describedby', note.id);
	node.setAttribute('aria-expanded', 'true');
	place();
	// The anchor can move, or go, while the note is open.
	clearInterval(timer);
	timer = setInterval(() => {
		if (!anchor.isConnected || anchor.getClientRects().length === 0) closeTip();
		else place();
	}, CHECK_MS);
};

document.addEventListener('pointerdown', (event) => {
	if (anchor && !anchor.contains(event.target)) closeTip();
});

// Gives `node` a note; `content` returns the nodes to show, read each time the note opens.
export const tip = (node, content) => {
	node.tabIndex = 0;
	node.setAttribute('role', 'button');
	node.setAttribute('aria-expanded', 'false');
	node.addEventListener('pointerenter', () => open(node, content));
	node.addEventListener('pointerleave', () => {
		if (!pinned) closeTip(node);
	});
	node.addEventListener('focus', () => open(node, content));
	node.addEventListener('blur', () => closeTip(node));
	node.addEventListener('click', (event) => {
		event.stopPropagation();
		const pin = !(anchor === node && pinned);
		if (pin) open(node, content);
		else closeTip(node);
		pinned = pin;
	});
	node.addEventListener('dblclick', (event) => event.stopPropagation());
	node.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') closeTip(node);
		else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			node.click();
		}
	});
};
