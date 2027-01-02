// Which key a sharer seals with as the room's keys change (`keyTurn` in engine/seal.js), for
// screens and voices alike: never one its viewers may not hold yet. And how long a viewer opens
// what is sealed with a key the room let go, which its sharer may not have heard yet.

import {strict as assert} from 'node:assert';
import {test} from 'node:test';

import {LINGER_MS, SWITCH_MS, keyTurn, sealKit} from '../../../web/js/engine/seal.js';

const key = (id) => [id, Buffer.alloc(32, id).toString('base64')];
const turned = (t) => {
	t.mock.timers.enable({apis: ['setTimeout']});
	const used = [];
	const turn = keyTurn(sealKit(), () => used.push(turn.using));
	return {turn, used, wait: (ms) => t.mock.timers.tick(ms)};
};

test('the first key seals at once, and a newer one once everyone has had time to get it', (t) => {
	const {turn, used, wait} = turned(t);
	assert.equal(turn.using, 0);
	turn.take([key(1)], 1);
	assert.equal(turn.using, 1);
	turn.take([key(1), key(2)], 2);
	wait(SWITCH_MS - 1);
	assert.equal(turn.using, 1);
	wait(1);
	assert.equal(turn.using, 2);
	assert.deepEqual(used, [1, 2]);
});

test('the same keys again do not start the wait over', (t) => {
	const {turn, wait} = turned(t);
	turn.take([key(1)], 1);
	turn.take([key(1), key(2)], 2);
	wait(1000);
	turn.take([key(1), key(2)], 2);
	wait(SWITCH_MS - 1000);
	assert.equal(turn.using, 2);
});

test('people leaving together: the oldest key kept seals until the newest may', (t) => {
	const {turn, used, wait} = turned(t);
	turn.take([key(1)], 1);
	turn.take([key(1), key(2)], 2);
	wait(300);
	turn.take([key(1), key(2), key(3)], 3);
	wait(300);
	// The key in use is gone from the three kept.
	turn.take([key(2), key(3), key(4)], 4);
	assert.equal(turn.using, 2);
	wait(SWITCH_MS);
	assert.equal(turn.using, 4);
	assert.deepEqual(used, [1, 2, 4]);
});

test('a share that starts as the keys change seals with the oldest until the newest may', (t) => {
	const {turn, used, wait} = turned(t);
	turn.take([key(1), key(2), key(3)], 3, true);
	assert.equal(turn.using, 1);
	wait(SWITCH_MS);
	assert.equal(turn.using, 3);
	assert.deepEqual(used, [1, 3]);
});

test('a new room\'s only key seals at once, however fresh', (t) => {
	const {turn} = turned(t);
	turn.take([key(1)], 1, true);
	assert.equal(turn.using, 1);
});

test('a room started over with one new key seals with it at once', (t) => {
	const {turn} = turned(t);
	turn.take([key(1)], 1);
	turn.take([key(5)], 5);
	assert.equal(turn.using, 5);
});

test('going back to the key in use ends the wait, a key not in the list is not taken, and a '
	+ 'share that ended changes nothing more', (t) => {
	const {turn, wait} = turned(t);
	turn.take([key(1)], 1);
	turn.take([key(1), key(2)], 2);
	turn.take([key(1), key(2)], 1);
	wait(SWITCH_MS);
	assert.equal(turn.using, 1);
	turn.take([key(1), key(2)], 9);
	wait(SWITCH_MS);
	assert.equal(turn.using, 1);
	turn.take([key(1), key(2)], 2);
	turn.stop();
	wait(SWITCH_MS);
	assert.equal(turn.using, 1);
});

test('a watch opens what is sealed with a key the room let go for a while, a sharer never seals '
	+ 'with one', async () => {
	let now = 0;
	const aad = new Uint8Array([2, 4, 0]), plain = Uint8Array.of(1, 2, 3);
	const sharer = sealKit(), watch = sealKit(LINGER_MS, () => now);
	sharer.set([key(1)]);
	watch.set([key(1)]);
	const body = await sharer.seal(1, aad, plain);
	// The watch hears first that the room let the key go.
	watch.set([key(2)]);
	now = LINGER_MS / 2;
	watch.set([key(2), key(3)]);
	now = LINGER_MS - 1;
	assert.ok(watch.has(1));
	assert.deepEqual(await watch.open(body, aad), plain);
	now = LINGER_MS;
	assert.ok(!watch.has(1));
	assert.equal(await watch.open(body, aad), null);
	assert.ok(watch.has(2) && watch.has(3));
	sharer.set([key(2)]);
	assert.ok(!sharer.has(1));
	assert.equal(await sharer.seal(1, aad, plain), null);
});

test('a key the room takes back counts as before, and another key under its number does not open '
	+ 'the old one', async () => {
	let now = 0;
	const aad = new Uint8Array([2, 4, 0]), plain = Uint8Array.of(1, 2, 3);
	const watch = sealKit(LINGER_MS, () => now);
	watch.set([key(1)]);
	const body = await watch.seal(1, aad, plain);
	watch.set([key(2)]);
	watch.set([key(1), key(2)]);
	now = LINGER_MS * 2;
	assert.deepEqual(await watch.open(body, aad), plain);
	watch.set([[1, key(9)[1]]]);
	assert.equal(await watch.open(body, aad), null);
});

// A password set, changed, or removed is a new list: `cut`, the fourth value, says which.
test('a new list of secrets seals with its new key at once, and with nothing before that', async (t) => {
	t.mock.timers.enable({apis: ['setTimeout']});
	const kit = sealKit(), turn = keyTurn(kit);
	const aad = new Uint8Array([2]), plain = new Uint8Array([1]);
	turn.take([key(1)], 1, false, 1);
	turn.take([], 0, false, 2);
	assert.equal(await kit.seal(turn.using, aad, plain), null);
	turn.take([key(5)], 5, false, 2);
	assert.equal(turn.using, 5);
});

test('a watch opens nothing from before a new list, and still lingers over one who left', async () => {
	const sharer = sealKit(), watch = sealKit(LINGER_MS);
	const aad = new Uint8Array([2]);
	sharer.set([key(1)]);
	const body = await sharer.seal(1, aad, new Uint8Array([9]));
	watch.set([key(1)], 1);
	watch.set([key(2)], 1);
	assert.ok(await watch.open(body, aad), 'someone left: the sharer may not have heard yet');
	watch.set([key(3)], 2);
	assert.equal(await watch.open(body, aad), null);
	assert.ok(!watch.has(1) && !watch.has(2) && watch.has(3));
});
