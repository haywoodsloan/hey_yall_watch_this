// One plan for every screen the room shares (screens.js): what the sharers' pages tell each other,
// whose move goes first, and, in rooms of two and three shared screens (screens-sim.mjs, where
// every page measures its one upload with the engine's own code), that the screens answer one
// person's short upload with one move between them. A sharer's page from before this (`old`)
// tells nobody and plans its screen alone, so the same room with every page old is what the page
// did until Dec 22. Random rooms are in screens-rooms.test.mjs.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

// A browser's peer connection, enough for peers.js to make one and open channels on it.
const opened = [];
globalThis.RTCPeerConnection = class {
	constructor() { this.connectionState = 'new'; }

	createDataChannel(label) {
		const dc = {label, readyState: 'open', bufferedAmount: 0, sent: [],
			addEventListener() {},
			send(bytes) { this.sent.push(bytes); },
			close() {
				if (this.readyState === 'closed') return;
				this.readyState = 'closed';
				if (this.onclose) this.onclose();
			}};
		if (label === 'screens') opened.push(dc);
		return dc;
	}

	createOffer() { return new Promise(() => {}); }

	getStats() { return Promise.resolve(new Map()); }

	close() {}
};

const {GPU, level} = await import('./room-sim.mjs');
const {
	clashes, cost, joins, leaves, picture, run, share, sim, stop, viewerOf, world,
} = await import('./screens-sim.mjs');
const screens = await import('../../../web/js/engine/screens.js');
const direct = await import('../../../web/js/engine/direct.js');
const peers = await import('../../../web/js/engine/peers.js');
const {links} = await import('../../../web/js/engine/state.js');
const {forget} = await import('../../../web/js/engine/capacity.js');
const {
	ENTRY, FLUX_MS, HEAD, LABEL, MARK_MS, MOST, NOTICE_MS, RATE, RETRY_MOST_MS, RETRY_MS, SILENT_MS,
	agreed, attachScreens, closeScreens, crowded, crowding, decode, decodeWorks, encode, encodeWorks, hear, mark,
	meet, part, screensTick, settled, shared, starting, tell, uploadNow,
} = screens;

const M = 1e6;
let ids = 100;
const link = (me = 10) => {
	const made = {id: ids++, role: 'share', state: 'live', me, peers: new Map(), refused: new Map(),
		layers: [direct.layerState(), direct.layerState()], told: [0, 0, 0, 0], outbox: []};
	links.set(made.id, made);
	return made;
};
const loads = (list) => new Map(Object.entries(list).map(([id, bits]) => [Number(id), bits * M]));
// `one` hears from member `id`'s page what it has each person send (Mbit/s), and its next move.
const says = (one, id, list, move = null) => {
	if (!one.screens || !one.screens.has(id)) meet(one, id, {send() {}, close() {}});
	assert.ok(hear(one, id, encode(loads(list), move)));
};
const off = (node, to = null) => ({node: {id: node, parent: 7}, target: to && {id: to}});

afterEach(() => {
	links.clear();
	forget();
	opened.length = 0;
	delete globalThis.__hywtMediaNoScreens;
});

test('a plan is read back as it was said, with the sender in place of 0', () => {
	const said = decode(4, encode(loads({0: 9.4, 7: 6.2, 9: 0}), {from: 0, to: 7}));
	assert.deepEqual([...said.loads], [[4, 9.4 * M], [7, 6.2 * M]], 'nobody who sends nothing');
	assert.deepEqual(said.move, {from: 4, to: 7});
	assert.equal(decode(4, encode(loads({7: 1}), null)).move, null);
	const most = encode(new Map(Array.from({length: 200}, (_, at) => [at + 1, M])), null);
	assert.equal(decode(4, most).loads.size, MOST);
});

test('anything else is no plan', () => {
	const good = encode(loads({7: 1}), null);
	for (const spoil of [(bytes) => bytes.subarray(0, bytes.length - 1), (bytes) => bytes.subarray(0, 3),
		(bytes) => { bytes[0] = 1; return bytes; }, (bytes) => { bytes[1] = 3; return bytes; },
		(bytes) => { bytes[2] = 2; return bytes; }, (bytes) => { bytes[3] = 2; return bytes; },
		() => new Uint8Array(HEAD + ENTRY * (MOST + 1)).fill(MOST + 1, 3, 4)]) {
		assert.equal(decode(4, spoil(good.slice())), null);
	}
	const one = link();
	assert.equal(hear(one, 4, good), false, 'nor from someone who shares nothing');
});

test('what GPUs convert is read back as it was said, and is not taken for a plan', () => {
	const works = encodeWorks(new Map([[7, 124416000], [9, 0], [12, 62208000.4]]));
	assert.deepEqual([...decodeWorks(works)], [[7, 124416000], [12, 62208000]], 'nobody idle');
	assert.equal(decode(4, works), null, 'nothing to a page from before it');
	assert.equal(decodeWorks(encode(loads({7: 1}), null)), null);
	assert.deepEqual([...decodeWorks(encodeWorks(new Map()))], []);
	for (const spoil of [(bytes) => bytes.subarray(0, bytes.length - 1), (bytes) => bytes.subarray(0, 3),
		(bytes) => { bytes[0] = 1; return bytes; }, (bytes) => { bytes[2] = 1; return bytes; },
		(bytes) => { bytes[3] = 1; return bytes; },
		() => new Uint8Array(4 + ENTRY * (MOST + 1)).fill(MOST + 1, 3, 4)]) {
		assert.equal(decodeWorks(spoil(works.slice())), null);
	}
	const most = encodeWorks(new Map(Array.from({length: 200}, (_, at) => [at + 1, 5])));
	assert.equal(decodeWorks(most).size, MOST);
});

test('a GPU another page just put to work counts at once, until its report says so', () => {
	const one = link(), told = (list) => assert.ok(hear(one, 20, encodeWorks(new Map(list))));
	assert.equal(hear(one, 20, encodeWorks(new Map([[7, 100]]))), false, 'not from who shares nothing');
	says(one, 20, {7: 3});
	told([[7, 100]]);
	assert.equal(starting(one, 7, sim.clock), 0, 'its first word: it had been so');
	told([[7, 100], [8, 50]]);
	assert.equal(starting(one, 8, sim.clock), 50);
	told([[7, 130], [8, 50]]);
	assert.equal(starting(one, 7, sim.clock), 30);
	told([[8, 50]]);
	assert.equal(starting(one, 7, sim.clock), 30, 'one that stops is left to its report');
	sim.clock += FLUX_MS;
	assert.equal(starting(one, 7, sim.clock) + starting(one, 8, sim.clock), 0);
	settled(one, sim.clock);
	assert.deepEqual(one.began, []);
	assert.ok(shared(one), 'a word of it is no plan, and takes none away');
});

test('a page says whom its screen has convert, and counts what each of their viewers is sent', () => {
	const one = link(), sent = [];
	meet(one, 20, {send: (bytes) => sent.push(bytes), close() {}});
	const nodes = new Map([[7, {id: 7, parent: 0, children: 2, branch: {full: 1, size: 3}, kids: []}],
		[8, {id: 8, parent: 7, children: 1, branch: {full: 1, size: 3}, kids: []}]]);
	const said = () => {
		sent.length = 0;
		tell(one, nodes, sim.clock);
		assert.equal(sent.length, 2);
		return [decode(10, sent[0]).loads, decodeWorks(sent[1])];
	};
	const [before, none] = said();
	assert.equal(none.size, 0);
	mark(one, 7, 124416000, 6.2 * M, sim.clock);
	mark(one, 8, 0, 6.2 * M, sim.clock);
	const [after, works] = said();
	assert.deepEqual([...works], [[7, 124416000]], 'one who only passes it on converts nothing');
	assert.ok(before.get(7) < 2 * 6.2 * M);
	assert.equal(after.get(7), 2 * 6.2 * M);
	assert.equal(after.get(8), 6.2 * M);
	sim.clock += MARK_MS;
	assert.deepEqual(said(), [before, none], 'a conversion no report ever spoke of');
	settled(one, sim.clock);
	assert.equal(one.makes.size, 0);
});

test('what another page puts on someone counts at once, and its first word is no change', () => {
	const one = link();
	says(one, 20, {7: 3});
	assert.ok(shared(one));
	assert.equal(uploadNow(one, 7, 10 * M, sim.clock), 10 * M, 'it had been so');
	says(one, 20, {7: 6});
	assert.equal(uploadNow(one, 7, 10 * M, sim.clock), 10 * M - 3 * M / 0.8);
	assert.equal(uploadNow(one, 7, 0, sim.clock), 0, 'nothing is measured of them');
	assert.equal(uploadNow(one, 8, 10 * M, sim.clock), 10 * M);
	sim.clock += FLUX_MS;
	assert.equal(uploadNow(one, 7, 10 * M, sim.clock), 10 * M, 'their report says it by now');
});

test('someone is crowded only where another screen is part of it', () => {
	const one = link();
	assert.equal(crowded(one, 7, 12 * M), false, 'one screen is weighed as ever');
	says(one, 20, {0: 9, 7: 6.2});
	assert.equal(crowded(one, 7, 3.1 * M), false);
	assert.equal(crowded(one, 7, 6.2 * M), true);
	assert.equal(crowded(one, 8, 12 * M), false);
	// The other sharer's own share weighs two thirds: it takes no stream of its own in.
	assert.equal(crowded(one, 20, 3.1 * M), false);
	assert.equal(crowded(one, 20, 6.2 * M), true);
});

test('of two people past one upload, the less loaded is the better place', () => {
	const one = link();
	says(one, 20, {7: 6.2, 8: 18.6});
	assert.equal(crowding(one, 7, 3.1 * M), 0);
	assert.equal(crowding(one, 7, 6.2 * M), 1);
	assert.equal(crowding(one, 8, 6.2 * M), 2);
	assert.equal(crowding(one, 9, 30 * M), 0, 'one screen is weighed as ever');
});

test('of two pages about to move a viewer off the same person, the lower id\'s does', () => {
	const low = link(10), high = link(20), move = off(8, 9);
	says(low, 20, {7: 6});
	says(high, 10, {7: 6});
	assert.equal(agreed(high, move, sim.clock), false, 'it says so first');
	assert.deepEqual(high.next, {node: 8, from: 7, to: 9, at: sim.clock});
	assert.equal(agreed(low, off(30, 9), sim.clock), true, 'the lowest needs no notice');
	// It has moved: the other hears that the person sends less now, and leaves them be.
	says(high, 10, {7: 3, 9: 3});
	sim.clock += 1000;
	assert.equal(agreed(high, move, sim.clock), false);
	assert.equal(high.next, null);
	sim.clock += FLUX_MS;
	assert.equal(agreed(high, move, sim.clock), false, 'then it would say so afresh');
	sim.clock += NOTICE_MS;
	assert.equal(agreed(high, move, sim.clock), true);
});

test('a page gives way to a move another has said, and makes its own otherwise', () => {
	const low = link(10), high = link(20);
	says(low, 20, {7: 6}, {from: 7, to: 9});
	assert.equal(agreed(low, off(8, 12), sim.clock), false, 'the same person: theirs came first');
	assert.equal(agreed(low, {node: {id: 8, parent: 11}, target: {id: 12}}, sim.clock), true,
		'nobody they touch');
	says(high, 10, {7: 6});
	assert.equal(agreed(high, off(8, 9), sim.clock), false);
	sim.clock += NOTICE_MS;
	says(high, 10, {7: 6}, {from: 9, to: 14});
	assert.equal(agreed(high, off(8, 9), sim.clock), false, 'said at once: the lower id goes first');
	assert.equal(agreed(link(5), off(8, 9), sim.clock), true, 'one screen asks nobody');
});

test('a page that falls silent or stops sharing has no more say', () => {
	const one = link();
	says(one, 20, {7: 6});
	sim.clock += SILENT_MS;
	settled(one, sim.clock);
	assert.equal(shared(one), false);
	says(one, 20, {7: 6});
	assert.ok(shared(one));
	part(one, 20);
	assert.equal(shared(one), false);
	assert.equal(crowded(one, 7, 12 * M), false);
});

test('the lower id opens the channel, to those sharing a screen now and nobody else', () => {
	peers.configure({me: 10, ice: [], send() {}, incoming: () => false});
	const one = link(10);
	screensTick(one, [5, 20], sim.clock);
	assert.deepEqual(opened.map((dc) => dc.label), [LABEL], 'member 5 opens theirs');
	const [dc] = opened;
	dc.onmessage({data: encode(loads({7: 6}), null).buffer});
	assert.ok(shared(one));
	screensTick(one, [5], sim.clock);
	assert.equal(dc.readyState, 'closed', 'member 20 shares no more');
	assert.equal(shared(one), false);
	// Theirs is taken where this page shares a screen, once, the newest one.
	const come = () => ({label: LABEL, readyState: 'open', bufferedAmount: 0, sent: [],
		send(bytes) { this.sent.push(bytes); }, close() { this.readyState = 'closed'; }});
	const first = come(), second = come();
	assert.equal(attachScreens(one.id, 5, first), true);
	assert.equal(attachScreens(one.id, 5, second), true);
	assert.equal(first.readyState, 'closed');
	assert.equal(attachScreens(one.id, 20, come()), false, 'not theirs to open');
	assert.equal(attachScreens(999, 5, come()), false, 'no share of this page\'s');
	closeScreens(one);
	assert.equal(second.readyState, 'closed');
});

test('a page from before this closes the channel, and is asked ever more rarely', () => {
	peers.configure({me: 10, ice: [], send() {}, incoming: () => false});
	const one = link(10), at = sim.clock;
	const tries = [];
	for (; sim.clock < at + 300000; sim.clock += 1000) {
		const before = opened.length;
		screensTick(one, [20], sim.clock);
		if (opened.length > before) {
			tries.push((sim.clock - at) / 1000);
			opened.at(-1).close();
		}
	}
	assert.equal(tries[1], RETRY_MS / 1000);
	assert.ok(tries.at(-1) - tries.at(-2) <= RETRY_MOST_MS / 1000 + 1, tries.join(' '));
	assert.ok(tries.length < 12, tries.join(' '));
	assert.equal(shared(one), false);
	globalThis.__hywtMediaNoScreens = true;
	const count = opened.length;
	screensTick(link(10), [30], sim.clock);
	assert.equal(opened.length, count);
});

test('a page takes no more words a second than RATE', () => {
	peers.configure({me: 10, ice: [], send() {}, incoming: () => false});
	const one = link(10);
	screensTick(one, [20], sim.clock);
	for (let at = 1; at <= RATE + 5; at++) {
		opened[0].onmessage({data: encode(loads({7: at}), null).buffer});
	}
	assert.equal(one.screens.get(20).loads.get(7), RATE * M);
});

// Rooms of several screens -------------------------------------------------------------------

const NAMES = ['Sam', 'Tess', 'Ann', 'Ben', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus'];
const people = (uploads = {}, more = {}) => NAMES.map((name) => ({name, up: uploads[name] || 20,
	big: true, ...more}));
// Two pages' screens started together, planned with each other or (`old`) each alone.
const two = (uploads, more) => {
	const w = world(people(uploads, more));
	share(w, 'Sam');
	share(w, 'Tess');
	return w;
};
const told = (w) => `${w.log.join('\n')}\n${picture(w)}`;

test('each screen alone: both answer one short upload, and move the same viewer off it', () => {
	const w = two({Ann: 12}, {old: true});
	run(w, 60);
	assert.deepEqual(w.moved.map(({by, who, from, to}) => [by, who, from, to]),
		[['Sam', 'Dee', 'Ann', 'Ben'], ['Tess', 'Dee', 'Ann', 'Ben']], told(w));
	assert.equal(clashes(w), 1);
});

test('one plan: the same short upload is answered by one page, with one move', () => {
	const w = two({Ann: 12});
	run(w, 60);
	assert.deepEqual(w.moved.map(({by, who, from, to}) => [by, who, from, to]),
		[['Sam', 'Dee', 'Ann', 'Ben']], told(w));
	assert.equal(clashes(w), 0);
});

test('one plan: nobody is given more than an upload carries once its page has checked it', () => {
	// The second screen starts once every page has checked its upload (upload-check.js).
	const w = world(people({Ann: 12}), {checks: true});
	share(w, 'Sam');
	run(w, 3);
	share(w, 'Tess');
	run(w, 60);
	assert.deepEqual(cost(w).moves, 0, told(w));
	assert.equal(cost(w).short, 0, told(w));
});

test('one plan: an upload that turns out short is answered by one of the screens', () => {
	for (const apart of [false, true]) {
		const w = world(people(), {apart});
		share(w, 'Sam');
		share(w, 'Tess');
		run(w, 40);
		assert.equal(cost(w).moves, 0, told(w));
		const busiest = [...w.people.values()].filter((one) => !['Sam', 'Tess'].includes(one.name))
			.sort((one, other) => other.wanted - one.wanted)[0];
		assert.ok(busiest.wanted > 9 * M, told(w));
		// Room for all but one of the copies it sends.
		busiest.up = (busiest.wanted / M - 3.1) / 0.8;
		run(w, 60);
		const off = w.moved.filter((move) => move.from === busiest.name);
		assert.equal(off.length, 1, told(w));
		assert.equal(clashes(w), 0, told(w));
		assert.ok(busiest.wanted <= 0.8 * busiest.up * M, told(w));
	}
});

test('a sharer that stops, joins or leaves mid-way leaves the other screens served', () => {
	const w = two({Ann: 12, Ben: 8});
	run(w, 20);
	share(w, 'Ann');
	run(w, 30);
	joins(w, {name: 'Hal', up: 20, big: true});
	run(w, 20);
	stop(w, 'Sam');
	run(w, 20);
	leaves(w, 'Tess');
	run(w, 30);
	assert.deepEqual(w.shares.map((room) => room.owner.name), ['Ann']);
	for (const name of ['Sam', 'Ben', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal']) {
		assert.ok(viewerOf(w, 'Ann', name).parent >= 0, `${name}\n${told(w)}`);
	}
	assert.equal(shared(w.shares[0].share), false, 'one screen left is planned alone');
});

test('a move that comes up only now and then is made by a page that must say it first', () => {
	// Gus's GPU converts both screens for Pat, and then Hal joins with an idle one: a late cover
	// move, which cover.js offers once every few seconds and not every tick.
	const w = world([{name: 'Sam'}, {name: 'Tess'}, {name: 'Ann'}, {name: 'Gus', gpu: GPU},
		{name: 'Ben'}, {name: 'Pat', plain: true}, {name: 'Cy'},
	].map((one) => ({up: 20, big: true, ...one})));
	share(w, 'Sam');
	run(w, 2);
	share(w, 'Tess');
	run(w, 8);
	assert.ok(viewerOf(w, 'Sam', 'Gus').makes && viewerOf(w, 'Tess', 'Gus').makes, told(w));
	joins(w, {name: 'Hal', gpu: GPU, up: 20, big: true});
	run(w, 15);
	assert.deepEqual(w.moved.map(({by, who, from, to}) => [by, who, from, to]),
		[['Tess', 'Pat', 'Gus', 'Hal']], told(w));
	assert.ok(viewerOf(w, 'Sam', 'Gus').makes && viewerOf(w, 'Tess', 'Hal').makes, told(w));
	assert.ok(!viewerOf(w, 'Tess', 'Gus').makes, told(w));
});

test('sparing the people two screens use does not take a third one\'s tree to the last level', () => {
	const names = ['Sam', 'Ann', 'Tess', 'Ben', 'Uma', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal',
		'Ivy', 'Jo', 'Kai', 'Lu', 'Mo'];
	const w = world(names.map((name) => ({name, up: {Ann: 5, Dee: 5, Hal: 3}[name] || 20})));
	for (const name of ['Sam', 'Tess', 'Uma']) {
		share(w, name);
		run(w, 20);
	}
	run(w, 40);
	for (const room of w.shares) {
		const deepest = Math.max(...[...room.viewers.values()].map((one) => level(room, one)));
		assert.ok(deepest > 0 && deepest < direct.MAX_DEPTH, told(w));
	}
});
