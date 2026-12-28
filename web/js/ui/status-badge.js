// A person's status shown beside their name (status.js): a small sign with a name for a screen
// reader and a pointer, and nothing at all while the status is Here. A message of the person's
// own shows its words after the sign.

import {el, set} from './dom.js';
import {CUSTOM, statusOf} from '../status.js';

// `className` styles it; `show(status, who)` draws the status code `status` of `who`.
export const statusBadge = (className) => {
	const node = el('span', {className: `status-sign ${className}`, hidden: true});
	node.setAttribute('role', 'img');
	return {
		node,
		show(code, who) {
			const status = statusOf(code);
			set(node, 'hidden', !status.sign);
			const own = status.code === CUSTOM;
			set(node, 'textContent', own ? `${status.sign} ${status.label}` : status.sign);
			node.classList.toggle('custom', own);
			const label = who ? `${who}: ${status.label}` : status.label;
			if (node.title !== label) {
				node.title = label;
				node.setAttribute('aria-label', label);
			}
		},
	};
};
