// The robot voice: Flite (flite.js) in a worker, on the speakers chosen in Settings. Its program
// is downloaded the first time the voice speaks.

import {audioContext, output, resumeAudio} from '../../engine/audio.js';
import {chain} from '../../engine/comfort.js';
import {pieces} from './text.js';

let worker = null, asked = 0;
const waiting = new Map();

// The sound of one piece of text, as {samples, rate}; no samples where it cannot be made.
const make = (piece) => new Promise((resolve) => {
	if (!worker) {
		worker = new Worker(new URL('./voice.worker.js', import.meta.url), {type: 'module'});
		worker.onmessage = ({data}) => {
			const answer = waiting.get(data.id);
			waiting.delete(data.id);
			if (answer) answer(data);
		};
		// A worker that will not start answers nothing: the next reading tries another.
		worker.onerror = () => {
			worker.terminate();
			worker = null;
			for (const answer of waiting.values()) answer({samples: null, rate: 0});
			waiting.clear();
		};
	}
	const id = ++asked;
	waiting.set(id, resolve);
	worker.postMessage({id, text: piece.text, pitch: piece.pitch, rate: piece.rate});
});

// Speaks a list of utterances one after another, at `volume` (0 to 1). `done` runs when the
// last ends, or at once where nothing can play. Returns a function that cuts it off, after
// which `done` does not run.
export const speakRobot = (list, done, volume = 1) => {
	let cut = false, playing = null, level = null, shaped = null;
	// The reading's chain (comfort.js), into its level, made as it first plays and taken out as
	// it ends.
	const over = () => {
		if (!shaped) return;
		shaped.stop();
		level.disconnect();
		shaped = null;
	};
	const queue = list.flatMap((item) => pieces(item.text).map((text) => ({...item, text})));
	// Each piece is made while the one before it plays.
	const play = async (index, made) => {
		if (index >= queue.length) {
			over();
			done();
			return;
		}
		const {samples, rate} = await made;
		if (cut) return;
		const next = index + 1 < queue.length ? make(queue[index + 1]) : null;
		if (!samples || !samples.length) {
			play(index + 1, next);
			return;
		}
		const ctx = audioContext();
		const buffer = ctx.createBuffer(1, samples.length, rate);
		buffer.copyToChannel(samples, 0);
		if (!shaped) {
			level = ctx.createGain();
			level.connect(output(ctx));
			shaped = chain(ctx, 'room', level);
		}
		const source = ctx.createBufferSource();
		source.buffer = buffer;
		level.gain.value = queue[index].volume * volume;
		source.connect(shaped.head);
		source.onended = () => play(index + 1, next);
		playing = source;
		source.start();
	};
	resumeAudio().then((running) => {
		if (cut) return;
		if (running) play(0, queue.length ? make(queue[0]) : null);
		else done();
	}).catch(() => {
		if (!cut) done();
	});
	return () => {
		cut = true;
		if (playing) {
			playing.onended = null;
			playing.stop();
		}
		over();
	};
};
