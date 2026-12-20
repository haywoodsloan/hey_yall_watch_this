// Viewers reached through the TURN server (direct.js's `heard` and TURNED, peers.js's `relayed`):
// the sharer's page keeps the report of one whose stream comes through TURN, from a source whose
// own does not, without TAKES, so that nobody is put under it but as a last resort; and a watch
// says in its own report that its source reaches it through a relay.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

const clock = 100000;
performance.now = () => clock;

const direct = await import('../../../web/js/engine/direct.js');
const peers = await import('../../../web/js/engine/peers.js');
const {links} = await import('../../../web/js/engine/state.js');

const {BALANCE, MOVES, MOVABLE, OWN_FULL, SAID, TAKES, TREE, TREE_ENTRY, TURNED, heard} = direct;
const CONVERTS = 32;

afterEach(() => {
	peers.reset();
	links.clear();
});

const sharer = (more = {}) => ({role: 'share', voice: false, ...more});
// A report entry as `readTree` stores it: id, parent, children, flags, then the wide bytes.
const entry = (id, parent, flags, more = SAID) => [id, parent, 0, flags, more, 0, 0, 0, 0, 0];
const copy = (tree) => tree.map((one) => [...one]);
const takes = (tree) => tree.map((one) => !!(one[3] & TAKES));

test('the sharer keeps a TURN-reached direct viewer\'s report without TAKES', () => {
	peers.sawRoute(5, true);
	peers.sawRoute(6, false);
	const peer = {id: 5}, tree = [entry(5, 0, TAKES | OWN_FULL | MOVABLE)], was = copy(tree);
	const kept = heard(sharer(), peer, tree);
	assert.notEqual(kept, tree, 'a copy');
	assert.equal(kept[0][3], OWN_FULL | MOVABLE);
	assert.deepEqual([...peer.costly], [5]);
	assert.deepEqual(tree, was, 'the report given is unchanged');
	// One that takes nobody anyway is left as it came.
	const idle = {id: 5}, none = [entry(5, 0, MOVABLE)];
	assert.equal(heard(sharer(), idle, none), none);
	assert.equal(idle.costly, null);
	// Nor is one reached directly.
	const near = {id: 6}, open = [entry(6, 0, TAKES)];
	assert.equal(heard(sharer(), near, open), open);
	assert.equal(near.costly, null);
});

test('a sharer that reaches nobody directly keeps every report as it came', () => {
	peers.sawRoute(5, true);
	peers.sawRoute(6, true);
	const peer = {id: 5, costly: new Set([9])}, tree = [entry(5, 0, TAKES)];
	assert.equal(heard(sharer(), peer, tree), tree);
	assert.equal(peer.costly, null);
	// Nothing seen yet says nothing either.
	peers.reset();
	assert.equal(heard(sharer(), peer, tree), tree);
	assert.equal(direct.turned(sharer(), peer), false);
});

test('a viewer further down is costly by its own word, unless its source is reached so too', () => {
	peers.sawRoute(6, false);
	const report = () => [entry(5, 0, TAKES), entry(7, 5, TAKES, SAID | TURNED),
		entry(8, 7, TAKES, SAID | TURNED)];
	// Under a direct viewer the sharer reaches without a relay: the child is costly, and its own
	// viewer, whose route may be the child's doing, is not.
	peers.sawRoute(5, false);
	const near = {id: 5}, kept = heard(sharer(), near, report());
	assert.deepEqual(takes(kept), [true, false, true]);
	assert.deepEqual([...near.costly], [7]);
	// Under one reached through TURN itself: that one is costly, its child is not.
	peers.sawRoute(5, true);
	const far = {id: 5}, then = heard(sharer(), far, report());
	assert.deepEqual(takes(then), [false, true, true]);
	assert.deepEqual([...far.costly], [5]);
});

test('a report without the wide bytes, and a voice\'s report, are kept as they came', () => {
	peers.sawRoute(5, false);
	peers.sawRoute(6, false);
	// A narrow report (TREE) stores its wide bytes as zeros: nobody says TURNED.
	const narrow = [entry(5, 0, TAKES, 0), entry(7, 5, TAKES, 0)];
	const peer = {id: 5};
	assert.equal(heard(sharer(), peer, narrow), narrow);
	assert.equal(peer.costly, null);
	// A voice's listeners, and a watch's own viewers, are never planned by it.
	peers.sawRoute(5, true);
	const tree = [entry(5, 0, TAKES), entry(7, 5, TAKES, SAID | TURNED)];
	const listener = {id: 5};
	assert.equal(heard(sharer({voice: true}), listener, tree), tree);
	assert.equal(listener.costly, null);
	assert.equal(direct.turned(sharer({voice: true}), listener), false);
	assert.equal(heard({role: 'watch'}, listener, tree), tree);
	assert.equal(direct.turned(sharer(), listener), true);
});

// A live direct watch that takes viewers, of the source member 3, its source offering `caps`.
const watch = (caps) => {
	const made = {id: 40, role: 'watch', direct: true, tree: true, state: 'live', form: 1,
		peers: new Map(), refused: new Map(), outbox: [], upstream: 1, layer: 1,
		layers: [direct.layerState(), direct.layerState(), direct.layerState()], directBytes: 0,
		bytes: 0, reached: true, heardAt: clock, caps, leaf: false, sharer: 3};
	links.set(made.id, made);
	return made;
};

test('a watch says its source reaches it through a relay', () => {
	const link = watch(BALANCE | MOVES | CONVERTS), source = {id: 77, caps: link.caps};
	const own = () => direct.readTree(source, direct.treeBytes(link))[0][4];
	assert.equal(own() & TURNED, 0, 'nothing seen yet');
	peers.sawRoute(3, false);
	assert.equal(own() & TURNED, 0);
	peers.sawRoute(3, true);
	assert.equal(own() & TURNED, TURNED, 'and the bit is read back');
	peers.sawRoute(3, false);
	assert.equal(own() & TURNED, 0);
	// To a source without CONVERTS the report is what it always was.
	const older = watch(BALANCE | MOVES);
	peers.sawRoute(3, null);
	const before = [...direct.treeBytes(older)];
	peers.sawRoute(3, true);
	assert.deepEqual([...direct.treeBytes(older)], before);
	assert.equal(before[1], TREE);
	assert.equal(before.length, 4 + TREE_ENTRY);
});
