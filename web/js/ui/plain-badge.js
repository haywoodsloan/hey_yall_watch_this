// The amber "H.264" badge: shown to a person sharing their screen with Stronger compression
// while it goes out to everyone as H.264 instead of AV1. That happens while someone watching
// cannot play AV1 video, or their computer cannot keep up with it (engine/quality.js,
// `quality.plain`), and it costs about twice the bandwidth, so the badge says so and its note
// (hover, focus, or tap) names the members whose browsers cannot play AV1 (their join said so:
// `Room.plainFor`), or, when none is here, says a viewer's computer cannot keep up.
//
// Only the person sharing is told: labelled on the tile of their own screen (ui/tiles.js), and as
// a compact icon in their own row of the people panel (ui/people.js). It is their upload that
// grows; the viewers see the same picture either way. Its note has no button: nothing on the
// sharer's page can make a viewer's browser or computer decode AV1.

import {el, icon, label, set} from './dom.js';
import {closeTip, tip} from './tip.js';

const COST = 'which requires about twice as much bandwidth.';

const note = (names) => {
	if (!names.length) {
		return [
			el('p', {text: 'A member\'s computer can\'t keep up with AV1 video.'}),
			el('p', {text: `Your stream will automatically use H.264 instead while they watch, ${COST}`}),
		];
	}
	const lead = names.length === 1
		? 'The following member is using a browser that doesn\'t support AV1:'
		: 'The following members are using browsers that don\'t support AV1:';
	return [
		el('p', {text: lead}),
		el('ul', {className: 'tip-names'}, ...names.map((text) => el('li', {text}))),
		el('p', {text: `All streams in this room will automatically use H.264 instead, ${COST}`}),
	];
};

// A badge that stays hidden until `show(true)`. A `compact` one shows only its icon; its word
// stays as its name for a screen reader (ui/dom.js's `label`).
export const plainBadge = (className, {compact = false} = {}) => {
	let names = [];
	const node = el('span', {className: `plain-badge ${className}`, hidden: true},
		icon('warning'), label('H.264', compact));
	node.classList.toggle('compact', compact);
	tip(node, () => note(names));
	return {
		node,
		// `on` while the share goes out as H.264; `who` names the members here who cannot play
		// AV1, if any.
		show(on, who = []) {
			names = who;
			if (!on) closeTip(node);
			set(node, 'hidden', !on);
		},
	};
};
