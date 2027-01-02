// Padding: a sealed box is exactly as long as what is in it, so `pad`, a run of zeros, evens out
// what the server must not tell apart: which preset status a card, a topic box, or a note says,
// whether a card carries a hand, and whether it carries a report or the answer to one
// (reports.js). A status of one's own is not padded, so its length shows, as a typed message's
// does.
//
// Widths are the UTF-8 bytes of the JSON fields concerned, `"pad":""` and the commas included.

import {CUSTOM, STATUSES, statusOf} from './status.js';

// A page that sends and reads nothing of the room's signals (the hand, the topic, chat notes,
// and padding), as one from before them: for the tests.
export const noSignals = () => !!globalThis.__hywtMediaNoSignals;

const encoder = new TextEncoder();
// The fields of `object` as they stand in a box, one comma each: its JSON without one of its
// two braces.
const size = (object) => encoder.encode(JSON.stringify(object)).length - 1;
const zeros = (fields, width) => '0'.repeat(Math.max(0, width - size({...fields, pad: ''})));
const own = (status) => statusOf(status).code === CUSTOM;

// A report's share of a card: `report` or `heard` with a member id of up to REPORT_DIGITS
// digits, and `why`.
export const REPORT_DIGITS = 4;
const REPORT_WIDTH = size({report: 10 ** REPORT_DIGITS - 1, why: 1});
// `status`, `hand`, a report, and `pad` of a card with a preset status, the same without
// `status` of one with a status of its own, and `status` and `pad` of a topic box.
export const CARD_WIDTH = 64 + REPORT_WIDTH, HAND_WIDTH = 47 + REPORT_WIDTH, TOPIC_WIDTH = 26;

export const cardPad = ({status, hand, report, heard, why}) => (status && own(status)
	? zeros({hand, report, heard, why}, HAND_WIDTH)
	: zeros({status, hand, report, heard, why}, CARD_WIDTH));

// A topic box's `pad`, or undefined with a status of one's own, which leaves no room even for
// an empty one.
export const topicPad = ({status}) => (status && own(status) ? undefined
	: zeros({status}, TOPIC_WIDTH));

// A vote box's `pad`: every vote is one length, whatever the choice and whether it was added.
export const VOTE_WIDTH = 400;
export const votePad = (vote) => zeros({vote}, VOTE_WIDTH);
// A catch-up answer's, one length too.
export const answerPad = (poll) => zeros({poll}, VOTE_WIDTH);

// A chat note's `pad`, so every preset note is as long as the longest; undefined for the note of
// a status of one's own.
const NOTES = STATUSES.map(({note}) => note);
const NOTE_WIDTH = Math.max(...NOTES.map((text) => size({text, pad: ''})));
export const notePad = (text) => (NOTES.includes(text) ? zeros({text}, NOTE_WIDTH) : undefined);
