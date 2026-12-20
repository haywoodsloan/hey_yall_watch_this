import assert from 'node:assert/strict';
import {test} from 'node:test';

import {AGAIN_MS, GRACE_MS, HEARD_MS, MutedTalk, QUIET_MS, SOUND_DB, WINDOW_MS}
	from '../../../web/js/muted-talk.js';

// The RMS, 0 to 1 of full scale, of a sound `db` decibels below full scale.
const rms = (db) => 10 ** (db / 20);
const VOICE = rms(-22), HUSH = rms(SOUND_DB - 6), TICK = 50;
const SECOND = 1000, MINUTE = 60 * SECOND;

// A microphone heard once a tick, the way the room's upkeep hears it: `run` plays `ms` of a
// sound (an RMS, or a function of the time for one that comes and goes) and gives the times
// the person was told.
const listener = () => {
	const talk = new MutedTalk();
	const state = {now: 0, off: true, seen: true, told: []};
	state.run = (ms, sound) => {
		const end = state.now + ms;
		while (state.now < end) {
			state.now += TICK;
			const level = typeof sound === 'function' ? sound(state.now) : sound;
			if (talk.hear(level, state.now, state.off, state.seen)) state.told.push(state.now);
		}
		return state.told;
	};
	return state;
};
// Talk the way people do: a few words, then a breath.
const speech = (now) => (now % 2500 < 1800 ? VOICE : 0);

test('talking with the microphone off says so once, within a second or two', () => {
	const mic = listener();
	mic.run(2 * SECOND, 0);
	mic.run(3 * SECOND, speech);
	assert.equal(mic.told.length, 1);
	const after = mic.told[0] - 2 * SECOND;
	assert.ok(after >= HEARD_MS && after <= WINDOW_MS, `told after ${after} ms`);
	mic.run(MINUTE, speech);
	assert.equal(mic.told.length, 1, 'not again while the talking goes on');
});

test('a quiet room, a sound under the line, and anything short say nothing', () => {
	const mic = listener();
	mic.run(MINUTE, HUSH);
	// A cough, a click or a laugh: under HEARD_MS of sound, with quiet around it.
	mic.run(HEARD_MS - 2 * TICK, VOICE);
	mic.run(5 * SECOND, 0);
	// Single words, each short, far enough apart that no window holds enough of them.
	mic.run(30 * SECOND, (now) => (now % 3000 < 250 ? VOICE : 0));
	assert.deepEqual(mic.told, []);
});

test('noise loud enough to notice that goes on counts as talking', () => {
	const mic = listener();
	mic.run(2 * SECOND, 0);
	mic.run(2 * SECOND, rms(SOUND_DB + 3));
	assert.equal(mic.told.length, 1);
});

test('with the microphone on nothing is said, and turning it off allows a moment to finish', () => {
	const mic = listener();
	mic.off = false;
	mic.run(MINUTE, speech);
	assert.deepEqual(mic.told, []);
	// Off mid-sentence, the last words are not taken for talking into a microphone that is off.
	mic.off = true;
	mic.run(GRACE_MS, VOICE);
	assert.deepEqual(mic.told, []);
	mic.run(5 * SECOND, 0);
	mic.run(3 * SECOND, speech);
	assert.equal(mic.told.length, 1, 'talking after that is');
});

test('after a few minutes of quiet the next talking says so again', () => {
	const mic = listener();
	mic.run(3 * SECOND, speech);
	assert.equal(mic.told.length, 1);
	// Quiet, but not for long enough: still nothing.
	mic.run(QUIET_MS - 10 * SECOND, 0);
	mic.run(10 * SECOND, speech);
	assert.equal(mic.told.length, 1);
	mic.run(QUIET_MS, 0);
	mic.run(3 * SECOND, speech);
	assert.equal(mic.told.length, 2);
});

test('talking that goes on says so again once five minutes have passed', () => {
	const mic = listener();
	mic.run(3 * SECOND, speech);
	const first = mic.told[0];
	// Talking, with pauses shorter than the quiet that would count.
	for (let stretch = 0; stretch < 12; stretch++) {
		mic.run(30 * SECOND, speech);
		mic.run(30 * SECOND, 0);
	}
	assert.ok(mic.told.length >= 2);
	assert.ok(mic.told[1] - first >= AGAIN_MS && mic.told[1] - first < AGAIN_MS + 31 * SECOND,
		`again after ${mic.told[1] - first} ms`);
	for (let at = 1; at < mic.told.length; at++) {
		assert.ok(mic.told[at] - mic.told[at - 1] >= AGAIN_MS);
	}
});

test('a constant noise says so at most once every five minutes', () => {
	const mic = listener();
	mic.run(16 * MINUTE, rms(-30));
	assert.equal(mic.told.length, 4);
	assert.deepEqual(mic.told.slice(1).map((at, index) => at - mic.told[index]),
		[AGAIN_MS, AGAIN_MS, AGAIN_MS]);
});

test('turning the microphone on and off again does not start it over', () => {
	const mic = listener();
	mic.run(3 * SECOND, speech);
	assert.equal(mic.told.length, 1);
	mic.off = false;
	mic.run(30 * SECOND, speech);
	mic.off = true;
	mic.run(30 * SECOND, speech);
	assert.equal(mic.told.length, 1);
	// Quiet with it on counts as quiet too.
	mic.off = false;
	mic.run(QUIET_MS, 0);
	mic.off = true;
	mic.run(GRACE_MS + 3 * SECOND, speech);
	assert.equal(mic.told.length, 2);
});

test('a page out of sight keeps it for when it can be seen', () => {
	const mic = listener();
	mic.seen = false;
	mic.run(MINUTE, speech);
	assert.deepEqual(mic.told, []);
	mic.seen = true;
	mic.run(3 * SECOND, speech);
	assert.equal(mic.told.length, 1);
});

test('a page that stalled heard nothing while it did', () => {
	const talk = new MutedTalk();
	assert.equal(talk.hear(VOICE, 0, true), false);
	// One tick ten seconds later stands for a tenth of a second, not the ten.
	assert.equal(talk.hear(VOICE, 10 * SECOND, true), false);
	assert.equal(talk.hear(VOICE, 10 * SECOND + TICK, true), false);
});
