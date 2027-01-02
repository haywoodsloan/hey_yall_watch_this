// The signaling protocol's constants, mirrored from `server/hywt/protocol.py`
// (`server/tests/test_protocol_drift.py` compares the two).

export const VERSION = 4;
export const SIGNAL_PATH = '/ws';
export const MEDIA_PATH = '/media';
export const FEEDBACK_PATH = '/feedback';
export const STREAM_KINDS = ['screen', 'mic'];
export const MIN_ROOM_CODE_LENGTH = 5;
export const MAX_ROOM_CODE_LENGTH = 12;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const MAX_NAME_LENGTH = 32;
// What a name may not hold, and what shows nothing by itself: hexadecimal code points and
// ranges of them, as the server lists them and says why (`cleanName` below).
export const NAME_DROPPED = '0-1f 7f-9f ad 61c 180e 200b 200e-200f 2028-202e 2060-206f'
	+ ' d800-dfff e000-f8ff fdd0-fdef feff fff9-fffb fffe-ffff e0000-e001f f0000-10ffff';
export const NAME_SPACES = 'a0 1680 2000-200a 202f 205f 3000';
export const NAME_UNSEEN = '34f 115f-1160 200c-200d 2800 3164 fe00-fe0f ffa0 e0020-e007f'
	+ ' e0100-e01ef';
export const PUBLIC_KEY_LENGTH = 87;
export const AUTH_LENGTH = 43;
export const MAX_KEY_BOX_LENGTH = 4096;
export const MAX_CHAT_BOX_LENGTH = 8192;
export const MAX_CARD_BOX_LENGTH = 1024;
export const PING_INTERVAL_MS = 2000;
export const SOCKET_TIMEOUT_MS = 10000;
export const RESUME_GRACE_MS = 30000;
export const LEAVE_CLOSE_CODE = 4001;
export const RENAME_ERRORS = ['invalid_name', 'too_many_renames'];
export const OWNER_ERRORS = ['not_owner', 'owner_away', 'owner_too_often'];
export const KICK_ERRORS = ['kick_away', 'kick_too_often'];
// Said to a member the owner kicks, as its socket closes.
export const KICKED = 'kicked';
export const CHAT_ERRORS = ['chat_too_fast'];
// Feedback (feedback.js): what a note is, why one was not posted, the repository whose issues
// hold it, and the most characters of what the person wrote and of their connection details.
export const FEEDBACK_KINDS = ['problem', 'idea'];
export const FEEDBACK_ERRORS = ['feedback_invalid', 'feedback_closed', 'feedback_too_often',
	'feedback_failed'];
export const FEEDBACK_REPO = 'haywoodsloan/hey_yall_watch_this';
export const MAX_FEEDBACK_LENGTH = 4000;
export const MAX_FEEDBACK_DETAILS = 16000;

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
// Matches every character of a list like NAME_DROPPED.
const characters = (list) => new RegExp(`[${list.split(' ').map((span) => span.split('-')
	.map((hex) => `\\u{${hex}}`).join('-')).join('')}]`, 'gu');
const DROPPED = characters(NAME_DROPPED), SPACES = characters(NAME_SPACES);
const UNSEEN = characters(NAME_UNSEEN);
// A display name as the server takes it (`valid_name`): what is typed or pasted without the
// characters a name may not hold, any other kind of space as a plain one, none at either end,
// at most MAX_NAME_LENGTH characters; '' when that leaves nothing to see. Emoji keep their
// joiners. Cut by character, never through the middle of one.
export const cleanName = (text) => {
	const name = [...String(text || '').replace(DROPPED, '').replace(SPACES, ' ').trim()]
		.slice(0, MAX_NAME_LENGTH).join('').trim();
	return name.replace(UNSEEN, '').trim() ? name : '';
};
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
	kicked: 'The room owner kicked you from the room.',
	invalid_name: 'The server did not take that name. Try another.',
	too_many_renames: 'Too many name changes. Wait a minute and try again.',
	not_owner: 'Someone else is the room owner now, so nothing was changed.',
	owner_away: 'That person is not here right now, so you are still the room owner.',
	owner_too_often: 'Too many owner changes. Wait a minute and try again.',
	kick_away: 'That person is not here right now, so nobody was kicked.',
	kick_too_often: 'Too many people kicked. Wait a minute and try again.',
	chat_too_fast: 'You are sending messages too fast. Wait a moment and try again.',
	feedback_invalid: 'The server did not take that.',
	feedback_closed: 'The site cannot post this for you right now.',
	feedback_too_often: 'A lot was sent already. Try again in a while.',
	feedback_failed: 'GitHub did not take it just now.',
	rate: 'The server closed the connection: too many messages.',
	unreachable: 'The server could not be reached.',
};
