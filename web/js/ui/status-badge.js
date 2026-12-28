// A person's status shown beside their name (status.js): a small sign with a name for a screen
// reader and a pointer, and nothing at all while the status is Here. A message of the person's
// own shows its words after the sign. The sign has a span of its own, which css/app.css backs
// where the theme's fill would swallow it.

import {el, set} from './dom.js';
import {CUSTOM, statusOf} from '../status.js';

// `className` styles it; `show(status, who)` draws the status code `status` of `who`.
export const statusBadge = (className) => {
	const node = el('span', {className: `status-sign ${className}`, hidden: true});
	node.setAttribute('role', 'img');
	const mark = el('span', {className: 'sign-mark'});
	const words = el('span', {className: 'status-words'});
	node.append(mark);
	return {
		node,
		show(code, who) {
			const status = statusOf(code);
			set(node, 'hidden', !status.sign);
			const own = status.code === CUSTOM;
			set(mark, 'textContent', status.sign);
			set(words, 'textContent', own ? status.label : '');
			// The space between stays out of a tile's flex box, and in a row's line.
			if (own && words.parentNode !== node) node.append(' ', words);
			else if (!own && words.parentNode === node) node.replaceChildren(mark);
			node.classList.toggle('custom', own);
			const label = who ? `${who}: ${status.label}` : status.label;
			if (node.title !== label) {
				node.title = label;
				node.setAttribute('aria-label', label);
			}
		},
	};
};
