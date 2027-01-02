// A person in a room wants its streams at some point, so the computer and its screen stay
// awake until they leave (awake.js; Sloan, 2026-12-18). A browser gives a page two ways: a
// screen wake lock, only while the page is showing, and sound going to the device, which the
// system counts as the computer being in use also while the page is hidden.

import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';

// The browser, as far as awake.js uses it: a document that says whether it is showing, wake
// locks that say when they were asked for, given, and taken back, and a sound clock whose
// nodes say what was made on it.
const listeners = [];
const page = {visibilityState: 'visible',
	addEventListener(type, heard) { if (type === 'visibilitychange') listeners.push(heard); }};
globalThis.document = page;
const show = (shown) => {
	page.visibilityState = shown ? 'visible' : 'hidden';
	// A browser takes a hidden page's locks back before it tells the page.
	if (!shown) for (const lock of locks.given.filter((each) => !each.released)) lock.taken();
	for (const heard of listeners) heard();
};
const locks = {asked: [], given: [], refuse: false, answer: null};
const sentinel = (type) => {
	const heard = [];
	const lock = {type, released: false, releases: 0,
		addEventListener(kind, each) { if (kind === 'release') heard.push(each); },
		taken() {
			if (lock.released) return;
			lock.released = true;
			for (const each of heard) each();
		},
		async release() {
			lock.releases++;
			lock.taken();
		}};
	return lock;
};
const wakeLock = {
	request(type) {
		locks.asked.push(type);
		if (locks.refuse) return Promise.reject(new Error('NotAllowedError'));
		const lock = sentinel(type);
		const give = () => {
			locks.given.push(lock);
			return lock;
		};
		// `answer` holds the browser's answer back until the test lets it go.
		if (!locks.answer) return Promise.resolve().then(give);
		return new Promise((resolve) => locks.answer.push(() => resolve(give())));
	},
};
const browser = {wakeLock};
Object.defineProperty(globalThis, 'navigator', {configurable: true, get: () => browser});
const sources = [], clocks = [];
globalThis.AudioContext = class {
	constructor() {
		this.state = 'running';
		this.asked = [];
		// `slow` is a browser that says what a clock does only once it does it (Firefox); the
		// others say so as soon as they are asked. Either does what it is asked in that order.
		this.slow = false;
		this.done = Promise.resolve();
		clocks.push(this);
	}

	turn(state) {
		this.asked.push(state);
		if (!this.slow) this.state = state;
		this.done = this.done.then(() => { this.state = state; });
		return this.done;
	}

	suspend() { return this.turn('suspended'); }

	resume() { return this.turn('running'); }

	createConstantSource() {
		const source = {running: false, connect() {}, disconnect() {},
			start() { source.running = true; }, stop() { source.running = false; }};
		sources.push(source);
		return source;
	}

	createAnalyser() { return {}; }
};

const {RETRY_MS, awake, awakeTick, stayAwake, windowLock} = await import('../../../web/js/awake.js');
const audio = await import('../../../web/js/engine/audio.js');
const state = await import('../../../web/js/engine/state.js');

// Lets the promises a request and a release go through settle.
const settle = async () => {
	for (let turn = 0; turn < 5; turn++) await Promise.resolve();
};
const held = () => locks.given.filter((lock) => !lock.released);
const sounding = () => sources.filter((source) => source.running).length;

beforeEach(async () => {
	stayAwake(false);
	await settle();
	state.links.clear();
	browser.wakeLock = wakeLock;
	Object.assign(locks, {asked: [], given: [], refuse: false, answer: null});
	page.visibilityState = 'visible';
	sources.length = 0;
	await audio.resumeAudio();
});

test('in the TV app the page takes no screen lock: the app holds the screen, while a screen shows', async () => {
	globalThis.HywtTV = {};
	try {
		stayAwake(true, 0);
		awakeTick(RETRY_MS * 3);
		show(false);
		show(true);
		await settle();
		assert.deepEqual(locks.asked, []);
		assert.deepEqual(awake(), {wanted: true, screen: false});
	} finally {
		delete globalThis.HywtTV;
	}
});

test('in a room the screen is kept on, and let go when the room ends', async () => {
	assert.deepEqual(awake(), {wanted: false, screen: false});
	stayAwake(true, 0);
	await settle();
	assert.deepEqual(locks.asked, ['screen']);
	assert.equal(held().length, 1);
	assert.deepEqual(awake(), {wanted: true, screen: true});
	// Asked again while it holds one, it asks for nothing more.
	stayAwake(true, 100);
	awakeTick(RETRY_MS * 3);
	await settle();
	assert.equal(locks.asked.length, 1);
	stayAwake(false);
	await settle();
	assert.equal(held().length, 0);
	assert.equal(locks.given[0].releases, 1, 'the page gave it back itself');
	assert.deepEqual(awake(), {wanted: false, screen: false});
	// Out of a room nothing asks: not a tick, not the page being shown again.
	awakeTick(RETRY_MS * 9);
	show(false);
	show(true);
	await settle();
	assert.equal(locks.asked.length, 1);
});

test('a browser gives a lock only to a page that is showing, so a hidden one waits', async () => {
	page.visibilityState = 'hidden';
	stayAwake(true, 0);
	awakeTick(RETRY_MS * 2);
	await settle();
	assert.deepEqual(locks.asked, [], 'a hidden page is refused, so it does not ask');
	assert.deepEqual(awake(), {wanted: true, screen: false});
	show(true);
	await settle();
	assert.deepEqual(locks.asked, ['screen']);
	assert.equal(held().length, 1);
});

test('the browser takes the lock back from a hidden page, and the page asks again when shown',
	async () => {
		stayAwake(true, 0);
		await settle();
		show(false);
		await settle();
		assert.equal(held().length, 0);
		assert.deepEqual(awake(), {wanted: true, screen: false});
		assert.equal(locks.asked.length, 1, 'nothing is asked while hidden');
		show(true);
		await settle();
		assert.equal(locks.asked.length, 2);
		assert.equal(held().length, 1);
		assert.deepEqual(awake(), {wanted: true, screen: true});
	});

test('a refusal is asked again, every few seconds and no faster', async () => {
	locks.refuse = true;
	stayAwake(true, 1000);
	await settle();
	assert.equal(locks.asked.length, 1);
	assert.deepEqual(awake(), {wanted: true, screen: false});
	awakeTick(1000 + RETRY_MS - 1);
	await settle();
	assert.equal(locks.asked.length, 1);
	locks.refuse = false;
	awakeTick(1000 + RETRY_MS);
	await settle();
	assert.equal(locks.asked.length, 2);
	assert.equal(held().length, 1);
});

test('a lock the browser took back for a reason of its own is asked for again', async () => {
	stayAwake(true, 0);
	await settle();
	locks.given[0].taken();
	assert.deepEqual(awake(), {wanted: true, screen: false});
	awakeTick(RETRY_MS);
	await settle();
	assert.equal(locks.asked.length, 2);
	assert.equal(held().length, 1);
});

test('a lock that comes after the person left, or after the page was hidden, is not kept',
	async () => {
		locks.answer = [];
		stayAwake(true, 0);
		assert.equal(locks.answer.length, 1);
		// Asked again while the browser is still answering: one request.
		awakeTick(RETRY_MS * 2);
		assert.equal(locks.answer.length, 1);
		stayAwake(false);
		locks.answer.shift()();
		await settle();
		assert.equal(held().length, 0, 'given back at once');
		assert.deepEqual(awake(), {wanted: false, screen: false});
		// Hidden while the browser answered: the lock arrives already taken back.
		stayAwake(true, 0);
		const answer = locks.answer.shift();
		page.visibilityState = 'hidden';
		answer();
		locks.given.at(-1).taken();
		await settle();
		assert.deepEqual(awake(), {wanted: true, screen: false});
		locks.answer = null;
		show(true);
		await settle();
		assert.deepEqual(awake(), {wanted: true, screen: true});
	});

test('a browser with no wake locks is left as it is', async () => {
	browser.wakeLock = undefined;
	stayAwake(true, 0);
	awakeTick(RETRY_MS);
	show(false);
	show(true);
	await settle();
	assert.deepEqual(awake(), {wanted: true, screen: false});
	assert.equal(sounding(), 1, 'the sound device is still kept in use');
	stayAwake(false);
});

test('the sound device is in use from joining to leaving, with or without a stream', () => {
	assert.equal(sounding(), 0);
	stayAwake(true, 0);
	assert.equal(sounding(), 1, 'in a room with no stream yet');
	const watch = state.create('watch');
	assert.equal(sounding(), 1, 'one source for the room and its streams');
	state.drop(watch.id);
	assert.equal(sounding(), 1, 'the last stream ending does not let it go');
	const share = state.create('share');
	stayAwake(false);
	assert.equal(sounding(), 1, 'a stream that outlives the room still has its clock');
	state.drop(share.id);
	assert.equal(sounding(), 0);
});

test('leaving stops the sound clock, so the sound device is let go at once', async () => {
	stayAwake(true, 0);
	const [clock] = clocks;
	assert.equal(clock.state, 'running');
	// A stream ending in the room stops nothing: the room still wants the computer awake.
	const watch = state.create('watch');
	state.drop(watch.id);
	await settle();
	assert.equal(clock.state, 'running');
	stayAwake(false);
	await settle();
	assert.equal(clock.state, 'suspended', 'no browser is left to notice the silence by itself');
	// The next join starts it again, as main.js does at the click that joins.
	await audio.resumeAudio();
	stayAwake(true, 0);
	assert.equal(clock.state, 'running');
	assert.equal(sounding(), 1);
});

test('a stream that outlives the room keeps its clock running', async () => {
	stayAwake(true, 0);
	const share = state.create('share');
	stayAwake(false);
	await settle();
	assert.equal(clocks[0].state, 'running');
	state.drop(share.id);
	await settle();
	assert.equal(clocks[0].state, 'running', 'only the room ending stops the clock');
});

test('a join right after leaving starts the clock again, where a browser is slow to say it stopped',
	async () => {
		stayAwake(true, 0);
		const [clock] = clocks;
		clock.slow = true;
		clock.asked.length = 0;
		stayAwake(false);
		assert.equal(clock.state, 'running', 'told to stop, and not saying so yet');
		const started = audio.resumeAudio();
		stayAwake(true, 0);
		assert.equal(await started, true);
		await settle();
		assert.deepEqual(clock.asked, ['suspended', 'running']);
		assert.equal(clock.state, 'running');
		clock.slow = false;
	});

// A window of its own for a screen (ui/popouts.js), with its own document and wake locks.
const popped = () => {
	const heard = [];
	const win = {document: {visibilityState: 'visible',
		addEventListener(type, each) { heard.push(each); }}, navigator: {wakeLock},
	show(shown) {
		win.document.visibilityState = shown ? 'visible' : 'hidden';
		for (const each of heard) each();
	}};
	return win;
};

test('a window of its own keeps the screen on while it is showing, until it closes', async () => {
	const win = popped();
	const holder = windowLock(win, 0);
	await settle();
	assert.equal(held().length, 1);
	// The browser takes it back from a hidden window, which asks again once shown.
	locks.given[0].taken();
	win.show(false);
	holder.tick(RETRY_MS * 2);
	await settle();
	assert.equal(locks.asked.length, 1, 'nothing is asked while hidden');
	win.show(true);
	await settle();
	assert.equal(held().length, 1);
	holder.release();
	await settle();
	assert.equal(held().length, 0);
	holder.tick(RETRY_MS * 9);
	win.show(true);
	await settle();
	assert.equal(locks.asked.length, 2, 'a closed window asks for nothing');
});

test('a refused window asks again, every few seconds and no faster', async () => {
	locks.refuse = true;
	const holder = windowLock(popped(), 1000);
	await settle();
	holder.tick(1000 + RETRY_MS - 1);
	await settle();
	assert.equal(locks.asked.length, 1);
	locks.refuse = false;
	holder.tick(1000 + RETRY_MS);
	await settle();
	assert.equal(held().length, 1);
	holder.release();
});
