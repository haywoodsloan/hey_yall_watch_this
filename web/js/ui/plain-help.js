// What the sharer's "H.264" badge's note says (ui/plain-badge.js): who the share goes out as
// H.264 for, and what it costs. Words only, so it can be tested without a page.
//
// `who` names the members here whose browsers cannot play AV1, and `behind` those whose
// computers said lately that they cannot keep up with it. The note is a list of parts, each a
// paragraph (`text`) or a list of names (`names`).

const COST = 'which requires about twice as much bandwidth.';
const WHILE = `Your stream will automatically use H.264 instead while they watch, ${COST}`;
const ALL = `All streams in this room will automatically use H.264 instead, ${COST}`;

export const plainHelp = (who = [], behind = []) => {
	const parts = [];
	if (who.length) {
		parts.push({text: who.length === 1
			? 'The following member is using a browser that doesn\'t support AV1:'
			: 'The following members are using browsers that don\'t support AV1:'});
		parts.push({names: [...who]});
	}
	if (behind.length) {
		parts.push({text: behind.length === 1
			? 'The following member\'s computer can\'t keep up with AV1 video:'
			: 'The following members\' computers can\'t keep up with AV1 video:'});
		parts.push({names: [...behind]});
	}
	// Nobody named: a viewer on an older page, which does not say it is behind.
	if (!parts.length) parts.push({text: 'A member\'s computer can\'t keep up with AV1 video.'});
	parts.push({text: who.length ? ALL : WHILE});
	return parts;
};
