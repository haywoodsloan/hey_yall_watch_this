// The rules of planning for several shared screens at once (screens.js), one at a time: what counts
// of what the other pages say and for how long, which moves are worth it over every screen, and
// which of two pages makes its own. screens.test.mjs has the channel between the pages and whole
// rooms, second by second.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {GPU, sim} from './room-sim.mjs';
import {MBIT, planned, tick} from './planned.mjs';

const capacity = await import('../../../web/js/engine/capacity.js');
const direct = await import('../../../web/js/engine/direct.js');
const screens = await import('../../../web/js/engine/screens.js');
const {WIRE, links} = await import('../../../web/js/engine/state.js');
const {
	FLUX_MS, MARK_MS, NOTICE_MS, SILENT_MS, agreed, crowded, crowding, crowds, decode, decodeWorks, encode,
	encodeWorks, hear, mark, meet, part, settled, shared, starting, tell, uploadNow, worth,
} = screens;
const {DIRECT_MOVE, MOVABLE, PENDING_MS} = direct;

afterEach(() => {
	links.clear();
	capacity.forget();
});

const watches = {takes: false};
const still = {...watches, without: DIRECT_MOVE | MOVABLE};
const small = {full: false};
const ME = 50;
// The room of `tree`, its page member ME; `others`, what the pages of other screens say each person
// sends (Mbit/s, by name; `self`, that page itself) by their member id.
const beside = (tree, others = {}, options = {}) => {
	const room = planned(tree, options);
	room.link.me = ME;
	for (const [id, loads] of Object.entries(others)) says(room, Number(id), loads);
	return room;
};
const says = ({link, ids}, from, loads, move = null) => {
	if (!link.screens || !link.screens.has(from)) meet(link, from, {send() {}, close() {}});
	assert.ok(hear(link, from, encode(new Map(Object.entries(loads).map(([name, bits]) =>
		[name === 'self' ? 0 : name === 'me' ? ME : ids[name], bits * MBIT])), move)));
};

test('what the other pages say of a person adds up, and a small change is none', () => {
	const room = beside({A: {}, B: {}}, {60: {A: 3, me: 2}, 70: {A: 4, B: 1}}), {link, ids, now} = room;
	assert.equal(crowding(link, ids.A, 3 * MBIT), 0, 'ten is what one upload carries');
	assert.equal(crowding(link, ids.A, 3.01 * MBIT), 1);
	assert.equal(crowding(link, ids.A, 13.01 * MBIT), 2);
	assert.equal(crowding(link, 0, 8 * MBIT), 0, 'this page itself, whom both have pass theirs on');
	assert.equal(crowding(link, 0, 8.01 * MBIT), 1);
	assert.equal(crowded(link, ids.A, 3 * MBIT), false);
	assert.equal(crowded(link, ids.A, 3.01 * MBIT), true);
	const left = (name, at = now) => (10 * MBIT - uploadNow(link, ids[name], 10 * MBIT, at)) * 0.8 / MBIT;
	const close = (one, other) => assert.ok(Math.abs(one - other) < 1e-6, `${one} is ${other}`);
	close(left('A'), 0);
	says(room, 60, {A: 3.09});
	close(left('A'), 0);
	says(room, 60, {A: 3.2});
	close(left('A'), 0.11);
	says(room, 70, {A: 6, B: 1});
	close(left('A'), 2.11);
	close(left('B'), 0);
	says(room, 70, {A: 7.5});
	close(left('A'), 3.61);
	close(left('A', now + FLUX_MS - 1), 3.61);
	close(left('A', now + FLUX_MS), 0);
	assert.equal(uploadNow(link, ids.A, 1, now), 1, 'never none, which would mean unmeasured');
	settled(link, now + FLUX_MS - 1);
	assert.ok(link.flux.has(ids.A) && link.flux.has(ids.B));
	settled(link, now + FLUX_MS);
	assert.equal(link.flux.size, 0);
});

test('a page that has not been heard of lately has no say', () => {
	const room = beside({A: {}}, {60: {A: 9}, 70: {A: 9}}), {link, ids, now} = room;
	settled(link, now + SILENT_MS - 1);
	assert.equal(crowding(link, ids.A, MBIT), 1);
	sim.clock += SILENT_MS - 1;
	says(room, 60, {A: 9});
	settled(link, now + SILENT_MS);
	assert.equal(crowding(link, ids.A, MBIT), 0, 'one of the two is left');
	assert.equal(shared(link), true);
	// What it had someone send has gone with it, which their report does not say yet.
	assert.equal(agreed(link, {node: {id: 9, parent: ids.A}, target: null}, now + SILENT_MS), false);
	part(link, 60);
	assert.equal(shared(link), false);
	// So has what a page had that leaves.
	const other = beside({A: {}}, {60: {A: 9}, 70: {A: 1}});
	part(other.link, 60);
	assert.equal(agreed(other.link, {node: {id: 9, parent: other.ids.A}, target: null}, other.now), false);
	// One that has been met and has said nothing is no other screen yet.
	meet(link, 80, {send() {}, close() {}});
	assert.equal(shared(link), false);
});

test('a place counts with who is there, who is on the way, and one more', () => {
	const at = (tree, load) => {
		const room = beside(tree, {60: {A: load}});
		return crowds(room, room.nodes.get(room.ids.A));
	};
	assert.equal(at({A: {}}, 10 - 6.16), false);
	assert.equal(at({A: {}}, 10 - 6.15), true);
	assert.equal(at({A: {under: {X: still}}}, 3), true);
	assert.equal(at({A: {named: [900]}}, 3), true);
	assert.equal(at({A: {}}, 3), false);
	assert.equal(at({A: {...small, under: {X: {...still, ...small}}}}, 5.8), false, 'at the small picture');
	assert.equal(at({A: {...small, under: {X: {...still, ...small}}}}, 5.9), true);
	const room = beside({A: {}}, {60: {me: 30}});
	assert.equal(crowds(room, null), false, 'a seat of the sharer\'s is judged by its upload');
});

test('a move that evens things out does so over every screen, or is not worth it', () => {
	// A serves D and E, 12.32 Mbit/s; B, to whom E would go, sends `load` for another screen.
	const at = (loads, {A = {}, B = {}, to = 'B', ...options} = {}) => {
		const room = beside({A: {under: {D: still, E: watches}, ...A}, B, C: still}, loads, options);
		return worth(room, room.nodes.get(room.ids.E), to && room.nodes.get(room.ids[to]));
	};
	assert.equal(at({}), true, 'with one screen it is for the move to say');
	// Both must end a tenth of an upload under the 12.32 A sends now: 11.32.
	assert.equal(at({60: {B: 5.1}}), true);
	assert.equal(at({60: {B: 5.2}}), false);
	assert.equal(at({60: {A: 5, B: 10.1}}), true);
	assert.equal(at({60: {A: 5, B: 10.2}}), false);
	// To the sharer, whose three streams weigh as another's two: it sends 18.48, which weighs 12.32.
	assert.equal(at({60: {A: 5}}, {to: null}), false);
	assert.equal(at({60: {A: 6}}, {to: null}), true);
	assert.equal(at({60: {A: 6, me: 1}}, {to: null}), false);
	assert.equal(at({60: {A: 6}}, {to: null, upload: 9 * MBIT}), false, 'for its measured upload');
	// Someone past what their measured upload holds comes before who only carries much.
	assert.equal(at({60: {B: 1}}, {A: {upload: 20 * MBIT}, B: {upload: 7 * MBIT}}), false);
	assert.equal(at({60: {B: 1}}, {A: {upload: 20 * MBIT}, B: {upload: 8 * MBIT}}), true);
	assert.equal(at({60: {B: 5.2}}, {A: {upload: 7 * MBIT}}), true);
	// What a report says is what is left for this screen: with the 4 for the other, B's is a whole one.
	assert.equal(at({60: {B: 4}}, {B: {upload: 7.8 * MBIT}}), true);
	// And it is rounded down, by a thirtieth at most: 7.5 may be the 7.7 that a copy needs.
	assert.equal(at({60: {B: 1}}, {B: {upload: 7.5 * MBIT}}), true);
	assert.equal(at({60: {B: 1}}, {B: {upload: 7.4 * MBIT}}), false);
});

test('a page says whom its screen has send what, those on their way included', () => {
	const room = beside({A: {under: {X: still, Y: still}}, B: small, C: {gpu: GPU, under: {Z: still}},
		D: still}, {60: {A: 1}});
	const {link, ids, nodes, now} = room, sent = [];
	link.screens.get(60).send = (bytes) => sent.push(bytes);
	const said = (at = now) => {
		sent.length = 0;
		tell(link, nodes, at);
		const {loads, move} = decode(ME, sent[0]);
		return [Object.fromEntries([...loads].map(([id, bits]) => [id === ME ? 'me'
			: Object.keys(ids).find((name) => ids[name] === id), bits / MBIT])), move];
	};
	const now1 = said()[0];
	assert.deepEqual(now1, {me: 3 * 6.16 + 2.06, A: 12.32, C: 6.16});
	// X is on its way to B, who then sends it the small picture, and off A.
	direct.claim(link, ids.B, ids.X, now);
	assert.deepEqual(said()[0], {me: now1.me, A: 6.16, B: 2.06, C: 6.16});
	assert.deepEqual(said(now + PENDING_MS)[0], now1, 'or it never went');
	direct.claim(link, ids.B, 999, now);
	assert.equal(said()[0].B, 4.12, 'one who is new is on nobody else\'s');
	direct.claim(link, ids.A, ids.Y, now);
	assert.equal(said()[0].A, 6.16, 'one who is there already is counted once');
	// Z is going to the sharer, whose own share is counted by its viewers.
	link.invited = new Map([[ids.Z, now + 1]]);
	assert.equal(said()[0].C, undefined);
	assert.equal(said()[0].A, 6.16, 'and by nobody else\'s');
	link.invited.set(ids.Z, now);
	assert.equal(said()[0].C, 6.16);
	// What a conversion sends each viewer, where that is more, and only in a branch with it.
	mark(link, ids.C, 1000, 9 * MBIT, now);
	mark(link, ids.B, 1000, 9 * MBIT, now);
	assert.deepEqual([said()[0].C, said()[0].B], [9, 4.12]);
	assert.deepEqual([...decodeWorks(sent[1])], [[ids.C, 1000], [ids.B, 1000]]);
	assert.equal(said(now + MARK_MS)[0].C, 6.16);
	assert.deepEqual([...decodeWorks(sent[1])], []);
	settled(link, now + MARK_MS - 1);
	assert.equal(link.makes.size, 2);
	settled(link, now + MARK_MS);
	assert.equal(link.makes.size, 0);
	assert.equal(said()[1], null);
	link.next = {node: ids.X, from: ids.A, to: ids.B, at: now};
	assert.deepEqual(said()[1], {from: ids.A, to: ids.B});
});

test('the message is what a page from before this one reads', () => {
	const bytes = encode(new Map([[258, 65536], [3, 1]]), {from: 5, to: 6});
	assert.deepEqual([...bytes], [WIRE, 19, 1, 2, 5, 0, 0, 0, 6, 0, 0, 0,
		2, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 0, 1, 0, 0, 0]);
	assert.deepEqual([...encode(new Map(), null)], [WIRE, 19, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test('what another page put a GPU to counts until its report can say so', () => {
	const room = beside({A: {}, B: {}}, {60: {A: 1}, 70: {A: 1}}), {link, ids, now} = room;
	const works = (from, list) => assert.ok(hear(link, from, encodeWorks(new Map(list))));
	works(60, [[ids.A, 100]]);
	works(70, [[ids.A, 100]]);
	works(60, [[ids.A, 150], [ids.B, 30]]);
	works(70, [[ids.A, 300]]);
	assert.equal(starting(link, ids.A, now), 250, 'of both');
	assert.equal(starting(link, ids.B, now), 30);
	assert.equal(starting(link, ids.A, now + FLUX_MS - 1), 250);
	assert.equal(starting(link, ids.A, now + FLUX_MS), 0);
	settled(link, now + FLUX_MS - 1);
	assert.equal(link.began.length, 3);
	settled(link, now + FLUX_MS);
	assert.equal(link.began.length, 0);
});

test('which of two pages makes its move, and when', () => {
	// `link` is member 50: 60 gives way to it, and it to 40.
	const at = (from, loads = {A: 1}, move = null) => {
		const room = beside({A: {under: {X: {}}}, B: {}, C: {}});
		says(room, from, loads, move && {from: room.ids[move[0]] || move[0], to: room.ids[move[1]] || move[1]});
		return room;
	};
	const asks = ({link, ids}, from = 'A', to = 'B', ms = 0) => agreed(link,
		{node: {id: 90, parent: from ? ids[from] : 0}, target: to && {id: ids[to]}}, sim.clock + ms);
	assert.equal(asks(at(60)), true, 'the lowest id asks nobody');
	assert.equal(asks(at(40)), false);
	// It says the move, and makes the same one NOTICE_MS later.
	const wait = (room, ...then) => {
		assert.equal(asks(room), false);
		return asks(room, ...then);
	};
	assert.equal(wait(at(40), 'A', 'B', NOTICE_MS - 1), false);
	assert.equal(wait(at(40), 'A', 'B', NOTICE_MS), true);
	assert.equal(wait(at(40), 'A', 'C', NOTICE_MS), false, 'another place');
	assert.equal(wait(at(40), 'C', 'B', NOTICE_MS), false, 'from someone else');
	const kept = at(40);
	asks(kept);
	const said = kept.link.next;
	asks(kept, 'A', 'B', NOTICE_MS - 1);
	assert.equal(kept.link.next, said, 'said once, from when it was first said');
	assert.deepEqual([said.from, said.to], [kept.ids.A, kept.ids.B]);
	const own = at(40);
	assert.equal(asks(own, '', ''), false);
	assert.deepEqual([own.link.next.from, own.link.next.to], [ME, ME], 'the sharer by its own id');
	// Nor while another page is about to touch either person.
	for (const [move, touches] of [[['A', 999], true], [[999, 'B'], true], [['B', 999], true],
		[[999, 'A'], true], [['C', 999], false]]) {
		assert.equal(asks(at(60, {A: 1}, move)), !touches, move.join(' to '));
	}
	assert.equal(asks(at(60, {A: 1}, [ME, 999]), ''), false, 'the sharer is one of them');
	// Unless this page said its own first.
	const first = at(60);
	first.link.next = {node: 90, from: first.ids.A, to: first.ids.B, at: sim.clock};
	says(first, 60, {A: 1}, {from: first.ids.A, to: 999});
	assert.equal(asks(first), true, 'at the same moment the lower id goes');
	// It is as old as its first word, while it stays the same move.
	const since = (...moves) => {
		const room = at(60, {A: 1}, moves[0]), start = sim.clock;
		for (const [from, to] of moves.slice(1)) {
			sim.clock += 1000;
			says(room, 60, {A: 1}, {from: room.ids[from], to: room.ids[to]});
		}
		return room.link.screens.get(60).since - start;
	};
	assert.equal(since(['A', 'B'], ['A', 'B']), 0);
	assert.equal(since(['A', 'B'], ['A', 'C']), 1000);
	assert.equal(since(['A', 'B'], ['C', 'B']), 1000);
	const later = at(60, {A: 1}, ['A', 999]);
	later.link.next = {node: 90, from: later.ids.A, to: later.ids.B, at: sim.clock + 1};
	assert.equal(asks(later), false, 'the other said it before');
	// Nor while a page has just taken something off the one, or put it on the other.
	const less = at(60, {A: 5});
	says(less, 60, {A: 1});
	assert.equal(asks(less), false);
	assert.equal(asks(less, 'B', 'A'), true, 'someone eased is a good place');
	assert.equal(asks(less, 'A', 'B', FLUX_MS - 1), false);
	assert.equal(asks(less, 'A', 'B', FLUX_MS), true);
	const more = at(60, {B: 1});
	says(more, 60, {B: 5});
	assert.equal(asks(more), false);
	assert.equal(asks(more, 'B', 'A'), true);
	assert.equal(asks(more, 'A', 'B', FLUX_MS), true);
});

test('with another screen, no calm move takes someone past one upload, but a needed one does', () => {
	const four = {M: watches, B: {}, C: still, D: still};
	assert.deepEqual(tick(beside(four, {60: {B: 3}})), [['M', ['B']]]);
	assert.deepEqual(tick(beside(four, {60: {B: 5}})), []);
	assert.deepEqual(tick(beside({...four, E: still}, {60: {B: 5}})), [['M', ['B']]],
		'but for one past the last seat');
	const waits = beside(four, {60: {B: 5}});
	waits.link.waiting = new Map([[900, {}]]);
	assert.deepEqual(tick(waits), [['M', ['B']]], 'or while someone waits for that seat');
	// One that waits in a seat for a converter is no surplus, unless this page itself has too much to
	// send over both screens: then the peak move may take someone.
	const passing = (me) => {
		const room = beside({M: watches, A: {...still, under: {X: still}}, B: {}, C: still}, {60: {me}});
		room.waiting = new Set([room.ids.C]);
		return room.said(direct.peakMove(room));
	};
	assert.equal(passing(0), null);
	assert.deepEqual(passing(5), ['M', 'B']);
	const rescue = beside({A: {...still, weak: true, under: {F: watches}}, B: {}, C: still},
		{60: {B: 5}});
	assert.deepEqual(tick(rescue), [['F', ['B', 'A']]]);
	// A move that can wait is said before it is made, and no longer said once it is not wanted.
	const seat = {A: {...still, under: {P: {under: {X: still}}}}, B: still};
	const later = beside(seat, {40: {B: 1}});
	assert.deepEqual(tick(later), []);
	assert.equal(later.link.next.node, later.ids.P);
	assert.deepEqual(tick(beside(seat)), [['P', ['A']]], 'one screen has nobody to say it to');
	const gone = beside({A: still}, {40: {A: 1}});
	gone.link.next = {node: 1, from: 1, to: 2, at: 0};
	tick(gone);
	assert.equal(gone.link.next, null);
	const urgent = beside(four, {40: {C: 1}});
	urgent.link.next = {node: 1, from: 1, to: 2, at: 0};
	assert.deepEqual(tick(urgent), [['M', ['B']]], 'a surplus needs no notice');
	assert.equal(urgent.link.next, null);
});
