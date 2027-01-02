// A floating note for a small element that needs more words than fit on it. It opens while
// the pointer rests on the element or the keyboard's focus is on it, and a click or tap pins
// it open until the next one. Only one is open at a time.
//
// A note whose content holds a button (ui/lowered-badge.js's "Try again now") can be used: it
// takes the pointer, which may cross the gap from the element into it, a press inside it leaves
// it open, and Tab on the element moves the keyboard's focus into it (it lives elsewhere in the
// page), Shift+Tab goes back, Tab from its last button goes on past the element, and Escape
// closes it. A plain note is only read: it lets the pointer through and closes as it leaves.
//
// Two smaller things look like a label instead of a note, over the middle of their element with
// an arrow to it: a `small` note, a few words that a sign stands for (ui/status-badge.js), and a
// `hint`, the name of something that is only an icon. A hint shows for a pointer or the keyboard's
// focus and leaves pressing the button to the button. So does a `warn`, a full note on a button
// whose warning comes and goes.
//
// The note is placed with `element.style` (the page's CSP allows no style attributes), and
// it lives inside whatever is full screen, or nothing outside that element would be drawn.
// With the whole page full screen (ui/immersive.js) that is the page's body as usual.

import {clearTimer, el} from './dom.js';

const GAP = 8, EDGE = 8, CHECK_MS = 250;
// How long a note that can be used stays once the pointer leaves the element or the note, so
// the pointer can cross the gap between them.
const LEAVE_MS = 250;
const note = el('div', {className: 'tip', id: 'tip', role: 'tooltip', hidden: true});
let anchor = null, pinned = false, timer = 0, acts = false, tiny = false, leaving = 0;
// The window whose timers run the note: a screen may be in one of its own (ui/popouts.js).
let clock = window, clockDoc = document;
// Set while the note hands the keyboard's focus back to its element, which then does not open
// it again.
let quiet = false;

// Under the anchor if there is room, else above it; along it from whichever of its sides is
// nearer the window's edge, and always inside the window. A small one goes over the anchor's
// middle instead, above it if there is room, and its arrow (app.css) stays on that middle.
const place = () => {
	const win = anchor.ownerDocument.defaultView;
	const box = anchor.getBoundingClientRect();
	const width = note.offsetWidth, height = note.offsetHeight;
	const middle = (box.left + box.right) / 2;
	const along = tiny ? middle - width / 2
		: middle > win.innerWidth / 2 ? box.right - width : box.left;
	const left = Math.round(Math.max(EDGE, Math.min(along, win.innerWidth - width - EDGE)));
	const below = box.bottom + GAP, above = box.top - GAP - height;
	const under = tiny ? above < EDGE
		: below + height + EDGE <= win.innerHeight || above < EDGE;
	note.style.left = `${left}px`;
	note.style.top = `${Math.round(Math.max(EDGE, under ? below : above))}px`;
	note.classList.toggle('under', under);
	note.style.setProperty('--arrow', `${Math.round(middle - left)}px`);
};

const stay = () => {
	clearTimer(clock, leaving);
	leaving = 0;
};
const leaveSoon = () => {
	stay();
	leaving = clock.setTimeout(() => {
		leaving = 0;
		closeTip();
	}, LEAVE_MS);
};
// Puts the keyboard's focus on `node` without opening its note.
const focusQuietly = (node) => {
	quiet = true;
	try { node.focus(); } finally { quiet = false; }
};
const buttons = () => [...note.querySelectorAll('button')];

// Closes the note if it is `from`'s (or whoever's, with no `from`). Focus inside it goes back
// to its element.
export const closeTip = (from) => {
	if (!anchor || (from && from !== anchor)) return;
	const was = anchor, focused = note.contains(note.ownerDocument.activeElement);
	anchor.removeAttribute('aria-describedby');
	anchor.removeAttribute('aria-controls');
	if (anchor.hasAttribute('aria-expanded')) anchor.setAttribute('aria-expanded', 'false');
	anchor = null;
	pinned = false;
	acts = false;
	stay();
	clearTimer(clock, timer);
	note.hidden = true;
	note.classList.remove('acts');
	note.setAttribute('role', 'tooltip');
	if (focused && was.isConnected) focusQuietly(was);
};

// False where the note has nothing to say, and so does not open.
const open = (node, content, small) => {
	const nodes = content();
	if (!nodes.length) return false;
	if (anchor !== node) closeTip();
	stay();
	anchor = node;
	const doc = node.ownerDocument;
	clock = doc.defaultView;
	clockDoc = doc;
	note.replaceChildren(...nodes);
	acts = !!note.querySelector('button');
	tiny = small;
	note.classList.toggle('acts', acts);
	note.classList.toggle('small', small);
	note.setAttribute('role', acts ? 'group' : 'tooltip');
	const full = doc.fullscreenElement;
	const home = full && full !== doc.documentElement ? full : doc.body;
	if (note.parentNode !== home) home.append(note);
	note.hidden = false;
	node.removeAttribute(acts ? 'aria-describedby' : 'aria-controls');
	// A small one says what its element is already named, so it describes nothing.
	if (!small) node.setAttribute(acts ? 'aria-controls' : 'aria-describedby', note.id);
	if (node.hasAttribute('aria-expanded')) node.setAttribute('aria-expanded', 'true');
	place();
	// The anchor can move, or go, while the note is open.
	clearTimer(clock, timer);
	timer = clock.setInterval(() => {
		if (!anchor.isConnected || anchor.getClientRects().length === 0) closeTip();
		else place();
	}, CHECK_MS);
	return true;
};

// What the keyboard reaches after `node` in the page's order, or null.
const after = (node) => {
	const all = [...node.ownerDocument.querySelectorAll('button, [href], input, select, textarea, '
		+ '[contenteditable], [tabindex]')].filter((item) => item.tabIndex >= 0 && !item.disabled
		&& !note.contains(item) && item.getClientRects().length > 0);
	return all[all.indexOf(node) + 1] || null;
};

// A press anywhere else in a window closes the note.
export const listenTips = (doc) => {
	doc.addEventListener('pointerdown', (event) => {
		if (anchor && !anchor.contains(event.target) && !note.contains(event.target)) closeTip();
	});
};
listenTips(document);

// A window is going: a note open in it closes, and the note's element comes back.
export const closeTipsIn = (doc) => {
	if (anchor && anchor.ownerDocument === doc) closeTip();
	if (clockDoc === doc) {
		stay();
		clock = window;
		clockDoc = document;
	}
	if (note.ownerDocument === doc) {
		note.remove();
		document.adoptNode(note);
	}
};
note.addEventListener('pointerenter', () => {
	if (anchor && acts) stay();
});
note.addEventListener('pointerleave', (event) => {
	if (anchor && acts && !pinned && !anchor.contains(event.relatedTarget)) leaveSoon();
});
note.addEventListener('keydown', (event) => {
	if (!anchor) return;
	const back = anchor;
	if (event.key === 'Escape') {
		event.preventDefault();
		closeTip();
		focusQuietly(back);
	} else if (event.key === 'Tab') {
		const all = buttons(), at = all.indexOf(note.ownerDocument.activeElement);
		if (event.shiftKey ? at > 0 : at < all.length - 1) return;
		event.preventDefault();
		if (event.shiftKey) {
			back.focus();
			return;
		}
		const next = after(back);
		closeTip();
		if (next) next.focus();
		else focusQuietly(back);
	}
});
note.addEventListener('focusout', (event) => {
	if (anchor && !pinned && !note.contains(event.relatedTarget)
		&& !anchor.contains(event.relatedTarget)) closeTip();
});

// Gives `node` a note; `content` returns the nodes to show, read each time the note opens. A
// button in them that has acted can close the note with `closeTip()`. With `small` they are a
// few words, the same as the element's own name for a screen reader.
export const tip = (node, content, {small = false} = {}) => {
	node.tabIndex = 0;
	node.setAttribute('role', 'button');
	node.setAttribute('aria-expanded', 'false');
	node.addEventListener('pointerenter', () => open(node, content, small));
	node.addEventListener('pointerleave', (event) => {
		if (pinned || anchor !== node) return;
		if (!acts) closeTip(node);
		else if (!note.contains(event.relatedTarget)) leaveSoon();
	});
	node.addEventListener('focus', () => {
		if (!quiet) open(node, content, small);
	});
	node.addEventListener('blur', (event) => {
		if (!note.contains(event.relatedTarget)) closeTip(node);
	});
	node.addEventListener('click', (event) => {
		event.stopPropagation();
		const pin = !(anchor === node && pinned);
		if (pin) {
			if (open(node, content, small)) pinned = true;
		} else {
			closeTip(node);
			pinned = false;
		}
	});
	node.addEventListener('dblclick', (event) => event.stopPropagation());
	node.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') closeTip(node);
		else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			node.click();
		} else if (event.key === 'Tab' && !event.shiftKey && anchor === node && acts) {
			const first = buttons()[0];
			if (!first) return;
			event.preventDefault();
			first.focus();
		}
	});
};

// Calls `show` as a pointer comes onto `button` or the keyboard's focus reaches it, and `hide` as
// they leave or on Escape. A finger only presses it.
const reached = (button, show, hide) => {
	button.addEventListener('pointerenter', (event) => {
		if (event.pointerType !== 'touch') show();
	});
	button.addEventListener('focus', () => {
		if (button.matches(':focus-visible')) show();
	});
	button.addEventListener('pointerleave', hide);
	button.addEventListener('blur', hide);
	button.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') hide();
	});
};

// Shows the name of `button`, or of anything else that is only an icon (its `aria-label`, read
// each time), while the pointer is on it or the keyboard's focus is, until it is pressed. It must
// have no `title`, or the browser shows its own as well.
export const hint = (button) => {
	const hide = () => closeTip(button);
	reached(button, () => open(button, () => [button.getAttribute('aria-label') || ''], true), hide);
	button.addEventListener('pointerdown', hide);
	button.addEventListener('click', hide);
};

// Gives `button` a warning that comes and goes: call what this returns with whether it holds now.
// While it does, the button is a `warning` (app.css), and a note with `content`'s nodes takes the
// place of its `title`, at once if the pointer or the keyboard's focus is already there. Pressing
// the button is left to the button.
export const warn = (button, content) => {
	const {title} = button;
	let on = false;
	const show = () => {
		if (on) open(button, content, false);
	};
	// The button may have another note (`tip`), which is not this one's to close.
	reached(button, show, () => {
		if (on) closeTip(button);
	});
	return (now) => {
		if (now === on) return;
		on = now;
		button.classList.toggle('warning', on);
		button.title = on ? '' : title;
		if (!on) closeTip(button);
		else if (button.matches(':hover, :focus-visible')) show();
	};
};
