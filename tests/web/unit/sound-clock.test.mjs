// The sound clock stays on the speakers while a stream needs it (audio.js's `steady`): Chromium
// runs a context that has been silent for 30 seconds from a timer instead, which in a window
// behind another fires too seldom, and the clock every share is stamped on then runs slow.
// It never does that to a graph holding a node it must pull by itself: an analyser with sound
// coming in and nothing connected after it.

import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';

// The browser's sound clock, as far as `steady` uses it: nodes that say what they are
// connected to, and a source that says when it was started and stopped.
const made = [];
const node = (context, kind) => {
	const one = {context, kind, to: [], started: 0, stopped: 0,
		connect(other) { this.to.push(other); return other; },
		disconnect() { this.to.length = 0; },
		start() { this.started++; },
		stop() { this.stopped++; }};
	made.push(one);
	return one;
};
globalThis.AudioContext = class {
	constructor() {
		this.state = 'running';
		this.destination = node(this, 'destination');
	}

	createConstantSource() { return node(this, 'source'); }

	createAnalyser() { return node(this, 'analyser'); }
};

const audio = await import('../../../web/js/engine/audio.js');
const state = await import('../../../web/js/engine/state.js');

const kept = () => made.filter((one) => one.kind === 'analyser');
const feeding = (analyser) => made.filter((one) => one.to.includes(analyser));

beforeEach(() => {
	state.links.clear();
	audio.steady(false);
	made.length = 0;
});

test('a stream keeps a node the browser must pull by itself, which no speaker hears', () => {
	audio.steady(true);
	const [analyser] = kept();
	assert.ok(analyser, 'an analyser');
	assert.deepEqual(analyser.to, [], 'with nothing connected after it');
	const [source] = feeding(analyser);
	assert.ok(source && source.kind === 'source' && source.started === 1 && !source.stopped,
		'and a source that runs feeding it');
	assert.deepEqual(source.to, [analyser], 'which goes nowhere else');
	// Asked again, it is the one node still.
	audio.steady(true);
	assert.equal(kept().length, 1);
	audio.steady(false);
	assert.equal(source.stopped, 1);
	assert.deepEqual(source.to, []);
	// And made anew for the next stream.
	audio.steady(true);
	assert.equal(kept().length, 2);
});

test('it is kept from the first share or watch to the last', () => {
	const share = state.create('share');
	assert.equal(kept().length, 1);
	const watch = state.create('watch');
	assert.equal(kept().length, 1);
	const [source] = feeding(kept()[0]);
	state.drop(share.id);
	assert.equal(source.stopped, 0, 'a watch still needs the clock');
	assert.equal(state.links.has(share.id), false);
	state.drop(watch.id);
	assert.equal(source.stopped, 1);
	state.drop(watch.id);
	assert.equal(source.stopped, 1, 'dropping what is gone changes nothing');
});
