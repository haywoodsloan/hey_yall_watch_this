// Everything a person is told about reporting someone (reports.js): the question on a computer
// (ui/report-dialog.js) and on a TV (ui/tv-people.js), the notice of what came of a report, and
// what the room's owner is told (room.js). The words speak for Sloan, as the room rules do
// (CLAUDE.md, "Room rules and reports").

import {CHILD, RULES} from './reports.js';

// What a report is about: as a choice reads, and as a sentence names it.
export const REASONS = {
	[RULES]: {label: 'Breaking the room rules', named: 'breaking the room rules'},
	[CHILD]: {label: 'Child abuse material', named: 'child abuse material'},
};

// Where child abuse material is reported in the US: the CyberTipline of the National Center for
// Missing & Exploited Children, whose own pages give this address and this number.
export const TIPLINE = {address: 'report.cybertip.org', href: 'https://report.cybertip.org/',
	phone: '1-800-843-5678'};

// How to report child abuse material to the authorities. The site can't do that for anyone,
// since it never sees what is shared in a room, and a picture of it must not be kept or passed
// on, not even to report it. In three parts, the address in the middle, so a computer can make
// it a link. A TV opens nothing outside its app, and shows it as words.
export const HELP = ['If it is child abuse material, report it to the authorities yourself, because '
	+ 'this site can\'t see what is shared in a room. In the US, the National Center for Missing '
	+ '& Exploited Children takes reports at ', TIPLINE.address, ` or ${TIPLINE.phone}. Anywhere `
	+ 'else, tell your local police. Do not save, record, or share what you saw, even to report it.'];

// For a report of `name` for `why` that stands at `state` (reports.js), to `owner`, the room's
// owner: what is said, whether the person can make the report now, and whether HELP goes with
// it. `tv` names what else a TV can do about someone, where a computer has other things.
export const reportWords = (state, name, owner, tv, why = RULES) => {
	const also = tv ? `block ${name} on this TV` : `hide ${name}'s screen or mute them`;
	const told = why === CHILD ? ` for ${REASONS[CHILD].named}` : '';
	return {...{
		// Nobody stands over the room's owner, so nobody in the room is told, whatever it is.
		'owner': {text: `${name} owns this room, so there is no one in it to report them to. `
			+ `You can ${also}, or leave the room.`, offers: false},
		'': {text: `This tells ${owner}, the room's owner, that you reported ${name} for `
			+ `${REASONS[why].named}. The owner can remove ${name} from the room.`, offers: true},
		'sending': {text: `Telling ${owner}, the room's owner…`, offers: false},
		'told': {text: `${owner}, the room's owner, was told that you reported ${name}${told}. `
			+ `You can also ${also}.`, offers: false},
		'failed': {text: `${owner}, the room's owner, could not be told. Try again in a moment.`,
			offers: true},
	}[state], help: state === 'owner' || why === CHILD};
};

// The notice of what came of this person's report of `name`: the owner's page answered, or
// never did.
export const answerWords = (heard, name, owner) => (heard
	? `${owner}, the room's owner, was told that you reported ${name}.`
	: `${owner}, the room's owner, could not be told. Try again in a moment.`);

// What the room's owner is told when `reporter` reports `name` for `why`. A TV that owns a room
// can't kick anyone (ui/tv-view.js), so it is only told.
export const ownerWords = (reporter, name, why, tv) => {
	const kick = tv ? '' : ` You can kick ${name} from the room in People.`;
	if (why !== CHILD) return `${reporter} reported ${name} for ${REASONS[RULES].named}.${kick}`;
	return `${reporter} reported ${name} for ${REASONS[CHILD].named}.${kick} To report it to the `
		+ `authorities in the US, go to ${TIPLINE.address} or call ${TIPLINE.phone}. Do not save, `
		+ 'record, or share it.';
};
