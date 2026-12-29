// Your own microphone's stages (web/js/engine/mic-chain.js), with made audio nodes: what is
// connected while the gate loads, fails, stops, and is switched.

import assert from 'node:assert/strict';
import {test} from 'node:test';

const made = [];
const node = (name) => {
	const self = {name, to: new Set(), stopped: false,
		connect(next) { self.to.add(next); return next; },
		disconnect() { self.to.clear(); },
		port: {postMessage: (data) => {
			if (data.type === 'stop') self.stopped = true;
			else self.told = data;
		}}};
	return self;
};
globalThis.AudioWorkletNode = class {
	constructor(ctx, name, options) {
		const gate = Object.assign(node(name.slice(5)), {options: options.processorOptions});
		made.push(gate);
		return gate;
	}
};
const {micChain, stages, retryStages} = await import('../../../web/js/engine/mic-chain.js');

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const on = (step = 1) => ({gate: {on: true, step}, cough: {on: false}});
const off = {gate: {on: false, step: 1}, cough: {on: false}};
const rig = ({load = async () => ({}), wait = 5000, set = off} = {}) => {
	const head = node('head'), into = node('into'), failed = [];
	const chain = micChain({}, head, into, {load, wait, onFail: () => failed.push(1)});
	chain.set(set);
	const path = () => {
		const names = ['head'];
		let at = head;
		while (at !== into) {
			[at] = at.to;
			if (!at) return names.join(' ') + ' (open)';
			names.push(at.name);
		}
		return names.join(' ');
	};
	return {chain, head, into, path, failed};
};

test('off, the head goes straight on and nothing is loaded', () => {
	let loads = 0;
	const {path} = rig({load: async () => { loads++; return {}; }});
	assert.equal(path(), 'head into');
	assert.equal(loads, 0);
});

test('a new microphone is not connected until the gate is in, and has the own rule', async () => {
	const {chain, path} = rig({set: on(2)});
	assert.equal(path(), 'head (open)');
	await chain.ready();
	assert.equal(path(), 'head gate into');
	assert.deepEqual(made.at(-1).options, {own: true, strictness: 2});
	assert.ok(chain.gated);
});

test('turned on while open, the old path stays until the gate is made', async () => {
	const {chain, path} = rig();
	chain.set(on());
	assert.equal(path(), 'head into');
	await chain.ready();
	assert.equal(path(), 'head gate into');
	chain.set(on(0));
	assert.deepEqual(made.at(-1).told, {type: 'strictness', value: 0});
	chain.set(off);
	assert.equal(path(), 'head into');
	assert.ok(made.at(-1).stopped);
});

test('switched off while loading, nothing is put in', async () => {
	const before = made.length;
	const {chain, path} = rig({set: on()});
	chain.set(off);
	assert.equal(path(), 'head into');
	await settle();
	assert.equal(made.length, before);
});

test('a load that fails, or takes too long, leaves the mic sending and says so once', async () => {
	for (const options of [{load: async () => false}, {load: () => new Promise(() => {}), wait: 5}]) {
		retryStages('gate');
		const {chain, path, failed} = rig({...options, set: on()});
		await chain.ready();
		assert.equal(path(), 'head into');
		assert.equal(stages.gate, 'failed');
		assert.equal(failed.length, 1);
		chain.set(on(2));
		assert.equal(failed.length, 1, 'a strictness change does not try again');
	}
});

test('off and on again tries again, and a gate that stops is taken out', async () => {
	let works = false;
	const {chain, path, failed} = rig({load: async () => works && {}, set: on()});
	await chain.ready();
	works = true;
	chain.set(off);
	assert.equal(stages.gate, '');
	chain.set(on());
	await chain.ready();
	assert.equal(path(), 'head gate into');
	made.at(-1).onprocessorerror();
	assert.equal(path(), 'head into');
	assert.equal(stages.gate, 'failed');
	assert.equal(failed.length, 2);
});

test('stopping the chain stops the gate', async () => {
	const {chain, head} = rig({set: on()});
	await chain.ready();
	const gate = made.at(-1);
	chain.stop();
	assert.ok(gate.stopped);
	assert.equal(head.to.size, 0);
});

// The cough stage: its own node, after the gate, with an edge of its own from the microphone.
const both = {gate: {on: true, step: 1}, cough: {on: true}};

test('the cough mute comes after the gate, and hears the microphone itself', async () => {
	const {chain, head, path} = rig();
	const mic = node('mic');
	mic.connect = (next) => mic.to.add(next);
	mic.disconnect = (next) => (next ? mic.to.delete(next) : mic.to.clear());
	mic.connect(head);
	chain.raw(mic);
	chain.path({suppressor: 'standard'});
	chain.set(both);
	await chain.ready();
	assert.equal(path(), 'head gate cough into');
	const [muter] = made.slice(-1).filter((each) => each.name === 'cough');
	assert.ok(mic.to.has(muter) && mic.to.has(head));
	assert.deepEqual(muter.told, {type: 'path', suppressor: 'standard', gate: true});
	chain.path({suppressor: 'standard-passing'});
	assert.equal(muter.told.suppressor, 'standard-passing');
	chain.set({...both, gate: {on: false, step: 1}});
	assert.equal(path(), 'head cough into');
	assert.equal(muter.told.gate, false);
	chain.set(off);
	assert.ok(!mic.to.has(muter) && mic.to.has(head), 'only its own edge is cut');
	assert.ok(muter.stopped);
});

test('a new microphone waits for both stages, and one that fails leaves the other', async () => {
	retryStages('gate');
	retryStages('cough');
	let release;
	const held = new Promise((resolve) => { release = resolve; });
	const {chain, path, failed} = rig({set: both,
		load: async (ctx, stage) => (stage === 'cough' ? held : {})});
	await settle();
	assert.equal(path(), 'head (open)', 'the gate alone is not enough');
	release(false);
	await chain.ready();
	assert.equal(path(), 'head gate into');
	assert.equal(stages.cough, 'failed');
	assert.equal(failed.length, 1);
});
