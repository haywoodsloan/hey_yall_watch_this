// Hear what friends hear: records 5 seconds of your sent sound and plays it back to you
// (Settings). The recording is kept in memory only. Nothing here runs from a page timer: the
// recorder and the playback go by the sound clock.
//
// The phases are 'ready', 'waiting' (the microphone is opening, or the gate is learning),
// 'recording', 'recorded', and 'playing'. Each start has a number (`run`), so that whatever
// arrives for one that was stopped meanwhile is let go.

import {captureMic} from './capture.js';
import {COMPRESSOR_DB} from './devices.js';
import {audioContext, output, rest, resumeAudio} from './engine/audio.js';
import {ADVANCED_SAY, advancedReady, advancedStored, loadAdvanced} from './engine/deepfilter.js';
import {addModule} from './engine/worklet.js';
import {micCleanup} from './mic-cleanup.js';
import {settings} from './settings.js';

export const RECORD_S = 5;
// What a newly opened microphone's gate needs to learn the room before recording starts, and how
// long the microphone stays silent after playback, so the last of it is not picked up.
export const LEARN_S = 1.5, AFTER_S = 0.3;
// How long after recording or playing the mic off notice still hears nothing (ms).
export const HUSH_MS = 2000;

// The mic off notice hears nothing before this (performance.now, ms).
export const hushed = {until: 0};
// Until when (the sound clock's seconds) your microphone sends silence, for a playback.
let silentUntil = 0;

// Schedules `capture`'s sound to be silent from now until `until`, and as it was from then. What
// was scheduled before goes, and this always schedules the return with it.
const quiet = (capture, until) => {
	const gain = capture.source.gain, now = capture.source.context.currentTime;
	gain.cancelScheduledValues(now);
	gain.setValueAtTime(0, now);
	gain.setValueAtTime(1, Math.max(now, until));
};
// A microphone taken into use while a playback runs is silent too.
export const silence = (capture) => {
	if (capture && capture.source.context.currentTime < silentUntil) quiet(capture, silentUntil);
};

const RECORDER = new URL('./engine/record.worklet.js', import.meta.url);
const loads = new WeakMap();
const loadRecorder = (ctx) => {
	let load = loads.get(ctx);
	if (!load) {
		load = addModule(ctx, RECORDER);
		load.catch(() => loads.delete(ctx));
		loads.set(ctx, load);
	}
	return load;
};

// Records `source`: skips `skip` seconds, then keeps at most RECORD_S. `progress(seconds)` says
// how far it is, and `done(samples)` runs once. Returns {stop(), close()}.
const recordFrom = async (source, {skip, progress, done}) => {
	const ctx = source.context;
	await loadRecorder(ctx);
	const rate = ctx.sampleRate;
	const node = new AudioWorkletNode(ctx, 'hywt-record', {numberOfInputs: 1, numberOfOutputs: 1,
		channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
		processorOptions: {skip: Math.round(skip * rate), keep: RECORD_S * rate}});
	const close = () => {
		node.port.onmessage = null;
		node.port.postMessage({type: 'stop'});
		try { source.disconnect(node); } catch (e) { /* the microphone is gone */ }
		node.disconnect();
	};
	node.port.onmessage = ({data}) => {
		if (data.type === 'progress') progress(data.at / rate);
		else {
			close();
			done(data.samples);
		}
	};
	source.connect(node);
	node.connect(ctx.destination);
	return {stop: () => node.port.postMessage({type: 'stop'}), close};
};

// Plays `samples` on the chosen speakers, as loud as recorded: through the limiter and the
// ceiling only. `ended` runs when it is over, or was stopped. Returns {stop(), at(), end}.
const playBack = (ctx, samples, ended) => {
	const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
	buffer.copyToChannel(samples, 0);
	const source = ctx.createBufferSource(), level = ctx.createGain();
	source.buffer = buffer;
	// The limiter's make-up gain, taken off again.
	level.gain.value = 10 ** (-COMPRESSOR_DB / 20);
	source.connect(level).connect(output(ctx));
	const start = ctx.currentTime;
	source.onended = () => {
		level.disconnect();
		ended();
	};
	source.start(start);
	return {stop: () => source.stop(), at: () => ctx.currentTime - start, seconds: buffer.duration};
};

export class SelfCheck {
	// `open()` resolves {capture, own, release} for the microphone to record (`own` for one
	// opened here, which `release` closes), or null. `current()` is the microphone open now.
	// The rest are the page's own, unless a test gives others.
	constructor({open, current, context = audioContext, resume = resumeAudio, idle = rest,
		record = recordFrom, play = playBack, gated = () => micCleanup.value.gate.on,
		clock = () => performance.now(), standard = usingStandard}) {
		Object.assign(this, {open, current, context, resume, idle, record, play, gated, clock,
			standard});
		this.phase = 'ready';
		this.run = 0;
		// Seconds recorded or played, and of how many.
		this.done = 0;
		this.of = RECORD_S;
		this.samples = null;
		// Whether the recording was made with Standard while Advanced is chosen.
		this.fellBack = false;
		this.got = null;
		this.opening = null;
		this.recorder = null;
		this.player = null;
		this.silenced = null;
		this.onChange = () => {};
		// Why it could not record.
		this.onError = () => {};
	}

	get busy() {
		return this.phase === 'waiting' || this.phase === 'recording' || this.phase === 'playing';
	}

	go(phase) {
		const was = this.busy;
		this.phase = phase;
		if (this.busy) hushed.until = Infinity;
		else if (was) hushed.until = this.clock() + HUSH_MS;
		this.onChange();
	}

	// The microphone, opening it where none is. One open at a time: a second start while one is
	// opening waits for the same one, and one nobody waits for any more is closed.
	microphone() {
		if (!this.opening) {
			this.opening = this.open().finally(() => { this.opening = null; });
			this.opening.then((got) => {
				if (got && got.own && this.phase !== 'waiting') got.release();
			}, () => {});
		}
		return this.opening;
	}

	release() {
		const got = this.got;
		this.got = null;
		if (got && got.own) got.release();
	}

	// Records, also again: a playback stops, and recording starts once the microphone is back.
	async start() {
		if (this.phase === 'waiting' || this.phase === 'recording') return;
		if (this.phase === 'playing') this.endPlay();
		const run = ++this.run;
		this.samples = null;
		this.done = 0;
		this.of = RECORD_S;
		// From the click: the clock starts only after one.
		this.resume();
		this.go('waiting');
		try {
			const got = await this.microphone();
			if (run !== this.run) return;
			if (!got || got.capture.stopped) {
				if (got && got.own) got.release();
				this.go('ready');
				return this.idle();
			}
			this.got = got;
			this.fellBack = this.standard();
			const ctx = got.capture.source.context;
			const skip = Math.max(got.own && this.gated() ? LEARN_S : 0,
				silentUntil - ctx.currentTime);
			const recorder = await this.record(got.capture.source, {skip,
				progress: (seconds) => {
					if (run !== this.run) return;
					this.done = seconds;
					if (this.phase === 'waiting') this.go('recording');
					else this.onChange();
				},
				done: (samples) => {
					if (run === this.run) this.finish(samples);
				}});
			if (run !== this.run) return recorder.close();
			// Gone while the recorder loaded: there is nothing to record.
			if (got.capture.stopped) {
				recorder.close();
				this.release();
				this.go('ready');
				return this.idle();
			}
			this.recorder = recorder;
			// A microphone that stops (unplugged) ends the recording, which is kept.
			got.capture.stops.add(recorder.stop);
			if (skip <= 0) this.go('recording');
		} catch (error) {
			if (run !== this.run) return;
			this.release();
			this.go('ready');
			this.idle();
			this.onError(error);
		}
	}

	// What the recorder kept: the run is over.
	finish(samples) {
		this.got?.capture.stops.delete(this.recorder?.stop);
		this.recorder = null;
		this.release();
		this.samples = samples.length ? samples : null;
		this.done = 0;
		this.go(this.samples ? 'recorded' : 'ready');
		this.idle();
	}

	// Stop: a recording ends and keeps what there is. One that has not started keeps nothing.
	stopRecording() {
		if (this.phase === 'recording' && this.recorder) return this.recorder.stop();
		if (this.phase !== 'waiting' && this.phase !== 'recording') return;
		this.cancel();
	}

	// Lets the recording under way go, and the microphone with it.
	cancel() {
		this.run++;
		if (this.recorder) {
			this.got?.capture.stops.delete(this.recorder.stop);
			this.recorder.close();
			this.recorder = null;
		}
		this.release();
		this.go('ready');
		this.idle();
	}

	async playRecording() {
		if (this.phase !== 'recorded') return;
		const run = ++this.run;
		const resumed = this.resume();
		this.done = 0;
		this.go('playing');
		await resumed;
		if (run !== this.run) return;
		const ctx = this.context();
		this.of = this.samples.length / ctx.sampleRate;
		// Before the sound starts, so none of it is sent.
		silentUntil = ctx.currentTime + this.of + AFTER_S;
		this.silenced = this.current();
		if (this.silenced) quiet(this.silenced, silentUntil);
		this.player = this.play(ctx, this.samples, () => {
			if (run !== this.run) return;
			this.player = null;
			this.go('recorded');
			this.idle();
		});
	}

	// Stops the playback; the microphone is back AFTER_S from now.
	endPlay() {
		this.run++;
		if (!this.player) return;
		this.player.stop();
		this.player = null;
		silentUntil = this.context().currentTime + AFTER_S;
		const mic = this.current();
		if (mic) quiet(mic, silentUntil);
	}

	stopPlaying() {
		if (this.phase !== 'playing') return;
		this.endPlay();
		this.go('recorded');
		this.idle();
	}

	// A test sound starts: recording or playing stops, and what was recorded stays.
	halt() {
		if (this.phase === 'playing') this.stopPlaying();
		else this.stopRecording();
	}

	// Settings closes, or the room is left: everything goes, the recording with it.
	drop() {
		this.endPlay();
		this.samples = null;
		if (this.recorder || this.got || this.phase !== 'ready') this.cancel();
	}

	// Every upkeep tick while Settings is open: the playback's progress, and a microphone taken
	// into use meanwhile is silenced.
	tick() {
		if (this.phase !== 'playing' || !this.player) return;
		const mic = this.current();
		if (mic && mic !== this.silenced) {
			this.silenced = mic;
			quiet(mic, silentUntil);
		}
		this.done = Math.min(this.of, this.player.at());
		this.onChange();
	}
}

// What opens the microphone for a self-check: the room's own (room.js's `lendMic`), or in the
// lobby one opened here, as Mic would. Advanced is used where it is kept here already; where it
// is not, it downloads meanwhile and this recording is made with Standard. A download that fails
// chooses Standard and says so: in a room as the room does (`wantAdvanced`), and in the lobby
// through `onNotice`.
export const opener = (room, {onStageFail, onTrouble, onNotice}) => async () => {
	const wanted = () => settings.get('noiseCancel') && settings.get('noiseLevel') === 'advanced';
	if (wanted() && !advancedReady()) {
		const stored = await advancedStored();
		room()?.wantAdvanced();
		const load = loadAdvanced().catch(() => {
			if (room() || !wanted()) return;
			settings.set('noiseLevel', 'standard');
			onNotice(ADVANCED_SAY.download);
		});
		if (stored) await load;
	}
	const current = room();
	if (current) return current.lendMic();
	const capture = await captureMic({on: settings.get('noiseCancel'),
		level: settings.get('noiseLevel'), onTrouble, onStageFail}, settings.get('micId'));
	return {capture, own: true, release: () => capture.stop()};
};

// Whether a recording made now is made with Standard although Advanced is chosen.
export const usingStandard = () => settings.get('noiseCancel')
	&& settings.get('noiseLevel') === 'advanced' && !advancedReady();
