// Sound comfort: loading that can be retried, and (below) the presets, the gate, and the stored
// choices.

import assert from 'node:assert/strict';
import {test} from 'node:test';

// Noise cancelling's loader (engine/denoise.js) on a stand-in clock. As in Chromium, a module URL
// that failed once never loads.
const asked = [], broken = new Set(), nodes = [];
let failModule = false, failStart = false;
const EMPTY_WASM = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
globalThis.fetch = async () => ({ok: true, arrayBuffer: async () => EMPTY_WASM.buffer.slice(0)});
globalThis.AudioWorkletNode = class {
	constructor() {
		this.sent = [];
		this.cut = false;
		this.port = {postMessage: (message) => this.sent.push(message)};
		nodes.push(this);
		queueMicrotask(() => {
			if (failStart) this.onprocessorerror();
			else this.port.onmessage({data: {type: 'ready'}});
		});
	}

	disconnect() {
		this.cut = true;
	}
};
const clock = () => ({sampleRate: 48000, audioWorklet: {addModule: async (url) => {
	asked.push(url.href);
	if (failModule) broken.add(url.href);
	if (broken.has(url.href)) throw new Error('no network');
}}});
const {denoiser} = await import('../../../web/js/engine/denoise.js');

test('a noise cancelling worklet that failed to load is asked for under a new URL', async () => {
	const ctx = clock();
	failModule = true;
	await assert.rejects(denoiser(ctx));
	failModule = false;
	const made = await denoiser(ctx);
	assert.equal(asked.length, 2);
	assert.equal(new URL(asked[1]).search, '?retry=1');
	made.stop();
	await denoiser(ctx);
	assert.equal(asked.length, 2, 'and once loaded, not again');
});

test('a suppressor that fails to start is stopped and taken out', async () => {
	failStart = true;
	await assert.rejects(denoiser(clock()));
	failStart = false;
	const node = nodes.at(-1);
	assert.deepEqual(node.sent, [{type: 'stop'}]);
	assert.ok(node.cut);
});
