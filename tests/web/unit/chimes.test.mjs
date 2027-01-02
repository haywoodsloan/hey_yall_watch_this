import assert from 'node:assert/strict';
import {test} from 'node:test';

import {BACK_MS, Chimes, GAP_MS, SOUNDS, schedule} from '../../../web/js/chimes.js';

const SECOND = 1000;

// A clock that notes what is put on it: each note's wave, frequency, start, stop and how its
// level moves, as [what, value, time].
const recorder = () => {
	const notes = [];
	const param = () => {
		const moves = [];
		return {moves, value: 0, setValueAtTime: (v, t) => moves.push(['set', v, t]),
			linearRampToValueAtTime: (v, t) => moves.push(['line', v, t]),
			exponentialRampToValueAtTime: (v, t) => moves.push(['fall', v, t])};
	};
	return {notes, createGain: () => ({gain: param(), connect: (next) => next, disconnect() {}}),
		createOscillator() {
			const note = {type: '', frequency: param(), level: null};
			notes.push(note);
			return {
				set type(value) { note.type = value; },
				frequency: note.frequency,
				connect: (level) => {
					note.level = level.gain;
					return level;
				},
				start: (t) => { note.start = t; },
				stop: (t) => { note.stop = t; },
			};
		}};
};

test('the two sounds differ in notes and wave, and are soft', () => {
	const join = SOUNDS.join, screen = SOUNDS.screen;
	assert.notDeepEqual(join.notes.map(([, f]) => f), screen.notes.map(([, f]) => f));
	assert.notEqual(join.notes.length, screen.notes.length, 'a different number of notes');
	assert.notEqual(join.wave, screen.wave);
	for (const sound of [join, screen]) {
		// Under -15 dBFS at the top of a note, so it is heard beside a voice, not over it.
		assert.ok(sound.peak > 0 && sound.peak <= 10 ** (-15 / 20), `peak ${sound.peak}`);
		// Over in under a second, and in the middle of the range, where nothing is shrill.
		const last = sound.notes.at(-1)[0] + sound.ring;
		assert.ok(last < 1, `rings for ${last} s`);
		for (const [, frequency] of sound.notes) assert.ok(frequency >= 300 && frequency <= 1000);
	}
});

test('the chat sound is one short, quiet note, unlike the other two', () => {
	const chat = SOUNDS.chat;
	assert.equal(chat.notes.length, 1);
	for (const other of [SOUNDS.join, SOUNDS.screen]) {
		assert.ok(!other.notes.some(([, f]) => f === chat.notes[0][1]));
		assert.ok(chat.peak < other.peak && chat.ring < other.ring);
	}
	assert.ok(chat.peak <= 10 ** (-15 / 20));
});

test('a burst of messages makes one chat sound, and it waits like the others', () => {
	const chimes = new Chimes();
	assert.equal(chimes.due('chat', '', 0), true);
	assert.equal(chimes.due('chat', '', GAP_MS / 2), false);
	assert.equal(chimes.due('chat', '', GAP_MS + 1), true);
});

test('each note fades in from silence and rings down to it, so nothing clicks', () => {
	for (const sound of Object.keys(SOUNDS)) {
		const ctx = recorder();
		schedule(ctx, sound, {}, 5);
		const plan = SOUNDS[sound];
		assert.equal(ctx.notes.length, plan.notes.length);
		ctx.notes.forEach((note, i) => {
			const [after, frequency] = plan.notes[i];
			assert.equal(note.type, plan.wave);
			assert.equal(note.frequency.value, frequency);
			assert.equal(note.start, 5 + after);
			const [first, rise, fall] = note.level.moves;
			assert.deepEqual(first, ['set', 0, note.start], `${sound} starts silent`);
			assert.equal(rise[0], 'line');
			assert.equal(rise[1], plan.peak);
			assert.ok(rise[2] - note.start >= 0.005, 'a fade in, not a step');
			assert.equal(fall[0], 'fall');
			assert.ok(fall[1] <= 0.001, `${sound} rings down to silence`);
			assert.equal(fall[2], note.stop, 'and stops only there');
		});
	}
});

test('someone joining makes a sound once, and a crowd joining at once makes one', () => {
	const chimes = new Chimes();
	assert.equal(chimes.due('join', 'Ana', 0), true);
	assert.equal(chimes.due('join', 'Ben', GAP_MS / 2), false, 'too soon after the last');
	assert.equal(chimes.due('join', 'Cat', GAP_MS + 1), true);
	// A screen starting is another sound, with its own wait.
	assert.equal(chimes.due('screen', '1:screen', GAP_MS + 2), true);
});

test('a return is not someone new: back within BACK_MS makes no sound', () => {
	const chimes = new Chimes();
	assert.equal(chimes.due('join', 'Ana', 0), true);
	// Ana reloads: she leaves and joins again under the same name.
	chimes.ended('join', 'Ana', 5 * SECOND);
	assert.equal(chimes.due('join', 'Ana', 7 * SECOND), false);
	// Someone else joining meanwhile still makes a sound.
	assert.equal(chimes.due('join', 'Ben', 8 * SECOND), true);
	// Back after longer is joining again.
	chimes.ended('join', 'Ana', 20 * SECOND);
	assert.equal(chimes.due('join', 'Ana', 20 * SECOND + BACK_MS), true);
	// A return is counted once: leaving again starts over.
	chimes.ended('join', 'Ana', 40 * SECOND);
	assert.equal(chimes.due('join', 'Ana', 41 * SECOND), false);
	assert.equal(chimes.due('join', 'Ana', 44 * SECOND), true);
});

test('a screen shared again at once (another window picked) makes no sound', () => {
	const chimes = new Chimes();
	assert.equal(chimes.due('screen', '2:screen', 0), true);
	chimes.ended('screen', '2:screen', 60 * SECOND);
	assert.equal(chimes.due('screen', '2:screen', 60 * SECOND + 300), false);
	// A name that stopped is not a screen that stopped.
	chimes.ended('join', '3:screen', 61 * SECOND);
	assert.equal(chimes.due('screen', '3:screen', 62 * SECOND), true);
});

test('a quieted sound starts no wait, and still uses up a return', () => {
	const chimes = new Chimes();
	assert.equal(chimes.due('chat', '', 0, true), false);
	assert.equal(chimes.due('chat', '', 1), true, 'the next one sounds at once');
	chimes.ended('join', 'Ben', 0);
	assert.equal(chimes.due('join', 'Ben', BACK_MS - 1, true), false);
	assert.equal(chimes.due('join', 'Ben', BACK_MS), true, 'the return was used up');
});

test('what went long ago is let go', () => {
	const chimes = new Chimes();
	for (let i = 0; i < 100; i++) chimes.ended('join', `Guest ${i}`, i * SECOND);
	assert.ok(chimes.gone.get('join').size <= BACK_MS / SECOND + 1);
});
