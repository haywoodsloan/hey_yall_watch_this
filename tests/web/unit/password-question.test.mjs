// What the stage asks a page that waits for the room's password (ui/password-question.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {questionWords} from '../../../web/js/ui/password-question.js';

const ask = (state = {}) => questionWords({owner: false, tv: false, removed: false, had: true,
	box: true, tries: 0, ...state});

const WRONG = 'That password didn\'t open the room. Check it with the room owner, outside this room.';

test('someone who was in the room is told it has a new password, a newcomer that it has one', () => {
	assert.deepEqual(ask(), {title: 'This room has a new password',
		text: 'Type it to keep watching and talking. Your mic and screen are paused until you do.',
		field: true, setNew: false, error: ''});
	assert.equal(ask({had: false}).title, 'This room has a password');
});

test('a removed password points at a new invite link, and still has its field', () => {
	const words = ask({removed: true});
	assert.equal(words.title, 'The password may have been removed');
	assert.equal(words.text,
		'Ask the room owner for a new invite link, outside this room. Then leave and open it.');
	assert.ok(words.field);
});

test('a waiting owner may set a new password, whatever else is so, but not on a TV', () => {
	const words = ask({owner: true, removed: true, had: false});
	assert.equal(words.title, 'You\'re the room owner now');
	assert.equal(words.text, 'Type the room password to carry on, or set a new one.');
	assert.ok(words.setNew);
	assert.ok(!ask({owner: true, tv: true}).setNew);
});

test('a wrong password says so, and a second says what to do if it is right', () => {
	assert.equal(ask({tries: 1}).error, WRONG);
	assert.equal(ask({tries: 2}).error,
		`${WRONG} If it's right, leave the room. Its connection may not be safe.`);
	assert.equal(ask({tries: 5}).error, ask({tries: 2}).error);
});

test('with nothing from the owner to try it on, there is no field', () => {
	assert.ok(!ask({box: false}).field);
});
