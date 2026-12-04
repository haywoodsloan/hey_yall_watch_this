// The red marker for a stream that goes through the server's relay instead of straight
// between browsers. A relayed stream works, but it can be slower and it spends the server's
// bandwidth, so the page says so wherever one is in use.

import {el, icon, set} from './dom.js';

export const people = (count) => (count === 1 ? '1 person' : `${count} people`);

// A marker that stays hidden until `show` is given a label; `title` says more on hover.
export const relayFlag = (className) => {
	const text = el('span');
	const node = el('span', {className: `relay-flag ${className}`, hidden: true},
		icon('relay'), text);
	return {
		node,
		show(label, title) {
			set(text, 'textContent', label);
			set(node, 'title', label ? title : '');
			set(node, 'hidden', !label);
		},
	};
};

// What to tell a viewer whose watch of `what` (say "Ana's screen") is relayed.
export const relayedToYou = (what) => `${what} is reaching you through the server, because `
	+ 'a direct connection could not be made. It can be slower. The page keeps trying to '
	+ 'connect directly.';
