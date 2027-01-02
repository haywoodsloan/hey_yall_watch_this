// Everything a person is told about reporting someone (reports.js): the question on a computer
// (ui/report-dialog.js) and on a TV (ui/tv-people.js), the notice of what came of a report, and
// what the room's owner is told (room.js). The words speak for Sloan, as the room rules do
// (CLAUDE.md, "Room rules and reports").

import {CHILD, RULES} from './reports.js';

// What a report is about: as a choice reads on a computer, as a sentence names it, and as a
// TV's button that makes the report reads. A TV's buttons say what is reported, never whom,
// which the page's heading says (Sloan, 2027-01-02).
export const REASONS = {
	[RULES]: {label: 'Breaking the room rules', named: 'breaking the room rules',
		button: 'Report rule break'},
	// Sloan's name for it (2027-01-02). It is wider than what the tip line takes, which is the
	// sexual exploitation of children, so HELP says which report goes where.
	[CHILD]: {label: 'Child abuse material', named: 'child abuse material',
		button: 'Report child abuse material'},
};

// Where the sexual abuse of a child is reported in the US: the CyberTipline of the National
// Center for Missing & Exploited Children, whose own pages give this address and this number.
export const TIPLINE = {address: 'report.cybertip.org', href: 'https://report.cybertip.org/',
	phone: '1-800-843-5678'};

// How to report child abuse material to the authorities. Each sentence has a reason:
// - A child in danger now is for the emergency number, as the tip line's own page says first.
// - The site can't report for anyone, since it never sees what is shared in a room, so nobody
//   may take telling the room's owner for telling the authorities.
// - The tip line takes sexual abuse alone. Any other abuse of a child is for the police, as
//   everything is outside the US.
// - Keeping or passing on a picture of it is a crime in the US and elsewhere, even to report
//   it, so the help asks for what a report needs instead: when, and under which names.
// It never says to delete anything, to look again, or to send anything anywhere.
// In three parts, the address in the middle, so a computer can make it a link. A TV opens
// nothing outside its app, and shows it as words.
export const HELP = ['If a child is in danger right now, call 911 or your local emergency number. '
	+ 'This site can\'t see what is shared in a room, so report child abuse material to the '
	+ 'authorities yourself. In the US, the National Center for Missing & Exploited Children takes '
	+ 'reports of sexual abuse at ', TIPLINE.address, ` or ${TIPLINE.phone}. For other abuse, or `
	+ 'anywhere else, tell your local police. Do not save, record, or share what you saw, even to '
	+ 'report it: that can be a crime. Instead, write down the time and the names people used.'];

// For a report of `name` for `why` that stands at `state` (reports.js), to `owner`, the room's
// owner: what is said, whether the person can make the report now, and whether HELP goes with
// it. `tv` names what else a TV can do about someone, where a computer has other things.
export const reportWords = (state, name, owner, tv, why = RULES) => {
	const also = tv ? `block ${name} on this TV` : `hide ${name}'s screen or mute them`;
	const told = why === CHILD ? ` for ${REASONS[CHILD].named}` : '';
	// After a report for child abuse material, the way to stop seeing it comes first.
	const next = why === CHILD
		? `To stop seeing it, ${tv ? `block ${name} on this TV` : `hide ${name}'s screen`} or leave `
			+ 'the room.'
		: `You can also ${also}.`;
	return {...{
		// Nobody stands over the room's owner, so nobody in the room is told, whatever it is.
		'owner': {text: `${name} owns this room, so there is no one in it to report them to. `
			+ `You can ${also}, or leave the room.`, offers: false},
		'': {text: `This tells ${owner}, the room's owner, that you reported ${name} for `
			+ `${REASONS[why].named}. The owner can remove ${name} from the room.`, offers: true},
		'sending': {text: `Sending your report to ${owner}, the room's owner…`, offers: false},
		// Only what the page knows: the owner's page answered. Whether the owner read it, or
		// acts on it, nobody here can say.
		'told': {text: `Your report of ${name}${told} reached ${owner}, the room's owner. ${next}`,
			offers: false},
		'failed': {text: `Your report may not have reached ${owner}, the room's owner. Try again `
			+ 'in a moment.', offers: true},
	}[state], help: state === 'owner' || why === CHILD};
};

// The notice of what came of this person's report of `name`: the owner's page answered, or
// never did.
export const answerWords = (heard, name, owner) => (heard
	? `Your report of ${name} reached ${owner}, the room's owner.`
	: `Your report of ${name} may not have reached ${owner}, the room's owner. Try again in a `
		+ 'moment.');

// What the room's owner is told when `reporter` reports `name` for `why`. A TV that owns a room
// can't kick anyone (ui/tv-view.js), so it is only told. For child abuse material the owner
// gets the same help as the person who reported it, whole: it says what was reported and
// never that it happened, and it asks nothing of the owner that the law doesn't.
export const ownerWords = (reporter, name, why, tv) => {
	const kick = tv ? '' : ` You can kick ${name} from the room in People.`;
	if (why !== CHILD) return `${reporter} reported ${name} for ${REASONS[RULES].named}.${kick}`;
	return `${reporter} reported ${name} for ${REASONS[CHILD].named}.${kick} ${HELP.join('')}`;
};
