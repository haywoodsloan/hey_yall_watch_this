// How much work each person's GPU has, so that the converting (convert.js) is spread over the
// room's GPUs as the viewers are over its uploads. A page is the only one that knows all its GPU
// encodes: what it converts for any screen, and the screen it shares itself. No browser says how
// busy a GPU is, so work is counted in pixels encoded a second: a 1080p60 conversion is twice a
// 1080p30 one, whatever the GPU. Each watch's report says how much of it is for anything but
// that watch's own stream (`elsewhere`, in the four bits `pack` makes of it: direct.js), and
// the sharer's page places a conversion on the GPU with the least, and moves one off a GPU
// that has other work where that relieves it (`relieves`, cover.js).

import {RUNGS, WORLD_TOP} from './ladder.js';
import {links} from './state.js';

const pixels = ({width, height, framerate}) => width * height * framerate;
// What encoding rung `at` takes, in pixels a second.
export const rungWork = (at) => pixels(RUNGS[at]);
// The four bits of a report: 0 for no work, then steps of a third of a doubling from 540p60 (less
// counts as that) up to 25 times it, more than a 1440p60 share and two 1080p60 conversions.
const LEAST = rungWork(6), STEPS = 3, MOST = 15;
export const pack = (work) => (work > 0
	? Math.min(MOST, Math.max(1, 1 + Math.round(STEPS * Math.log2(work / LEAST)))) : 0);
export const unpack = (code) => (code ? LEAST * 2 ** ((code - 1) / STEPS) : 0);

// A GPU that could not keep up with a conversion (convert.js's `broke`) counts as still doing it
// for WORN_MS: once it offers again, one that never failed is asked first.
export const WORN_MS = 480000;
let worn = {work: 0, until: -Infinity};
export const wore = (work, now) => { worn = {work, until: now + WORN_MS}; };
// For tests: a page whose GPU never failed.
export const rested = () => wore(0, -Infinity);

// What a link has its page's GPU encode, in pixels a second: a screen share, its world layer and,
// unless that repeats it, its full one, whether or not anyone asks for that now; a watch, its
// conversion.
const workOf = (link) => {
	if (link.conv) return pixels(link.conv);
	if (link.role !== 'share' || link.voice) return 0;
	const world = RUNGS[WORLD_TOP], {plan} = link;
	if (!plan) return pixels(world);
	return Math.min(plan.width * plan.height, world.width * world.height)
		* Math.min(plan.framerate, world.framerate) + (plan.alias ? 0 : pixels(plan));
};
// What this page's GPU does that a conversion of watch `link`'s stream comes on top of, in pixels
// a second: its own screen share, and the conversions of its other watches, but for a watch that
// converts only those of older ones (the lower id: a conversion that starts over keeps its place).
// So of two conversions on one page only one counts the other, and only one of the two screens'
// planners moves its viewers off.
export const elsewhere = (link, now = performance.now()) => {
	let work = now < worn.until ? worn.work : 0;
	for (const other of links.values()) {
		if (other !== link && (!other.conv || !link.conv || other.id < link.id)) work += workOf(other);
	}
	return work;
};

// A conversion moves to another GPU only where the busier of the two then has RELIEF of its work
// less than the one that has it now: a move interrupts whoever it moves.
export const RELIEF = 0.25;
// Whether moving a conversion of `work` off a GPU that does `from` besides is worth that, to one
// that does `to` besides, or (`runs`) that converts the same stream already and so takes on nothing.
export const relieves = (from, to, work, runs) =>
	from + work - (runs ? from : Math.max(from, to + work)) >= RELIEF * (from + work);
