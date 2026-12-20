// Whether this tab's microphone was on or off in a room, so that reloading into the same room
// puts it back as it was (Sloan, 2026-12-20). It is kept in `sessionStorage`, which a reload
// keeps and a new tab does not start with: one room's code and 'on' or 'off', for the room
// this tab was last in with a microphone, until the person leaves that room on purpose.

const KEY = 'hywt.mic';
const STATES = ['on', 'off'];

// Notes that the microphone is `state` ('on', or 'off' and still open) in room `code`; ''
// forgets it.
export const rememberMic = (code, state) => {
	try {
		if (code && STATES.includes(state)) sessionStorage.setItem(KEY, JSON.stringify({code, state}));
		else sessionStorage.removeItem(KEY);
	} catch (e) { /* storage refused: a reload starts with the microphone closed */ }
};

// How the microphone was left in room `code`: 'on', 'off', or '' where it was not open there.
export const micIn = (code) => {
	try {
		const kept = JSON.parse(sessionStorage.getItem(KEY) || 'null');
		return kept && code && kept.code === code && STATES.includes(kept.state) ? kept.state : '';
	} catch (e) {
		return '';
	}
};
