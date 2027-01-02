// The rules by which a sharer's page keeps its share in AV1 or HEVC (cover.js), one at a time: which
// place covers a viewer best and which never does, how a place is made where there is none, which
// moves would undo what a converter does, and how long the room waits before H.264 for everyone.
// Each room is one tick of planned.mjs; cover.test.mjs has whole rooms second by second. Unless said,
// a share in AV1 with P the viewer that takes no AV1: 2.06 Mbit/s a small copy, 3.16 a large one as
// sent or in HEVC, and 6.16 in H.264.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {GPU, GPU_HEVC, GPU_SIZES, direct, sim} from './room-sim.mjs';
import {MBIT, mirrored, planned} from './planned.mjs';

const capacity = await import('../../../web/js/engine/capacity.js');
const cover = await import('../../../web/js/engine/cover.js');
const screens = await import('../../../web/js/engine/screens.js');
const {coverView} = await import('../../../web/js/engine/joins.js');
const {rungWork} = await import('../../../web/js/engine/gpu.js');
const {
	AV1, H264, HEVC, formFamily, isLarge,
} = await import('../../../web/js/engine/codecs.js');
const {DEFAULT} = await import('../../../web/js/engine/ladder.js');
const {links} = await import('../../../web/js/engine/state.js');

const {
	COVER_GAP_MS, COVER_MS, COVER_RETRY_MS, GRACE_MS, KEEP_MS, SPARE_MS, begins, coverJoin,
	coverPlaces, planCover, spares, strongOf, waitJoin,
} = cover;
const {DIRECT_MOVE, MOVABLE, SETTLE_MS, STAY_MS, subtree} = direct;

afterEach(() => {
	links.clear();
	capacity.forget();
});

const watches = {takes: false};
const small = {full: false};
const still = {...watches, without: DIRECT_MOVE | MOVABLE};
// Plays H.264 alone, and HEVC but not AV1.
const plain = {plays: 0};
const hevc = {plays: HEVC};
// The viewer that needs covering, as the sharer's own direct viewer asking for H.264.
const P = {...watches, ...plain, asks: 2};
// What converting the share takes of a GPU.
const HD60 = rungWork(DEFAULT);
// An upload that just holds `bits` Mbit/s.
const holds = (bits) => bits * MBIT / capacity.SAFE + 10;
const beside = (room, loads) => {
	screens.meet(room.link, 500, {send() {}, close() {}});
	assert.ok(screens.hear(room.link, 500, screens.encode(new Map(Object.entries(loads)
		.map(([name, bits]) => [room.ids[name], bits * MBIT])), null)));
};
// The room of `tree` with a strong share, and what `planCover` makes of it: `got`, with its move by
// name in `move`.
const covered = (tree, {other = null, change = null, ...options} = {}) => {
	const room = planned(tree, {strong: true, ...options});
	if (other) beside(room, other);
	if (change) change(room);
	room.got = planCover(room);
	room.move = room.said(room.got.move);
	return room;
};
const again = (room, ms) => {
	sim.clock += ms;
	room.now = sim.clock;
	room.got = planCover(room);
	room.move = room.said(room.got.move);
	return room;
};
// The places that cover P (or `who`), by name, best first.
const places = (tree, options = {}) => {
	const room = covered(tree, options), node = room.nodes.get(room.ids[options.who || 'P']);
	const names = coverPlaces(room, node, subtree(node, room.nodes), options.count)
		.map(({target}) => room.said({node, target})[1]);
	links.clear();
	return names;
};
const bothWays = (what, tree, expected, options, why) => {
	assert.deepEqual(what(tree, options), expected, why);
	assert.deepEqual(what(mirrored(tree), options), expected, `${why} (the other way round)`);
};
// The move made once nothing else is due.
const lately = (tree, {bars = () => false, ...options} = {}) => {
	const room = covered(tree, options), found = room.said(room.got.late(bars));
	links.clear();
	return found;
};

test('what reaches each viewer: as sent, converted, or nothing it can play', () => {
	const {nodes, ids} = covered({
		G: {gpu: GPU, under: {Q: {...plain, under: {A: {}, H: {gpu: GPU, under: {R: plain}}}}, B: {}}},
		C: {under: {S: {...plain, under: {D: {}}}}},
		T: {...plain, asks: 2, under: {E: {under: {U: plain}}, W: {gpu: GPU, under: {Z: plain}}}},
		K: {gpu: GPU_HEVC, under: {V: hevc}}});
	const read = Object.fromEntries(Object.entries(ids).map(([name, id]) => {
		const {fed, by, blocked, open} = nodes.get(id);
		const who = by && Object.keys(ids).find((other) => ids[other] === by.id);
		return [name, [{[AV1]: 'AV1', [HEVC]: 'HEVC', [H264]: 'H.264'}[fed], who,
			blocked ? 'blocked' : '', open ? 'open' : ''].filter(Boolean).join(' ')];
	}));
	assert.deepEqual(read, {G: 'AV1', Q: 'H.264 G', A: 'H.264 G', H: 'H.264 G',
		R: 'H.264 G', // H has no AV1 to make anything of
		B: 'AV1', C: 'AV1', S: 'AV1 open', D: 'AV1', // S passes on what it cannot play itself
		T: 'AV1 open', E: 'AV1 blocked open', U: 'AV1 blocked open', // T is sent the small picture
		W: 'AV1 blocked open', Z: 'AV1 blocked open', // so W has nothing to convert
		K: 'AV1', V: 'HEVC K'});
});

test('a GPU that can make nothing for its viewers leaves them the stream as sent', () => {
	const {nodes, ids} = covered({K: {gpu: {dec: AV1 | HEVC, enc: {[HEVC]: 0xfc}}, under: {Q: plain, B: {}}}});
	assert.equal(nodes.get(ids.K).to, null);
	assert.deepEqual(['Q', 'B'].map((name) => [nodes.get(ids[name]).fed, nodes.get(ids[name]).open]),
		[[AV1, true], [AV1, false]]);
});

test('the best place to cover a viewer, by each rule in its turn', () => {
	const Q = {...watches, ...plain};
	const rows = [
		['one that keeps nobody else in a conversion for it, though its GPU has to start one',
			{P, G: {gpu: GPU, under: {Q: {...plain, under: {A: {}}}}}, H: {gpu: GPU, work: HD60}},
			['G', 'Q', 'H', 'A']],
		['one whose conversion need not change, though it starts one deeper',
			{P, G: {gpu: GPU_HEVC, under: {Q: {...watches, ...hevc}}}, B: {...watches,
				under: {H: {gpu: GPU, work: HD60}}}}, ['H', 'G']],
		['one that brings HEVC where the viewer takes it, though it starts one, on a GPU at work',
			{P: {...P, ...hevc}, G: {gpu: GPU, under: {Q}}, H: {gpu: GPU_HEVC, work: HD60}}, ['H', 'G']],
		['one with an upload to spare over all screens, though it starts a conversion',
			{P, G: {gpu: GPU, under: {Q}}, H: {gpu: GPU}}, ['H', 'G'], {other: {G: 9}}],
		['one that converts already, though its GPU has other work and it is deeper',
			{P, B: {...watches, under: {G: {gpu: GPU, work: HD60, under: {Q}}}}, H: {gpu: GPU}}, ['G', 'H']],
		['the GPU with the least to do besides, though deeper',
			{P, B: {...watches, under: {G: {gpu: GPU}}}, H: {gpu: GPU, work: HD60}}, ['G', 'H']],
		['the shallowest, though it serves one already',
			{P, G: {gpu: GPU, under: {X: watches}}, B: {...watches, under: {H: {gpu: GPU}}},
				C: {...watches, under: {D: {...watches, under: {E: watches}}}}}, ['G', 'H']],
		['the least loaded, though named lately',
			{P, G: {gpu: GPU, under: {X: watches}}, H: {gpu: GPU, turn: 1}}, ['H', 'G']],
		['the longest since it was named', {P, G: {gpu: GPU, turn: 1}, H: {gpu: GPU, turn: 2}},
			['H', 'G']],
		['one never named, before the first that was', {P, G: {gpu: GPU, turn: 99}, H: {gpu: GPU}},
			['H', 'G']],
		['a GPU another page has just put to work is at work',
			{P, G: {gpu: GPU}, H: {gpu: GPU, turn: 1}}, ['H', 'G'], {change: ({link, ids}) => {
				link.began = [{id: ids.G, work: HD60, until: sim.clock + 1}];
			}}],
	];
	for (const [why, tree, expected, options = {}] of rows) {
		bothWays(places, tree, expected, options, why);
	}
	// A page that says its GPU has started already is not started by this.
	assert.deepEqual(places({P, G: {gpu: GPU, work: HD60, busy: true}, H: {gpu: GPU}}), ['G', 'H']);
	// Nor is there anything to choose between HEVC and H.264 for one that takes neither strong codec.
	assert.deepEqual(places({P, G: {gpu: GPU, under: {Q}}, H: {gpu: GPU_HEVC}}), ['G', 'H']);
});

test('where a viewer is never covered', () => {
	const never = (why, tree, options, expected = []) =>
		bothWays(places, tree, expected, options, why);
	never('one that offers no place', {P, G: {...watches, gpu: GPU}});
	never('a full one', {P, G: {takes: true, gpu: GPU, under: {X: watches, Y: watches}}});
	never('a weak one', {P, G: {weak: true, gpu: GPU}});
	never('under a weak one', {P, A: {...watches, weak: true, under: {G: {gpu: GPU}}}});
	never('through one the sharer turns away', {P, A: {...watches, ...plain, asks: 2, under: {G: {gpu: GPU}}}});
	never('one that needs cover itself', {P, A: {...watches, under: {G: {...plain, gpu: GPU}}}});
	never('under itself', {P: {...P, under: {G: {gpu: GPU}}}});
	never('one whose GPU cannot read the stream', {P, G: {gpu: {...GPU, dec: HEVC}}});
	never('where the stream comes as sent', {P, A: {}});
	never('with someone else in the same plight', {P, Q: {...plain, asks: 2}});
	// The last level: P brings one, and G is on the third or the fourth.
	const deep = (G) => ({P: {...P, under: {Q: {...watches, ...plain}}},
		A: {...watches, under: {B: {...watches, under: G}}}});
	never('too deep', deep({C: {...watches, under: {G: {gpu: GPU}}}}));
	never('just deep enough', deep({G: {gpu: GPU}}), {}, ['G']);
	// Room for as many as it has to take.
	const two = {P, G: {gpu: GPU, under: {X: watches}}, H: {gpu: GPU}};
	never('for two', two, {count: 2}, ['H']);
	never('those on their way count', {P, G: {gpu: GPU, named: [901, 902]}, H: {gpu: GPU, named: [901]}},
		{}, ['H']);
	// A place where the codec it brings is one that not everyone under P takes.
	never('HEVC for one that brings a viewer without it', {P: {...P, ...hevc,
		under: {Q: {...watches, ...plain}}}, G: {gpu: {dec: AV1 | HEVC, enc: {[HEVC]: 0xfc}}}});
	never('HEVC for one that takes it', {P: {...P, ...hevc},
		G: {gpu: {dec: AV1 | HEVC, enc: {[HEVC]: 0xfc}}}}, {}, ['G']);
	never('no picture for text in HEVC', {P: {...P, ...hevc},
		G: {gpu: {dec: AV1 | HEVC, enc: {[HEVC]: 0xfc}}}}, {plan: {hint: 'text'}});
});

test('a place holds what its viewers are sent, and the sharer what its branch then carries', () => {
	const at = (bits, G, expected, who = P, options = {}) =>
		assert.deepEqual(places({P: who, G: {gpu: GPU, upload: holds(bits), ...G}}, options), expected);
	const both = (bits, G, who, options) => {
		at(bits, G, ['G'], who, options);
		at(bits - 0.01, G, [], who, options);
	};
	both(6.16, {});
	both(3.16 + 6.16, {under: {X: watches}});
	both(6.16 + 6.16, {under: {X: {...watches, ...plain}}});
	both(3.16 + 6.16, {named: [901]});
	both(3.16 + 6.16, {under: {X: watches}, named: ['X']});
	both(3.16, {gpu: GPU_HEVC}, {...P, ...hevc});
	both(2 * 6.16, {}, P, {count: 2});
	// A room held to H.264 for now, whose plan says what the sharer sends.
	const held = {plan: {strong: false, plain: true, instead: 'av01', codec: 'avc1', bitrate: 6000000}};
	both(6.16 + 6.16, {under: {X: watches}}, P, held);
	// In a branch with the small picture: that, unless P watches full screen. Then the sharer
	// sends the large one too.
	both(2.06, small, {...P, ...small, asks: 0});
	both(2.06 + 2.06, {...small, under: {X: {...small, ...watches}}}, {...P, ...small, asks: 0});
	both(6.16, small);
	const sharer = (bits, expected) => assert.deepEqual(places({P, G: {gpu: GPU, ...small}},
		{upload: holds(bits)}), expected);
	sharer(3.16 + 3.16, ['G']);
	sharer(3.16 + 3.16 - 0.01, []);
	// Where its branch carries it already, that costs the sharer nothing more, however little it has.
	assert.deepEqual(places({P, G: {gpu: GPU}}, {upload: MBIT}), ['G']);
});

test('a conversion counts from when someone is sent to it, and as long as reports show it', () => {
	const room = covered({P, G: {gpu: GPU, under: {Q: {...watches, ...plain}}},
		H: {...watches, under: {I: {gpu: GPU_HEVC}}}});
	const {link, ids, nodes, now} = room;
	const said = () => [...link.makes].map(([id, {work, bits, until}]) =>
		[room.said({node: nodes.get(id), target: null})[0], work, bits, until - sim.clock]);
	assert.deepEqual(said(), [['G', HD60, 6160000, screens.MARK_MS], ['Q', 0, 6160000, screens.MARK_MS]],
		'the converter and whoever has a stream of it to pass on');
	link.makes.clear();
	const node = nodes.get(ids.P), [place] = coverPlaces(room, node, subtree(node, nodes));
	assert.equal(place.target.id, ids.G);
	begins({link, now}, {...place, target: nodes.get(ids.Q)});
	assert.deepEqual(said(), [['Q', 0, 6160000, screens.MARK_MS], ['G', HD60, 6160000, screens.MARK_MS]]);
});

test('where a viewer gets the stream as sent again, by each rule in its turn', () => {
	// A takes AV1 and is fed the H.264 that G makes for Q. X, Y and Z only fill the sharer's seats.
	const G = {...still, gpu: GPU, under: {Q: {...plain, ...still, under: {A: watches}}}};
	const moves = (tree, options) => lately({G, ...tree}, options);
	const rows = [
		['the sharer\'s own seat', {B: {}}, 'sharer'],
		['one that is no converter, though deeper', {B: {...still, takes: true, gpu: GPU},
			C: {...still, under: {D: {...still, takes: true}}}}, 'D'],
		['the shallowest, though it serves one', {B: {...still, takes: true, under: {X: still}},
			C: {...still, under: {D: {...still, takes: true, under: {}}}}}, 'B'],
		['the shallowest, in a tree as deep either way', {B: {...still, takes: true, under: {X: still}},
			C: {...still, under: {D: {...still, takes: true}, E: {...still, under: {F: still}}}}}, 'B'],
		['the least loaded, though named lately', {B: {...still, takes: true, under: {X: still}},
			C: {...still, takes: true, turn: 1}}, 'C'],
		['the longest since it was named', {B: {...still, takes: true, turn: 1},
			C: {...still, takes: true, turn: 2}}, 'C'],
		['one on its way counts', {B: {...still, takes: true, named: [901]}, C: {...still, takes: true}}, 'C'],
		['never a full one', {B: {...still, takes: true, named: [901, 902]}, C: still}, null],
		['nor one that offers nothing', {B: still, C: still}, null],
		['nor a weak one', {B: {...still, takes: true, weak: true}, C: still}, null],
		['nor one the sharer turns away', {B: {...still, ...plain, takes: true, asks: 2}, C: still}, null],
		['nor one that needs cover itself', {B: {...still, under: {D: {...still, ...plain, takes: true}}},
			C: still}, null],
	];
	for (const [why, tree, expected, options] of rows) {
		bothWays(moves, tree, expected && ['A', expected], options, why);
	}
	const at = (bits, B, expected, options, who = watches) => assert.deepEqual(lately({
		G: {...G, under: {Q: {...plain, ...still, under: {A: who}}}},
		B: {...still, takes: true, upload: holds(bits), ...B}, C: still}, options), expected && ['A', expected]);
	const both = (bits, B, options, who) => {
		at(bits, B, 'B', options, who);
		at(bits - 0.01, B, null, options, who);
	};
	both(3.16, {});
	both(3.16 + 3.16, {under: {X: still}});
	both(3.16, small);
	both(2.06, small, {}, {...watches, ...small});
	// Where the sharer sends its branch the large one already, that costs it nothing more.
	at(3.16, {}, 'B', {upload: MBIT});
	// The sharer then sends the large picture where it sent the small one: 3.16 + 2.06 + 3.16 before.
	const sharer = (bits, expected) => assert.deepEqual(lately({G, B: {...still, ...small, takes: true},
		C: still}, {upload: holds(bits)}), expected && ['A', expected]);
	sharer(3 * 3.16, 'B');
	sharer(3 * 3.16 - 0.01, null);
	const seat = (bits, who, expected) => assert.deepEqual(lately({
		G: {...G, under: {Q: {...plain, ...still, under: {A: who}}}}, B: still}, {upload: holds(bits)}),
	expected && ['A', expected]);
	seat(3 * 3.16, watches, 'sharer');
	seat(3 * 3.16 - 0.01, watches, null);
	seat(2 * 3.16 + 2.06, {...watches, ...small}, 'sharer');
	seat(2 * 3.16 + 2.06 - 0.01, {...watches, ...small}, null);
});

test('a converter kept from the stream goes to a seat of its own, and a full one makes room', () => {
	const made = (why, tree, expected, options = {}) => {
		bothWays((one, extra) => covered(one, extra).move, tree, expected, options, why);
		links.clear();
	};
	// G watches through P, whom the sharer turns away from the layer as sent.
	const blocked = (G) => ({P: {...P, under: {G: {gpu: GPU, ...G}}}, B: still, C: still});
	made('to a seat', blocked({}), ['G', 'sharer']);
	made('up to the fourth', {...blocked({}), D: still}, null);
	made('not a weak one', blocked({weak: true}), null);
	made('nor one that cannot be moved', blocked({without: MOVABLE}), null);
	made('nor one that converts nothing', blocked({gpu: null}), null);
	const upload = (bits, expected) => made(`with ${bits} Mbit/s`, blocked({}), expected,
		{upload: holds(bits)});
	upload(4 * 3.16, ['G', 'sharer']);
	upload(4 * 3.16 - 0.01, null);
	// A seat of the sharer's is out of the weak viewer's reach.
	const frail = {...blocked({}), P: {...blocked({}).P, weak: true}};
	made('from under a weak one', frail, ['G', 'sharer'], {upload: holds(4 * 3.16)});
	// It is taken when it asks, past the third seat.
	assert.equal(covered(blocked({})).got.move.invite, true);

	// G is full: X, which takes the stream as sent, goes elsewhere for it.
	const full = (G = {}, X = {}, rest = {}) => ({P,
		G: {...still, gpu: GPU, under: {X: {...watches, ...X}, Y: still}, ...G}, B: {...still, takes: true},
		...rest});
	made('X makes room', full(), ['X', 'B']);
	made('not one that cannot be moved', full({}, still), null);
	made('nor one that needs G itself', full({}, {...plain}), null);
	made('or for its own viewers', full({}, {under: {Z: {...still, ...plain}}}), null);
	made('nor off a weak one', full({weak: true}), null);
	made('nor off one that cannot convert', full({gpu: null}), null);
	made('nor off one whose GPU makes nothing for it', full({gpu: {...GPU, dec: HEVC}}), null);
	const line = (inner) => ({P, A: {...still, under: {B: {...still, under: {C: {...still, under: inner}}}}},
		E: {...still, takes: true}, F: still});
	made('on the last level but one', line({G: full().G}), ['X', 'E']);
	made('not where P would not fit after', line({D: {...still, under: {G: full().G}}}), null);
	const brings = full({}, {under: {Z: still}}), last = {...still, takes: true};
	made('with those it brings', {...brings, B: {...still, under: {C: {...still, under: {D: last}}}}},
		['X', 'D']);
	made('but not past the last level',
		{...brings, B: {...still, under: {C: {...still, under: {D: {...still, under: {E: last}}}}}}}, null);
	made('nor where there is no other place', {...full(), B: still, C: still}, null);
	made('nor off one that has no stream to convert', {P, T: {...still, ...plain, asks: 2, under: {G: {...full().G,
		without: MOVABLE}}}, B: {...still, takes: true}, C: still}, null);
	// G's viewers take the stream as sent through it, though its own page cannot show it.
	made('nor off one that needs cover itself', {P, A: {...still, under: {G: {...full(plain).G}}},
		B: {...still, takes: true}, C: still}, null);
	made('for HEVC too', full({gpu: {dec: AV1 | HEVC, enc: {[HEVC]: 0xfc}}}, {}, {P: {...P, ...hevc}}),
		['X', 'B']);
	// One that converts for others keeps those, and lets go one that takes the stream as sent.
	made('beside one it converts for', full({under: {X: watches, Y: {...still, ...plain}}}), ['X', 'B']);
	made('never for one that a conversion would not suit', {P: {...P, ...hevc, ...plain},
		G: {...full().G, gpu: {dec: AV1 | HEVC, enc: {[HEVC]: 0xfc}}}, B: {...still, takes: true}}, null);
});

test('a converter that sits where nobody fits under it goes where P does', () => {
	const made = (why, tree, expected, options = {}) => {
		bothWays((one, extra) => covered(one, extra).move, tree, expected, options, why);
		links.clear();
	};
	// G is on the last level.
	const deep = (G = {}, rest = {}) => ({P, A: {...still, under: {B: {...still, under: {C: {...still,
		under: {D: {...still, under: {G: {gpu: GPU, ...G}}}}}}}}}, ...rest});
	made('to a free seat', deep(), ['G', 'sharer']);
	made('to someone with room', deep({}, {E: {...still, takes: true}}), ['G', 'E']);
	made('to the last seat', deep({}, {E: still}), ['G', 'sharer']);
	made('with four there already, nowhere', deep({}, {E: still, F: still}), null);
	made('not a weak one', deep({weak: true}), null);
	made('nor one that cannot be moved', deep({without: MOVABLE}), null);
	made('nor one without room for P', deep(watches), null);
	made('nor one whose upload does not hold P', deep({upload: holds(6.15)}), null);
	made('one whose upload does', deep({upload: holds(6.16)}), ['G', 'sharer']);
	made('nor one whose GPU makes nothing P takes', deep({gpu: {dec: AV1 | HEVC, enc: {[HEVC]: 0xfc}}}), null);
	// Only as deep as P and those it brings still fit under it, counted from where they would sit.
	const under = (levels, who) => {
		let at = {...still, takes: true};
		for (let left = levels; left > 1; left--) at = {...still, under: {[`E${left}`]: at}};
		return {P: who, A: deep().A, E: at};
	};
	made('on the third level, one more fits under it', under(3, P), ['G', 'E3']);
	const line = (count) => (count ? {...plain, ...still, under: {[`Q${count}`]: line(count - 1)}}
		: {...plain, ...still});
	const brings = {...P, under: {Q: line(0)}};
	made('on the second, two', under(2, brings), ['G', 'E2']);
	made('else the last seat', under(3, brings), ['G', 'sharer']);
	// Under that seat four levels fit, and no more.
	const three = {A: deep().A, E: still};
	made('four levels', {...three, P: {...P, under: {Q: line(2)}}}, ['G', 'sharer']);
	// From the second level too, where that is what P and its own need.
	made('up one level', {P: {...P, under: {Q: line(2)}}, A: {...still, under: {G: {gpu: GPU}}}},
		['G', 'sharer']);
	assert.equal(covered(deep({}, {E: still})).got.move.invite, true);
	const sure = (bits, expected) => made(`with ${bits} Mbit/s`, deep({}, {E: still}), expected,
		{upload: holds(bits)});
	sure(4 * 3.16, ['G', 'sharer']);
	sure(4 * 3.16 - 0.01, null);
	// And only on what the page was seen to send, not what a lift added to the measure.
	assert.equal(covered(deep({}, {E: still}), {upload: holds(4 * 3.16),
		change: () => { capacity.page.held -= 20000; }}).move, null);
});

test('one that wants the small picture has it from where that is what goes round', () => {
	const tiny = {...watches, ...plain, ...small};
	const made = (why, tree, expected, options = {}) => {
		bothWays((one, extra) => covered(one, extra).move, tree, expected, options, why);
		links.clear();
	};
	// P's branch carries the large one for A.
	const at = (rest, who = tiny) => ({A: {...still, under: {P: who}}, ...rest});
	const B = {...still, ...small, takes: true};
	made('a forwarder', at({B}), ['P', 'B']);
	made('else a seat', at({B: still, C: still}), ['P', 'sharer']);
	made('up to the fourth', at({B: still, C: still, D: still}), null);
	made('not where the large one goes round', at({B: {...still, takes: true}, C: still, D: still}), null);
	made('nor one that offers nothing', at({B: {...still, ...small}, C: still, D: still}), null);
	made('nor a weak one', at({B: {...B, weak: true}, C: still, D: still}), null);
	made('nor a full one', at({B: {...B, named: [901, 902]}, C: still, D: still}), null);
	made('not one who watches full screen', at({B}, {...watches, ...plain}), null);
	made('nor one that brings someone who does', at({B}, {...tiny, under: {Q: {...still, ...plain}}}), null);
	made('the shallowest', at({B: {...B, under: {X: {...still, ...small}}},
		C: {...still, ...small, under: {D: B}}}), ['P', 'B']);
	made('the least loaded', at({B: {...B, under: {X: {...still, ...small}}}, C: {...B, turn: 1}}), ['P', 'C']);
	made('the longest since named', at({B: {...B, turn: 1}, C: {...B, turn: 2}}), ['P', 'C']);
	const line = {...still, ...small, under: {D: {...still, ...small, under: {E: B}}}};
	made('just deep enough', at({C: {...still, ...small, under: {F: line}}, D2: still, E2: still}), ['P', 'E']);
	made('too deep', at({C: {...still, ...small, under: {F: line}}, D2: still, E2: still},
		{...tiny, under: {Q: {...still, ...plain, ...small}}}), null);
	const upload = (bits, load, expected) => made(`${bits} Mbit/s`, at({B: {...B, upload: holds(bits),
		under: load}, C: still, D: still}), expected);
	upload(2.06, {}, ['P', 'B']);
	upload(2.05, {}, null);
	upload(4.12, {X: {...still, ...small}}, ['P', 'B']);
	upload(4.11, {X: {...still, ...small}}, null);
	const sharer = (bits, expected) => made(`${bits} Mbit/s for the seat`, at({B: still}), expected,
		{upload: holds(bits)});
	sharer(2 * 3.16 + 2.06, ['P', 'sharer']);
	sharer(2 * 3.16 + 2.05, null);
	// While someone who needs the large one has nowhere to go, this helps nobody unless a converter
	// is there or was lately.
	const two = {...at({B, C: still}), D: {...still, ...plain, asks: 2}};
	made('for one of two', two, null);
	made('while one may come back', two, ['P', 'B'], {change: ({link}) => {
		link.ableSeen = new Map([[77, sim.clock]]);
	}});
});

test('one that takes the stream as sent and cannot have it opens a seat for others to', () => {
	const G = (Q) => ({...still, gpu: GPU, under: {Q: {...plain, ...still, under: Q}}});
	const at = (A, options, rest = {B: still, C: still}) => {
		const got = lately({G: G({A}), ...rest}, options);
		assert.deepEqual(lately(mirrored({G: G({A}), ...rest}), options), got);
		return got;
	};
	assert.deepEqual(at({}), ['A', 'sharer']);
	assert.equal(at(watches), null, 'one who passes nothing on is as well where it is');
	assert.deepEqual(at({...watches, under: {X: still}}), ['A', 'sharer']);
	assert.equal(at({weak: true}), null);
	assert.equal(at({without: MOVABLE}), null);
	assert.equal(at({moved: STAY_MS - 1}), null);
	assert.equal(at({since: SETTLE_MS - 1}), null);
	assert.deepEqual(at({since: SETTLE_MS}), ['A', 'sharer']);
	assert.equal(at({}, {}, {B: still, C: still, D: still}), null, 'four are all there are');
	assert.deepEqual(at({}, {upload: holds(4 * 3.16)}), ['A', 'sharer']);
	assert.equal(at({}, {upload: holds(4 * 3.16 - 0.01)}), null);
	assert.equal(at({}, {barred: ['sharer']})?.[1], 'sharer', 'cover asks its own question of a place');
	// One that brings someone who has the conversion to thank for the picture would cost them it.
	assert.equal(at({under: {X: {...still, ...plain}}}), null);
	// Nobody watches full screen there: nothing to gain.
	assert.equal(lately({G: {...still, ...small, gpu: GPU, under: {Q: {...plain, ...still, ...small,
		under: {A: small}}}}, B: still, C: still}), null);
	// The same of one who watches through a viewer the sharer turns away.
	const room = covered({P: {...P, without: DIRECT_MOVE, under: {A: {}}}, G: {...still, gpu: GPU},
		C: {...still, takes: true}});
	assert.deepEqual(room.said(room.got.late(() => false)), ['A', 'C']);
});

test('which of the other moves would undo what a converter does', () => {
	// `veto` of a move of `who` to `where` (null: the sharer).
	const vetoed = (tree, who, where, options) => {
		const {got, nodes, ids} = covered(tree, options);
		const asked = got.veto(nodes.get(ids[who]), where ? nodes.get(ids[where]) : null);
		links.clear();
		return asked;
	};
	const G = {gpu: GPU, under: {Q: plain}}, A = {}, H = {gpu: GPU, busy: true}, C = {gpu: GPU};
	const room = {G, A, H, C, K: {gpu: GPU_HEVC, under: {R: hevc}}, T: {...plain, asks: 2}};
	assert.equal(vetoed(room, 'Q', 'A'), true, 'it could play nothing there');
	assert.equal(vetoed(room, 'Q', null), true, 'nor in a seat');
	assert.equal(vetoed(room, 'Q', 'H'), false, 'another converter does');
	assert.equal(vetoed(room, 'Q', 'C'), true, 'not one that has to start for it');
	assert.equal(vetoed(room, 'Q', 'K'), true, 'nor one that would change what others get');
	assert.equal(vetoed(room, 'A', 'H'), false, 'one that takes the stream as sent gets it so');
	assert.equal(vetoed(room, 'A', 'Q'), true, 'but not from who has the conversion');
	assert.equal(vetoed(room, 'A', 'T'), true, 'nor from one the sharer turns away');
	assert.equal(vetoed(room, 'A', 'R'), true, 'be that HEVC');
	assert.equal(vetoed(room, 'R', 'H'), true, 'HEVC is not given up for H.264');
	assert.equal(vetoed({...room, H: {gpu: GPU_HEVC, busy: true}}, 'R', 'H'), false, 'for HEVC it is');
	// One with a viewer of its own that plays only H.264.
	const pair = {...room, B: {...A, under: {P: {...plain}}}};
	assert.equal(vetoed(pair, 'B', 'A'), false, 'no worse than it was');
	assert.equal(vetoed({...pair, B: {gpu: GPU, under: {P: plain}}}, 'B', 'Q'), true,
		'a converter fed a conversion makes nothing');
	assert.equal(vetoed({...pair, B: {gpu: GPU, under: {P: plain}}}, 'B', 'A'), false);
	// One that has nothing it plays is as well with nothing elsewhere, but for a direct viewer,
	// which waits on the small picture where it is.
	const T = {...plain, asks: 2, under: {S: {...watches, ...plain}}};
	assert.equal(vetoed({T, U: {...plain, asks: 2}, A}, 'S', 'U'), false);
	assert.equal(vetoed({T, U: {...plain, asks: 2}, A}, 'S', 'A'), true, 'there it has no picture');
	assert.equal(vetoed({T: {...plain, asks: 2}, U: {...plain, asks: 2}, A}, 'T', 'U'), true);
	assert.equal(vetoed({T: {...plain, asks: 2}, A}, 'T', 'A'), true, 'nor for the stream as sent');
	assert.equal(vetoed({A: {under: {S: plain}}, C: {}}, 'S', 'C'), false, 'nothing here as there');
	assert.equal(vetoed({T, A}, 'S', null), false);
	assert.equal(vetoed({T: {...plain, asks: 2, under: {S: {}}}, A}, 'S', 'A'), false, 'better off');
	// A conversion that could make nothing that all of them take would end for everyone.
	const only = {gpu: {dec: AV1 | HEVC, enc: {[HEVC]: 0xfc}}, under: {R: hevc}};
	assert.equal(vetoed({G, K: only}, 'Q', 'K'), true);
	assert.equal(vetoed({G, K: only}, 'Q', 'R'), true);
	// A share with no strong codec has nothing to undo, nor one held to H.264 with nobody to convert.
	assert.equal(covered({A}, {strong: false}).got.veto, null);
	const held = {plan: {strong: false, plain: true, instead: 'av01', codec: 'avc1'}};
	assert.equal(covered({A, P}, held).got.veto, null);
	assert.equal(typeof covered({A, G: C}, held).got.veto, 'function');
	assert.equal(typeof covered({A, P: {...P, ...small, asks: 0}}, held).got.veto, 'function');
	const was = (change) => covered({A, P}, {...held, change}).got.veto;
	assert.equal(typeof was(({link}) => { link.ableSeen = new Map([[77, sim.clock]]); }), 'function',
		'or somebody lately');
	const {pins, late} = covered({A}, {strong: false}).got;
	assert.equal(pins, null);
	assert.equal(late(), null);
	assert.equal(covered({A, P}, held).got.pins, null);
});

test('a calm move keeps nobody in a conversion for another', () => {
	const {got, nodes, ids} = covered({G: {gpu: GPU, under: {Q: {...plain, under: {A: {}}}}}, H: {gpu: GPU,
		under: {R: plain}}, B: {}});
	const pins = (who, where) => got.pins(nodes.get(ids[who]), where ? nodes.get(ids[where]) : null);
	assert.equal(pins('R', 'A'), true);
	assert.equal(pins('R', 'Q'), false, 'who needs the conversion anyway');
	assert.equal(pins('R', 'G'), false);
	assert.equal(pins('B', 'A'), false);
	assert.equal(pins('R', null), false);
});

test('who is covered, and who waits for a converter', () => {
	const had = (...names) => ({link, ids}) => {
		link.coverSeen = new Map(names.map((name) => [ids[name], sim.clock - SPARE_MS + 1]));
		link.ableSeen = new Map([[77, sim.clock]]);
	};
	const tree = {G: {gpu: GPU, under: {Q: plain, R: {under: {S: plain}}}}, A: {under: {T: plain}},
		U: {...plain, asks: 2, under: {V: plain}}, W: {...plain, asks: 2}};
	const {got, ids, link} = covered(tree, {change: had('U', 'T')});
	const names = (list) => [...list].map((id) => Object.keys(ids).find((name) => ids[name] === id));
	assert.deepEqual(names(got.covered), ['Q', 'S']);
	assert.deepEqual(names(got.waiting), ['U'], 'not W, who never had one, nor A, who has its picture');
	assert.equal(link.coverSeen.get(ids.Q), sim.clock);
	assert.equal(link.coverSeen.get(ids.U), sim.clock - SPARE_MS + 1);
	assert.ok(!link.coverSeen.has(ids.A), 'one that takes the stream as sent needs none');
	assert.equal(link.ableSeen.get(ids.G), sim.clock);
	assert.ok(!link.ableSeen.has(ids.A));
	const room = covered(tree, {change: had('U')});
	again(room, 1);
	assert.ok(!room.link.coverSeen.has(room.ids.U));
	assert.equal(room.got.waiting.size, 0);
});

test('how long a viewer waits for a converter that may come back', () => {
	const {link} = planned({A: {}}, {strong: true});
	const seen = (cover, able, here) => {
		Object.assign(link, {coverSeen: new Map([[5, sim.clock - cover]]),
			ableSeen: new Map([[7, sim.clock - able]]), here});
		return spares(link, 5, sim.clock);
	};
	assert.equal(seen(SPARE_MS - 1, SPARE_MS - 1, new Set([7])), true);
	assert.equal(seen(SPARE_MS, 0, new Set([7])), false);
	assert.equal(seen(0, SPARE_MS, new Set([7])), false);
	assert.equal(seen(0, 0, new Set([8])), false, 'it left');
	assert.equal(seen(0, 0, undefined), true, 'while the page has not said who is here');
	assert.equal(spares(link, 6, sim.clock), false);
	assert.equal(spares({}, 5, sim.clock), false);
	// A converter the reports show is no longer one is not waited for, unless it is only late, or has
	// just come back.
	const waits = (H, change = {}) => {
		const room = covered({P, H: {...watches, ...H}, B: still, C: still}, {change: ({link: one, ids}) => {
			Object.assign(one, {coverSeen: new Map([[ids.P, sim.clock]]),
				ableSeen: new Map([[ids.H, sim.clock]]), here: new Set([ids.H]), ...change});
		}});
		links.clear();
		return room.got.waiting.size;
	};
	assert.equal(waits({}), 0, 'its bandwidth saver went on');
	assert.equal(waits({weak: true}), 1);
	assert.equal(waits({since: SETTLE_MS - 1}), 1);
	assert.equal(waits({since: SETTLE_MS}), 0);
	assert.equal(waits({gpu: GPU}), 1);
	assert.equal(waits({gpu: GPU}, {here: new Set()}), 0);
});

test('the strong codec a share is planned for outlasts a minute without it', () => {
	const at = (plan, was) => strongOf({plan, strongWas: was && {codec: HEVC, at: 1000 - was}}, 1000);
	assert.equal(at(null), 0);
	assert.equal(at({strong: true, codec: 'av01'}), AV1);
	assert.equal(at({strong: true, codec: 'hvc1'}), HEVC);
	assert.equal(at({strong: true, codec: 'hvc1', alias: true}), 0);
	assert.equal(at({plain: true, instead: 'hvc1'}), HEVC);
	assert.equal(at({plain: true}), AV1);
	assert.equal(at({}), 0);
	assert.equal(at({}, KEEP_MS - 1), HEVC);
	assert.equal(at({}, KEEP_MS), 0);
});

test('the room is in H.264 for everyone once nothing covers a viewer in time', () => {
	// Whether the share keeps its codec `ms` after P began to need another.
	const keeps = (tree, ms, options = {}) => {
		const room = covered(tree, {...options, change: (one) => {
			one.link.absorb = true;
			if (options.change) options.change(one);
		}});
		if (ms) again(room, ms);
		links.clear();
		return room.got.absorb;
	};
	const none = {P, B: still, C: still};
	assert.equal(keeps(none, 0), false, 'nobody converts: at once');
	// G converts, and there is no place under it, nor anyone to make room.
	const full = {P, G: {...still, takes: true, gpu: GPU, under: {X: still, Y: still}}, C: still};
	assert.equal(keeps(full, GRACE_MS - 1), true);
	assert.equal(keeps(full, GRACE_MS), false);
	// With a place, a few seconds more.
	const place = {P, G: {...still, takes: true, gpu: GPU}};
	assert.equal(keeps(place, COVER_MS - 1), true);
	assert.equal(keeps(place, COVER_MS), false);
	// Of three, two were sent on their way by then, and the third has a place too.
	const three = covered({P, Q: P, R: P, G: {...still, takes: true, gpu: GPU}},
		{change: ({link}) => { link.absorb = true; }});
	const made = [three.move[0], again(three, COVER_GAP_MS).move[0]];
	assert.deepEqual(made, ['P', 'Q']);
	assert.equal(again(three, GRACE_MS - COVER_GAP_MS + 100).move, null);
	assert.equal(three.got.absorb, true);
	links.clear();
	// Or while room is being made.
	const room = {P, G: {...full.G, under: {X: watches, Y: still}}, C: {...still, takes: true}};
	assert.equal(keeps(room, COVER_MS - 1), true);
	assert.equal(keeps(room, COVER_MS), false);
	// Or a direct viewer has yet to say what it is, and may play the codec.
	const mute = {...full, D: {...still, reports: false}};
	assert.equal(keeps(mute, COVER_MS - 1), true);
	assert.equal(keeps(mute, COVER_MS), false);
	assert.equal(keeps(mute, GRACE_MS, {change: ({link, ids}) => link.cannot.set(ids.D, AV1)}), false);
	// Or it was sent somewhere a moment ago, though there is no place now.
	const sent = ({link, ids}) => { link.coverAt = new Map([[ids.P, sim.clock]]); };
	assert.equal(keeps(full, COVER_MS - 1, {change: sent}), true);
	assert.equal(keeps(full, COVER_MS, {change: sent}), false);
	// Where everyone who needs another codec wants the small picture, a place that has that will do,
	// though nobody converts.
	const tiny = {A: {...still, under: {P: {...watches, ...plain, ...small}}},
		B: {...still, ...small, takes: true}};
	assert.equal(keeps(tiny, COVER_MS - 1), true);
	assert.equal(keeps({...tiny, B: still, C: still, D: still}, 0), false);
	// One that had a converter's stream lately is no reason, for as long as that.
	const had = ({link, ids}) => {
		link.coverSeen = new Map([[ids.P, sim.clock]]);
		link.ableSeen = new Map([[ids.G || 77, sim.clock]]);
	};
	assert.equal(keeps(full, SPARE_MS - 1, {change: had}), true);
	assert.equal(keeps(full, SPARE_MS, {change: had}), false);
	assert.equal(keeps(none, SPARE_MS - 1, {change: had}), true, 'nobody there converts now');
	// A room that is in H.264 turns back only once nobody is left out.
	const after = (tree) => {
		const got = covered(tree, {change: ({link}) => { link.absorb = false; }}).got.absorb;
		links.clear();
		return got;
	};
	assert.equal(after(place), false);
	assert.equal(after({G: {gpu: GPU, under: {Q: plain}}}), true);
	assert.equal(after({A: {}}), false, 'nor before anyone can convert');
	assert.equal(after({G: {gpu: GPU, weak: true, under: {Q: plain}}}), true, 'a weak one still counts');
});

test('a request for H.264 that no report explains ends it too', () => {
	const G = {gpu: GPU}, asks = {A: {asks: 2}, G};
	const room = covered(asks, {change: ({link}) => { link.absorb = true; }});
	assert.equal(room.link.looseAt, sim.clock);
	const since = room.link.looseAt;
	assert.equal(again(room, GRACE_MS - 1).got.absorb, true);
	assert.equal(room.link.looseAt, since, 'counted from the first');
	assert.equal(again(room, 1).got.absorb, false);
	// Someone under it who needs that explains it.
	const told = covered({A: {asks: 2, under: {Q: plain}}, G});
	assert.equal(told.link.looseAt, 0);
	// Nobody else's need does.
	assert.ok(covered({A: {asks: 2}, B: {asks: 2, under: {Q: plain}}, G}).link.looseAt);
	// One with a converter for it is no longer open, so its own request says someone else is.
	const by = {A: {gpu: GPU, asks: 2, under: {Q: plain}}};
	assert.ok(covered(by).link.looseAt);
	// While the share has left the codec by itself converters pass such requests on, and for a
	// moment after.
	const paused = covered(by, {plan: {strong: false, codec: 'avc1'},
		change: ({link}) => { link.strongWas = {codec: AV1, at: sim.clock}; }});
	assert.equal(paused.link.looseAt, 0);
	const fits = covered({A: {asks: 2}, G}, {plan: {strong: false, codec: 'avc1'},
		change: ({link}) => { link.strongWas = {codec: AV1, at: sim.clock}; }});
	assert.ok(fits.link.looseAt, 'which no viewer that takes the codec explains');
	paused.link.plan.strong = true;
	paused.link.plan.codec = 'av01';
	again(paused, GRACE_MS - 1);
	assert.equal(paused.link.looseAt, 0);
	again(paused, 1);
	assert.equal(paused.link.looseAt, sim.clock);
});

test('a share with no strong codec has nothing to cover', () => {
	const link = (options, change) => covered({P, G: {gpu: GPU}}, {...options, change});
	const {got, link: one} = link({strong: false}, ({link: made}) => {
		Object.assign(made, {needAt: new Map([[1, 1]]), looseAt: 5, coverSeen: new Map([[1, 1]]),
			ableSeen: new Map([[2, 1]])});
	});
	assert.deepEqual([got.absorb, got.move, got.covered, got.waiting.size], [false, null, [], 0]);
	assert.deepEqual([one.needAt, one.looseAt, one.coverSeen, one.ableSeen], [null, 0, null, null]);
	// Until its worker has said what it makes, one meant to have one is taken to.
	const early = (options) => link(options, ({link: made}) => { made.plan = null; }).got.absorb;
	assert.equal(early({}), true);
	assert.equal(early({strong: false}), false);
	assert.equal(link({plan: {strong: false, codec: 'avc1'}}).got.absorb, false, 'it left it a while ago');
});

test('a cover move a second, who has waited longest first, and each viewer every five', () => {
	const two = {P, Q: {...P}, G: {...still, takes: true, gpu: GPU}};
	const room = covered(two, {change: ({link, ids}) => {
		link.needAt = new Map([[ids.P, sim.clock - 5], [ids.Q, sim.clock - 10]]);
	}});
	assert.deepEqual(room.move, ['Q', 'G']);
	assert.equal(room.link.coveredAt, sim.clock);
	assert.equal(room.link.coverAt.get(room.ids.Q), sim.clock);
	assert.equal(again(room, COVER_GAP_MS - 1).move, null);
	assert.deepEqual(again(room, 1).move, ['P', 'G']);
	assert.equal(again(room, COVER_RETRY_MS - COVER_GAP_MS - 1).move, null);
	assert.deepEqual(again(room, 1).move, ['Q', 'G'], 'five seconds after its last');
	// One whose need is over starts anew.
	const node = room.nodes.get(room.ids.P);
	node.takes = AV1;
	again(room, 1);
	assert.ok(!room.link.needAt.has(room.ids.P));
	assert.ok(room.link.needAt.has(room.ids.Q));
	// Making room is one move in COVER_MS.
	const full = {P, G: {...still, gpu: GPU, under: {X: watches, Y: watches}}, C: {...still, takes: true}};
	const making = covered(full);
	assert.equal(making.link.roomAt, sim.clock);
	const [first] = making.move;
	assert.equal(again(making, COVER_MS - 1).move, null);
	assert.deepEqual(again(making, 1).move, [first === 'X' ? 'Y' : 'X', 'C']);
	// One that cannot be moved is not.
	assert.equal(covered({P: {...P, without: DIRECT_MOVE}, G: {gpu: GPU}}).move, null);
	assert.deepEqual(covered({A: {under: {P: {...watches, ...plain}}}, G: {gpu: GPU}}).move, ['P', 'G']);
	assert.equal(covered({A: {under: {P: {...watches, ...plain, without: MOVABLE}}}, G: {gpu: GPU}}).move, null);
	// Nobody needs covering in a branch without the large picture.
	const quiet = covered({P: {...P, ...small, asks: 0}, G: {gpu: GPU}});
	assert.equal(quiet.move, null);
	assert.equal(quiet.link.needAt.size, 0);
});

test('the moves for when nothing else is due', () => {
	const late = (tree, expected, options, why) => bothWays(lately, tree, expected, options, why);
	// One in a branch with the small picture that would be left out if it took the large one.
	const T = {...still, ...small, under: {P: {...watches, ...plain, ...small}}};
	late({T, G: {...still, takes: true, gpu: GPU}}, ['P', 'G'], {}, 'before it is needed');
	for (const [change, expected] of [[{moved: STAY_MS - 1}, null], [{since: SETTLE_MS - 1}, null],
		[{since: SETTLE_MS}, ['P', 'G']], [{without: MOVABLE}, null]]) {
		late({T: {...T, under: {P: {...T.under.P, ...change}}}, G: {...still, takes: true, gpu: GPU}},
			expected, {}, JSON.stringify(change));
	}
	// Not twice within the time a viewer has to follow.
	const room = covered({T, G: {...still, takes: true, gpu: GPU}});
	assert.deepEqual(room.said(room.got.late(() => false)), ['P', 'G']);
	assert.equal(room.got.late(() => false), null);
	assert.equal(again(room, COVER_RETRY_MS - 1).got.late(() => false), null);
	assert.deepEqual(room.said(again(room, 1).got.late(() => false)), ['P', 'G']);
});

test('a viewer that keeps another in a conversion goes elsewhere for it', () => {
	const late = (tree, expected, options, why) => bothWays(lately, tree, expected, options, why);
	// Q needs H.264 and passes it to A, who does not, and has R under it who does.
	const at = (R, rest) => ({G: {...still, takes: true, gpu: GPU, under: {Q: {...still, ...plain, under: {A: {...still,
		under: {R: {...watches, ...plain, ...R}}}}}}}, B: still, ...rest});
	late(at({}, {}), ['R', 'G'], {}, 'to the converter itself');
	const full = (R, rest) => {
		const tree = at(R, rest);
		tree.G.under.Y = {...still, ...plain};
		tree.G.takes = false;
		return tree;
	};
	late(full({}, {C: still}), null, {}, 'with nowhere to go, nowhere');
	late(full({}, {C: {...still, takes: true, gpu: GPU, busy: true}}), ['R', 'C'], {}, 'or to another');
	late(at({since: SETTLE_MS - 1}, {}), null, {}, 'once reported for a while');
	// Never to a place that keeps someone else so, nor to one still under A.
	const other = full({}, {C: {...still, gpu: GPU, under: {S: {...still, ...plain, under: {D: {...still,
		takes: true}}}}}});
	late(other, null, {}, 'nor for another');
	const kid = full({}, {C: still});
	kid.G.under.Q.under.A.under.Z = {...still, ...plain, takes: true};
	late(kid, null, {}, 'nor under A');
	// One that takes the stream as sent keeps nobody in anything.
	const fits = full({plays: AV1 | HEVC}, {C: {...still, gpu: GPU,
		under: {S: {...still, ...plain, takes: true}}}});
	late(fits, null, {}, 'one that needs no conversion');
	// Room is made for it as for any other.
	const room = full({}, {C: {...still, gpu: GPU, under: {X: watches, V: still}},
		D: {...still, takes: true}});
	late(room, ['X', 'D'], {}, 'someone makes room');
});

test('a viewer in H.264 that takes HEVC goes where it gets that, if nobody pays for it', () => {
	const late = (tree, expected, why) => bothWays(lately, tree, expected, {}, why);
	const at = (P1, rest) => ({G: {...still, gpu: GPU, under: {P: {...watches, ...hevc, ...P1}}}, B: still,
		C: still, ...rest});
	const H = {...still, takes: true, gpu: GPU_HEVC};
	late(at({}, {C: H}), ['P', 'C'], 'to a GPU that makes HEVC');
	late(at({}, {C: {...H, gpu: GPU}}), null, 'not to another that does not');
	late(at(plain, {C: H}), null, 'nor one that takes no HEVC');
	late(at({under: {Q: {...still, ...plain}}}, {C: H}), null, 'or passes it to one that does not');
	late(at({moved: 1}, {C: H}), null, 'nor one just moved');
	// A conversion in H.264 for others is not turned to HEVC for it.
	late(at({}, {C: {...H, under: {S: {...still, ...plain}}}}), null, 'nor to one making H.264');
	late(at({}, {C: {...H, under: {S: {...still, ...hevc}}}}), ['P', 'C'], 'but to one making HEVC');
});

test('a GPU with other work hands its viewers to one with less, all of them or none', () => {
	const at = (G1, H, rest = {}) => ({G: {...still, gpu: GPU, work: HD60, busy: true, under: {Q: {...watches,
		...plain}}, ...G1}, H: {...still, takes: true, gpu: GPU, ...H}, ...rest});
	const late = (tree, expected, options, why) => bothWays(lately, tree, expected, options, why);
	late(at({}, {}), ['Q', 'H'], {}, 'to an idle one');
	late(at({}, {work: HD60}), null, {}, 'not to one as busy');
	late(at({work: 0}, {}), null, {}, 'nor off one with nothing else to do');
	late(at({busy: false}, {}), null, {}, 'nor before its report says it converts');
	late(at({}, {}), null, {bars: () => true}, 'nor where the plan has something against the place');
	late(at({}, {}), null, {other: {H: 9}}, 'nor to one with too much to send over all screens');
	const pair = {Q: {...watches, ...plain}, R: {...still, ...plain}};
	late(at({under: pair}, {}), ['Q', 'H'], {}, 'two, where both fit');
	late(at({under: pair}, {under: {X: still}}), null, {}, 'not where one does');
	late(at({under: pair}, {upload: holds(2 * 6.16)}), ['Q', 'H'], {}, 'and its upload holds both');
	late(at({under: pair}, {upload: holds(2 * 6.16 - 0.01)}), null, {}, 'not one alone');
	// One that is on its way there already is counted there.
	const half = (from) => at({under: {...pair, R: {...still, ...plain, moved: 100}}},
		{named: ['R']}, {}, from);
	const cameFrom = (name) => ({link, ids}) => {
		link.cameFrom = new Map([[ids.R, {from: name ? ids[name] : 0, above: 0, at: sim.clock}]]);
	};
	late(half(), ['Q', 'H'], {change: cameFrom('G')}, 'the second of the two');
	late(half(), null, {change: cameFrom('H')}, 'one that came to G meanwhile stays to count');
	late(half(), null, {}, 'as one of which nothing is known');
	// Only a viewer straight under the converter is sent: the rest go with it.
	late(at({under: {Q: {...still, ...plain, under: {S: {...watches, ...plain}}}}}, {}), null, {}, 'not S');
	// HEVC is not given up for it.
	late(at({gpu: GPU_HEVC, under: {Q: {...watches, ...hevc}}}, {}), null, {}, 'nor for H.264');
	late(at({gpu: GPU_HEVC, under: {Q: {...watches, ...hevc}}}, {gpu: GPU_HEVC}), ['Q', 'H'], {}, 'for HEVC');
	// One that converts this screen already takes on nothing, so it may be as busy.
	late(at({}, {work: HD60, busy: true}), ['Q', 'H'], {}, 'to one that runs the same');
});

test('a joiner that needs covering is named the best place but the one it just left', () => {
	const join = (tree, who, takes = 0, change = null) => {
		const {link, ids, now} = planned(tree, {strong: true});
		if (change) change(link, ids);
		const view = coverView(link, now), id = coverJoin(view, ids[who] || 999, takes);
		const found = Object.keys(ids).find((name) => ids[name] === id) || id;
		const works = [...(link.makes || new Map()).values()].map(({work}) => work);
		links.clear();
		return [found, works];
	};
	assert.deepEqual(join({G: {gpu: GPU}, A: {}}), ['G', [HD60]], 'its GPU counts as at work from now');
	assert.deepEqual(join({A: {}}), [0, []]);
	assert.deepEqual(join({G: {gpu: GPU, under: {P: plain}}, H: {gpu: GPU, work: HD60}}, 'P')[0], 'H');
	assert.deepEqual(join({G: {gpu: GPU, under: {P: plain}}}, 'P')[0], 0);
	assert.deepEqual(join({G: {gpu: GPU, under: {P: plain}}})[0], 'G', 'someone else');
	// It brings its viewers: for a stranger nobody, one level on the tree as it is.
	const deep = {A: {...watches, under: {B: {...watches, under: {C: {...watches, under: {G: {gpu: GPU}}}}}}}};
	assert.deepEqual(join(deep)[0], 'G');
	assert.deepEqual(join({A: {...watches, under: {B: {...watches, under: {C: {...watches,
		under: {D: {...watches, under: {G: {gpu: GPU}}}}}}}}}})[0], 0);
	assert.deepEqual(join({...deep, P: {...P, under: {Q: plain}}}, 'P')[0], 0);
	// A stranger that takes HEVC gets it where it is made.
	assert.deepEqual(join({G: {gpu: GPU}, H: {gpu: GPU_HEVC, work: HD60}}, '', HEVC)[0], 'H');
	assert.deepEqual(join({G: {gpu: GPU}, H: {gpu: GPU_HEVC, work: HD60}}, '', 0)[0], 'G');
	// And is taken to want the small picture first: that is what the place must hold.
	assert.deepEqual(join({G: {...small, gpu: GPU, upload: 2.7 * MBIT}})[0], 'G');
	assert.deepEqual(join({G: {...small, gpu: GPU, upload: 2.4 * MBIT}})[0], 0);
	// Beside whom it converts for already, at twice the bits of the stream as sent.
	const runs = (upload) => ({G: {gpu: GPU, upload: upload * MBIT, under: {Q: {...watches, ...plain}}}});
	assert.deepEqual(join(runs(16))[0], 'G');
	assert.deepEqual(join(runs(15))[0], 0);
});

test('a joiner with no converter left waits beside whoever does already', () => {
	const T = {...plain, asks: 2};
	const beside1 = (tree, {who = '', had = ['T', 'U'], turned = null} = {}) => {
		const {link, ids, now} = planned(tree, {strong: true});
		Object.assign(link, {coverSeen: new Map(had.map((name) => [ids[name], now])),
			ableSeen: new Map([[77, now]])});
		if (turned) turned(link, ids);
		const id = waitJoin(coverView(link, now), ids[who] || 999);
		links.clear();
		return Object.keys(ids).find((name) => ids[name] === id) || id;
	};
	const both = (tree, expected, options, why) => bothWays(beside1, tree, expected, options, why);
	both({T, A: {}}, 'T', {}, 'under it');
	both({T, A: {}}, 0, {had: []}, 'not where nobody waits');
	both({T: {...T, plays: AV1, asks: 1}, A: {}}, 0, {}, 'nor under one that has its picture');
	both({T: {...T, ...watches}}, 0, {}, 'with room');
	both({T: {...T, named: [901, 902]}}, 0, {}, 'counting those on their way');
	both({T: {...T, weak: true}}, 0, {}, 'not a weak one');
	both({T: {...T, ...watches, under: {V: plain}}}, 'V', {}, 'or under one of its viewers');
	both({T: {...T, ...watches, under: {V: {...plain, under: {X: plain}}}}, U: {...T, ...watches,
		under: {W: plain}}}, 'W', {}, 'the least loaded');
	both({T: {...T, ...watches, under: {V: plain}}, U: {...T, under: {X: {...watches, ...plain}}}}, 'U', {},
		'the shallowest');
	both({T: {...T, turn: 1}, U: {...T, turn: 2}}, 'U', {}, 'the longest since it was named');
	both({T: {...T, under: {P: plain}}}, 0, {who: 'P'}, 'not where it was');
	both({T: {...T, under: {P: plain}}, U: {...T, ...watches, under: {V: {...watches, ...plain,
		under: {W: plain}}}}}, 'W', {who: 'P'}, 'anywhere else');
	both({P: {...T, under: {V: plain}}, U: T}, 'U', {who: 'P', had: ['P', 'U']}, 'not under itself');
	const line = (last) => ({T: {...T, ...watches, under: {A: {...watches, ...plain, under: {B: {...watches,
		...plain, under: last}}}}}});
	both(line({C: plain}), 'C', {}, 'on the last level but one');
	both(line({C: {...watches, ...plain, under: {D: plain}}}), 0, {}, 'not past the last');
	both({...line({C: plain}), P: {...P, under: {Q: {...watches, ...plain}}}}, 0, {who: 'P'}, 'with its own');
	both({T: {...T, upload: 2.7 * MBIT}}, 'T', {}, 'an upload that holds one small picture');
	both({T: {...T, upload: 2.4 * MBIT}}, 0, {}, 'or does not');
	both({T: {...T, upload: 5.3 * MBIT, under: {V: {...watches, ...plain}}}}, 'T', {}, 'two');
	both({T: {...T, upload: 5 * MBIT, under: {V: {...watches, ...plain}}}}, 0, {}, 'or does not hold two');
});

test('while someone may yet turn out to convert, a joiner waits for that', () => {
	const {awaits} = cover;
	const at = (tree, change = () => {}, codec = AV1) => {
		const {link, ids} = planned(tree, {strong: true});
		change(link, ids);
		const got = awaits(link, codec, 999);
		links.clear();
		return got;
	};
	const mute = {reports: false};
	assert.equal(at({A: mute}), true);
	assert.equal(at({A: {}}), false, 'it has said it does not');
	assert.equal(at({A: mute}, (link) => { link.tree = false; }), false, 'no reports, no converters');
	assert.equal(at({A: mute}, (link, ids) => { link.peers.get(ids.A).demoted = true; }), false);
	const cannot = (link, ids) => link.cannot.set(ids.A, AV1);
	assert.equal(at({A: mute}, cannot), false, 'its browser cannot even play the codec');
	assert.equal(at({A: mute}, cannot, HEVC), true);
	// Or someone who has yet to ask, while nobody served may play it.
	const here = (...list) => (link, ids) => {
		cannot(link, ids);
		link.here = new Set(list);
	};
	assert.equal(at({A: mute}, here(999, 55)), true);
	assert.equal(at({A: mute}, here(999)), false, 'not the joiner itself');
	assert.equal(at({A: mute}, (link, ids) => { here(999, 55)(link, ids); link.cannot.set(55, AV1); }), false);
	assert.equal(at({A: {}}, (link) => { link.here = new Set([55]); }), false);
	assert.equal(at({}, (link) => { link.here = new Set([55]); }), true);
	assert.equal(at({}, (link) => { link.cannot = undefined; link.here = new Set([55]); }), true);
});

// A share at 1440p, with S a stick, which plays nothing over 1080p, as the sharer's own viewer.
const LARGE = {width: 2560, height: 1440, rung: 0};
const PLAIN = {...LARGE, strong: false};
const SIZES = {gpu: GPU_SIZES}, stick = {...watches, stick: true};

test('what reaches a stick, and whoever shares a converter with it', () => {
	const read = (tree, options) => {
		const {nodes, ids} = covered(tree, options);
		const found = Object.fromEntries(Object.entries(ids).map(([name, id]) => {
			const {fed, by, open} = nodes.get(id);
			return [name, [{[AV1]: 'AV1', [HEVC]: 'HEVC', [H264]: 'H.264'}[formFamily(fed)],
				isLarge(fed) ? '1440p' : '1080p', by ? 'converted' : '', open ? 'open' : '']
				.filter(Boolean).join(' ')];
		}));
		links.clear();
		return found;
	};
	assert.deepEqual(read({G: {...SIZES, under: {S: stick, A: watches}}, B: {under: {T: stick}}},
		LARGE), {G: 'AV1 1440p', S: 'AV1 1080p converted', A: 'AV1 1440p', B: 'AV1 1440p',
		T: 'AV1 1440p open'});
	assert.deepEqual(read({G: {...SIZES, under: {S: stick, Q: plain}}}, LARGE),
		{G: 'AV1 1440p', S: 'H.264 1080p converted', Q: 'H.264 1080p converted'},
		'one stream for both');
	// In H.264 too, where nobody else needs anything converted.
	assert.deepEqual(read({G: {...SIZES, under: {S: stick, Q: plain}}}, PLAIN),
		{G: 'H.264 1440p', S: 'AV1 1080p converted', Q: 'H.264 1440p'});
	// A converter answers for the sticks under it, and a page from before sizes does not.
	assert.deepEqual(read({G: {...SIZES, under: {H: {...SIZES, under: {S: stick}}}}}, LARGE).H,
		'AV1 1440p');
	const older = {gpu: {...GPU_SIZES, shrinks: false}};
	assert.deepEqual(read({G: {...SIZES, under: {H: {...older, under: {S: stick}}}}}, LARGE),
		{G: 'AV1 1440p', H: 'AV1 1080p converted', S: 'AV1 1080p converted'});
	assert.deepEqual(read({G: {under: {S: stick}}}, {}), {G: 'AV1 1080p', S: 'AV1 1080p'},
		'a share of 1080p is for everyone');
});

test('where a stick is covered, and where others keep their 1440p', () => {
	const Q = {...watches, ...plain};
	// An idle GPU before one whose viewer would lose its larger picture to the stick.
	bothWays(places, {S: stick, G: {...SIZES, under: {Q}}, H: {...SIZES, work: HD60}}, ['H', 'G'],
		{...LARGE, who: 'S'}, 'nobody else pays');
	// One that needs H.264 goes where it gets it at 1440p, though that starts a conversion.
	bothWays(places, {P, G: {...SIZES, under: {S: {...stick, plays: 0}}}, H: {...SIZES, work: HD60}},
		['H', 'G'], LARGE, 'the larger picture');
	bothWays(places, {S: stick, G: {...SIZES}, K: {gpu: {...GPU_SIZES, shrinks: false}}}, ['G'],
		{...LARGE, who: 'S'}, 'only a page that makes pictures smaller');
	bothWays(places, {S: stick, G: {...SIZES}, K: {gpu: {...GPU_SIZES, dec: AV1}}}, ['G'],
		{...PLAIN, who: 'S'}, 'and decodes the codec the share is in');
});

test('a stick is moved under a converter, and never off one', () => {
	assert.deepEqual(covered({S: stick, G: SIZES}, LARGE).move, ['S', 'G']);
	assert.deepEqual(covered({S: stick, G: SIZES}, PLAIN).move, ['S', 'G'], 'in H.264 as well');
	const {got, nodes, ids} = covered({G: {...SIZES, under: {S: stick, A: watches}}, B: {},
		H: SIZES}, PLAIN);
	const veto = (name, target) => got.veto(nodes.get(ids[name]), target && nodes.get(ids[target]));
	assert.deepEqual([veto('S', 'B'), veto('S', null), veto('A', 'B')], [true, true, false]);
	assert.equal(got.fits, true);
});

test('a viewer whose picture shrank for a stick goes where it gets the larger one', () => {
	const Q = {...watches, ...plain}, S = {...stick, plays: 0};
	assert.deepEqual(lately({G: {...SIZES, under: {S, Q}}, H: SIZES}, LARGE), ['Q', 'H']);
	assert.equal(lately({G: {...SIZES, under: {S, Q}}, H: {gpu: GPU}}, LARGE), null,
		'not to one that encodes no 1440p');
	assert.equal(lately({G: {...SIZES, under: {S, Q: {...Q, moved: 1}}}, H: SIZES}, LARGE), null);
});

test('a stick nobody covers keeps the share in its codec: only its size gives way', () => {
	const room = covered({S: stick, A: watches}, LARGE);
	assert.equal(room.got.fits, false, 'nobody converts');
	const full = {...SIZES, under: {X: {...watches, without: MOVABLE}, Y: {...watches,
		without: MOVABLE}}};
	const late = covered({S: stick, G: full, Q: {...SIZES, takes: false, under: {
		R: {...watches, ...plain}}}}, LARGE);
	assert.deepEqual([late.got.absorb, late.got.fits], [true, true]);
	again(late, GRACE_MS);
	assert.deepEqual([late.got.absorb, late.got.fits], [true, false]);
});
