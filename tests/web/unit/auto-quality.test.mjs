import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	AutoQuality, CALM_SECONDS, LOOK_SECONDS, SETTLE_SECONDS, STRAIN_LOOKS, atFloor, higher, lower,
} from '../../../web/js/auto-quality.js';
import {LAST, RUNGS} from '../../../web/js/engine/ladder.js';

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
	// It keeps stepping while the strain lasts, and never past the last rung.
	assert.equal(run(auto, feed, 2, 120, 40, 20), LAST);
	// Once it keeps up again, it returns to the choice a rung at a time.
	const calm = run(auto, feed, 2, SETTLE_SECONDS + CALM_SECONDS + 1, 60, 0);
	assert.equal(calm, LAST - 1);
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
	assert.ok(atFloor(LAST, feed.stats));
	assert.ok(!atFloor(2, feed.stats));
});

// A share's stats as its worker reports the plan at `rung` for a screen of 1920x1080 held to the
// box of `choice`: the plan's size and rate, and whether it repeats the world layer.
const planAt = (rung, choice, strong = false) => {
	const most = RUNGS[choice], at = RUNGS[rung];
	const scale = Math.min(1, most.width / 1920, at.width / 1920);
	const width = Math.round(1920 * scale), height = Math.round(1080 * scale);
	// The world layer's picture is at most 1280 wide, and no wider than the choice's box.
	const fits = width <= Math.min(most.width, 1280);
	const alias = fits && at.framerate <= 30 && (width <= 960 || !strong);
	return {fullFrames: 0, quality: {lost: 0, slow: 0, width, height, rate: at.framerate,
		alias}};
};

test('a share steps down to the full layer that repeats the world layer, and no further', () => {
	// A 1080p choice: 1080p30 and 720p60 still step, and the 720p30 rung repeats the world
	// layer (or is its AV1 plan), so it never goes on to 540p60, a second encode again.
	for (const strong of [false, true]) {
		assert.ok(!atFloor(2, planAt(2, 2, strong)));
		assert.ok(!atFloor(3, planAt(3, 2, strong)));
		assert.ok(!atFloor(4, planAt(4, 2, strong)));
		assert.ok(atFloor(5, planAt(5, 2, strong)), `720p30, strong ${strong}`);
	}
	assert.equal(planAt(5, 2).quality.alias, true);
	assert.equal(planAt(5, 2, true).quality.alias, false);
	// A 540p60 choice may still step to 540p30, which repeats the world layer.
	assert.ok(!atFloor(6, planAt(6, 6)));
	assert.ok(atFloor(7, planAt(7, 6)));
	// A plan that says it repeats the world layer is the floor whatever its size says.
	assert.ok(atFloor(3, {quality: {width: 1920, height: 1080, rate: 60, alias: true}}));
	// Under sustained strain a 1080p choice comes to rest at 720p30.
	const auto = new AutoQuality(), lowered = [];
	auto.onLowered = (rung) => lowered.push(rung);
	let rung = 2;
	for (let second = 0; second < 120; second++) {
		const stats = planAt(rung, 2);
		stats.fullFrames = second * 40;
		stats.quality.lost = second * 20;
		rung = auto.tick(LOOK_SECONDS, 2, stats);
	}
	assert.equal(rung, 5);
	assert.deepEqual(lowered, [3, 4, 5]);
});

test('a 30 frames a second choice steps through 30 rungs only, down and back up', () => {
	const ids = (list) => list.map((at) => RUNGS[at].id);
	const path = (choice, step, from) => {
		const went = [];
		for (let at = from, next = step(at, choice); next !== at && next >= 0;
			at = next, next = step(at, choice)) went.push(next);
		return ids(went);
	};
	// 1440p30 never goes to 1080p60, which plans more bits and keyframes half as often.
	assert.deepEqual(path(1, lower, 1), ['1080p30', '720p30', '540p30']);
	assert.deepEqual(path(1, higher, 7), ['720p30', '1080p30']);
	assert.equal(higher(3, 1), -1, 'the next up is the choice');
	assert.deepEqual(path(3, lower, 3), ['720p30', '540p30']);
	// A 60 choice steps through every rung, as before.
	assert.deepEqual(path(0, lower, 0), RUNGS.slice(1).map((rung) => rung.id));
	assert.deepEqual(path(2, higher, 5), ['720p60', '1080p30']);
	// Under strain a 1440p30 choice says it went to 1080p30, and climbs back to the choice.
	const auto = new AutoQuality(), feed = share(2560, 1440, 30), lowered = [];
	auto.onLowered = (rung) => lowered.push(RUNGS[rung].id);
	run(auto, feed, 1, SETTLE_SECONDS, 30, 0);
	assert.equal(run(auto, feed, 1, STRAIN_LOOKS, 20, 10), 3);
	assert.deepEqual(lowered, ['1080p30']);
	assert.equal(run(auto, feed, 1, SETTLE_SECONDS + CALM_SECONDS + 1, 30, 0), 1);
});

test('choosing another quality starts over from that choice', () => {
	const auto = new AutoQuality(), feed = share();
	run(auto, feed, 2, SETTLE_SECONDS + STRAIN_LOOKS, 40, 20);
	assert.equal(auto.cap, 3);
	assert.equal(auto.tick(LOOK_SECONDS, 4, feed.stats), 4);
	assert.equal(auto.cap, -1);
	assert.equal(auto.tick(LOOK_SECONDS, 4, null), 4);
});

test('a rung a measured upload cannot carry is dropped at the first strained look, straight to one that fits', () => {
	const drop = (room, strong = false, choice = 2) => {
		const auto = new AutoQuality(), feed = share(), lowered = [];
		auto.onLowered = (rung, cause) => lowered.push([rung, cause]);
		run(auto, feed, choice, SETTLE_SECONDS, 60, 0);
		Object.assign(feed.stats.quality, {room, strong});
		const rung = run(auto, feed, choice, 1, 40, 20);
		assert.deepEqual(lowered, rung === choice ? [] : [[rung, 'connection']]);
		return rung;
	};
	assert.equal(drop(3600000), 3, '1080p30 at 3.5 Mbit/s');
	assert.equal(drop(3300000), 4, '720p60 at 3.2');
	assert.equal(drop(2000000), 5, '720p30 at 1.9');
	assert.equal(drop(500000), 5, 'never past the 720p30 the small picture is sent in anyway');
	assert.equal(drop(6500000), 2, 'a rung that fits takes three looks');
	assert.equal(drop(0), 2, 'as does one while nothing is measured');
	assert.equal(drop(3300000, true), 2, 'an AV1 plan takes half the bits');
	assert.equal(drop(2000000, true), 3);
	assert.equal(drop(2000000, false, 1), 5, 'a 30 frames a second choice skips the 60 rungs');
});

test('the measure drops the rung as soon as it comes, once a look was strained', () => {
	const auto = new AutoQuality(), feed = share();
	run(auto, feed, 2, SETTLE_SECONDS, 60, 0);
	assert.equal(run(auto, feed, 2, 1, 40, 20), 2);
	feed.stats.quality.room = 2000000;
	assert.equal(auto.tick(0.1, 2, feed.stats), 5, 'without waiting for the next look');
	// Pictures the computer was too slow for say nothing of the upload.
	const slow = new AutoQuality(), other = share();
	run(slow, other, 2, SETTLE_SECONDS, 60, 0);
	other.stats.quality.room = 2000000;
	assert.equal(run(slow, other, 2, STRAIN_LOOKS - 1, 40, 20, 20), 2);
	assert.equal(run(slow, other, 2, 1, 40, 20, 20), 3);
});

test('a share whose upload was checked before it starts begins at a rung that fits', () => {
	const begins = (room, frames = 0) => {
		const auto = new AutoQuality(), feed = share(0, 0, 0), lowered = [];
		auto.onLowered = (rung, cause) => lowered.push([rung, cause]);
		Object.assign(feed.stats, {fullFrames: frames});
		feed.stats.quality.room = room;
		const rung = auto.tick(0.2, 2, feed.stats);
		assert.deepEqual(lowered, rung === 2 ? [] : [[rung, 'connection']]);
		return rung;
	};
	assert.equal(begins(2200000), 5, 'before anyone was sent the large picture');
	assert.equal(begins(6500000), 2, 'the choice fits');
	assert.equal(begins(0), 2, 'nothing is known');
	assert.equal(begins(2200000, 40), 2, 'under way, it takes a strained look');
});

test('no climb goes to a rung the measured upload cannot carry', () => {
	const auto = new AutoQuality(), feed = share();
	run(auto, feed, 2, SETTLE_SECONDS, 60, 0);
	feed.stats.quality.room = 2000000;
	assert.equal(run(auto, feed, 2, 1, 40, 20), 5);
	assert.equal(run(auto, feed, 2, 600, 60, 0), 5);
	// The measure lifts: the calm it waited for has long passed, and the rung that fits is next.
	feed.stats.quality.room = 3300000;
	assert.equal(run(auto, feed, 2, 1, 60, 0), 4);
	assert.equal(run(auto, feed, 2, 600, 60, 0), 4);
	feed.stats.quality.room = 6100000;
	assert.equal(run(auto, feed, 2, 600, 60, 0), 2);
	assert.equal(auto.cap, -1);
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
