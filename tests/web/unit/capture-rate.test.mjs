// The rate a screen's capture is asked for (capture.js's `heldTo`), and when a 60 share asks for
// more (engine/capture-rate.js). A capture asked for 60 gave 48 to 57 on Sloan's PC, whatever it was
// asked for, and once 32, where asking for 120 gave 56 (2026-12-22): a 60 share whose capture
// falls that far short is tried at 120, and keeps it only where more pictures come.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {heldTo, mayPush} from '../../../web/js/capture.js';
import {Pace, REST_MS, RUN_MS, steer, trial} from '../../../web/js/engine/capture-rate.js';
import {pickBox, RUNGS} from '../../../web/js/engine/ladder.js';

const nav = (platform, ...brands) => ({userAgentData: {platform, mobile: false,
	brands: brands.map((brand) => ({brand, version: '159'}))}});
const box = (id) => pickBox(RUNGS.findIndex((rung) => rung.id === id));

test('a capture is asked for the size and rate that is sent', () => {
	for (const rung of RUNGS) {
		assert.deepEqual(heldTo(box(rung.id)), {width: {ideal: rung.width, max: rung.width},
			height: {ideal: rung.height, max: rung.height},
			frameRate: {ideal: rung.framerate, max: rung.framerate}}, rung.id);
	}
});

test('pushed, a 60 is asked for as 120, and a 30 stays a 30', () => {
	for (const rung of RUNGS) {
		const rate = rung.framerate === 60 ? 120 : 30, held = heldTo(box(rung.id), true);
		assert.deepEqual(held.frameRate, {ideal: rate, max: rate}, rung.id);
		assert.equal(held.width.max, rung.width);
	}
});

test('only Chrome and Edge on Windows are ever pushed', () => {
	assert.ok(mayPush(nav('Windows', 'Google Chrome', 'Chromium')));
	assert.ok(mayPush(nav('Windows', 'Microsoft Edge', 'Chromium')));
	for (const other of [nav('macOS', 'Google Chrome', 'Chromium'), nav('Linux', 'Chromium'),
		nav('Chrome OS', 'Google Chrome', 'Chromium'),
		{userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0'},
		undefined]) assert.ok(!mayPush(other));
});

// A capture's pictures for `seconds` at `rate` a second, from `from` (ms), and the readings made.
const played = (pace, rate, seconds, from = 0) => {
	const readings = [];
	for (let at = from; at <= from + seconds * 1000; at += 1000 / rate) {
		if (pace.heard(at)) readings.push(+pace.rate.toFixed(1));
	}
	return readings;
};

test('a steady picture gives a reading of its rate every few seconds', () => {
	for (const rate of [30, 32, 48, 57.7, 120]) {
		const readings = played(new Pace(), rate, 10);
		assert.equal(readings.length, 3, `${rate}`);
		for (const each of readings) assert.ok(Math.abs(each - rate) < 0.6, `${rate}: ${each}`);
	}
});

test('a still or fitful screen gives none', () => {
	assert.deepEqual(played(new Pace(), 0.5, 60), [], 'a still desktop');
	assert.deepEqual(played(new Pace(), 8, 60), [], 'a slow one');
	// Someone scrolling: two seconds of movement, then half a second of none.
	const pace = new Pace(), readings = [];
	for (let burst = 0; burst < 20; burst++) readings.push(...played(pace, 60, 2, burst * 2500));
	assert.deepEqual(readings, []);
});

test('a new track is read from its own start', () => {
	const pace = new Pace();
	played(pace, 30, RUN_MS / 1000 - 0.5);
	pace.start(2);
	assert.equal(pace.track, 2);
	assert.deepEqual(played(pace, 120, RUN_MS / 1000 + 1, 100), [120], 'nothing of the old one');
	// A clock that jumps back starts again too.
	assert.deepEqual(played(pace, 60, RUN_MS / 1000 + 1, 0), [60]);
});

// A 60 share on a capture that gives `gives(asked)` pictures a second, asked 60 or 120. `run`
// plays readings for `seconds`, as the share's tick hears them, and says what was asked then.
const sharing = (gives) => {
	const state = trial(), pace = {track: 1, runs: 0, rate: 0};
	let asked = 60, now = 0, moves = 0;
	const run = (seconds, {at60 = true, sending = true} = {}) => {
		for (const end = now + seconds * 1000; now < end;) {
			now += RUN_MS;
			const rate = gives(at60 ? asked : 30);
			if (rate) Object.assign(pace, {runs: pace.runs + 1, rate});
			const next = steer(state, rate || pace.runs ? pace : null, {at60, sending, now}) ? 120 : 60;
			if (next !== asked) {
				asked = next;
				moves++;
				Object.assign(pace, {track: pace.track + 1, runs: 0, rate: 0});
			}
		}
		return asked;
	};
	return {run, moves: () => moves, state};
};

test('a capture that falls short is tried at 120, and keeps it where that gives more', () => {
	const screen = sharing((asked) => (asked === 120 ? 56 : 32));
	assert.equal(screen.run(3), 60, 'one short reading is not enough');
	assert.equal(screen.run(3), 120);
	assert.equal(screen.run(600), 120);
	assert.equal(screen.moves(), 1);
});

test('a capture that gives what Windows usually gives is left alone', () => {
	for (const rate of [47.5, 48, 52, 57.7, 60]) {
		const usual = sharing((asked) => (asked === 120 ? 60 : rate));
		usual.run(600);
		assert.equal(usual.moves(), 0, `${rate}`);
	}
});

test('a still screen, a slow one and a film are never tried', () => {
	for (const rate of [0, 24, 25, 29.7, 30, 30.3]) {
		const picture = sharing(() => rate);
		picture.run(600);
		assert.equal(picture.moves(), 0, `${rate}`);
	}
});

test('a picture that is slow itself goes back to 60, and is tried again less and less', () => {
	const game = sharing(() => 40);
	game.run(6);
	assert.equal(game.moves(), 1, 'tried');
	assert.equal(game.run(3), 60, 'and back at the next reading');
	game.run(REST_MS / 1000 - 6);
	assert.equal(game.moves(), 2, 'left alone for a while');
	game.run(2 * 3600);
	assert.ok(game.moves() >= 6 && game.moves() <= 12, `${game.moves()} moves in two hours`);
});

test('a game that starts after a slow picture still gets its try', () => {
	let game = false;
	const screen = sharing((asked) => (!game ? 40 : asked === 120 ? 56 : 32));
	screen.run(20);
	game = true;
	assert.equal(screen.run(3 * REST_MS / 1000), 120);
});

test('nothing is tried while no 60 goes out, or with a 30 picked', () => {
	const short = () => sharing((asked) => (asked === 120 ? 56 : 32));
	assert.equal(short().run(600, {sending: false}), 60);
	assert.equal(short().run(600, {at60: false}), 60);
	// A 30 picked in the middle of a try ends it, and is not held against the 60 picked next.
	const screen = short();
	screen.run(6);
	assert.equal(screen.run(3, {at60: false}), 60);
	assert.equal(screen.run(6), 120);
	screen.run(3);
	// What a try found holds through a 30.
	assert.equal(screen.run(30, {at60: false}), 120);
	assert.equal(screen.run(600), 120);
});

test('a reading of the capture as it was says nothing of a try', () => {
	const state = trial(), at = {at60: true, sending: true, now: 0};
	steer(state, {track: 1, runs: 1, rate: 32}, at);
	assert.equal(steer(state, {track: 1, runs: 2, rate: 32}, at), true);
	assert.equal(steer(state, {track: 1, runs: 3, rate: 32}, at), true, 'not yet moved');
	assert.equal(steer(state, {track: 2, runs: 1, rate: 56}, at), true);
	assert.equal(steer(state, {track: 2, runs: 2, rate: 32}, at), true, 'kept');
});
