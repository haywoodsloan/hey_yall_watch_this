// A room for the unit tests of the sharer's planning (direct.js's `balance`, joins.js's `route`,
// cover.js): one share link with the real planner, and viewers that are only what the planner
// can know of them. Each simulated second every viewer's request climbs the tree as watch.js
// and direct.js make it (a converter answers requests for another codec itself), each direct
// viewer's report is rebuilt from where everyone is, the share's worker holds its plan to
// H.264 while it is told of a viewer asking for a plain codec (by the sharer's page, or by the
// relay for its own viewers) and for FORM_HOLD_MS after, the planner runs, and its moves are
// carried out as streams.js would. The engine reads the simulated clock (`sim.clock`), set here
// before it loads.

export const sim = {clock: 100000};
performance.now = () => sim.clock;
// The timers the engine sets while the room runs (direct.js's `demote` closes a channel
// LINGER_MS later) run on the simulated clock, at the start of each second, and a new room drops
// any the last one left, so none keeps a test file running or fires into a later test.
const timers = [];
const simTimeout = (callback, delay = 0, ...rest) => {
	timers.push({at: sim.clock + delay, callback: () => callback(...rest)});
	return 0;
};
export const simulated = (work) => {
	const real = globalThis.setTimeout;
	globalThis.setTimeout = simTimeout;
	try {
		return work();
	} finally {
		globalThis.setTimeout = real;
	}
};
export const due = () => {
	for (const timer of timers.filter((one) => one.at <= sim.clock)) {
		timers.splice(timers.indexOf(timer), 1);
		timer.callback();
	}
};

const direct = await import('../../../web/js/engine/direct.js');
const {route} = await import('../../../web/js/engine/joins.js');
const {fullHd, ladder} = await import('../../../web/js/engine/ladder.js');
const {links} = await import('../../../web/js/engine/state.js');
const codecs = await import('../../../web/js/engine/codecs.js');
const peers = await import('../../../web/js/engine/peers.js');

const {
	BALANCE, BUSY, DIRECT_MOVE, ELSE, FAN_OUT, MOVABLE, MOVES, OWN_FULL, SAID, STEPPED, TAKES, TOLD,
	GUESS, PLAIN_IN, SHRINKS, TURNED, WEAK,
} = direct;
const {
	ANY_1080, ANY_FORM, AV1, H264, HEVC, STRONG_CODECS, codecBit, formOf, formsOf, largeRung,
	naturalRung, pickTarget,
} = codecs;
const {SPARE_MS} = await import('../../../web/js/engine/cover.js');
const convert = await import('../../../web/js/engine/convert.js');
export const gpu = await import('../../../web/js/engine/gpu.js');
const {steerState} = await import('../../../web/js/engine/sync.js');
const {wallNow} = await import('../../../web/js/engine/timing.js');
export {AV1, H264, HEVC, direct};
const CONVERTS = 32, FORM_HOLD_MS = 10000;
// A GPU that decodes both strong codecs and encodes H.264 at every rung a 1080p60 share could
// be converted to; one that encodes HEVC there too; and one that encodes all three.
export const GPU = {dec: AV1 | HEVC, enc: {[H264]: 0xfc}};
export const GPU_HEVC = {dec: AV1 | HEVC, enc: {[H264]: 0xfc, [HEVC]: 0xfc}};
export const GPU_ALL = {dec: AV1 | HEVC, enc: {[H264]: 0xfc, [HEVC]: 0xfc, [AV1]: 0xfc}};
// One that makes a 1440p picture smaller for a stick too, from any codec, and encodes 1440p itself.
export const GPU_SIZES = {dec: AV1 | HEVC | H264, shrinks: true,
	enc: {[H264]: 0xff, [HEVC]: 0xff, [AV1]: 0xff}};
const NAMES = {[AV1]: 'av1', [HEVC]: 'hevc', [H264]: 'h264'};
// Whether a watch the stream reaches late by its own measure (timing.js's `lagging`) still offers
// to convert, as convert.js's `offers` answers it: [for one that converts nothing, for one that
// converts]. Asked of the real module, on a watch whose timing says it is late, so the
// simulator's late converters do what a page does: a real one stops offering in the tick its
// stream turns late, and a running conversion ends a tick later.
const offersLate = (converting) => {
	const steer = steerState();
	steer.worst = [0.35, 0.35, 0.35, 0.05, 0.05, 0.05, 0.05, 0.05];
	const link = {role: 'watch', direct: true, tree: true, leaf: false, voice: false,
		state: 'live', form: 1, fullRefused: false, conv: converting ? {} : null,
		timing: {steer, time: {at: wallNow()}}};
	convert.setCaps(GPU);
	try {
		return !!convert.offers(link);
	} finally {
		convert.setCaps(null);
	}
};
const LATE_OFFERS = [offersLate(false), offersLate(true)];

let ids = 900;
export const channel = () => ({bufferedAmount: 0, readyState: 'open', sent: [],
	send(bytes) { this.sent.push(bytes); }, close() {}});

// A room sharing a 1080p60 screen: `strong`, with stronger compression on, in `codec` ('av01'
// or 'hvc1': what the sharer's GPU encodes). `room.text` is what its picture shows now: a share
// in AV1 says so in its plan's hint, one in HEVC plans H.264 while it is text, and `room.rung` the
// rung its sharer sends at. A test sets
// `room.sharerTurn` before anyone joins for a sharer whose network lets nothing through but the
// TURN server; what the sharer's page saw of its routes (peers.js) starts over with the room. A
// picture over 1080p goes out at that while the planner says so (`share.tight`, as streams.js's
// `Share.top` has it), and `shrinks` counts how often the whole room's size changed.
// With `beside`, the room keeps what another screen shared in it set up (screens-sim.mjs).
export const makeRoom = ({strong = true, codec = 'av01', width = 1920, height = 1080,
	rung = 2, beside = false} = {}) => {
	const rungs = ladder().rungs, told = [];
	if (!beside) {
		timers.length = 0;
		peers.reset();
	}
	const share = {id: ids++, role: 'share', state: 'live', peers: new Map(), refused: new Map(),
		layers: [direct.layerState(), direct.layerState()], upstream: 0, directBytes: 0, bytes: 0,
		outbox: [], tree: true, told: [0, 0, 0, 0], ladder: {rungs}, plan: null, strong,
		absorb: strong, tight: null, wish: rung, no1440: new Set(),
		caps: BALANCE | MOVES, cannot: new Map(),
		worker: {postMessage: (message) => told.push(message)}};
	links.set(share.id, share);
	const room = {share, viewers: new Map(), relayed: new Set(), waiting: new Map(),
		back: new Set(), most: 0, over: 0, overMost: 0, told, asks: 0, until: 0, flips: 0, sizes: 0,
		moves: [], text: false, codec: codecBit(codec), rung,
		natural: naturalRung(width, height, rungs[rung].framerate)};
	room.replan = () => {
		const rung = share.tight ? fullHd(room.rung) : room.rung, box = rungs[rung];
		const scale = Math.min(1, box.width / width, box.height / height);
		const size = {width: Math.round(width * scale), height: Math.round(height * scale)};
		share.wish = room.rung;
		room.natural = naturalRung(size.width, size.height, box.framerate);
		if (share.plan && largeRung(share.plan.rung) !== largeRung(rung)) room.sizes++;
		const would = strong && !(room.text && codec === 'hvc1');
		const held = would && (room.asks > 0 || sim.clock < room.until);
		if (share.plan && !!share.plan.strong !== (would && !held)) room.flips++;
		share.plan = {rung, ...size, framerate: box.framerate, alias: false,
			bitrate: would && !held ? rungs[rung].strong.bitrate : rungs[rung].bitrate,
			codec: would && !held ? codec : 'avc1', strong: would && !held, plain: held,
			instead: held ? codec : '', hint: would && !held && codec === 'av01'
				? (room.text ? 'text' : 'motion') : '', layers: 1};
		share.layers[1].strong = !!share.plan.strong;
	};
	room.replan();
	room.flips = 0;
	return room;
};
export const kids = (room, id) => [...room.viewers.values()].filter((viewer) => viewer.parent === id);
const wantsPlain = (viewer) => Math.max(viewer.asked, viewer.named) >= 2;
// Whether a viewer's page wants the full layer now: its tile is large and its page has not been
// hidden for AWAY_MS (`away`, watch.js's `link.away`).
const wanting = (viewer) => viewer.wants && !viewer.away;
// Whether a viewer on the relay keeps its request for a plain codec to itself: it had a
// converter's stream within SPARE_MS (`coveredAt`, watch.js's `ask` with `link.spared`).
export const held = (viewer) => sim.clock - (viewer.coveredAt ?? -Infinity) < SPARE_MS;
// How many viewers on the relay ask it for a plain codec, which the relay tells the share's
// worker without the sharer's page hearing of it: each that wants the full layer, does not take
// the share's codec, and does not hold its request.
const relayAsks = (room) => [...room.viewers.values()].filter((viewer) => room.relayed.has(viewer.id)
	&& wanting(viewer) && !(viewer.takes & room.codec) && !held(viewer)).length;
// Whether a viewer offers to convert (convert.js's `offers`): it takes the share's codec at its
// best form and is no leaf, and while the stream reaches it late by its own measure (`lateOwn`,
// with `weakUntil`), only as `offers` answers for one that converts (`encodes`) or not.
const offers = (room, viewer) => !!viewer.caps && !viewer.leaf && !viewer.stepped
	&& !probing(viewer) && !!(viewer.takes & room.codec)
	&& (!late(viewer) || !viewer.lateOwn || LATE_OFFERS[viewer.encodes ? 1 : 0]);
// Whether what `viewer` is sent has to be small enough for a stick: it is one, or passes the stream
// on to one with nobody between whose GPU makes it smaller (convert.js's `needsSmall`).
const small = (room, viewer, family) => viewer.stick || (largeRung(room.natural)
	&& !(offers(room, viewer) && pickTarget(viewer.caps, formOf(family, room.natural), room.natural,
		ANY_1080, room.text, false)) && kids(room, viewer.id).some((kid) => small(room, kid, family)));
// The viewers under `viewer` that need the layer in `family` converted, for its codec (`lacks`) or
// its size, and what it makes for them (convert.js's `targetFor`).
const lacks = (room, kid, family) => family !== H264 && wantsPlain(kid) && !(kid.says & room.codec);
const needy = (room, kid, family) => lacks(room, kid, family)
	|| (largeRung(room.natural) && small(room, kid, family));
const target = (room, viewer, family = room.codec) => {
	const asking = kids(room, viewer.id).filter((kid) => needy(room, kid, family));
	const accept = asking.reduce((set, kid) => set & formsOf(kid.says, small(room, kid, family)),
		ANY_FORM);
	return pickTarget(viewer.caps, formOf(family, room.natural), room.natural, accept, room.text,
		asking.some((kid) => Math.max(kid.asked, kid.named) === 3));
};
// Whether it answers requests for another codec itself (convert.js's `absorbs`), by what it
// got when everyone last asked.
const absorbs = (room, viewer) => offers(room, viewer) && (!viewer.got
	|| viewer.got.layer === 'world' || ((viewer.got.layer === 'sent' || viewer.got.layer === 'held')
		&& !!target(room, viewer)));
// Every viewer's request to its source, from the leaves up, as watch.js's `request` and
// direct.js's `wantsFull`, `namedBelow` and `takenBelow` make them: `asked`, `named`, and the
// strong codecs it `says` it and those it passes the stream to take.
const requests = (room) => {
	const visit = (viewer) => {
		const below = kids(room, viewer.id);
		below.forEach(visit);
		const mine = absorbs(room, viewer), most = mine ? 1 : 3;
		const asked = below.reduce((top, kid) => Math.max(top, Math.min(most, kid.asked)), 0);
		const named = below.reduce((top, kid) => Math.max(top, Math.min(most, kid.named)), 0);
		const form = viewer.stepped ? 3 : viewer.takes & room.codec ? 1 : 2;
		const least = Math.max(asked, named);
		viewer.says = viewer.old ? 0 : viewer.takes
			& (mine ? STRONG_CODECS : below.reduce((set, kid) => set & kid.says, STRONG_CODECS));
		// Away, its own form counts for nothing: it asks for its viewers alone, and names nothing
		// of its own (watch.js's `ownRequest`).
		const own = viewer.away ? (asked ? 1 : 0) : form;
		if (wanting(viewer) || asked) viewer.asked = viewer.named = Math.max(own, least);
		else {
			const made = viewer.parent ? Math.max(!viewer.away && form >= 2 ? form : 0, least) : 0;
			viewer.asked = 0;
			viewer.named = made >= 2 ? made : 0;
		}
	};
	for (const viewer of room.viewers.values()) if (viewer.parent <= 0) visit(viewer);
};
// What reaches every viewer, from the sharer down: {layer, codec, by}. `layer` is 'world',
// 'sent' (the full layer in the share's strong codec), 'held' (H.264 for the whole room while
// a viewer asks), 'plain' (H.264 by the sharer's own plan), 'conv' (a converter's, `by`), or
// 'relay'.
const feed = (room) => {
	const {share} = room;
	const visit = (viewer, got) => {
		viewer.got = got;
		if (got.layer !== 'sent') viewer.encodes = null;
		if (got.layer === 'conv') viewer.coveredAt = sim.clock;
		const family = got.layer === 'sent' ? room.codec : H264, below = kids(room, viewer.id);
		const needs = (kid) => ['sent', 'plain', 'held'].includes(got.layer)
			&& needy(room, kid, family);
		const to = (got.layer === 'sent' ? absorbs(room, viewer) : below.some(needs)
			&& offers(room, viewer)) ? target(room, viewer, family) : null;
		// What it converts for a viewer under it that needs it (`makes`), and what its GPU encodes
		// (`encodes`: convert.js's `link.conv`, which its report's BUSY says), which goes on for
		// HOLD_MS after the last such viewer while it could still make something of the stream.
		viewer.makes = to && below.some(needs) ? to : null;
		if (viewer.makes) Object.assign(viewer, {encodes: viewer.makes, neededAt: sim.clock});
		else if (!to || sim.clock - viewer.neededAt >= convert.HOLD_MS) viewer.encodes = null;
		for (const kid of below) {
			visit(kid, to && needs(kid) ? {layer: 'conv', codec: to.codec, rung: to.rung, by: viewer.id}
				: kid.stick && got.rung !== undefined && largeRung(got.rung) ? {layer: 'world'} : got);
		}
	};
	for (const viewer of room.viewers.values()) {
		if (room.relayed.has(viewer.id) || viewer.parent < 0) viewer.got = {layer: 'relay'};
		if (viewer.parent !== 0) continue;
		const peer = share.peers.get(viewer.id);
		const full = share.plan.strong ? {layer: 'sent', codec: room.codec, rung: room.natural}
			: {layer: share.plan.plain ? 'held' : 'plain', codec: H264, rung: room.natural};
		visit(viewer, !peer || !peer.want || direct.refuses(share, peer) ? {layer: 'world'} : full);
	}
};
export const gets = (room, viewer) => viewer.got || {layer: 'relay'};
// Whether a viewer takes nobody now: its bandwidth saver is on, it says it has no room
// (`noRoom`), or the stream reaches it late (`weakUntil`, while the clock is before it: by its
// own measure too with `lateOwn`, else only by its source's).
const late = (viewer) => (viewer.weakUntil || 0) > sim.clock;
// Whether it watches through its return's probe still (`returns`).
const probing = (viewer) => (viewer.probeUntil || 0) > sim.clock;
const closed = (viewer) => viewer.leaf || viewer.noRoom || late(viewer) || probing(viewer);
// A viewer's report entries, its own first: `fineUp` is its measured upload's fine byte, and
// `guess`, that it offers to take a viewer only on what a lift added to that.
const entries = (room, viewer, parent) => {
	const below = kids(room, viewer.id);
	const flags = (below.length < FAN_OUT && !closed(viewer) ? TAKES : 0)
		| (viewer.wants ? OWN_FULL : 0) | MOVABLE | (parent ? 0 : DIRECT_MOVE)
		| (late(viewer) ? WEAK : 0);
	const caps = offers(room, viewer) ? viewer.caps : null, enc = caps ? caps.enc : {};
	const more = viewer.old ? (wantsPlain(viewer) && parent ? TOLD : 0)
		: SAID | (viewer.encodes ? BUSY : 0) | (viewer.stepped ? STEPPED : 0)
			| (viewer.elsewhere ? ELSE : 0) | (viewer.viaTurn ? TURNED : 0)
			| (flags & TAKES && viewer.guess ? GUESS : 0);
	const own = [viewer.id, parent, below.length, flags, more,
		viewer.old ? 0 : viewer.takes | (caps ? (caps.dec & STRONG_CODECS) << 2 : 0)
			| (viewer.elsewhere > 1 ? gpu.pack(viewer.elsewhere) << 4 : 0), enc[H264] || 0, enc[HEVC] || 0,
		enc[AV1] || 0, viewer.fineUp || 0,
		caps ? (caps.shrinks ? SHRINKS : 0) | (caps.dec & H264 ? PLAIN_IN : 0) : 0];
	return [own, ...below.flatMap((kid) => entries(room, kid, viewer.id))];
};
const admit = (room, viewer) => {
	room.share.peers.set(viewer.id, {id: viewer.id, open: true, dc: channel(), layer: 0, want: 0,
		burst: 0, slow: 0, skip: false, waitingKey: false, behindAt: -Infinity, since: sim.clock,
		tree: null, asked: 0, named: 0, takes: 0, caps: BALANCE | MOVES | CONVERTS});
	viewer.parent = 0;
	room.relayed.delete(viewer.id);
};
const leave = (room, viewer) => {
	if (!viewer.parent) direct.dropPeer(room.share, viewer.id);
};
// The viewers of `viewer` lose it as their source, and ask the sharer again within a second.
const orphan = (room, viewer) => {
	for (const kid of kids(room, viewer.id)) kid.parent = -1;
};
// Asks the sharer where `viewer` goes, as direct.js's `asked` does, and puts it there: `back`,
// coming back from the relay (return.js). One the sharer sent to the relay lately is sent there
// again (`refusing`); one coming back that is not taken stays on the relay, or waits.
export const ask = (room, viewer, waited = 0, avoid = -1, back = false) => {
	const {share} = room;
	// The room server tells the sharer how many watch through the relay: one coming back still does.
	share.viewers = room.relayed.size + room.back.size + (back && !room.back.has(viewer.id) ? 1 : 0);
	leave(room, viewer);
	viewer.parent = -1;
	room.waiting.delete(viewer.id);
	const toRelay = () => {
		orphan(room, viewer);
		room.relayed.add(viewer.id);
		room.back.delete(viewer.id);
	};
	// Whether the sharer itself turned it away, and not a forwarder it named (return.js).
	viewer.refused = false;
	const refuse = () => {
		viewer.refused = true;
		toRelay();
	};
	if (direct.refusing(share, viewer.id)) return refuse();
	const way = direct.expected(share, viewer.id) ? 'direct'
		: route(share, viewer.id, waited, back, false);
	if (way === 'wait') {
		if (back) room.back.add(viewer.id);
		return room.waiting.set(viewer.id, waited);
	}
	if (way === 'relay') return refuse();
	room.back.delete(viewer.id);
	if (way === 'direct') return admit(room, viewer);
	// A page never watches through one that watches through it (direct.js's `reattach`).
	const above = (at) => !!at && (at === viewer || (at.parent > 0 && above(room.viewers.get(at.parent))));
	for (const id of way) {
		const source = room.viewers.get(id);
		if (id !== avoid && source && source.parent >= 0 && !closed(source) && !above(source)
			&& kids(room, id).length < FAN_OUT) {
			viewer.parent = id;
			room.relayed.delete(viewer.id);
			// Its source counts it at once, so one that has no room for another turns the next away
			// (screens-sim.mjs knows what each upload holds).
			if (room.took) room.took(source);
			return;
		}
	}
	toRelay();
};
// `viewer`, on the relay, asks to come back to the direct route. Its first second there is its
// return's probe (return.js), which takes no viewers and offers to convert nothing until it
// becomes the watch.
export const returns = (room, viewer) => {
	room.relayed.delete(viewer.id);
	viewer.probeUntil = sim.clock + 2000;
	ask(room, viewer, 0, -1, true);
};
// A viewer joins. `takes`: the strong codecs its browser decodes (AV1 and HEVC unless said;
// `plain` for neither), which the room's list knows of it; `caps`, what its GPU converts;
// `wants`, it watches full screen; `leaf`, its bandwidth saver is on; `old`, a page from before
// wide reports; `elsewhere`, what its GPU does besides this screen, in pixels a second (gpu.js's
// `elsewhere`), or true on a page from before that number, whose report sets ELSE alone; `turn`,
// its network lets nothing through but the TURN server, which the sharer's page sees of their
// connection (peers.js's `relayed`); `stick`, it plays nothing over 1080p and passes nothing on, as
// the TV app's page; `id`, its member id where it watches another room's screen
// too (screens-sim.mjs). A test
// sets `away` on a viewer whose page has been hidden for AWAY_MS; its report keeps OWN_FULL
// from `wants`.
export const join = (room, name, {plain = false, takes = plain ? 0 : AV1 | HEVC, caps = null,
	wants = true, stick = false, leaf = stick, old = false, elsewhere = 0, turn = false,
	id = ids++} = {}) => {
	const viewer = {id, name, takes, caps, wants, leaf, old, elsewhere, turn, stick, stepped: false,
		away: false, parent: -1, asked: 0, named: 0, says: 0, got: null, makes: null,
		encodes: null, neededAt: -Infinity};
	room.viewers.set(viewer.id, viewer);
	peers.sawRoute(viewer.id, turn || !!room.sharerTurn);
	if (~takes & STRONG_CODECS) room.share.cannot.set(viewer.id, ~takes & STRONG_CODECS);
	if (stick) room.share.no1440.add(viewer.id);
	ask(room, viewer);
	return viewer;
};
// A room laid out by hand: the viewers of `list` ([name, options] each) join, the first three
// straight to the sharer, and then each one named in `under` is put under the viewer named beside
// it, as if it had been sent there. Returns them by name.
export const layout = (room, list, under) => {
	const made = {};
	for (const [name, options] of list) made[name] = join(room, name, options);
	for (const [name, parent] of Object.entries(under)) {
		const viewer = made[name];
		leave(room, viewer);
		room.relayed.delete(viewer.id);
		room.waiting.delete(viewer.id);
		viewer.parent = made[parent].id;
	}
	return made;
};
// `viewer` lets go of its source and asks the sharer at once, on the reports the sharer has by
// then: a watch that left a source takes no place under it again (streams.js's `avoid`), so one
// named nothing else goes to the relay.
export const drops = (room, viewer) => ask(room, viewer, 0, viewer.parent);
// `viewer` falls to the relay now (its source went away, or its route broke): its own viewers
// lose it as their source.
export const toRelay = (room, viewer) => {
	orphan(room, viewer);
	leave(room, viewer);
	viewer.parent = -1;
	room.waiting.delete(viewer.id);
	room.relayed.add(viewer.id);
};
// `viewer` turns its bandwidth saver on: it lets its viewers go and takes none.
export const saver = (room, viewer) => {
	viewer.leaf = true;
	orphan(room, viewer);
};
// `viewer` leaves the room.
export const part = (room, viewer) => {
	orphan(room, viewer);
	leave(room, viewer);
	room.viewers.delete(viewer.id);
	room.share.cannot.delete(viewer.id);
	room.share.no1440.delete(viewer.id);
	peers.sawRoute(viewer.id, null);
};
// Everyone asks, the stream flows, and each direct viewer reports; twice, since what a viewer
// asks for depends on what it last got.
export const settle = (room) => {
	// Whether each viewer's connection to its source runs through TURN (`viaTurn`, its report's
	// TURNED): one end's network lets nothing else through.
	for (const viewer of room.viewers.values()) {
		const source = viewer.parent > 0 ? room.viewers.get(viewer.parent) : null;
		viewer.viaTurn = viewer.parent >= 0 && (!!viewer.turn
			|| (source ? !!source.turn : !!room.sharerTurn));
	}
	for (let pass = 0; pass < 2; pass++) {
		requests(room);
		for (const peer of room.share.peers.values()) {
			const viewer = room.viewers.get(peer.id);
			Object.assign(peer, {asked: viewer.asked, named: viewer.named, want: viewer.asked,
				takes: viewer.says});
		}
		feed(room);
	}
	for (const peer of room.share.peers.values()) {
		peer.tree = direct.heard(room.share, peer, entries(room, room.viewers.get(peer.id), 0));
	}
};
// How many viewers' streams cross the server: through TURN on their way from their source
// (`turn`), or through the relay (`relay`); `extra` counts the hops through TURN only because of
// who passes the stream on (the viewer could have had it from someone else for nothing).
export const crossing = (room) => {
	let turn = 0, relay = 0, extra = 0;
	for (const viewer of room.viewers.values()) {
		if (viewer.parent < 0) relay++;
		else if (viewer.viaTurn) {
			turn++;
			if (!viewer.turn && !(viewer.parent === 0 && room.sharerTurn)) extra++;
		}
	}
	return {turn, relay, extra};
};
// Everyone without a source asks the sharer at the same moment, so on the same reports: viewers
// that lose a source together all ask within milliseconds, before one the sharer takes has
// connected and reported. Those it holds are answered again as its page does (direct.js's
// `upkeep`), here ROUNDS times a second, a returning viewer only once no joiner is held. False
// when there is nobody to answer. They are answered in the order they joined, unless a test sets
// `room.order` (a list of viewers in, the same in its own order out).
const ROUNDS = 4;
const asks = (room) => {
	const joining = [...room.waiting.keys()].some((id) => !room.back.has(id));
	const asking = [...room.viewers.values()].filter((viewer) => viewer.parent < 0
		&& !room.relayed.has(viewer.id)
		&& !(joining && room.back.has(viewer.id) && room.waiting.has(viewer.id)));
	for (const viewer of room.order ? room.order(asking) : asking) {
		const waited = room.waiting.get(viewer.id);
		ask(room, viewer, waited === undefined ? 0 : waited + 1000 / ROUNDS, -1,
			room.back.has(viewer.id));
	}
	return asking.length > 0;
};
// The share's worker hears how many ask for a plain codec: what the sharer's page told it, and the
// relay's count of its own viewers (encoder.worker.js's `audience`).
const act = (room) => {
	for (const message of room.told.splice(0)) room.directAsks = message.plain;
	const count = (room.directAsks || 0) + relayAsks(room);
	if (count > 0) room.until = 0;
	else if (room.asks > 0) room.until = sim.clock + FORM_HOLD_MS;
	room.asks = count;
	room.replan();
};
// Everyone reports, but where the sharer has just taken several viewers and holds asks, the last
// one's first report comes a round after the others': the held asks are answered as soon as the
// first reports say who has room, so those named first fill up before the last has anyone.
const hear = (room) => {
	const fresh = [...room.share.peers.values()].filter((peer) => !peer.tree);
	settle(room);
	if (fresh.length > 1 && room.waiting.size) fresh.at(-1).tree = null;
};
// One second: requests and reports, the viewers without a source asking again, the worker's
// plan, the planner, then its moves.
// A `relay` from the sharer (a `demote`) puts that viewer on the relay.
export const second = (room) => simulated(() => {
	sim.clock += 1000;
	due();
	pass(room);
});
// What happens in that second, on a clock already moved on (screens-sim.mjs moves it once for
// every screen).
export const pass = (room) => {
	const {share} = room;
	// The members present, as the sharer's page's room knows them (engine.tick's `here`).
	share.here = new Set(room.viewers.keys());
	// What the direct viewers ask for reaches the share's worker at once, so one that asks for a
	// plain codec before a converter has it turns the share to H.264 within the same second.
	const tell = () => {
		direct.refresh(share);
		act(room);
	};
	hear(room);
	tell();
	for (let round = 0; round < ROUNDS && asks(room); round++) {
		hear(room);
		tell();
	}
	settle(room);
	// The most the sharer served, and for how many seconds in a row it has served past
	// MAX_DIRECT (`over`; `overMost`, the longest run).
	const serves = share.peers.size;
	room.most = Math.max(room.most, serves);
	room.over = serves > direct.MAX_DIRECT ? room.over + 1 : 0;
	room.overMost = Math.max(room.overMost, room.over);
	tell();
	direct.balance(share);
	act(room);
	for (const {to, signal, payload} of share.outbox.splice(0)) {
		const viewer = room.viewers.get(to);
		if (!viewer) continue;
		if (signal === 'relay') {
			room.moves.push([viewer.name, 'relay']);
			toRelay(room, viewer);
			continue;
		}
		if (signal !== 'forward') continue;
		const [first] = payload.via, source = room.viewers.get(first);
		room.moves.push([viewer.name, first === viewer.parent || !source ? 'sharer' : source.name]);
		if (first === viewer.parent || !source) ask(room, viewer);
		else if (!closed(source) && kids(room, first).length < FAN_OUT) {
			leave(room, viewer);
			viewer.parent = first;
		}
	}
	settle(room);
};
export const run = (room, seconds) => {
	for (let at = 0; at < seconds; at++) second(room);
};
// What a viewer gets, in a word: its codec ('av1', 'hevc', 'h264'), 'world' or 'relay'.
export const codecOf = (room, viewer) => {
	const got = gets(room, viewer);
	return got.codec ? NAMES[got.codec] : got.layer;
};
// The room as a line per viewer, for a failing test to print: who it watches through and what
// it gets (a converter's stream marked with a star).
export const picture = (room) => [...room.viewers.values()].map((viewer) => {
	const source = viewer.parent > 0 ? room.viewers.get(viewer.parent).name
		: viewer.parent === 0 ? 'sharer' : 'nobody';
	const star = gets(room, viewer).layer === 'conv' ? '*' : '';
	return `${viewer.name} <- ${source}: ${codecOf(room, viewer)}${star}`;
}).join('\n');
// Who is badly served: a viewer on the relay or waiting, one sent a codec it does not take, one
// that wants the full layer and gets less, and (`strict`) one that takes the share's codec and
// gets another.
export const trouble = (room, strict = true) => [...room.viewers.values()].filter((viewer) => {
	const got = gets(room, viewer);
	if (viewer.parent < 0 || got.layer === 'relay') return true;
	if (got.layer === 'world') return wanting(viewer);
	if (!((viewer.takes | H264) & got.codec)) return true;
	if (viewer.stick && largeRung(got.rung)) return true;
	return strict && wanting(viewer) && !!(viewer.takes & room.codec) && got.codec !== room.codec
		&& !viewer.stick;
}).map((viewer) => viewer.name);
// Whose picture of a 1440p share is no larger than 1080p, sticks aside.
export const shrunk = (room) => [...room.viewers.values()].filter((viewer) => !viewer.stick
	&& largeRung(room.rung) && wanting(viewer) && !largeRung(gets(room, viewer).rung ?? -1))
	.map((viewer) => viewer.name);
// How many viewers a converter's stream reaches, by the codec it is in.
export const converted = (room) => {
	const count = {};
	for (const viewer of room.viewers.values()) {
		const got = gets(room, viewer);
		if (got.layer === 'conv') count[NAMES[got.codec]] = (count[NAMES[got.codec]] || 0) + 1;
	}
	return count;
};
// How deep `viewer` watches: 1 from the sharer itself, 0 on the relay or waiting.
export const level = (room, viewer) => {
	let depth = 0;
	for (let at = viewer; at && at.parent >= 0; at = room.viewers.get(at.parent)) {
		if (++depth > room.viewers.size) throw new Error(`a loop of viewers: ${at.name}`);
		if (at.parent === 0) return depth;
	}
	return 0;
};
