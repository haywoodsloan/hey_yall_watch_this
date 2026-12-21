// A person's status: a plain sign others see by their name, set by hand and nothing else. Nothing
// detects it and nothing checks it, so a person may say what they like. It travels inside the
// sealed card (cards.js), so the server never sees it, as a short code from this fixed list.
//
// A tab keeps its person's status for a reload into the same room (`sessionStorage`, `hywt.status`:
// the room's code and the status, one), as mic-memory.js keeps the microphone; a new tab or a
// later visit starts at Here, and leaving the room on purpose forgets it.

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

// The status a card or a stored value names, or Here for anything not on the list.
export const cleanStatus = (code) => (typeof code === 'string'
	&& STATUSES.some((status) => status.code === code) ? code : HERE);

export const statusOf = (code) => STATUSES.find((status) => status.code === cleanStatus(code));

const KEY = 'hywt.status';

// Notes that this tab's person is `status` in room `code`; Here, or no room, forgets it.
export const rememberStatus = (code, status) => {
	try {
		if (code && cleanStatus(status) !== HERE) {
			sessionStorage.setItem(KEY, JSON.stringify({room: code, status: cleanStatus(status)}));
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
