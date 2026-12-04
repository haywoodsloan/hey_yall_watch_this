// The red "Relayed" badge: shown to a person whose own watch of someone's stream goes
// through the server's relay instead of straight between the two browsers. A relayed stream
// works, but direct is better, so the badge says so and its note (hover, focus or tap) says
// what that means, why it happens and what to try.
//
// Only the viewer on the relayed end is told. It is their connection to the sharer that
// could not be made, and they are the one who can do something about it.

import {engine} from '../engine/index.js';
import {el, icon, set} from './dom.js';
import {relayHelp} from './relay-help.js';
import {closeTip, tip} from './tip.js';

const note = (who, kinds) => {
	const help = relayHelp(who, kinds, engine.rtc);
	return [
		el('strong', {text: help.title}),
		el('p', {text: help.means}),
		el('p', {text: help.why}),
		el('p', {className: 'tip-lead', text: 'What to try'}),
		el('ul', null, ...help.tips.map((text) => el('li', {text}))),
		el('p', {text: help.after}),
	];
};

// A badge that stays hidden until `show` names relayed streams.
export const relayBadge = (className) => {
	let who = '', kinds = [];
	const node = el('span', {className: `relay-badge ${className}`, hidden: true},
		icon('relay'), el('span', {text: 'Relayed'}));
	tip(node, () => note(who, kinds));
	return {
		node,
		// `name`'s streams of `relayed` kinds ('screen', 'mic') reach this person through the
		// relay; none takes the badge away.
		show(name, relayed) {
			who = name;
			kinds = relayed;
			if (!relayed.length) closeTip(node);
			set(node, 'hidden', !relayed.length);
		},
	};
};
