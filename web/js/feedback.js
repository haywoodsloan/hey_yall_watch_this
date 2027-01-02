// Feedback for the project's issues on GitHub. The server posts a note for the person, who needs
// no GitHub account (server/hywt/feedback.py); where it can't, GitHub's own form can be opened
// with the note filled in, for someone who has one. Issues are public either way.
//
// A note is {kind, text, details}: one of FEEDBACK_KINDS, what the person wrote, and their
// connection details (report.js) or ''.

import {
	ERROR_TEXT, FEEDBACK_ERRORS, FEEDBACK_REPO, MAX_FEEDBACK_DETAILS, MAX_FEEDBACK_LENGTH,
} from './net/protocol.js';

// How long the server may take, which waits for GitHub three times.
export const WAIT_MS = 25000;
const GITHUB = `https://github.com/${FEEDBACK_REPO}/issues`;
// GitHub refuses an address much past 8,000 characters.
const MAX_ADDRESS = 7500;
const MAX_TITLE = 80;

const cut = (text, most) => {
	const all = [...text];
	return all.length > most ? `${all.slice(0, most - 1).join('').trimEnd()}…` : text;
};

// Sends a note to the server at `url`. Resolves, always, with {url}, the issue's address, or
// {error}, the words for why there is none. `open` makes the socket (the tests' own).
export const sendNote = ({kind, text, details}, url, open = (to) => new WebSocket(to), wait = WAIT_MS) =>
	new Promise((resolve) => {
		let socket = null, timer = 0;
		const done = (answer) => {
			clearTimeout(timer);
			resolve(answer);
			if (socket) socket.close();
		};
		const lost = () => done({error: ERROR_TEXT.unreachable});
		timer = setTimeout(lost, wait);
		try {
			socket = open(url);
		} catch (e) {
			lost();
			return;
		}
		socket.onopen = () => socket.send(JSON.stringify({kind,
			text: text.slice(0, MAX_FEEDBACK_LENGTH), details: details.slice(0, MAX_FEEDBACK_DETAILS)}));
		socket.onclose = lost;
		socket.onerror = lost;
		socket.onmessage = (event) => {
			let answer = null;
			try {
				answer = JSON.parse(event.data);
			} catch (e) {
				// Not an answer: as good as none.
			}
			if (answer && typeof answer.url === 'string' && answer.url.startsWith(`${GITHUB}/`)) {
				done({url: answer.url});
			} else if (answer && FEEDBACK_ERRORS.includes(answer.error)) {
				done({error: ERROR_TEXT[answer.error]});
			} else lost();
		};
	});

// GitHub's form for a new issue with the note filled in. What does not fit in an address is left
// out: the details first, then the end of the text.
export const formAddress = ({text, details}) => {
	const words = text.trim();
	const title = cut((words.split('\n').find((line) => line.trim()) || '').trim(), MAX_TITLE);
	const address = (body) => `${GITHUB}/new?${new URLSearchParams({title, body})}`;
	const whole = details
		? address(`${words}\n\nConnection details:\n\n\`\`\`text\n${details}\n\`\`\``) : address(words);
	if (whole.length <= MAX_ADDRESS) return whole;
	let most = [...words].length;
	while (address(cut(words, most)).length > MAX_ADDRESS) most = Math.floor(most * .9);
	return address(cut(words, most));
};
