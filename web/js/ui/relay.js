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

// The marker for this page's watch of `what` (say "Ana's screen"): relayed, turned away by a
// relay that has sent its allowance for the day, or neither (an empty label).
export const watchFlag = (watcher, what) => {
	if (watcher.spent && !watcher.live) {
		return ['Relay limit reached', `${what} could not connect to you directly, and the `
			+ 'server has relayed as much as it allows for today. The page keeps trying to '
			+ 'connect directly.'];
	}
	if (watcher.path !== 'relay') return ['', ''];
	const small = watcher.stats && watcher.stats.small && !watcher.voice
		? ' The server relays a smaller picture to limit its data use.' : '';
	return ['Relayed', `${what} is reaching you through the server, because a direct `
		+ `connection could not be made. It can be slower.${small} The page keeps trying to `
		+ 'connect directly.'];
};
