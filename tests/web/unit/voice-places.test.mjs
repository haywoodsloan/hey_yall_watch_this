// Where each friend's voice sits between left and right (voice-places.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {SPOTS, VoicePlaces} from '../../../web/js/voice-places.js';

const taking = (places, ...ids) => ids.map((id) => {
	places.take(id);
	return places.at(id);
});

test('voices take left 60, right 60, center, then 30 and 80 each side, then share', () => {
	assert.deepEqual(SPOTS, [-60, 60, 0, -30, 30, -80, 80]);
	const places = new VoicePlaces();
	assert.deepEqual(taking(places, 2, 3, 4, 5, 6, 7, 8, 9), [-60, 60, 0, -30, 30, -80, 80, -60]);
	assert.equal(places.at(1), null, 'nothing for one never taken');
});

test('a place is kept, and no one else moves when someone leaves or comes', () => {
	const places = new VoicePlaces();
	taking(places, 2, 3, 4);
	assert.deepEqual(taking(places, 3, 2), [60, -60], 'taken once');
	places.drop(3);
	assert.equal(places.at(2), -60);
	assert.equal(places.at(4), 0);
	assert.deepEqual(taking(places, 5), [60], 'the freed place is the least used');
	places.keep([4, 5]);
	assert.equal(places.at(2), null);
	assert.deepEqual([places.at(4), places.at(5)], [0, 60]);
	places.clear();
	assert.deepEqual(taking(places, 9), [-60]);
});

test('a chosen place wins, holds the automatic one, and Auto goes back to it', () => {
	const places = new VoicePlaces();
	taking(places, 2, 3);
	places.choose(2, 0);
	assert.equal(places.at(2), 0, 'a chosen center');
	assert.equal(places.chose(2), true);
	assert.deepEqual(taking(places, 4), [0], 'its automatic place still counts, at left 60');
	places.choose(2, null);
	assert.equal(places.at(2), -60);
	assert.equal(places.chose(2), false);
});

test('a card gives the remembered place, sliding to it, where nothing was chosen first', () => {
	const places = new VoicePlaces();
	taking(places, 2);
	assert.equal(places.slides(2), false);
	assert.equal(places.known(2, 40), undefined, 'nothing to save');
	assert.equal(places.at(2), 40);
	assert.equal(places.slides(2), true);
	places.choose(2, 20);
	assert.equal(places.slides(2), false, 'a move by hand is at once');
	// A card that comes again changes nothing, and says what to keep.
	assert.equal(places.known(2, -40), 20);
	assert.equal(places.at(2), 20);
});

test('a card with nothing remembered leaves the automatic place, and no slide', () => {
	const places = new VoicePlaces();
	taking(places, 2);
	assert.equal(places.known(2, null), undefined);
	assert.equal(places.at(2), -60);
	assert.equal(places.slides(2), false);
});

test('a move made before the card arrives wins over the remembered place, and is saved', () => {
	const places = new VoicePlaces();
	taking(places, 2, 3);
	places.choose(2, 80);
	assert.equal(places.known(2, -40), 80);
	assert.equal(places.at(2), 80);
	// So does Auto pressed before it: the remembered place is to be forgotten.
	places.choose(3, 10);
	places.choose(3, null);
	assert.equal(places.known(3, -40), null);
	assert.equal(places.at(3), 60);
});

test('a card before the voice: the remembered place holds once one is taken', () => {
	const places = new VoicePlaces();
	places.known(2, -100);
	assert.equal(places.at(2), -100);
	taking(places, 2, 3);
	assert.equal(places.at(2), -100);
	assert.equal(places.at(3), 60, 'the first place is held by the one moved');
});
