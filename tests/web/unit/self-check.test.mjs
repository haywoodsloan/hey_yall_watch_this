// The self-check's states (web/js/self-check.js), with a made microphone, recorder, and player.

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {FakeStorage} from './fake-storage.mjs';

globalThis.localStorage = new FakeStorage();
const {SelfCheck, hushed, silence} = await import('../../../web/js/self-check.js');

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
// The sound clock, and what each microphone's gain was last told.
const ctx = {currentTime: 10, sampleRate: 48000};
const param = () => {
	const events = [];
	return {events,
		cancelScheduledValues: (at) => events.splice(0, events.length, ...events.filter((e) => e[1] < at)),
		setValueAtTime: (value, at) => events.push([value, at])};
};
const mic = () => ({stopped: false, stops: new Set(), source: {context: ctx, gain: param()}});
// Silent from now until when the last schedule says.
const back = (capture) => {
	const last = capture.source.gain.events.at(-1);
	assert.equal(last[0], 1, 'the return is scheduled');
	return last[1];
};

const rig = ({own = true, gated = false, refuse = false, room = null} = {}) => {
	// Past any silence an earlier test scheduled.
	ctx.currentTime += 100;
	const made = {records: [], plays: [], released: 0, rests: 0, opened: [], errors: []};
	let pending = null;
	const check = new SelfCheck({
		open: () => new Promise((resolve, reject) => {
			const capture = room || mic();
			made.opened.push(capture);
			pending = () => (refuse ? reject(Object.assign(new Error('no'), {name: 'NotAllowedError'}))
				: resolve({capture, own, release: () => made.released++}));
		}),
		current: () => room,
		context: () => ctx,
		resume: async () => true,
		idle: () => made.rests++,
		record: async (source, options) => {
			made.onRecord?.();
			const each = {...options, stopped: false, closed: false,
				stop: () => { each.stopped = true; }, close: () => { each.closed = true; }};
			made.records.push(each);
			return each;
		},
		play: (context, samples, ended) => {
			const each = {stopped: false, ended, stop: () => { each.stopped = true; ended(); },
				at: () => 1, seconds: samples.length / context.sampleRate};
			made.plays.push(each);
			return each;
		},
		gated: () => gated,
		clock: () => 1000,
		standard: () => false,
	});
	check.onError = (error) => made.errors.push(error.name);
	made.check = check;
	made.opens = async () => {
		pending();
		await settle();
	};
	// Records to the end.
	made.recorded = async () => {
		check.start();
		await made.opens();
		made.records.at(-1).done(new Float32Array(48000));
	};
	return made;
};

test('record, play, and stop go through the states, and the lobby clock rests when idle', async () => {
	const made = rig();
	const {check} = made;
	check.start();
	assert.equal(check.phase, 'waiting');
	assert.equal(hushed.until, Infinity);
	await made.opens();
	assert.equal(check.phase, 'recording');
	assert.equal(made.records[0].skip, 0);
	made.records[0].progress(2);
	assert.equal(check.done, 2);
	assert.equal(made.rests, 0);
	made.records[0].done(new Float32Array(96000));
	assert.equal(check.phase, 'recorded');
	assert.equal(made.released, 1, 'its own microphone closes');
	assert.equal(made.rests, 1);
	assert.equal(hushed.until, 3000);
	await check.playRecording();
	assert.equal(check.phase, 'playing');
	assert.equal(check.of, 2);
	check.tick();
	assert.equal(check.done, 1);
	check.stopPlaying();
	assert.equal(check.phase, 'recorded');
	assert.ok(made.plays[0].stopped);
	assert.equal(made.rests, 2);
});

test('a new microphone with the gate on learns first, and Stop meanwhile keeps nothing', async () => {
	const made = rig({gated: true});
	made.check.start();
	await made.opens();
	assert.equal(made.records[0].skip, 1.5);
	assert.equal(made.check.phase, 'waiting');
	made.check.stopRecording();
	assert.equal(made.check.phase, 'ready');
	assert.ok(made.records[0].closed);
	assert.equal(made.released, 1);
});

test('Stop while the microphone opens closes what arrives late', async () => {
	const made = rig();
	made.check.start();
	made.check.stopRecording();
	assert.equal(made.check.phase, 'ready');
	await made.opens();
	assert.equal(made.released, 1);
	assert.equal(made.records.length, 0);
});

test('a second start while one is opening uses the same one', async () => {
	const made = rig();
	made.check.start();
	made.check.stopRecording();
	made.check.start();
	await made.opens();
	assert.equal(made.opened.length, 1);
	assert.equal(made.released, 0);
	assert.equal(made.records.length, 1);
	assert.equal(made.check.phase, 'recording');
});

test('a refused microphone says so and leaves the button', async () => {
	const made = rig({refuse: true});
	made.check.start();
	await made.opens();
	assert.equal(made.check.phase, 'ready');
	assert.deepEqual(made.errors, ['NotAllowedError']);
});

test('drop lets a late microphone, the recording, and the playback go', async () => {
	const made = rig();
	await made.recorded();
	await made.check.playRecording();
	made.check.drop();
	assert.ok(made.plays[0].stopped);
	assert.equal(made.check.samples, null);
	assert.equal(made.check.phase, 'ready');
	made.check.start();
	made.check.drop();
	await made.opens();
	assert.equal(made.released, 2);
	assert.equal(made.records.length, 1);
});

test('your own microphone is silent while it plays, and 0.3 s after', async () => {
	const mine = mic();
	const made = rig({own: false, room: mine});
	ctx.currentTime = 1000;
	await made.recorded();
	await made.check.playRecording();
	assert.equal(mine.source.gain.events[0][0], 0);
	assert.ok(Math.abs(back(mine) - (1000 + 1 + 0.3)) < 1e-9);
	ctx.currentTime = 1000.5;
	made.check.stopPlaying();
	assert.ok(Math.abs(back(mine) - 1000.8) < 1e-9, 'Stop schedules it from then');
	ctx.currentTime = 1000.6;
	await made.check.playRecording();
	assert.ok(Math.abs(back(mine) - 1001.9) < 1e-9, 'an earlier return is gone');
});

test('Record again during a playback waits for the mic, and Stop there leaves it coming back',
	async () => {
		const mine = mic();
		const made = rig({own: false, room: mine});
		ctx.currentTime = 2000;
		await made.recorded();
		await made.check.playRecording();
		made.check.start();
		assert.equal(made.check.samples, null);
		assert.ok(made.plays[0].stopped);
		await made.opens();
		assert.ok(Math.abs(made.records[1].skip - 0.3) < 1e-9, 'it does not record its silence');
		made.check.stopRecording();
		assert.equal(made.check.phase, 'ready');
		assert.ok(Math.abs(back(mine) - 2000.3) < 1e-9);
	});

test('a microphone taken into use during a playback is silent too', async () => {
	const made = rig();
	ctx.currentTime = 3000;
	await made.recorded();
	await made.check.playRecording();
	const taken = mic();
	silence(taken);
	assert.ok(Math.abs(back(taken) - 3001.3) < 1e-9);
	ctx.currentTime = 3002;
	const later = mic();
	silence(later);
	assert.equal(later.source.gain.events.length, 0);
});

test('a test sound stops a recording or a playback, and keeps what was recorded', async () => {
	const made = rig();
	await made.recorded();
	await made.check.playRecording();
	made.check.halt();
	assert.equal(made.check.phase, 'recorded');
	ctx.currentTime += 1;
	made.check.start();
	await made.opens();
	made.check.halt();
	assert.ok(made.records[1].stopped, 'ends and keeps');
});

test('a microphone that stops ends the recording', async () => {
	const made = rig();
	made.check.start();
	await made.opens();
	for (const run of made.opened[0].stops) run();
	assert.ok(made.records[0].stopped);
});

test('a microphone that stops while the recorder loads records nothing', async () => {
	const made = rig();
	made.check.start();
	// It stops after it is handed over, before the recorder is in.
	made.onRecord = () => { made.opened[0].stopped = true; };
	await made.opens();
	assert.equal(made.check.phase, 'ready');
	assert.ok(made.records.every((each) => each.closed));
	assert.equal(made.released, 1);
});
