// Size: whether a screen shared at 1440p goes out so while someone in the room watches on a
// streaming stick that plays nothing over 1080p (`link.no1440`, the members whose join said
// `no_1440`). Sloan, 2027-01-01: a stick gets "the max res and fps possible", by a converting
// viewer, which makes the picture smaller for that stick alone, or by a switch of the whole room.
//
// A viewer whose GPU converts makes the smaller picture (convert.js), and the sharer's page puts
// the sticks under one (cover.js, whose `fits` says whether that holds). Where it does not, the
// share is `tight`: it goes out at 1080p for everyone (streams.js's `Share.top`), which every
// viewer plays, and the room is planned as any other at that size. `planSize` decides, each
// second, on the sharer's page.
//
// While a share is tight the room is also read as it would be at the sharer's own choice
// (`wished`): the sticks are moved under a converter first, and the picture grows once every one of
// them has been where its smaller one would be made for SETTLE_MS. So nobody's picture changes for
// a try that leads nowhere, and a stick loses none while the room's grows. A size that has to be
// taken back within BROKEN_MS all the same is not tried again for a while, twice as long each time
// (convert.js's `later`). Until the reports have settled it either way `tight` is null, and
// `Share.top` guesses by what the members' browsers are known to play.

import {sharerBits} from './capacity.js';
import {H264, codecBit, formOf, largeRung, targetBits} from './codecs.js';
import {BROKEN_MS, MAX_BROKEN_MS, later} from './convert.js';
import {
	COVER_MS, SPARE_MS, awaits, coverPlaces, model, movable, roomMove, strongOf, tooLarge, unsaid,
} from './cover.js';
import {SETTLE_MS, SOUND_BITS, branchNeeds, subtree, survey} from './direct.js';

// The room as `model` reads it with the share at its sharer's own choice, `link.wish`; null while
// the share goes out in a codec nobody converts, or in H.264 for a viewer that asked, which ends
// first.
const wished = (room) => {
	const {link, now} = room, {plan} = link;
	const family = plan.strong ? strongOf(link, now) : plan.plain ? 0 : codecBit(plan.codec);
	if (!family) return null;
	const view = survey(link, now), natural = link.wish;
	const bits = [room.bits[0], targetBits({codec: family, rung: natural}) + SOUND_BITS];
	const share = {codec: formOf(family, natural), natural, text: plan.hint === 'text', sticks: true};
	model(view.nodes, share);
	return Object.assign({}, room, view, {bits, share, sent: true, sharer: sharerBits(link, bits)});
};
// Each TREE_MS, with the room as `balance` read it and what `planCover` found: sets `link.tight`,
// and returns the search for a move that brings a stick under a converter before the picture
// grows (for when no other move is due: `bars` has something against a place), or null.
export const planSize = (room, cover) => {
	const {link, nodes, moved, seen, now} = room, {plan} = link;
	const sticks = [...(link.no1440 || [])].filter((id) => !link.here || link.here.has(id));
	if (!sticks.length || !largeRung(link.wish ?? -1)) {
		Object.assign(link, {tight: null, tightRest: null, sizeAt: 0, fitAt: 0, absentAt: 0,
			grewAt: -Infinity});
		return null;
	}
	if (!plan || plan.alias || (!nodes.size && !(link.viewers > 0))) return null;
	link.sizeAt = link.sizeAt || now;
	// A stick the reports do not list, while somebody watches through the relay, is taken to be
	// there: the relay sends it the picture as it is.
	const absent = link.viewers > 0 && sticks.some((id) => !nodes.has(id));
	link.absentAt = absent ? link.absentAt || now : 0;
	const hold = () => {
		const last = link.tightRest;
		link.tightRest = now - (link.grewAt ?? -Infinity) >= BROKEN_MS ? null
			: later(last && now - last.until < MAX_BROKEN_MS ? last : null, now);
		Object.assign(link, {tight: true, fitAt: 0});
	};
	if (tooLarge(link)) {
		// Someone who may yet turn out to convert is waited for, for a moment (`awaits`).
		const soon = now - link.sizeAt < COVER_MS && awaits(link, H264, 0);
		if (!link.tight && ((!cover.fits && !soon)
			|| (absent && now - link.absentAt >= SPARE_MS))) hold();
		else if (!link.tight && cover.shrinks) link.tight = false;
		return null;
	}
	const wish = wished(room), list = wish ? [...wish.nodes.values()] : [];
	const able = list.some((node) => node.shrinks && !node.shaky && !node.blocked);
	if (link.tight === false) {
		// The picture is small for another reason (the sharer's upload, say) and may grow.
		if (!able && !unsaid(link, H264)) hold();
		return null;
	}
	if (!link.tight) hold();
	if (!able || absent || (link.tightRest && now < link.tightRest.until)) {
		link.fitAt = 0;
		return null;
	}
	const subs = new Map();
	const placesOf = (node) => {
		if (!subs.has(node)) subs.set(node, subtree(node, wish.nodes));
		return coverPlaces(wish, node, subs.get(node)).filter((place) => !place.borrowed);
	};
	// One that wants only the small picture now is moved once it wants the large one.
	const needy = list.filter((node) => node.stick && node.open
		&& (branchNeeds(node.branch) || !placesOf(node).length));
	link.fitAt = needy.length ? 0 : link.fitAt || now;
	if (!needy.length) {
		if (now - link.fitAt >= SETTLE_MS) {
			Object.assign(link, {tight: false, fitAt: 0, grewAt: now});
		}
		return null;
	}
	return (bars) => {
		const tried = link.coverAt || (link.coverAt = new Map()), stuck = [];
		const send = (move) => {
			tried.set(move.node.id, now);
			return move;
		};
		for (const node of needy) {
			const place = placesOf(node).find((found) => !bars(node, found.target));
			if (!place) stuck.push([node, subs.get(node)]);
			else if (movable(node) && !tried.has(node.id) && !moved.has(node.id)
				&& now - seen.get(node.id).since >= SETTLE_MS) return send({node, target: place.target});
		}
		const made = stuck.length ? roomMove(wish, stuck, tried, true) : null;
		return made ? send(made) : null;
	};
};
