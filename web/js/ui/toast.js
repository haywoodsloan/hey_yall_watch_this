// Short messages along the bottom of the page: what just happened, or what went wrong. `shown`
// is how long one stays, in ms.

import {$, el} from './dom.js';

const SHOWN_MS = 5000, MOST = 4;
// What a room says as it opens (who you are, the microphone muted) stays longer, to be read
// (Sloan, 2026-12-20).
export const JOIN_SHOWN_MS = 8000;

export const toast = (text, bad = false, shown = SHOWN_MS) => {
	// An open dialog dims and silences the page behind it, so it shows its own messages.
	const host = document.querySelector('dialog[open] .toasts') || $('toasts');
	if (!host || !text) return;
	// The same message twice in a row is said once.
	const last = host.lastElementChild;
	if (last && last.textContent === text && !last.classList.contains('leaving')) return;
	const node = el('div', {className: bad ? 'toast bad' : 'toast', text});
	host.append(node);
	while (host.children.length > MOST) host.firstElementChild.remove();
	setTimeout(() => {
		node.classList.add('leaving');
		setTimeout(() => node.remove(), 300);
	}, shown);
};
