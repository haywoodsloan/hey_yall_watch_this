// How much each person's GPU converts, so that the converting (convert.js) is spread over the
// room's GPUs as the viewers are over its uploads. A page is the only one that knows all it
// converts, for any screen. No browser says how busy a GPU is, so work is counted in pixels encoded
// a second: a 1080p60 conversion is twice a 1080p30 one, whatever the GPU. Each watch's report says
// how much the page converts beside that watch's own stream (`elsewhere`, in the four bits `pack`
// makes of it: direct.js), and the sharer's page places a conversion on the GPU with the least, and
// moves one off a GPU that converts another where that relieves it (`relieves`, cover.js).
// A screen the page's own person shares is no part of that: counting it moved viewers off sharers'
// GPUs, one move in nine, and a move is an interruption that must buy something
// (docs/architecture.md, "Whose GPU converts"). It only decides between two places that are
// otherwise alike (cover.js's `shares`).

import {RUNGS} from './ladder.js';
import {links} from './state.js';

const pixels = ({width, height, framerate}) => width * height * framerate;
// What encoding rung `at` takes, in pixels a second.
export const rungWork = (at) => pixels(RUNGS[at]);
// The four bits of a report: 0 for no work, then steps of a third of a doubling from 540p60 (less
// counts as that) up to 25 times it, more than three 1440p60 conversions.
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

// What this page converts that a conversion of watch `link`'s stream comes on top of, in pixels
// a second: the conversions of its other watches, but for a watch that converts only those of
// older ones (the lower id: a conversion that starts over keeps its place). So of two conversions
// on one page only one counts the other, and only one of the two screens' planners moves its
// viewers off.
export const elsewhere = (link, now = performance.now()) => {
	let work = now < worn.until ? worn.work : 0;
	for (const other of links.values()) {
		if (other !== link && other.conv && (!link.conv || other.id < link.id)) {
			work += pixels(other.conv);
		}
	}
	return work;
};

// A conversion moves to another GPU only where the busier of the two then has RELIEF of its work
// less than the one that has it now: a move interrupts whoever it moves.
export const RELIEF = 0.25;
// Whether moving a conversion of `work` off a GPU that converts `from` besides is worth that, to
// one that converts `to` besides, or (`runs`) that converts the same stream already and so takes on
// nothing.
export const relieves = (from, to, work, runs) =>
	from + work - (runs ? from : Math.max(from, to + work)) >= RELIEF * (from + work);
