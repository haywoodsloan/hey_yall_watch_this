// What the sharer's "H.264" badge's note says (ui/plain-badge.js): who the share goes out as
// H.264 for, and what it costs. Words only, so it can be tested without a page.
//
// `who` names the members here whose browsers cannot play the share's stronger codec, and
// `behind` those whose computers said lately that they cannot keep up with it. `codec` is that
// codec as people know it: 'AV1', or 'HEVC' on a computer whose stronger codec is that
// (`Room.plainCodec`). The note is a list of parts, each a paragraph (`text`) or a list of names
// (`names`).

// What it costs, said of the members named and nothing more: the note never says the whole room
// turns to H.264 (Sloan, 2026-12-20), since another viewer's computer may convert the stream for
// them while everyone else keeps the stronger codec.
const COST = 'They get your stream in H.264 instead, which requires about twice as much '
	+ 'bandwidth.';

export const plainHelp = (who = [], behind = [], codec = 'AV1') => {
	const parts = [];
	if (who.length) {
		parts.push({text: who.length === 1
			? `The following member is using a browser that doesn't support ${codec}:`
			: `The following members are using browsers that don't support ${codec}:`});
		parts.push({names: [...who]});
	}
	if (behind.length) {
		parts.push({text: behind.length === 1
			? `The following member's computer can't keep up with ${codec} video:`
			: `The following members' computers can't keep up with ${codec} video:`});
		parts.push({names: [...behind]});
	}
	// Nobody named: a viewer on an older page, which does not say it is behind.
	if (!parts.length) parts.push({text: `A member's computer can't keep up with ${codec} video.`});
	parts.push({text: COST});
	return parts;
};
