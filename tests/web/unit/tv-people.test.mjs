// What a TV leaves out of a room, and the People menu's words (ui/tv-people.js), without a page.
// The menu itself is driven by a remote in tests/web/e2e/tv.test.cjs.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {PersonPrefs} from '../../../web/js/person-prefs.js';
import {LeftOut, UNSURE_MS, choices} from '../../../web/js/ui/tv-people.js';
import {FakeStorage} from './fake-storage.mjs';

const person = (index) => `P${String(index).padStart(21, '0')}`;
// A room of members {id: name}, whose cards say who each is once `cards` holds them.
const roomOf = (names, storage = new FakeStorage()) => {
	const room = {
		members: new Map(Object.entries(names).map(([id, name]) => [Number(id), {id: Number(id), name}])),
		known: new Map(),
		prefs: new PersonPrefs(storage, () => 1000),
		muted: () => false,
		others: () => [...room.members.values()],
		cards: {personOf: (id) => room.known.get(id) || ''},
		// Until a card comes, a message is told apart by a tag for the member's place.
		chat: {whoOf: (id) => room.known.get(id) || `tag${id}`},
	};
	return room;
};
const out = (room, clock) => {
	const left = new LeftOut(clock);
	left.opened(room);
	return left;
};

test('a block takes everything of that person\'s off the TV, and only theirs', () => {
	const room = roomOf({2: 'Ana', 3: 'Ben'}), left = out(room);
	room.known.set(2, person(2)).set(3, person(3));
	left.block(3, true);
	for (const kind of ['screen', 'mic']) {
		assert.equal(left.leavesOut(3, kind), true, kind);
		assert.equal(left.leavesOut(2, kind), false, kind);
	}
	assert.equal(left.blocksMessage({who: person(3), text: 'hi'}), true);
	assert.equal(left.blocksMessage({who: person(2), text: 'hi'}), false);
	assert.equal(left.blocksMessage({gap: true}), false);
	// The room's notices that name them go too.
	assert.equal(room.muted(3), true);
	assert.equal(room.muted(2), false);
	left.block(3, false);
	assert.equal(left.leavesOut(3, 'screen'), false);
	assert.equal(left.blocksMessage({who: person(3), text: 'hi'}), false);
	assert.equal(room.prefs.blocked(person(3)), false);
});

test('a hidden screen leaves only that picture out', () => {
	const left = out(roomOf({2: 'Ana', 3: 'Ben'}));
	left.hide(2, true);
	assert.equal(left.leavesOut(2, 'screen'), true);
	assert.equal(left.leavesOut(2, 'mic'), false);
	assert.equal(left.blocks(2), false);
	left.hide(2, false);
	assert.equal(left.leavesOut(2, 'screen'), false);
});

test('a block made before the person\'s card came is kept for them once it has', () => {
	const storage = new FakeStorage(), room = roomOf({3: 'Ben'}, storage), left = out(room);
	left.block(3, true);
	assert.equal(left.blocks(3), true);
	assert.equal(left.blocksMessage({who: 'tag3', text: 'hi'}), true);
	assert.equal(room.prefs.blocked(person(3)), false, 'nobody to keep it for yet');
	room.known.set(3, person(3));
	left.tick();
	assert.equal(room.prefs.blocked(person(3)), true);

	// The person is blocked in the next room too, under another name and place, and after
	// leaving, their messages stay out.
	const next = roomOf({7: 'Benny'}, storage), again = out(next);
	assert.equal(again.blocks(7), false, 'not known yet');
	next.known.set(7, person(3));
	assert.equal(again.blocks(7), true);
	again.tick();
	next.members.delete(7);
	assert.equal(again.blocksMessage({who: person(3), text: 'hi'}), true);
});

test('what was set for a place goes with the member who had it', () => {
	const room = roomOf({2: 'Ana', 3: 'Ben'}), left = out(room);
	left.block(3, true);
	left.hide(2, true);
	room.members.delete(3);
	room.members.delete(2);
	left.tick();
	room.members.set(3, {id: 3, name: 'Cy'}).set(2, {id: 2, name: 'Di'});
	assert.equal(left.blocks(3), false);
	assert.equal(left.leavesOut(2, 'screen'), false);
});

test('an unblock holds for a person the room still tags by place', () => {
	const room = roomOf({3: 'Ben'}), left = out(room);
	room.known.set(3, person(3));
	left.block(3, true);
	left.tick();
	left.block(3, false);
	left.tick();
	assert.equal(left.blocks(3), false, 'the tick must not block them again');
});

test('a TV with a block waits for a member\'s card before it shows anything of theirs', () => {
	let now = 5000;
	const storage = new FakeStorage(), room = roomOf({2: 'Ana', 3: 'Ben'}, storage);
	const left = out(room, () => now);
	// With nobody blocked there is nothing to wait for.
	assert.equal(left.unsure(2), false);
	room.prefs.block(person(9), true);
	assert.equal(left.unsure(2), true, 'before the first upkeep has seen them, too');
	left.tick();
	now += UNSURE_MS - 1;
	assert.equal(left.unsure(2), true);
	room.known.set(2, person(2));
	assert.equal(left.unsure(2), false, 'the card says who it is');
	// A card that never comes is not waited for past every ask for it.
	now += 1;
	assert.equal(left.unsure(3), false);
	// Someone new in a place that was seen long ago is waited for afresh.
	room.members.delete(3);
	left.tick();
	room.members.set(3, {id: 3, name: 'Cy'});
	assert.equal(left.unsure(3), true);
	// Waiting is not a choice the person made.
	assert.equal(left.leavesOut(3, 'screen'), false);
});

test('a person\'s page offers what fits them, and Report last', () => {
	const words = (of) => choices({name: 'Ben', sharing: false, hidden: false, blocked: false,
		owns: false, ...of}).map(([, text]) => text);
	assert.deepEqual(words({}), ['Block Ben', 'Report Ben']);
	assert.deepEqual(words({sharing: true}), ['Hide Ben\'s screen', 'Block Ben', 'Report Ben']);
	assert.deepEqual(words({sharing: true, hidden: true}),
		['Show Ben\'s screen', 'Block Ben', 'Report Ben']);
	// A block already hides the screen, and someone blocked can still be reported.
	assert.deepEqual(words({sharing: true, blocked: true}), ['Unblock Ben', 'Report Ben']);
	// A TV that owns the room has nobody to report anyone to.
	assert.deepEqual(words({sharing: true, owns: true}), ['Hide Ben\'s screen', 'Block Ben']);
});
