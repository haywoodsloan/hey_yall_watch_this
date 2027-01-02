// A share's full-layer quality: its ladder, what it sends and what it lost. Moving it to
// another rung is share.js's `requalify`, beside the capture it holds.
// Ported from Untitled Friends Game (scripts/media/web_media_quality.gd).

import {boostOf} from './boost.js';
import {SAFE, uploadFor} from './capacity.js';
import {SOUND_BITS, fanout, queuedBelow, serving} from './direct.js';
import {FULL, START, VIDEO, WIRE} from './state.js';
import {lowered} from './watch.js';

// The ladder (ladder.js) as the worker reads it, or null for a share without a full layer.
export const readLadder = (ladder) =>
	(ladder && Array.isArray(ladder.rungs) && ladder.rungs.length ? ladder : null);
// What the page's measured upload carries of a stream's pictures beside its sound, for one viewer.
const roomFor = (link) => {
	const upload = uploadFor(link);
	return upload ? Math.max(1, Math.round(SAFE * upload - SOUND_BITS)) : 0;
};
// A share's full layer as its worker last reported it (rung -1 without one) or a watch's shown
// layer's frame rate (half while it skips droppable pictures), then the full-layer pictures a
// share lost (auto-quality.js's strain): its worker's and the direct viewers' (`fanned`). Also
// whether the plan repeats the world layer (`alias`), the plan's codec, whether it is the
// strong plan and its content hint, how many of the lost pictures the encoder was too slow for
// (`slow`), whether stronger compression broke for this share, whether the plan is plain only
// for a viewer that asked (`plain`), with the family of the strong codec it would have been in
// (`instead`: 'av01' or 'hvc1'), and its temporal `layers`. A watch adds its `form`
// (watch.js), the pictures it skipped, what its page gets less than it could (watch.js's
// `lowered`), whether its own form holds the share to H.264 (`holds`, watch.js's `holds`, as its
// last `ask` found while it was live), whether the full layer it gets is one another viewer
// converted (`converted`), and what it converts itself for its own viewers (`converts`,
// convert.js: null while it converts nothing). A share adds whether the
// room's converters cover everyone that does not take its codec (`absorb`, cover.js) and who
// they cover (`covered`, ids), whether it has to go out at 1080p for a stick nobody covers
// (`tight`, size.js; null until that is known), and what the page's measured upload carries of the
// full layer for one viewer (`room`, bits a second; 0 while it is unmeasured), and how many times
// its planned bits the full layer is given (`boost`, boost.js).
export const qualityStatus = (link) => {
	const sharing = link.role === 'share', plan = sharing ? link.plan : null;
	const lost = sharing ? (link.fullLost || 0) + (link.directLost || 0) : 0;
	const slow = sharing ? link.fullSlow || 0 : 0, broken = !!link.strongBroken;
	if (plan) {
		return {rung: plan.rung, width: plan.width, height: plan.height, rate: plan.framerate,
			alias: !!plan.alias, lost, codec: plan.codec || '', strong: !!plan.strong,
			hint: plan.hint || '', slow, broken, plain: !!plan.plain,
			instead: plan.plain ? plan.instead || 'av01' : '', layers: plan.layers || 1,
			absorb: !!link.absorb, covered: [...(link.covered || [])], tight: link.tight ?? null,
			room: roomFor(link), boost: boostOf(link)};
	}
	const status = {rung: -1, width: 0, height: 0, rate: 0, alias: false, lost, codec: '',
		strong: false, hint: '', slow, broken, plain: false, instead: '', layers: 1};
	if (sharing) return Object.assign(status, {strong: !!link.strong, room: roomFor(link)});
	if (link.role !== 'watch') return status;
	const halved = (link.form === 3 || !link.form) && link.layer === 1 && link.layered;
	const conv = link.conv;
	return Object.assign(status, {rate: halved ? Math.round((link.rate || 0) / 2) : link.rate || 0,
		form: link.form, skipped: link.skipped || 0,
		lowered: lowered(link), holds: link.state === 'live' && !!link.holds,
		converted: !!link.convertedIn,
		converts: conv && conv.state === 'ready' ? {rung: conv.rung, width: conv.width,
			height: conv.height, rate: conv.framerate, codec: conv.name, layers: conv.layers,
			viewers: conv.viewers, made: conv.made, slow: conv.slow} : null});
};
// Hands a worker's relay-wire message to the direct viewers (direct.js's `fanout`), then
// counts a share's full-layer picture that every direct full-screen viewer fell behind for,
// was still catching up on (`draining`: it skips pictures until then), or said reaches it later
// than usual (`queuedBelow`: a queue building on the way): the sharer's upload had no room for
// it, or will not, and a step down now keeps the queue from filling.
export const fanned = (link, bytes) => {
	fanout(link, bytes);
	if (link.role !== 'share' || bytes.length < 3 || bytes[0] !== WIRE || bytes[1] !== VIDEO
		|| (bytes[2] & (FULL | START)) !== (FULL | START)) return;
	const full = serving(link).filter((peer) => peer.layer === 1), now = performance.now();
	if (full.length && full.every((peer) => peer.slow || peer.draining
		|| queuedBelow(link, peer, now))) {
		link.directLost = (link.directLost || 0) + 1;
	}
};
