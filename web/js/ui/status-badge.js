// A person's status shown beside their name (status.js): a small sign whose note (hover, focus, or
// tap: ui/tip.js) says what it is, and nothing at all while the status is Here. On a tile a
// message of the person's own shows its words after the sign, as far as they fit. A `compact`
// one, in the people panel, is only ever the sign, and its note has the whole message.
// The sign has a span of its own, which css/app.css backs where the theme's fill would swallow it.

import {el, set} from './dom.js';
import {closeTip, tip} from './tip.js';
import {CUSTOM, statusOf} from '../status.js';

// `className` styles it; `show(status)` draws the status code `status`.
export const statusBadge = (className, {compact = false} = {}) => {
	let label = '';
	const node = el('span', {className: `status-sign ${className}`, hidden: true});
	const mark = el('span', {className: 'sign-mark'});
	const text = el('span', {className: 'status-words'});
	node.append(mark);
	tip(node, () => [label], {small: true});
	return {
		node,
		show(code) {
			const status = statusOf(code), words = status.code === CUSTOM && !compact;
			set(node, 'hidden', !status.sign);
			set(mark, 'textContent', status.sign);
			set(text, 'textContent', words ? status.label : '');
			// The space between stays out of a tile's flex box.
			if (words && text.parentNode !== node) node.append(' ', text);
			else if (!words && text.parentNode === node) node.replaceChildren(mark);
			node.classList.toggle('custom', words);
			if (label === status.label) return;
			// A note left open would go on saying the last one.
			closeTip(node);
			label = status.label;
			node.setAttribute('aria-label', label);
		},
	};
};
