// A share's full-layer quality: its ladder, its rung and what it lost.
// Ported from Untitled Friends Game (scripts/media/web_media_quality.gd).

import {fanout, serving} from './direct.js';
import {FULL, START, VIDEO, WIRE, links} from './state.js';

// The ladder (ladder.js) as the worker reads it, or null for a share without a full layer.
export const readLadder = (ladder) =>
	(ladder && Array.isArray(ladder.rungs) && ladder.rungs.length ? ladder : null);
// The box a captured window's picker took (capture.js's `capture`), as `requalify` compares.
export const pickedBox = (item) => (item && item.box
	? {width: item.box.width, height: item.box.height, framerate: item.box.fps} : null);
// Moves a share's full layer to rung `index`. A captured window's tracks, the one on the local
// screen and the worker's clone, are first held to the rung's box and frame rate (every rung
// covers the world layer's 540p30), only when that box differs from theirs: the picker took them
// at the pick's box (ladder.js's pickBox, 1080p60 by default), and a capture only scales down
// from there, so a lower rung captures no more than it sends and a higher one at most the pick.
// The worker then gets the rung and the source's size: the capture's, or the file's.
export const requalify = (link, index) => {
	link.quality = index;
	const ladder = link.ladder, el = link.item && link.item.el;
	if (!ladder || !link.picture || !link.worker || !el) return;
	const rung = ladder.rungs[Math.max(0, Math.min(index, ladder.rungs.length - 1))];
	const token = ++link.qualityToken, box = link.box || pickedBox(link.item);
	const stream = link.clone && link.item.stream;
	const tracks = [stream ? stream.getVideoTracks()[0] : null, link.clone]
		.filter((track) => track && track.readyState === 'live');
	const same = !!box && box.width === rung.width && box.height === rung.height
		&& box.framerate === rung.framerate;
	const wanted = {width: {ideal: rung.width, max: rung.width},
		height: {ideal: rung.height, max: rung.height},
		frameRate: {ideal: rung.framerate, max: rung.framerate}};
	const held = same ? [] : tracks.map((track) => track.applyConstraints(wanted).catch(() => {}));
	Promise.all(held).then(() => {
		if (links.get(link.id) !== link || token !== link.qualityToken) return;
		link.box = {width: rung.width, height: rung.height, framerate: rung.framerate};
		const settings = link.clone && typeof link.clone.getSettings === 'function'
			? link.clone.getSettings() : {};
		const source = settings.width > 0 && settings.height > 0
			? {width: settings.width, height: settings.height}
			: {width: el.videoWidth, height: el.videoHeight};
		if (source.width > 0 && source.height > 0) {
			link.worker.postMessage({type: 'quality', rung: index, source});
		}
	});
};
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
