import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	AutoQuality, CALM_SECONDS, LOOK_SECONDS, SETTLE_SECONDS, STRAIN_LOOKS, atFloor,
} from '../../../web/js/auto-quality.js';
import {WORLD} from '../../../web/js/engine/ladder.js';

// A share whose full layer makes `made` pictures and loses `lost` every second, `slow` of them
// because its encoder could not take them.
const share = (width = 1920, height = 1080, rate = 60) => {
	const stats = {fullFrames: 0, quality: {lost: 0, slow: 0, width, height, rate}};
	return {stats, second(made, lost, slow = 0) {
		stats.fullFrames += made;
		stats.quality.lost += lost;
		stats.quality.slow += slow;
	}};
};
// Runs `seconds` of looks and returns the rung after the last.
const run = (auto, feed, choice, seconds, made, lost, slow = 0) => {
	let rung = choice;
	for (let second = 0; second < seconds; second++) {
		feed.second(made, lost, slow);
		rung = auto.tick(LOOK_SECONDS, choice, feed.stats);
	}
	return rung;
};

test('a share that keeps up stays at the sharer\'s choice', () => {
	const auto = new AutoQuality(), feed = share();
	assert.equal(run(auto, feed, 2, 60, 60, 0), 2);
	assert.equal(auto.cap, -1);
});

test('sustained loss steps down a rung and says so; calm climbs back', () => {
	const auto = new AutoQuality(), feed = share();
	const lowered = [];
	auto.onLowered = (rung) => lowered.push(rung);
	run(auto, feed, 2, SETTLE_SECONDS, 60, 0);
	// Two strained looks are not enough: one bad second can span two.
	assert.equal(run(auto, feed, 2, STRAIN_LOOKS - 1, 40, 20), 2);
	assert.equal(run(auto, feed, 2, 1, 40, 20), 3);
	assert.deepEqual(lowered, [3]);
	// It keeps stepping while the strain lasts, and never past the small layer's rung.
	assert.equal(run(auto, feed, 2, 120, 40, 20), WORLD);
	// Once it keeps up again, it returns to the choice a rung at a time.
	const calm = run(auto, feed, 2, SETTLE_SECONDS + CALM_SECONDS + 1, 60, 0);
	assert.equal(calm, WORLD - 1);
	assert.equal(run(auto, feed, 2, 600, 60, 0), 2);
});

test('a still screen says nothing, and a small share has nowhere to step down to', () => {
	const auto = new AutoQuality(), feed = share();
	run(auto, feed, 2, SETTLE_SECONDS, 60, 0);
	assert.equal(run(auto, feed, 2, 30, 2, 2), 2, 'too few pictures to judge');
	const small = share(960, 540, 30), tiny = new AutoQuality();
	run(tiny, small, 2, SETTLE_SECONDS, 30, 0);
	assert.equal(run(tiny, small, 2, 30, 15, 15), 2);
	assert.ok(atFloor(2, small.stats));
	assert.ok(atFloor(WORLD, feed.stats));
	assert.ok(!atFloor(2, feed.stats));
});

test('choosing another quality starts over from that choice', () => {
	const auto = new AutoQuality(), feed = share();
	run(auto, feed, 2, SETTLE_SECONDS + STRAIN_LOOKS, 40, 20);
	assert.equal(auto.cap, 3);
	assert.equal(auto.tick(LOOK_SECONDS, 4, feed.stats), 4);
	assert.equal(auto.cap, -1);
	assert.equal(auto.tick(LOOK_SECONDS, 4, null), 4);
});

test('a drop says whether the computer or the connection could not keep up', () => {
	const lowered = (slowEach) => {
		const auto = new AutoQuality(), feed = share(), causes = [];
		auto.onLowered = (rung, cause) => causes.push([rung, cause]);
		run(auto, feed, 2, SETTLE_SECONDS, 60, 0);
		for (const slow of slowEach) run(auto, feed, 2, 1, 40, 20, slow);
		return causes;
	};
	// Most of what was lost over the strained looks, the encoder had no room for.
	assert.deepEqual(lowered([20, 20, 20]), [[3, 'computer']]);
	assert.deepEqual(lowered([0, 15, 20]), [[3, 'computer']]);
	// Half or less is the connection's doing, as is loss the encoder played no part in.
	assert.deepEqual(lowered([10, 10, 10]), [[3, 'connection']]);
	assert.deepEqual(lowered([0, 0, 0]), [[3, 'connection']]);
	// Only the looks that led to the drop count: slow ones before a calm look are forgotten.
	const auto = new AutoQuality(), feed = share(), causes = [];
	auto.onLowered = (rung, cause) => causes.push(cause);
	run(auto, feed, 2, SETTLE_SECONDS, 60, 0);
	run(auto, feed, 2, STRAIN_LOOKS - 1, 40, 20, 20);
	run(auto, feed, 2, 1, 60, 0);
	run(auto, feed, 2, STRAIN_LOOKS, 40, 20, 0);
	assert.deepEqual(causes, ['connection']);
});
