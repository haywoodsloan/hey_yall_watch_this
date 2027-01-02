// Feedback (web/js/feedback.js): what the page sends the server, what it makes of each answer,
// and GitHub's own form with the note filled in, which has to fit in an address.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {formAddress, sendNote} from '../../../web/js/feedback.js';
import {
	ERROR_TEXT, FEEDBACK_REPO, MAX_FEEDBACK_DETAILS, MAX_FEEDBACK_LENGTH,
} from '../../../web/js/net/protocol.js';

const ISSUES = `https://github.com/${FEEDBACK_REPO}/issues`;
const NOTE = {kind: 'problem', text: 'The picture froze.', details: 'Chrome 159 on Windows'};

// Sends `note` through a socket that answers with `data`, or only closes without any.
const sent = async (note, data) => {
	const socket = {told: [], closed: 0, send(text) { this.told.push(JSON.parse(text)); },
		close() { this.closed++; }};
	const answer = sendNote(note, 'wss://server.example/feedback', (url) => {
		socket.url = url;
		return socket;
	});
	socket.onopen();
	if (data !== undefined) socket.onmessage({data});
	socket.onclose();
	return {socket, answer: await answer};
};

test('a note goes to the server whole, and its issue comes back', async () => {
	const {socket, answer} = await sent(NOTE, JSON.stringify({url: `${ISSUES}/7`}));
	assert.deepEqual(socket.told, [NOTE]);
	assert.equal(socket.url, 'wss://server.example/feedback');
	assert.ok(socket.closed, 'the socket is not left open');
	assert.deepEqual(answer, {url: `${ISSUES}/7`});
});

test('no more goes than the server takes', async () => {
	const {socket} = await sent({...NOTE, text: 'a'.repeat(9000), details: 'b'.repeat(90000)});
	assert.equal(socket.told[0].text.length, MAX_FEEDBACK_LENGTH);
	assert.equal(socket.told[0].details.length, MAX_FEEDBACK_DETAILS);
});

test('a refusal is told in words, and anything else is a server that was not reached', async () => {
	assert.deepEqual((await sent(NOTE, '{"error":"feedback_closed"}')).answer,
		{error: ERROR_TEXT.feedback_closed});
	const lost = {error: ERROR_TEXT.unreachable};
	for (const data of [undefined, 'x', 'null', '{}', '{"error":"room_full"}', '{"url":7}',
		'{"url":"https://elsewhere.example/"}', `{"url":"${ISSUES}.example/1"}`]) {
		assert.deepEqual((await sent(NOTE, data)).answer, lost, data);
	}
	assert.deepEqual(await sendNote(NOTE, 'wss://x', () => { throw new Error('no'); }), lost);
	const silent = {close() {}};
	assert.deepEqual(await sendNote(NOTE, 'wss://x', () => silent, 5), lost);
});

const filled = (note) => {
	const address = new URL(formAddress(note));
	assert.equal(address.origin + address.pathname, `${ISSUES}/new`);
	assert.ok(address.href.length < 8000, `${address.href.length} characters`);
	return Object.fromEntries(address.searchParams);
};

test('GitHub\'s own form opens with the note in it', () => {
	assert.deepEqual(filled({...NOTE, text: '\n The picture froze.\nAgain & again. '}), {
		title: 'The picture froze.',
		body: 'The picture froze.\nAgain & again.\n\nConnection details:\n\n'
			+ '```text\nChrome 159 on Windows\n```',
	});
	assert.deepEqual(filled({...NOTE, details: ''}), {title: NOTE.text, body: NOTE.text});
	assert.deepEqual(filled({kind: 'idea', text: '', details: ''}), {title: '', body: ''});
});

test('a note too long for an address loses its details first, then its end', () => {
	assert.equal(filled({...NOTE, details: 'd'.repeat(9000)}).body, NOTE.text);
	// Each of these takes twelve characters in an address.
	const long = filled({kind: 'idea', text: '😀'.repeat(2000), details: ''});
	assert.match(long.body, /^(😀){300,}…$/u);
	assert.match(long.title, /^(😀){79}…$/u);
});
