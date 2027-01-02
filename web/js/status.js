// A person's status: a plain sign others see by their name, set by hand and nothing else. Nothing
// detects it and nothing checks it, so a person may say what they like. It travels inside the
// sealed card (cards.js), so the server never sees it, as a short code from this fixed list, or
// as `custom:` and a message of the person's own, cleaned as a name is (`cleanName`: one line, at
// most MAX_STATUS_TEXT characters) on the way out and on the way in.
//
// A tab keeps its person's status for a reload into the same room (`sessionStorage`, `hywt.status`:
// the room's code and the status, one), as mic-memory.js keeps the microphone; a new tab or a
// later visit starts at Here, and leaving the room on purpose forgets it. It keeps whether a
// message of one's own was typed under a password, which is never sent without one (cards.js).

import {MAX_NAME_LENGTH, cleanName} from './net/protocol.js';

// Here is the default and has no sign. `code` goes on the wire; `sign` is what is drawn.
export const STATUSES = [
	{code: 'here', label: 'Here', sign: ''},
	{code: 'away', label: 'Away', sign: '\u{1F4A4}'},
	{code: 'bath', label: 'Bathroom', sign: '\u{1F6BD}'},
	{code: 'eat', label: 'Eating', sign: '\u{1F37D}\u{FE0F}'},
	{code: 'busy', label: 'Busy', sign: '\u{26D4}'},
	{code: 'noisy', label: 'Noisy room', sign: '\u{1F50A}'},
];
export const HERE = 'here';

// A message of the person's own.
export const CUSTOM = 'custom';
export const MAX_STATUS_TEXT = MAX_NAME_LENGTH;
const OWN = `${CUSTOM}:`, OWN_SIGN = '\u{1F4AC}';

// The status a card or a stored value names, or Here for anything not on the list and for a
// message with nothing in it to see.
export const cleanStatus = (code) => {
	if (typeof code !== 'string') return HERE;
	if (code.startsWith(OWN)) {
		const text = cleanName(code.slice(OWN.length));
		return text ? OWN + text : HERE;
	}
	return STATUSES.some((status) => status.code === code) ? code : HERE;
};

// The status that says `text`, or Here for none.
export const customStatus = (text) => cleanStatus(OWN + text);

// {code, label, sign} of a status; a message of the person's own is its label.
export const statusOf = (code) => {
	const clean = cleanStatus(code);
	if (clean.startsWith(OWN)) return {code: CUSTOM, label: clean.slice(OWN.length), sign: OWN_SIGN};
	return STATUSES.find((status) => status.code === clean);
};

const KEY = 'hywt.status';

// Notes that this tab's person is `status` in room `code`; Here, or no room, forgets it.
export const rememberStatus = (code, status, underPassword = false) => {
	try {
		if (code && cleanStatus(status) !== HERE) {
			sessionStorage.setItem(KEY, JSON.stringify({room: code, status: cleanStatus(status),
				private: underPassword || undefined}));
		} else {
			sessionStorage.removeItem(KEY);
		}
	} catch (e) { /* storage refused: a reload starts at Here */ }
};

// The status this tab had in room `code` when it last left it, or Here.
export const recallStatus = (code) => {
	try {
		const stored = JSON.parse(sessionStorage.getItem(KEY));
		return code && stored && stored.room === code ? cleanStatus(stored.status) : HERE;
	} catch (e) {
		return HERE;
	}
};

// Whether that status was typed under a password.
export const recallPrivate = (code) => {
	try {
		const stored = JSON.parse(sessionStorage.getItem(KEY));
		return !!code && !!stored && stored.room === code && stored.private === true;
	} catch (e) {
		return false;
	}
};
