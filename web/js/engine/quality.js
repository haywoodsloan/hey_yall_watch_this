// A share's full-layer quality: its ladder, what it sends and what it lost. Moving it to
// another rung is share.js's `requalify`, beside the capture it holds.
// Ported from Untitled Friends Game (scripts/media/web_media_quality.gd).

import {fanout, serving} from './direct.js';
import {FULL, START, VIDEO, WIRE} from './state.js';

// The ladder (ladder.js) as the worker reads it, or null for a share without a full layer.
export const readLadder = (ladder) =>
	(ladder && Array.isArray(ladder.rungs) && ladder.rungs.length ? ladder : null);
// A share's full layer as its worker last reported it (rung -1 without one) or a watch's shown
// layer's frame rate, then the full-layer pictures a share lost (auto-quality.js's strain): its
// worker's and the direct viewers' (`fanned`).
export const qualityStatus = (link) => {
	const plan = link.role === 'share' ? link.plan : null;
	const lost = link.role === 'share' ? (link.fullLost || 0) + (link.directLost || 0) : 0;
	if (plan) {
		return {rung: plan.rung, width: plan.width, height: plan.height, rate: plan.framerate, lost};
	}
	return {rung: -1, width: 0, height: 0, rate: link.role === 'watch' ? link.rate || 0 : 0, lost};
};
// Hands a worker's relay-wire message to the direct viewers (direct.js's `fanout`), then
// counts a share's full-layer picture that every direct full-screen viewer fell behind for: the
// sharer's upload had no room for it.
export const fanned = (link, bytes) => {
	fanout(link, bytes);
	if (link.role !== 'share' || bytes.length < 3 || bytes[0] !== WIRE || bytes[1] !== VIDEO
		|| (bytes[2] & (FULL | START)) !== (FULL | START)) return;
	const full = serving(link).filter((peer) => peer.layer === 1);
	if (full.length && full.every((peer) => peer.slow)) {
		link.directLost = (link.directLost || 0) + 1;
	}
};
