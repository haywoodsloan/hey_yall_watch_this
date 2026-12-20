// Whether this tab's microphone was on in a room, so that reloading into the same room turns it
// back on (Sloan, 2026-12-20). It is kept in `sessionStorage`, which a reload keeps and a new
// tab does not start with: the code of the room the microphone is on in, and nothing else.
// Turning it off forgets it, so a reload is also how a microphone that is off gets closed
// (Sloan: Bluetooth headphones then go back to full quality), and so does leaving on purpose.

const KEY = 'hywt.mic';

// Notes that the microphone is on in room `code`; '' forgets it.
export const rememberMic = (code) => {
	try {
		if (code) sessionStorage.setItem(KEY, code);
		else sessionStorage.removeItem(KEY);
	} catch (e) { /* storage refused: a reload starts with the microphone off */ }
};

// Whether the microphone was on in room `code` when this tab last left it.
export const micWasOn = (code) => {
	try {
		return !!code && sessionStorage.getItem(KEY) === code;
	} catch (e) {
		return false;
	}
};
