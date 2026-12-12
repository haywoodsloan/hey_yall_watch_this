// The amber "H.264" badge: shown to a person sharing their screen with Stronger compression
// while it goes out to everyone as H.264 instead of AV1. That happens while someone watching
// cannot play AV1 video, or their computer cannot keep up with it (engine/quality.js,
// `quality.plain`), and it costs about twice the bandwidth, so the badge says so and its note
// (hover, focus or tap) says why and that it ends by itself.
//
// Only the person sharing is told. It is their upload that grows; the viewers see the same
// picture either way.

import {el, icon, set} from './dom.js';
import {closeTip, tip} from './tip.js';

const note = () => [
	el('strong', {text: 'Your screen is going out as H.264'}),
	el('p', {text: 'Someone watching cannot play AV1 video, or their computer cannot keep up '
		+ 'with it. Everyone gets H.264 while they watch, which uses about twice the bandwidth.'}),
	el('p', {text: 'It goes back to AV1 by itself when they stop.'}),
];

// A badge that stays hidden until `show(true)`.
export const plainBadge = (className) => {
	const node = el('span', {className: `plain-badge ${className}`, hidden: true},
		icon('warning'), el('span', {text: 'H.264'}));
	tip(node, note);
	return {
		node,
		show(on) {
			if (!on) closeTip(node);
			set(node, 'hidden', !on);
		},
	};
};
