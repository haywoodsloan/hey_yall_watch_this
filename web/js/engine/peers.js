// Peer connections: the one WebRTC connection two members of a room share, whatever streams
// pass between them.
//
// Each stream a member takes from another (as its sharer's viewer, or a forwarder's) is a data
// channel of its own on that connection (`open`), so a second stream between the same two
// starts without another handshake, everything between them shares one congestion window
// instead of competing, and a pair that cannot connect is found out once (`reachable`) rather
// than once per stream. Channels are apart on the wire too: a backlog on one never holds up
// another, which takes its turn message by message.
//
// The member with the lower id offers. The other asks it to (`call`) and may make its
// channels meanwhile: they open with the connection. The handshake's signals go through the
// server (`peer_signal`), each tagged with the connection's `session`, its offerer's pick, so
// one meant for a connection since replaced is dropped. A connection that never formed within
// CONNECT_MS (less than a watch waits for its stream, so the watch learns why it got none), or
// failed before it did, blocks its pair for BLOCK_MS, doubling up to MAX_BLOCK_MS, and the
// next one that forms clears that. One with no stream on it for IDLE_MS is closed, and says so
// (`bye`). One that formed and then lost its route (the browser's `disconnected`) has LOST_MS
// to find it again before it is closed the same way, unblocked, so the streams on it start
// over on a new connection at once: left alone, a browser takes half a minute to call it
// failed.
//
// Where the room has a TURN server, two members who cannot reach each other directly connect
// through it. That works like any connection but spends the server's bandwidth, so each
// connection is looked at once it forms and every LOOK_MS after (`relayed`): its chosen route
// has a `relay` candidate at either end. What was last seen of a member is remembered while
// they stay, connection or no connection.
//
// A connection also carries the two members' voices on the browser's own call audio where both
// pages can (call.js): the offerer's first offer has one audio transceiver (`pair.voice`) beside
// its channels, which the answerer takes up before it answers. Everything on the connection
// shares one route (`max-bundle`), so the audio adds no candidates to the handshake.

import {answerVoice, callable, offerVoice} from './call.js';

export const CONNECT_MS = 7000, IDLE_MS = 30000, BLOCK_MS = 15000, MAX_BLOCK_MS = 60000;
export const LOST_MS = 3000, LOOK_MS = 10000;
// The channel the offerer makes so that its offer has something to carry.
export const CONTROL = 'hywt';
export const rtc = typeof RTCPeerConnection === 'function';
const BUNDLE = {bundlePolicy: 'max-bundle'};

const pairs = new Map(), blocked = new Map(), seen = new Map();
// For the tests: the members this page's connections find no route to, as behind a network
// that lets nothing through but the server (`window.__hywtMediaNoRoute = [ids]`), and those
// it reaches only through a TURN server (`window.__hywtMediaTurnOnly = {members: [ids],
// servers: [...]}`).
const cut = (id) => Array.isArray(globalThis.__hywtMediaNoRoute)
	&& globalThis.__hywtMediaNoRoute.includes(id);
const through = (id) => {
	const only = globalThis.__hywtMediaTurnOnly;
	return only && Array.isArray(only.members) && only.members.includes(id) ? only.servers : null;
};
// Whether a connection's chosen route goes through a relay, from its statistics; null while
// no route is chosen.
export const relayedIn = (stats) => {
	const reports = new Map();
	stats.forEach((report) => reports.set(report.id, report));
	let chosen = null;
	for (const report of reports.values()) {
		if (report.type === 'transport' && report.selectedCandidatePairId) {
			chosen = reports.get(report.selectedCandidatePairId) || chosen;
		}
	}
	// A browser that names no chosen pair on its transport marks the pair itself.
	for (const report of reports.values()) {
		if (!chosen && report.type === 'candidate-pair' && (report.selected
			|| (report.nominated && report.state === 'succeeded'))) chosen = report;
	}
	if (!chosen) return null;
	return [chosen.localCandidateId, chosen.remoteCandidateId].some((end) => {
		const candidate = reports.get(end);
		return !!candidate && candidate.candidateType === 'relay';
	});
};
// Looks at a connection's route and saves it. Resolves to what this look found: null with no route
// chosen, and for one answered after a later look, or for a connection since closed or replaced.
const look = (pair) => {
	pair.lookedAt = performance.now();
	const number = ++pair.looks;
	let asked;
	try {
		asked = pair.pc.getStats();
	} catch (e) {
		return Promise.resolve(null);
	}
	return Promise.resolve(asked).then((stats) => {
		const found = relayedIn(stats);
		if (pairs.get(pair.id) !== pair || number < pair.found) return null;
		pair.found = number;
		if (found !== null) seen.set(pair.id, found);
		return found;
	}, () => null /* closing */);
};
// A fresh look at the route of the connection to member `id` (`look`), which is never made for it:
// null with none open.
export const route = (id) => {
	const pair = pairs.get(id);
	return pair && pair.state === 'open' ? look(pair) : Promise.resolve(null);
};
// The bytes a connection put on the wire since it was made, from its statistics, headers and
// resends included: its transport's count, or its routes' together from a browser that gives
// its transport none. Null while nothing says.
export const sentIn = (stats) => {
	let whole = null, routes = null;
	stats.forEach((report) => {
		if (!Number.isFinite(report.bytesSent)) return;
		if (report.type === 'transport') whole = (whole || 0) + report.bytesSent;
		else if (report.type === 'candidate-pair') routes = (routes || 0) + report.bytesSent;
	});
	return whole === null ? routes : whole;
};
// What this page's connections put on the wire a second, together, asked of the browser every
// WIRE_MS: `rate` (bits a second, over the last WIRE_SPAN_MS), as found at `at`. A channel's own
// count says when a message left its queue, which is also so of one its connection gave up
// (pictures.js) and of one that waits in the connection for its turn, so on an uplink with more
// to carry than it can the channels seemed to drain a third to one and a half times what it
// carried, a different share each second (Dec 22): only this says what went out.
export const WIRE_MS = 1000, WIRE_SPAN_MS = 3000, WIRE_FRESH_MS = 2500;
const wire = {rate: 0, at: -Infinity, askedAt: -Infinity, asking: false};
// The bits a second a connection sent, from its counts of the last WIRE_SPAN_MS (`pair.sent`):
// null with nothing to go by, one never asked before among them.
const sentBy = async (pair) => {
	try {
		const bytes = sentIn(await pair.pc.getStats()), at = performance.now();
		if (bytes === null) return null;
		const sent = [...(pair.sent || []), {bytes, at}];
		while (sent.length > 2 && at - sent[0].at > WIRE_SPAN_MS + WIRE_MS / 2) sent.shift();
		pair.sent = sent;
		return at > sent[0].at ? Math.max(0, bytes - sent[0].bytes) * 8000 / (at - sent[0].at) : null;
	} catch (e) {
		return null;
	}
};
const weigh = (now) => {
	if (wire.asking || now - wire.askedAt < WIRE_MS) return;
	wire.askedAt = now;
	const asked = [...pairs.values()].filter((pair) => pair.state === 'open' && pair.channels.size);
	if (!asked.length) return;
	wire.asking = true;
	Promise.all(asked.map(sentBy)).then((rates) => {
		wire.asking = false;
		if (rates.includes(null)) return;
		wire.rate = rates.reduce((sum, rate) => sum + rate, 0);
		wire.at = performance.now();
	});
};
// That rate where it was found within WIRE_FRESH_MS of `now`, else null: a browser that says
// nothing of it, or a connection made since.
export const wireRate = (now) => (now - wire.at < WIRE_FRESH_MS ? wire.rate : null);
// For tests: what the browser would have said at `at`.
export const sawWire = (rate, at) => Object.assign(wire, {rate, at});
// Whether what reaches member `id` goes through a relay: true or false as last seen, null
// while unknown.
export const relayed = (id) => (seen.has(id) ? seen.get(id) : null);
// Whether this page reaches any member without a relay, as last seen: then a relayed route to
// another says something about that member, not about this page's own network.
export const anyDirect = () => [...seen.values()].includes(false);
// For tests: what a look at the connection to member `id` found (null: nothing yet).
export const sawRoute = (id, found) => {
	if (found === null) seen.delete(id);
	else seen.set(id, !!found);
};
let me = 0, ice = [], send = () => {}, incoming = () => false;

// Who this page is (its member id), the room's ICE servers, `send(to, signal, payload)` for a
// handshake's signals and `incoming(from, label, channel)` for a channel another member
// opened, which returns whether anything here took it. A new id starts everything over.
export const configure = (options) => {
	if (options.me !== me) reset();
	me = options.me || 0;
	ice = Array.isArray(options.ice) ? options.ice : [];
	send = options.send || (() => {});
	incoming = options.incoming || (() => false);
};
// This page's member id, 0 before it has one.
export const myId = () => me;
// Closes a channel so that whoever holds it hears, whatever the browser does about events
// for a channel its own side closed.
const shut = (dc) => {
	const ended = dc.onclose;
	dc.onclose = null;
	try { dc.close(); } catch (e) { /* already closed */ }
	if (ended) ended();
};
const close = (pair, failed, quiet) => {
	if (pairs.get(pair.id) !== pair) return;
	pairs.delete(pair.id);
	pair.state = 'closed';
	if (failed) {
		const last = blocked.get(pair.id);
		const wait = last ? Math.min(last.wait * 2, MAX_BLOCK_MS) : BLOCK_MS;
		blocked.set(pair.id, {until: performance.now() + wait, wait});
	}
	for (const dc of [...pair.channels]) shut(dc);
	pair.channels.clear();
	try { pair.pc.close(); } catch (e) { /* already closed */ }
	if (!quiet && pair.session) send(pair.id, 'bye', {session: pair.session});
};
const track = (pair, dc) => {
	pair.channels.add(dc);
	pair.idleSince = performance.now();
	dc.addEventListener('close', () => {
		pair.channels.delete(dc);
		pair.idleSince = performance.now();
	});
};
const described = (pair) => {
	pair.described = true;
	for (const found of pair.early) pair.pc.addIceCandidate(found).catch(() => {});
	pair.early = [];
};
// A connection to member `id`, which this page offers when its own id is the lower and
// otherwise asks for (`call`, unless an offer is what brought it about).
const make = (id, call) => {
	let pc;
	try {
		pc = new RTCPeerConnection(cut(id) ? {...BUNDLE, iceServers: [], iceTransportPolicy: 'relay'}
			: through(id) ? {...BUNDLE, iceServers: through(id), iceTransportPolicy: 'relay'}
			: {...BUNDLE, iceServers: ice});
	} catch (e) {
		return null;
	}
	const now = performance.now();
	const pair = {id, pc, session: 0, offers: me < id, state: 'connecting', answered: false,
		described: false, early: [], channels: new Set(), control: null, voice: null, since: now,
		idleSince: now, lostAt: 0, lookedAt: 0, looks: 0, found: 0};
	pairs.set(id, pair);
	const live = () => pairs.get(id) === pair;
	pc.onicecandidate = (event) => {
		const found = event.candidate;
		if (!found || !found.candidate || !live() || !pair.session) return;
		send(id, 'candidate', {session: pair.session, media: found.sdpMid || '0',
			index: found.sdpMLineIndex || 0, candidate: found.candidate});
	};
	pc.ondatachannel = (event) => {
		const dc = event.channel;
		if (!live()) return dc.close();
		dc.binaryType = 'arraybuffer';
		if (dc.label === CONTROL) {
			pair.control = dc;
			return;
		}
		track(pair, dc);
		if (!incoming(id, dc.label, dc)) shut(dc);
	};
	pc.onconnectionstatechange = () => {
		if (!live()) return;
		if (pc.connectionState === 'connected') {
			pair.state = 'open';
			pair.lostAt = 0;
			pair.foundAt = performance.now();
			blocked.delete(id);
			look(pair);
		} else if (pc.connectionState === 'disconnected') {
			pair.lostAt = pair.lostAt || performance.now();
		} else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
			close(pair, pair.state !== 'open');
		}
	};
	if (!pair.offers) {
		if (call) send(id, 'call', {});
		return pair;
	}
	pair.session = 1 + Math.floor(Math.random() * 0x7ffffffe);
	pair.control = pc.createDataChannel(CONTROL);
	pair.voice = offerVoice(pc, id);
	pc.createOffer()
		.then((made) => pc.setLocalDescription(made))
		.then(() => {
			if (live()) send(id, 'offer', {session: pair.session, sdp: pc.localDescription.sdp});
		})
		.catch(() => { if (live()) close(pair, true); });
	return pair;
};
// Since when the connection to member `id` has had its route: Infinity while the route is lost
// (the browser's `disconnected`), so nothing measured then counts against the member, and
// -Infinity where there is no connection to say.
export const steadySince = (id) => {
	const pair = pairs.get(id);
	if (!pair) return -Infinity;
	return pair.lostAt ? Infinity : pair.foundAt || -Infinity;
};
// The members this page is connected to now.
export const connected = () => [...pairs.values()].filter((pair) => pair.state === 'open'
	&& !pair.lostAt).map((pair) => pair.id);
// Whether a connection to member `id` may be tried: not while the pair is blocked.
export const reachable = (id) => {
	if (!rtc || !me || !id || id === me) return false;
	if (pairs.has(id)) return true;
	const block = blocked.get(id);
	return !block || performance.now() >= block.until;
};
// The connection to member `id`, started if there is none; null where none may be tried.
export const ensure = (id) => (reachable(id) ? pairs.get(id) || make(id, true) : null);
// The transceiver that carries voices between this page and member `id` on call audio, once
// both pages took it up (call.js's `callable`); null otherwise.
export const voiceWith = (id) => {
	const pair = pairs.get(id);
	return pair && callable(pair.voice) ? pair.voice : null;
};
// A channel named `label` to member `id`, open once their connection is, ordered and reliable
// unless `options` say otherwise; null where none may be tried.
export const open = (id, label, options = {ordered: true}) => {
	const pair = ensure(id);
	if (!pair) return null;
	let dc;
	try {
		dc = pair.pc.createDataChannel(label, options);
	} catch (e) {
		return null;
	}
	dc.binaryType = 'arraybuffer';
	track(pair, dc);
	return dc;
};
// A handshake signal from member `from`.
export const inbound = (from, kind, body) => {
	if (!rtc || !me || from === me) return;
	const payload = body && typeof body === 'object' ? body : {};
	let pair = pairs.get(from);
	if (kind === 'call') {
		// Only the lower id offers. An offer still unanswered is on its way; an answered one the
		// caller no longer holds is replaced.
		if (me > from || (pair && !pair.answered)) return;
		if (pair) close(pair, false, true);
		blocked.delete(from);
		make(from, false);
		return;
	}
	if (kind === 'offer') {
		if (me < from) return;
		// A newer connection replaces one that took an offer; one made in wait takes this one.
		if (pair && pair.session) {
			close(pair, false, true);
			pair = null;
		}
		blocked.delete(from);
		pair = pair || make(from, false);
		if (!pair) return;
		const made = pair, pc = pair.pc;
		pair.session = payload.session;
		pc.setRemoteDescription({type: 'offer', sdp: payload.sdp})
			.then(() => {
				described(made);
				made.voice = answerVoice(pc, from);
				return pc.createAnswer();
			})
			.then((reply) => pc.setLocalDescription(reply))
			.then(() => {
				if (pairs.get(from) === made) {
					send(from, 'answer', {session: made.session, sdp: pc.localDescription.sdp});
				}
			})
			.catch(() => close(made, true));
		return;
	}
	if (!pair || payload.session !== pair.session) return;
	if (kind === 'bye') {
		close(pair, pair.state !== 'open', true);
	} else if (kind === 'answer' && pair.offers && !pair.answered) {
		pair.answered = true;
		pair.pc.setRemoteDescription({type: 'answer', sdp: payload.sdp})
			.then(() => described(pair), () => close(pair, true));
	} else if (kind === 'candidate') {
		const found = {candidate: payload.candidate, sdpMid: payload.media,
			sdpMLineIndex: payload.index};
		// Candidates can arrive before their description is applied: they wait for it.
		if (pair.described) pair.pc.addIceCandidate(found).catch(() => {});
		else if (pair.early.length < 64) pair.early.push(found);
	}
};
// Each tick: a connection that never formed is given up, blocking its pair for a while; one
// that lost its route LOST_MS ago is closed; and so is one that has carried no stream for
// IDLE_MS.
export const tick = () => {
	const now = performance.now();
	weigh(now);
	for (const pair of [...pairs.values()]) {
		if (pair.state !== 'open' && now - pair.since > CONNECT_MS) close(pair, true);
		else if (pair.lostAt && now - pair.lostAt > LOST_MS) close(pair, false);
		else if (pair.channels.size) {
			pair.idleSince = now;
			if (pair.state === 'open' && now - pair.lookedAt > LOOK_MS) look(pair);
		}
		else if (now - pair.idleSince > IDLE_MS) close(pair, false);
	}
};
// A member left: its connection goes, and what was known of reaching it.
export const drop = (id) => {
	const pair = pairs.get(id);
	if (pair) close(pair, false, true);
	blocked.delete(id);
	seen.delete(id);
};
// Ends every connection, as when the member leaves or joins again as someone new.
export const reset = () => {
	for (const pair of [...pairs.values()]) close(pair, false, true);
	blocked.clear();
	seen.clear();
	wire.at = -Infinity;
};
// What the page holds now, for the tests: each connection's member, state and channels.
export const held = () => [...pairs.values()].map((pair) => ({id: pair.id, state: pair.state,
	channels: [...pair.channels].map((dc) => dc.label)}));
