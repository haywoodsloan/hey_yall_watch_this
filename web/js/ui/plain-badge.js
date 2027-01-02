// The accent-colored "H.264" badge: shown to a person sharing their screen with Stronger
// compression while it goes out to everyone as H.264 instead of its stronger codec (AV1, or
// HEVC on a computer whose GPU encodes that and not AV1: `Room.plainCodec`). That happens
// while someone watching cannot play that codec, or their computer cannot keep up with it
// (engine/quality.js, `quality.plain`), and it costs about twice the bandwidth, so the badge
// says so and its note (hover, focus, or tap) names the members whose browsers cannot play
// it (their join said so: `Room.plainFor`) and those whose computers said lately they cannot
// keep up (`behind` signals: `Room.behindFor`), each under its own line (ui/plain-help.js),
// or, when nobody is named (a viewer on an older page), says a member's computer cannot keep
// up.
//
// Only the person sharing is told: labelled on the tile of their own screen (ui/tiles.js), and as
// a compact icon in their own row of the people panel (ui/people.js). It is their upload that
// grows; the viewers see the same picture either way. Its note has no button: nothing on the
// sharer's page can make a viewer's browser or computer decode the codec.

import {el, icon, label, set} from './dom.js';
import {plainHelp} from './plain-help.js';
import {closeTip, tip} from './tip.js';

const note = (who, behind, codec) => plainHelp(who, behind, codec).map((part) => (part.names
	? el('ul', {className: 'tip-names'}, ...part.names.map((text) => el('li', {text})))
	: el('p', {text: part.text})));

// A badge that stays hidden until `show(true)`. A `compact` one shows only its icon; its word
// stays as its name for a screen reader (ui/dom.js's `label`).
export const plainBadge = (className, {compact = false} = {}) => {
	let names = [], behindNames = [], codecWord = 'AV1';
	const node = el('span', {className: `plain-badge ${className}`, hidden: true},
		icon('warning'), label('H.264', compact));
	node.classList.toggle('compact', compact);
	tip(node, () => note(names, behindNames, codecWord));
	return {
		node,
		// `on` while the share goes out as H.264; `who` names the members here who cannot play
		// its stronger codec (`codec`, 'AV1' or 'HEVC'), and `behind` those whose computers
		// cannot keep up with it, if any.
		show(on, who = [], behind = [], codec = 'AV1') {
			names = who;
			behindNames = behind;
			codecWord = codec;
			if (!on) closeTip(node);
			set(node, 'hidden', !on);
		},
	};
};
