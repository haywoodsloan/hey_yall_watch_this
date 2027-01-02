// Several screens shared in one room, for the unit tests of the planning: one simulated room
// (room-sim.mjs) a screen, each planned by its own sharer's page as in a real one, and the people
// in them, each with one page and one upload. What a person's page measures of that upload, says of
// it in its reports, and lets go of when it falls short is the engine's own (capacity.js), run on
// that page's own links and measure: the engine keeps both once a page, so each person's are put
// in place while their page works (`as`). Uploads are in Mbit/s.

import * as S from './room-sim.mjs';

const {direct, sim, gets, kids} = S;
const cap = await import('../../../web/js/engine/capacity.js');
const convert = await import('../../../web/js/engine/convert.js');
const {links} = await import('../../../web/js/engine/state.js');
const {AutoQuality} = await import('../../../web/js/auto-quality.js');
const {ladder} = await import('../../../web/js/engine/ladder.js');
const screens = await import('../../../web/js/engine/screens.js');
const {FAST} = await import('../../../web/js/engine/upload-check.js');
const {HOLD_MS, REFUSED_MS, Return} = await import('../../../web/js/return.js');
export {sim};
const M = 1e6;
// What a converter sends a viewer: 1080p60 in H.264, with sound.
const CONV_BITS = 6.16e6;

let ids = 500, linkIds = 5000, page = null;
// A page as it opens: no links and no measure.
const makePage = () => {
	const kept = {...cap.page};
	cap.forget();
	const fresh = {measure: {...cap.page}, links: new Map()};
	Object.assign(cap.page, kept);
	return fresh;
};
const put = (one) => {
	links.clear();
	if (one) {
		for (const [id, link] of one.links) links.set(id, link);
		Object.assign(cap.page, one.measure);
	}
	page = one;
};
const keep = () => {
	if (!page) return;
	page.links = new Map(links);
	page.measure = {...cap.page};
};
// Does `work` on `person`'s own page.
export const as = (person, work) => {
	const outer = page;
	keep();
	put(person.page);
	try {
		return S.simulated(work);
	} finally {
		keep();
		put(outer);
	}
};

// The people of a room: {name, up, gpu, plain, leaf, old, big}. `up` is their upload, `gpu` what
// it converts, `big` a monitor that draws every screen large (else each is small once there are
// two), and `old` a page from before pages said what they plan to one another. With `checks` in
// the options every page finds out what its upload carries, as upload-check.js does (`check`).
export const world = (people, options = {}) => ({options, shares: [], log: [], moved: [], post: [],
	t0: sim.clock,
	people: new Map(people.map((one) => [one.name, {id: ids++, send: 0, wanted: 0, over: 0, most: 0,
		page: makePage(), watches: new Map(), ...one}]))});
const log = (w, line) => { w.log.push(`${((sim.clock - w.t0) / 1000).toFixed(0)}s ${line}`); };
const wants = (w, person) => !!person.big || w.shares.length <= 1;
const restage = (w) => {
	for (const room of w.shares) {
		for (const viewer of room.viewers.values()) viewer.wants = wants(w, room.who.get(viewer.id));
	}
};
// What `viewer`'s page says of itself in its report, from its watch as the engine reads it. Its
// GPU converts for two screens at most (convert.js), and says what else it does (gpu.js).
const says = (w, person, room, viewer) => {
	const link = person.watches.get(room);
	Object.assign(viewer, as(person, () => {
		const up = cap.uploadFor(link);
		const others = [...links.values()].filter((other) => other !== link && other.conv).length;
		return {caps: others < convert.MAX_CONVERTS ? person.gpu || null : null,
			elsewhere: S.gpu.elsewhere(link), fineUp: cap.fine(up),
			noRoom: !cap.holds(up, direct.sendsAll(link) + direct.sendsEach(link)),
			guess: cap.guessing(link, true)};
	}));
};
// What a sharer's page does within moments of naming someone a place: the other sharers hear of it.
const say = (room) => {
	screens.tell(room.share, direct.survey(room.share, sim.clock).nodes, sim.clock);
};
export const enter = (w, room, name) => {
	const person = w.people.get(name);
	const link = {id: linkIds++, role: 'watch', state: 'live', direct: true, tree: true,
		peers: new Map(), refused: new Map(), layers: [direct.layerState(), direct.layerState()],
		outbox: [], directBytes: 0, bytes: 0, layer: 1, upstream: 1};
	person.page.links.set(link.id, link);
	person.watches.set(room, link);
	room.who.set(person.id, person);
	const viewer = as(room.owner, () => {
		const made = S.join(room, name, {id: person.id, plain: !!person.plain, takes: person.takes,
			caps: person.gpu || null, leaf: !!person.leaf, wants: wants(w, person),
			turn: !!person.turn, apart: person.apart || []});
		say(room);
		return made;
	});
	Object.assign(viewer, {source: undefined, moves: 0, late: 0, relay: 0, hops: 0,
		ret: new Return(null, {})});
	link.inBits = direct.layerBits(room.share)[viewer.wants ? 1 : 0];
	// Its page checks its upload from now on (`second`), before it passes anything on.
	person.beside ??= as(person, () => cap.carrying());
	says(w, person, room, viewer);
	return viewer;
};
// `owner` starts sharing, and everyone else in `order` asks for it, in that order.
export const share = (w, owner, order = [...w.people.keys()], options = {}) => {
	const person = w.people.get(owner);
	check(w, person, true);
	const room = as(person, () => S.makeRoom({...w.options, ...options, beside: true}));
	const took = (source) => {
		serve(w);
		says(w, room.who.get(source.id), room, source);
		say(room);
	};
	Object.assign(room, {owner: person, who: new Map(), took, done: 0, choice: room.rung,
		auto: new AutoQuality(), sent: {fullFrames: 0, quality: {lost: 0}}});
	room.share.me = person.id;
	room.share.here = new Set([...w.people.values()].filter((one) => one !== person)
		.map((one) => one.id));
	// It starts at a rung its upload is known to hold.
	if (w.options.checks) {
		room.rung = as(person, () => room.auto.tick(0, room.rung, sentBy(room, 0)));
		room.replan();
	}
	w.shares.push(room);
	wire(w, room);
	restage(w);
	log(w, `${owner} starts sharing`);
	for (const name of order) if (name !== owner) enter(w, room, name);
	return room;
};
// The sharers' pages hear each other's plans (screens.js), at once, or, with the world's `apart`,
// only once every page has planned its second: the most two pages can miss of each other. A page
// from before that (`old`) neither says nor hears any.
const wire = (w, room) => {
	const between = (one, other) => screens.meet(one.share, other.owner.id, {close() {},
		send: (bytes) => {
			const word = () => screens.hear(other.share, one.owner.id, bytes);
			if (w.options.apart) w.post.push(word);
			else word();
		}});
	for (const other of w.shares) {
		if (other === room || other.owner.old || room.owner.old) continue;
		between(room, other);
		between(other, room);
	}
};
const deliver = (w) => { for (const word of w.post.splice(0)) word(); };
const unwatch = (w, room, viewer) => {
	const person = room.who.get(viewer.id);
	as(room.owner, () => S.part(room, viewer));
	person.page.links.delete(person.watches.get(room).id);
	person.watches.delete(room);
	room.who.delete(viewer.id);
};
export const stop = (w, owner) => {
	const room = w.shares.find((one) => one.owner.name === owner);
	for (const viewer of [...room.viewers.values()]) unwatch(w, room, viewer);
	w.shares = w.shares.filter((one) => one !== room);
	for (const other of w.shares) screens.part(other.share, room.owner.id);
	room.owner.page.links.delete(room.share.id);
	restage(w);
	log(w, `${owner} stops sharing`);
};
// `one` ({name, up, ...}) joins the room and asks for every screen at once.
export const joins = (w, one) => {
	w.people.set(one.name, {id: ids++, send: 0, wanted: 0, over: 0, most: 0, page: makePage(),
		watches: new Map(), ...one});
	log(w, `${one.name} joins`);
	for (const room of w.shares) enter(w, room, one.name);
};
export const leaves = (w, name) => {
	const person = w.people.get(name);
	if (w.shares.some((room) => room.owner === person)) stop(w, name);
	for (const room of w.shares) {
		for (const viewer of [...room.viewers.values()]) {
			if (viewer.id === person.id) unwatch(w, room, viewer);
		}
	}
	w.people.delete(name);
	log(w, `${name} leaves`);
};

export const viewerOf = (w, owner, name) => {
	const room = w.shares.find((one) => one.owner.name === owner);
	return room.viewers.get(w.people.get(name).id);
};
// What `viewer` receives a second, which is what it sends each viewer that takes it as it comes.
const rate = (room, viewer) => {
	const bits = direct.layerBits(room.share), got = gets(room, viewer).layer;
	return got === 'relay' ? 0 : got === 'world' ? bits[0] : got === 'conv' ? CONV_BITS : bits[1];
};
const copies = (room, viewer) => kids(room, viewer.id).map((kid) =>
	(gets(room, kid).layer === 'conv' ? CONV_BITS : rate(room, viewer)));
const sum = (list) => list.reduce((total, one) => total + one, 0);
// Each page's watches serve who the rooms say: one that came is new, one that went is let go as
// the engine does it.
const serve = (w) => {
	for (const room of w.shares) {
		for (const viewer of room.viewers.values()) {
			const person = room.who.get(viewer.id), link = person.watches.get(room);
			const now = new Set(kids(room, viewer.id).map((kid) => kid.id));
			as(person, () => {
				for (const id of [...link.peers.keys()]) if (!now.has(id)) direct.dropPeer(link, id);
				link.layers[1].strong = !!room.share.plan.strong;
				link.fullVideo = {codec: room.codec};
				for (const id of now) {
					if (!link.peers.has(id)) {
						link.peers.set(id, {id, open: true, demoted: false, dc: S.channel(), layer: 1,
							want: 1, slow: 0, since: sim.clock, behindAt: -Infinity});
					}
					// What it asks for and takes says whether it is sent the conversion.
					const {asked, named, says: takes} = room.viewers.get(id);
					Object.assign(link.peers.get(id), {asked, named, takes});
				}
			});
		}
	}
};
// A second of the stream: what everyone sends, and, where that is more than their upload
// carries, everyone they send to falls behind.
const flow = (w) => {
	for (const person of w.people.values()) person.wanted = 0;
	const sends = [];
	for (const room of w.shares) {
		const bits = direct.layerBits(room.share), own = cap.sharerBits(room.share, bits);
		// The relay takes one copy of each picture somebody there asks for, over the same upload.
		const there = [...room.viewers.values()].filter((viewer) => viewer.parent < 0
			&& (room.relayed.has(viewer.id) || room.back.has(viewer.id)));
		const relay = sum([0, 1].map((layer) => (there.some((viewer) =>
			(viewer.wants ? 1 : 0) === layer) ? bits[layer] : 0)));
		sends.push({person: room.owner, link: room.share, bits: own + relay,
			to: [...kids(room, 0), ...there]});
		for (const viewer of room.viewers.values()) {
			const person = room.who.get(viewer.id), link = person.watches.get(room);
			link.bytes += rate(room, viewer) / 8;
			const each = copies(room, viewer);
			// A page has no slot for a third conversion: the last to ask for one is turned down
			// (convert.js's `offers`), and the first two go on.
			const others = [...person.watches.values()].filter((one) => one !== link && one.conv);
			if (viewer.encodes && !link.conv && others.length >= convert.MAX_CONVERTS) {
				viewer.makes = viewer.encodes = viewer.caps = null;
			}
			link.conv = viewer.encodes ? {...ladder().rungs[viewer.encodes.rung], state: 'ready',
				bitrate: CONV_BITS - direct.SOUND_BITS, at: sim.clock} : null;
			sends.push({person, link, bits: sum(each), to: kids(room, viewer.id)});
		}
	}
	for (const {person, bits} of sends) person.wanted += bits;
	for (const {person, link, bits, to} of sends) {
		const part = Math.min(1, person.up * M / Math.max(1, person.wanted));
		link.directBytes += bits * part / 8;
		if (link.role === 'share') steps(w.shares.find((room) => room.share === link), part);
		if (part === 1) continue;
		for (const peer of link.peers.values()) peer.behindAt = sim.clock;
		// One the sharer sends straight to is late for the sharer's upload, not its own: it still
		// takes viewers (direct.js's `late`).
		const until = link.role === 'share' ? 'behindUntil' : 'weakUntil';
		for (const kid of to) kid[until] = sim.clock + direct.WEAK_MS;
	}
	for (const person of w.people.values()) {
		person.most = Math.max(person.most, person.wanted);
		if (person.wanted > person.up * M) {
			if (!person.short) {
				log(w, `${person.name} is short: ${(person.wanted / M).toFixed(1)} wanted of ${person.up}`);
			}
			person.over++;
		}
		person.short = person.wanted > person.up * M;
	}
};
// A sharer whose upload falls short loses pictures for all its viewers and steps its share down,
// as the page does (auto-quality.js).
const steps = (room, part) => {
	const {share, sent, choice} = room, rungs = ladder().rungs;
	if (![...share.peers.values()].some((peer) => peer.want)) return;
	const made = rungs[room.rung].framerate, lost = Math.round(made * (1 - part));
	sent.fullFrames += made - lost;
	room.rung = room.auto.tick(1, choice, as(room.owner, () => sentBy(room, lost)));
};
// What a share's stats say of it after `lost` pictures more were lost (quality.js).
const sentBy = ({share, sent}, lost) => Object.assign(sent, {quality: {lost: sent.quality.lost + lost,
	slow: 0, strong: !!share.plan.strong, room: cap.SAFE * cap.uploadFor(share), alias: false,
	width: share.plan.width, height: share.plan.height, rate: share.plan.framerate}});
// `person`'s page checks its upload before it shares or, as it watches, before it passes anything
// on, and again once its measure has stood as long as the engine lets it (`calmed`). A quick one
// is found only quick, and one checked beside pictures the page is sending reads a fifth low.
const check = (w, person, sharing = false) => {
	if (!w.options.checks) return;
	as(person, () => {
		const beside = person.checked ? cap.carrying() : person.beside ?? cap.carrying();
		if (person.checked ? !(cap.page.checks && cap.calmed(sim.clock)) : beside && !sharing) return;
		const found = person.up * M * (beside ? 0.8 : 1);
		person.checked = true;
		cap.checked(found >= FAST ? Infinity : found, beside);
	});
};
// Every page measures its upload, lets a viewer go where it must, and says so.
const measure = (w) => {
	const gone = [];
	for (const person of w.people.values()) {
		as(person, () => {
			for (const link of links.values()) cap.meter(link);
			for (const [room, link] of person.watches) {
				const before = [...link.peers.keys()];
				cap.shed(link);
				for (const id of before) {
					if (!link.peers.has(id)) gone.push([room, room.viewers.get(id), person]);
				}
			}
		});
	}
	// Nobody let go of is anyone's source until it has one again.
	for (const [, kid] of gone) kid.parent = -1;
	for (const [room, kid, person] of gone) {
		log(w, `${person.name} lets go of ${kid.name} in ${room.owner.name}'s tree`);
		as(room.owner, () => {
			S.ask(room, kid, 0, person.id);
			say(room);
		});
	}
	for (const room of w.shares) {
		for (const viewer of room.viewers.values()) says(w, room.who.get(viewer.id), room, viewer);
	}
};
// When a viewer on the relay tries the direct route again, as its page decides it: return.js's
// own waits, run on the simulated clock. `ret.asked` is when its probe asked, while the sharer
// holds it. A probe that is placed becomes the watch; one that nobody took, or that the sharer
// held for HOLD_MS, waits longer.
const comeBack = (room, viewer) => {
	const {ret} = viewer, relayed = room.relayed.has(viewer.id);
	if (ret.asked) {
		if (viewer.parent >= 0) {
			ret.asked = 0;
			return ret.returned(sim.clock);
		}
		if (!relayed && sim.clock - ret.asked < HOLD_MS) return;
		ret.asked = 0;
		ret.failed(sim.clock);
		if (relayed && viewer.refused) ret.at = Math.max(ret.at, sim.clock + REFUSED_MS);
		room.waiting.delete(viewer.id);
		room.back.delete(viewer.id);
		room.relayed.add(viewer.id);
		return;
	}
	if (!relayed) {
		ret.on = false;
		return;
	}
	if (!ret.on) {
		ret.on = true;
		return ret.fellBack(sim.clock);
	}
	if (!ret.due(sim.clock)) return;
	ret.asked = sim.clock;
	as(room.owner, () => {
		S.returns(room, viewer);
		say(room);
	});
};
// Counts what each viewer went through: its changes of source (`moves`), and its seconds behind
// (`late`) and on the relay or nowhere (`relay`). One on the relay tries again (`comeBack`).
const tally = (w) => {
	for (const room of w.shares) {
		for (const viewer of room.viewers.values()) {
			const away = viewer.parent < 0 || room.relayed.has(viewer.id);
			const source = away ? -1 : viewer.parent;
			if (viewer.source !== undefined && source !== viewer.source) viewer.moves++;
			viewer.source = source;
			if (Math.max(viewer.weakUntil || 0, viewer.behindUntil || 0) > sim.clock) viewer.late++;
			viewer.hops += S.level(room, viewer);
			if (away) viewer.relay++;
			comeBack(room, viewer);
		}
	}
};
// One second of everyone's.
export const second = (w) => {
	sim.clock += 1000;
	S.simulated(S.due);
	for (const room of w.shares) {
		const name = (id) => (id > 0 ? room.who.get(id).name : room.owner.name);
		const from = new Map([...room.viewers.values()].map((one) => [one.name, name(one.parent)]));
		as(room.owner, () => S.pass(room));
		for (const [who, to] of room.moves.slice(room.done)) {
			const move = {at: sim.clock, by: room.owner.name, who, from: from.get(who),
				to: to === 'sharer' ? room.owner.name : to};
			w.moved.push(move);
			log(w, `${move.by}'s page moves ${who} from ${move.from} to ${move.to}`);
		}
		room.done = room.moves.length;
	}
	// A new viewer's check takes most of its first second: until then its reports offer to take
	// viewers with no measure, and the sharers' pages plan by that.
	for (const person of w.people.values()) if (person.watches.size || person.checked) check(w, person);
	deliver(w);
	serve(w);
	flow(w);
	measure(w);
	serve(w);
	tally(w);
};
export const run = (w, seconds) => {
	for (let at = 0; at < seconds; at++) second(w);
};
// What the room went through so far: changes of source, viewer-seconds behind and on the relay,
// hops the stream took to each viewer each second, and person-seconds of an upload short.
export const cost = (w) => {
	const all = w.shares.flatMap((room) => [...room.viewers.values()]);
	return {moves: sum(all.map((one) => one.moves)), late: sum(all.map((one) => one.late)),
		relay: sum(all.map((one) => one.relay)), hops: sum(all.map((one) => one.hops)),
		short: sum([...w.people.values()].map((one) => one.over))};
};
// How often two sharers' pages moved a viewer off the same person, or onto the same person, within
// `ms` of each other.
export const clashes = (w, ms = 3000) => w.moved.reduce((count, one, at) => count
	+ w.moved.slice(at + 1).filter((other) => other.by !== one.by && other.at - one.at <= ms
		&& (other.from === one.from || other.to === one.to)).length, 0);
// The rooms and the uploads in lines, for a failing test (or a person) to read.
export const picture = (w) => {
	const lines = [];
	for (const room of w.shares) {
		lines.push(room.owner.name);
		const walk = (id, depth) => {
			for (const kid of kids(room, id)) {
				lines.push(`${'  '.repeat(depth)}${kid.name}: ${S.codecOf(room, kid)}`);
				walk(kid.id, depth + 1);
			}
		};
		walk(0, 1);
		const lost = [...room.viewers.values()].filter((one) => one.parent < 0);
		if (lost.length) lines.push(`  relay: ${lost.map((one) => one.name).join(' ')}`);
	}
	for (const person of w.people.values()) {
		const {upload} = person.page.measure;
		lines.push(`${person.name} sends ${(person.wanted / M).toFixed(1)} of ${person.up}`
			+ (upload ? ` (measured ${(upload / M).toFixed(1)})` : ''));
	}
	return lines.join('\n');
};
