// How much a page's GPU has to do (gpu.js): what each kind of link counts as, whose conversion
// comes on top of whose, the four bits a report has for it, and when moving a conversion to
// another GPU is worth the interruption.

import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

const {
	RELIEF, WORN_MS, elsewhere, pack, relieves, rested, rungWork, unpack, wore,
} = await import('../../../web/js/engine/gpu.js');
const {RUNGS, WORLD_TOP} = await import('../../../web/js/engine/ladder.js');
const {links} = await import('../../../web/js/engine/state.js');

afterEach(() => {
	links.clear();
	rested();
});

const at = (id) => RUNGS.findIndex((rung) => rung.id === id);
const HD60 = rungWork(at('1080p60')), HD30 = rungWork(at('1080p30')), WORLD = rungWork(WORLD_TOP);
const conv = (id) => {
	const {width, height, framerate} = RUNGS[at(id)];
	return {rung: at(id), width, height, framerate};
};
let ids = 1;
const add = (more) => {
	const link = {id: ids++, conv: null, ...more};
	links.set(link.id, link);
	return link;
};
const watch = (more = {}) => add({role: 'watch', ...more});
const share = (id, more = {}) => add({role: 'share', plan: {...RUNGS[at(id)], alias: false}, ...more});

test('work is pixels encoded a second', () => {
	assert.equal(HD60, 1920 * 1080 * 60);
	assert.equal(HD60, 2 * HD30);
});

test('a page\'s own screen counts, both its layers, and a voice or another watch does not', () => {
	const one = watch();
	watch();
	add({role: 'share', voice: true});
	assert.equal(elsewhere(one), 0);
	const screen = share('1080p60');
	assert.equal(elsewhere(one), HD60 + WORLD);
	screen.plan.alias = true;
	assert.equal(elsewhere(one), WORLD, 'the full layer repeats the world layer');
	screen.plan = {width: 1280, height: 720, framerate: 5, alias: false};
	assert.equal(elsewhere(one), 2 * 1280 * 720 * 5, 'a world layer is never more than the screen');
	screen.plan = null;
	assert.equal(elsewhere(one), WORLD, 'before its first plan');
});

test('of a page\'s conversions only the newer watch counts the other, and any other link does', () => {
	const one = watch(), two = watch(), idle = watch();
	const all = () => [one, two, idle].map((link) => elsewhere(link));
	assert.deepEqual(all(), [0, 0, 0], 'a page that converts nothing');
	one.conv = conv('1080p60');
	assert.deepEqual(all(), [0, HD60, HD60], 'one conversion: any other would come on top of it');
	two.conv = conv('1080p30');
	assert.deepEqual(all(), [0, HD60, HD60 + HD30], 'two: only the newer watch counts the other');
	one.conv = conv('1080p60');
	assert.deepEqual(all(), [0, HD60, HD60 + HD30], 'a conversion that starts over keeps its place');
	one.conv = null;
	assert.deepEqual(all(), [HD30, 0, HD30], 'the older watch would come on top now');
	share('1080p60');
	assert.deepEqual(all(), [HD30 + HD60 + WORLD, HD60 + WORLD, HD30 + HD60 + WORLD],
		'its own screen counts for every one of them');
});

test('a GPU that gave up counts as still at it for WORN_MS', () => {
	const one = watch();
	wore(HD60, 1000);
	assert.equal(elsewhere(one, 1000 + WORN_MS - 1), HD60);
	assert.equal(elsewhere(one, 1000 + WORN_MS), 0);
});

test('four bits hold it: nothing is 0, more is never less, and it is read within an eighth', () => {
	assert.equal(pack(0), 0);
	assert.equal(unpack(0), 0);
	assert.equal(pack(1), 1, 'something is never read as nothing');
	let last = 0;
	for (let work = rungWork(at('540p60')); work <= rungWork(at('1440p60')) + 2 * HD60 + WORLD;
		work *= 1.05) {
		const code = pack(work);
		assert.ok(code >= last && code <= 15, `${work}`);
		assert.ok(Math.abs(Math.log2(unpack(code) / work)) <= 1 / 6 + 1e-9, `${work} ${unpack(code)}`);
		last = code;
	}
	assert.equal(pack(1e12), 15);
	// What a sharer of a 1080p60 screen says is more than what one conversion of it comes to.
	assert.ok(unpack(pack(HD60 + WORLD)) > unpack(pack(HD60)));
});

test('a conversion moves only where the busier GPU ends up a quarter less loaded', () => {
	assert.ok(relieves(HD60, 0, HD60, false), 'one that converts two screens, to an idle one');
	assert.ok(relieves(HD60 + WORLD, 0, HD60, false), 'off a sharer\'s own GPU');
	assert.ok(!relieves(HD60, HD60, HD60, false), 'as busy there');
	assert.ok(!relieves(HD60, 0.6 * HD60, HD60, false), 'a little less busy there');
	assert.ok(relieves(HD60, 0.4 * HD60, HD60, false));
	assert.ok(relieves(HD60, HD60, HD60, true), 'one that converts the stream already takes on none');
	assert.ok(!relieves(HD60, 0, 0.2 * HD60, false), 'too small a conversion to be worth a move');
	assert.equal(RELIEF, 0.25);
});
