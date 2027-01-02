// The page's one sound clock. Every stream plays through it and every share is stamped on it,
// so a picture and its sound stay together. A browser starts it only after a click or a key.

import {addModule} from './worklet.js';

// How many samples a gauge listens over: 43 ms at 48 kHz, longer than a display frame lasts.
const WINDOW = 2048;

let context = null, heard = null;
// The speakers the page's sound goes to, by device id ('' for the system default): set from
// Settings (devices.js), and applied to the context when it is made and whenever it changes.
let sink = '';
// A context can be moved to another device in Chrome and Edge. Firefox has no call for that,
// only one that moves an <audio> element, so there the sound leaves the context as a stream
// and an element plays it on the chosen device (`pipe`). `piped` holds the stream's node, the
// element, the device it is set to and whether the sound has moved to it yet; null while the
// context's own output plays.
let piped = null;
const AUDIO = typeof AudioContext === 'function' ? AudioContext.prototype : null;
const canMove = !!AUDIO && typeof AUDIO.setSinkId === 'function';
const canPipe = !!AUDIO && !canMove && typeof AUDIO.createMediaStreamDestination === 'function'
	&& typeof HTMLMediaElement === 'function'
	&& typeof HTMLMediaElement.prototype.setSinkId === 'function';

// Whether the page's sound can be sent to a device of the person's choosing here, and whether
// it is an element that plays it there: a browser built that way lets a page use a device
// only once the person has allowed it (devices.js).
export const canChooseOutput = canMove || canPipe;
export const outputIsPiped = canPipe;

// The page's AudioContext, made on first use; null where the browser has none.
export const audioContext = () => {
	if (context || typeof AudioContext !== 'function') return context;
	try {
		// Opus runs at 48 kHz: asking for it spares a resample each way.
		context = new AudioContext({latencyHint: 'interactive', sampleRate: 48000});
	} catch (e) {
		try {
			context = new AudioContext();
		} catch (failed) {
			context = null;
		}
	}
	if (context && sink) toSink(context, sink);
	// The ceiling's limiter loads with the clock, whatever the step, so choosing one fetches
	// nothing.
	if (context) loadCeiling(context);
	return context;
};

// The clock where it is made already, or null.
export const existingContext = () => context;

// Keeps the clock on the speakers while a stream needs it (`on`: from the first share or watch
// to the last, state.js). Chromium stops sending a context's sound to the device once it has
// been silent for 30 seconds and runs the context from a timer instead, every 10 ms (its
// SilentSinkSuspender). Where Windows gives the page's timers only its usual 15.6 ms tick
// (it did in some runs of windows lying behind one another, and not in others), each firing
// still plays just 10 ms. The clock then runs at 64% of real time: a share stamped on it
// reaches every viewer later by a third of a second each second, and captured sound is pulled
// a third too slowly (measured on Windows 11, Chrome 159, 2026-12-18). Chromium never does
// that to a graph with a node it must pull by itself, which an
// analyser with sound coming in and nothing connected after it is: a microphone's gauge
// (capture.js) is one already, so a room where everyone's microphone was open never showed
// it. This one hears a source nobody else does, and no speaker hears either.
//
// Sound going to the device is also what keeps a computer from going to sleep while the page
// is hidden, where a browser gives it no wake lock: so the room holds this from joining to
// leaving as well (`who`: awake.js), and it lasts until the last of its holders lets go.
//
// The same holders keep the speakers awake (`hum`): many wireless headsets, and speakers on a
// screen's cable, doze off while they are handed nothing but zeros and miss the first half
// second or so of the next sound. A room is that silent between words: noise cancelling takes
// a quiet microphone below what 16 bits can hold, and a message read aloud starts from nothing.
let keeper = null;
const holders = new Set();
export const steady = (on, who = 'streams') => {
	if (on) holders.add(who);
	else holders.delete(who);
	const ctx = holders.size ? audioContext() : null;
	if (keeper && keeper.context !== ctx) {
		for (const each of [keeper.source, keeper.hum]) {
			try {
				each.stop();
				each.disconnect();
			} catch (e) { /* already over, or never made */ }
		}
		keeper = null;
	}
	if (!ctx || keeper) return;
	try {
		const source = ctx.createConstantSource(), node = ctx.createAnalyser();
		source.connect(node);
		source.start();
		keeper = {context: ctx, source, node, hum: null, since: ctx.currentTime};
		keeper.hum = hum(ctx);
	} catch (e) { /* a browser without one: its clock is its own */ }
};

// What the speakers get while nothing plays: a tone too low to hear (Hz) under a hiss too quiet
// to, as the RMS of each in dBFS. Together, once through the limiter, they stay under the
// -72.2 dBFS from which Chromium calls a page one that plays sound and marks its tab, and still
// move a device's 16-bit samples by several steps.
const TONE_HZ = 20, TONE_DB = -76, HISS_DB = -88;
const hum = (ctx) => {
	// One second, played over and over: a whole number of the tone's waves, so it joins up.
	const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
	const samples = buffer.getChannelData(0);
	const tone = Math.SQRT2 * 10 ** (TONE_DB / 20), hiss = Math.sqrt(3) * 10 ** (HISS_DB / 20);
	for (let at = 0; at < samples.length; at++) {
		samples[at] = tone * Math.sin(2 * Math.PI * TONE_HZ * at / ctx.sampleRate)
			+ hiss * (2 * Math.random() - 1);
	}
	const source = ctx.createBufferSource();
	source.buffer = buffer;
	source.loop = true;
	source.connect(output(ctx));
	source.start();
	return source;
};
// How long speakers that dozed off are given to wake.
export const WAKE_MS = 1000;
// How much of that is left (ms): what must be heard from its first word waits this long. All of
// it while nothing keeps them awake (`steady`), and none in a room that has been open a second.
export const wakingFor = () => (keeper
	? Math.max(0, WAKE_MS - (keeper.context.currentTime - keeper.since) * 1000) : WAKE_MS);

// Whether that source runs now.
export const steadied = () => !!keeper;

// Moves `ctx`'s sound to device `id`. Resolves true once it plays there, or false where it
// cannot (a device unplugged, or the permission to use it gone, or no way to choose in this
// browser): the system default then plays, never nothing. `sink` may have moved on meanwhile,
// so a late failure only falls back while it is still the one asked for.
const toSink = async (ctx, id) => {
	if (canPipe) return pipe(ctx, id);
	if (typeof ctx.setSinkId !== 'function') return !id;
	try {
		if (ctx.sinkId !== id) await ctx.setSinkId(id);
		return true;
	} catch (e) {
		if (sink === id && ctx.sinkId !== '') {
			try {
				await ctx.setSinkId('');
			} catch (failed) { /* the default cannot be refused */ }
		}
		return false;
	}
};

// Where the ceiling stage's sound goes: into the stream once its element plays, else to the
// context's own output. `route` moves a stage that is already made.
const exit = (ctx) => (piped && piped.live && piped.node.context === ctx ? piped.node
	: ctx.destination);
const route = (ctx) => {
	const stage = stages.get(ctx);
	if (!stage) return;
	stage.post.disconnect();
	stage.post.connect(exit(ctx));
};

// Back to the context's own output, on the system default device.
const unpipe = (ctx) => {
	if (!piped) return;
	const {element} = piped;
	piped = null;
	route(ctx);
	element.pause();
	element.srcObject = null;
};

// Starts the element and, once it plays, moves the sound from the context's own output into
// its stream: until then the system default plays, never nothing. A browser holds an element
// as it holds the clock, until a click or a key, so `resumeAudio` tries again.
const engage = async (ctx) => {
	const held = piped;
	if (!held || held.live || ctx.state !== 'running') return;
	try {
		await held.element.play();
	} catch (e) {
		return;
	}
	if (piped !== held) return;
	held.live = true;
	route(ctx);
};

// `toSink` where only an element can be moved. In Firefox 162 the element plays about 55 ms
// behind the context's own output, which nothing here makes up for: sound that much behind
// its picture is not seen. An id the browser refuses (unplugged, or not allowed on this
// visit yet) leaves or puts the sound on the system default.
const pipe = async (ctx, id) => {
	if (!id) {
		unpipe(ctx);
		return true;
	}
	if (!piped) {
		const node = ctx.createMediaStreamDestination();
		const element = document.createElement('audio');
		element.srcObject = node.stream;
		piped = {node, element, id: '', live: false};
	}
	const held = piped;
	try {
		if (held.element.sinkId !== id) await held.element.setSinkId(id);
	} catch (e) {
		if (sink === id && piped === held) unpipe(ctx);
		return false;
	}
	if (sink !== id || piped !== held) return true;
	held.id = id;
	await engage(ctx);
	return true;
};

// Plays the page's sound on device `deviceId` ('' for the system default) from now on: on the
// context if it is made, else when it is. Resolves as `toSink` does, true while no context is
// made yet.
export const setOutput = (deviceId) => {
	sink = typeof deviceId === 'string' ? deviceId : '';
	return context ? toSink(context, sink) : Promise.resolve(true);
};

// The device the page's sound is set to play on now ('' for the system default), which is not
// the one asked for when that could not be used; null while there is no clock to ask.
export const outputId = () => {
	if (!context) return null;
	if (canPipe) return piped ? piped.id : '';
	return typeof context.sinkId === 'string' ? context.sinkId : '';
};

// Stops the clock once nothing holds it: the room is over and no stream is left (awake.js).
// A clock that runs keeps the sound device in use, silent or not (Chromium lets a silent one
// go only after 30 seconds, and Windows still counted the computer as in use 43 seconds after
// a room was left, 2026-12-18), and a computer does not go to sleep by itself meanwhile. An
// element playing the page's sound holds a device the same way, so it is paused and the sound
// goes back to the clock's own output. The next join's click starts both again
// (`resumeAudio`).
let resting = 0;
export const rest = async () => {
	const ctx = context;
	if (holders.size || !ctx) return;
	if (piped && piped.live) {
		piped.live = false;
		route(ctx);
		piped.element.pause();
	}
	if (ctx.state !== 'running' || typeof ctx.suspend !== 'function') return;
	resting++;
	try {
		await ctx.suspend();
	} catch (e) { /* closed already */ }
	resting--;
};

// Starts the clock; call from a click or a key press. True once it runs.
export const resumeAudio = async () => {
	const ctx = audioContext();
	if (!ctx) return false;
	// Again, where the load failed.
	loadCeiling(ctx);
	// A browser may still call a clock running that `rest` has just told to stop: a join right
	// after leaving starts it all the same, and the browser does the two in the order asked.
	if (ctx.state !== 'running' || resting) {
		try {
			await ctx.resume();
		} catch (e) { /* still suspended: the next gesture tries again */ }
	}
	await engage(ctx);
	return ctx.state === 'running';
};

// The loudness ceiling: nothing the page plays is louder than the step chosen (ceiling.js).
// Every sound goes into `output`, `screens`, or a watch's `outlet` (watch.js), which all end at
// the limiter, and from there through the ceiling stage, the last thing before the speakers:
//
//   limiter -> [hywt-ceiling worklet] -> pre (1/c) -> WaveShaper [-1, 1] -> post (c) -> exit
//
// The clamp (`pre`, the shaper, `post`) needs no loading, so it holds from the first sample. The
// worklet, once it runs, turns both ears down together before the clamp has to.
let ceiling = 1;
const stages = new WeakMap();
// Which contexts have the worklet loaded, and each one's load.
const loaded = new WeakSet(), loads = new WeakMap();

const stageOf = (ctx) => {
	let stage = stages.get(ctx);
	if (stage) return stage;
	const limiter = ctx.createDynamicsCompressor();
	limiter.threshold.value = -3;
	limiter.knee.value = 0;
	limiter.ratio.value = 20;
	limiter.attack.value = 0.003;
	limiter.release.value = 0.15;
	const pre = ctx.createGain(), shaper = ctx.createWaveShaper(), post = ctx.createGain();
	// Two points are an exact clamp: everything past them is held at them.
	shaper.curve = new Float32Array([-1, 1]);
	pre.gain.value = 1 / ceiling;
	post.gain.value = ceiling;
	limiter.connect(pre);
	pre.connect(shaper);
	shaper.connect(post);
	post.connect(exit(ctx));
	stage = {limiter, pre, post, node: null, failed: false};
	stages.set(ctx, stage);
	splice(ctx);
	return stage;
};

// Puts the worklet in front of the clamp, once both the stage is made and the module loaded,
// in whichever order they came.
const splice = (ctx) => {
	const stage = stages.get(ctx);
	if (!stage || stage.node || stage.failed || !loaded.has(ctx)) return;
	// Made, at the present step, before the limiter's edge to the clamp is cut: where it cannot
	// be made the clamp stays as it was.
	let node;
	try {
		node = new AudioWorkletNode(ctx, 'hywt-ceiling', {numberOfInputs: 1, numberOfOutputs: 1,
			outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
			channelInterpretation: 'speakers', parameterData: {ceiling}});
		node.connect(stage.pre);
	} catch (e) {
		stage.failed = true;
		return;
	}
	// A processor that stops leaves the clamp holding alone.
	node.onprocessorerror = () => {
		if (stage.node !== node) return;
		stage.node = null;
		stage.failed = true;
		stage.limiter.disconnect(node);
		node.disconnect();
		stage.limiter.connect(stage.pre);
	};
	stage.limiter.disconnect(stage.pre);
	stage.limiter.connect(node);
	stage.node = node;
};

// Loads the ceiling's worklet on `ctx`, once. Resolves false where it cannot be loaded, and the
// clamp alone then holds until a later call loads it.
export const loadCeiling = (ctx) => {
	let load = loads.get(ctx);
	if (!load) {
		load = ctx.audioWorklet
			? addModule(ctx, new URL('./ceiling.worklet.js', import.meta.url)).then(() => {
				loaded.add(ctx);
				splice(ctx);
				return true;
			}).catch(() => {
				loads.delete(ctx);
				return false;
			})
			: Promise.resolve(false);
		loads.set(ctx, load);
	}
	return load;
};

// The step, as an amplitude (1 is No limit), from now on: on the page's stage if it is made,
// else when it is.
export const setCeiling = (amplitude) => {
	ceiling = amplitude;
	const stage = context && stages.get(context);
	if (!stage) return;
	// A little ahead: two gains set for `currentTime` can land a render block apart, and for that
	// block 1/c and c don't cancel, a click up to 24 dB louder.
	const at = context.currentTime + 0.02;
	stage.pre.gain.setValueAtTime(1 / ceiling, at);
	stage.post.gain.setValueAtTime(ceiling, at);
	if (stage.node) stage.node.parameters.get('ceiling').setValueAtTime(ceiling, at);
};

// Where every stream's sound goes: a limiter ahead of the speakers, so a stream turned up to
// 500% is loud rather than clipped, with the ceiling behind it.
export const output = (ctx) => stageOf(ctx).limiter;

// Shared screens' sound goes through a bus of its own into `output`, turned down by 12 dB while
// a friend talks (duck.js): over 50 ms time constant going down, 150 ms coming back.
const DUCKED = 10 ** (-12 / 20), DOWN_S = 0.05, UP_S = 0.15;
const buses = new WeakMap();
let ducked = false;
export const screens = (ctx) => {
	let bus = buses.get(ctx);
	if (!bus) {
		bus = ctx.createGain();
		// A screen that starts while a friend talks starts down.
		bus.gain.value = ducked ? DUCKED : 1;
		bus.connect(output(ctx));
		buses.set(ctx, bus);
	}
	return bus;
};
// Turns the screens down (`on`), or back.
export const duck = (on) => {
	if (ducked === !!on) return;
	ducked = !!on;
	const bus = context && buses.get(context);
	if (bus) bus.gain.setTargetAtTime(ducked ? DUCKED : 1, context.currentTime, ducked ? DOWN_S : UP_S);
};

// The last node before the speakers, for measuring what leaves the page.
export const stageEnd = (ctx) => stageOf(ctx).post;

// A node that measures the sound flowing through it, for `loudness`, and passes it on
// unchanged. It measures with nothing connected after it too.
export const gauge = (ctx) => {
	const node = ctx.createAnalyser();
	node.fftSize = WINDOW;
	return node;
};

// How loud the sound through `node` (a `gauge`, or null) is now: its RMS over the last 43 ms,
// 0 to 1 of full scale. A clock that stopped holds its last sound, which is not sound now.
export const loudness = (node) => {
	if (!node || node.context.state !== 'running') return 0;
	heard = heard || new Float32Array(WINDOW);
	node.getFloatTimeDomainData(heard);
	let sum = 0;
	for (let at = 0; at < WINDOW; at++) sum += heard[at] * heard[at];
	return Math.sqrt(sum / WINDOW);
};
