// The signaling protocol's constants, mirrored from `server/hywt/protocol.py`
// (`server/tests/test_protocol_drift.py` compares the two).

export const VERSION = 2;
export const SIGNAL_PATH = '/ws';
export const MEDIA_PATH = '/media';
export const STREAM_KINDS = ['screen', 'mic'];
export const MIN_ROOM_CODE_LENGTH = 5;
export const MAX_ROOM_CODE_LENGTH = 12;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const MAX_NAME_LENGTH = 32;
export const PUBLIC_KEY_LENGTH = 87;
export const AUTH_LENGTH = 43;
export const MAX_KEY_BOX_LENGTH = 4096;
export const PING_INTERVAL_MS = 2000;
export const SOCKET_TIMEOUT_MS = 10000;
export const RESUME_GRACE_MS = 30000;
export const LEAVE_CLOSE_CODE = 4001;

// A room code as typed or pasted: spaces and dashes dropped, letters upper-cased. A whole
// invite link gives its code too.
export const cleanRoomCode = (text) => {
	const raw = String(text || '');
	const hash = raw.includes('#') ? raw.slice(raw.lastIndexOf('#') + 1) : raw;
	return hash.replace(/[\s-]/g, '').toUpperCase();
};
export const validRoomCode = (code) => typeof code === 'string'
	&& code.length >= MIN_ROOM_CODE_LENGTH && code.length <= MAX_ROOM_CODE_LENGTH
	&& [...code].every((char) => ROOM_CODE_ALPHABET.includes(char));
// A display name as the server takes it: trimmed, no control characters, at most
// MAX_NAME_LENGTH characters.
export const cleanName = (text) => [...String(text || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
	.trim()].slice(0, MAX_NAME_LENGTH).join('').trim();
// What a refused join or a server error means, for the person reading it.
export const ERROR_TEXT = {
	protocol_version: 'This page is out of date. Reload it to get the current version.',
	invalid_join: 'That room code or name is not valid.',
	room_not_found: 'No room has that code. Check it with whoever invited you.',
	room_full: 'That room is full.',
	server_full: 'The server has no space for another room right now.',
	password_required: 'This room needs a password.',
	wrong_password: 'That password is not right.',
	try_later: 'Too many wrong passwords for this room. Wait a minute and try again.',
	resume_expired: 'You were away too long and lost your place in the room.',
	slow_down: 'Too many tries from your network. Wait a few minutes and try again.',
	rate: 'The server closed the connection: too many messages.',
	unreachable: 'The server could not be reached.',
};
