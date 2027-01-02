// Short messages along the bottom of the page: what just happened, or what went wrong. `shown`
// is how long one stays, in ms.

import {$, el} from './dom.js';

const SHOWN_MS = 5000, MOST = 4;
// What a room says as it opens (who you are, the microphone muted) stays longer, to be read
// (Sloan, 2026-12-20).
export const JOIN_SHOWN_MS = 8000;

// `quiet` keeps it from a screen reader where something else says the same, but not inside a
// dialog, past which nothing else is heard. Gives whether a toast inside a dialog says it.
export const toast = (text, bad = false, shown = SHOWN_MS, quiet = false) => {
	// An open dialog dims and silences the page behind it, so it shows its own messages.
	const inside = document.querySelector('dialog[open] .toasts');
	const host = inside || $('toasts');
	if (!host || !text) return false;
	// The same message twice in a row is said once.
	const last = host.lastElementChild;
	if (last && last.textContent === text && !last.classList.contains('leaving')) return !!inside;
	const node = el('div', {className: bad ? 'toast bad' : 'toast', text});
	if (quiet && !inside) node.setAttribute('aria-hidden', 'true');
	host.append(node);
	while (host.children.length > MOST) host.firstElementChild.remove();
	setTimeout(() => {
		node.classList.add('leaving');
		setTimeout(() => node.remove(), 300);
	}, shown);
	return !!inside;
};
