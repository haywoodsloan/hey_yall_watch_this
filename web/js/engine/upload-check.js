// The upload check: how many bits a second this page's uplink carries, found with a short burst
// before anyone's picture depends on it, as WebRTC probes a path with a burst of padding before it
// raises what it sends. Until Dec 23 an uplink was only ever measured by falling short: a share
// on 3 Mbit/s began with everyone's picture frozen for five seconds or more, and a friend who
// could not pass a stream on was found out by freezing whoever was put under them.
//
// A page opens a channel labelled LABEL to another member on the connection the two share,
// unordered and never resent, and says `[WIRE, CHECK, HELLO, 0]` every HELLO_MS until the
// other page answers GO: it takes one check at a time (`answer`), as two at once would measure its
// own downlink. Then messages of SIZE bytes go out, `[WIRE, CHECK, DATA, 0]`, a float64 of
// when each was sent and a u32 of how many were by then, at a pace that doubles until something
// gives (`paced`), and the other page says every ACK_GAP_MS what has reached it:
// `[WIRE, CHECK, ACK, 0]`, u32 the bytes, f32 the milliseconds since the first, and the last
// one's float64 and u32 back. A page from before this closes the channel at once, and nothing is
// known of the uplink, as before.
//
// Once it knows, the page says so to the sharers it watches, who may not have its reports yet:
// `[WIRE, CHECK, TELL, fine]` on such a channel, in a report's scale (capacity.js's `fine`).
//
// `judge` reads those words. Messages that come later and later, at a rate that stays the same
// while more is sent, wait in a queue: that rate is what the way carries. Messages that keep up
// with FAST say the uplink is quicker than anything here needs to know, which is no measure
// (Infinity). The pace falls to just over what arrives as soon as they come HIGH_MS late, so the
// queue the check builds stays about a tenth of a second, less than what a person hears, and less
// than counts as a queue for the streams beside it (rise.js's QUEUED_MS).

import {AGAIN, NOMINAL, calmed, carrying, checked, fine, fineOf, page} from './capacity.js';
import {open} from './peers.js';
import {WIRE} from './state.js';

export const LABEL = 'upload', CHECK = 20, HELLO = 0, GO = 1, DATA = 2, ACK = 3, TELL = 4;
export const OPTIONS = {ordered: false, maxRetransmits: 0};
// A message's bytes, one packet each, and what it takes on the wire with its headers.
export const SIZE = 1100, WIRE_SIZE = 1180, ACK_BYTES = 24;
export const HELLO_MS = 200, ACK_GAP_MS = 5;
// The pace starts at START bits a second and doubles every DOUBLE_MS, or a little over a round
// trip where that is longer (a connection lets out twice as much only once the last was heard
// of), up to TOP. FAST is what counts as quick: more than two copies of the largest picture most
// people share, and SAFE's spare beside them.
export const START = 2000000, DOUBLE_MS = 60, TOP = 22000000, FAST = 16000000;
// Late is HIGH_MS more than the soonest message took; the pace is then OVER of what arrives.
export const HIGH_MS = 60, OVER = 1.15;
// A rate is taken over SPAN_MS, or two round trips up to SPAN_MOST_MS, and has stayed the same
// where two spans in a row are within SAME of each other.
export const SPAN_MS = 80, SPAN_MOST_MS = 300, SAME = 1.25;
// A check that knows nothing after MOST_MS of sending or MOST_BYTES says so (null), as does one
// nobody answered within WAIT_MS. The page that answers one gives the next its turn once it
// closed, or TURN_MS after it began.
export const MOST_MS = 1200, MOST_BYTES = 700000, WAIT_MS = 3000, TURN_MS = 2500;
// Beside pictures the page is sending a check only asks whether there is far more than they take,
// which shows by BESIDE_MS, and the queue it builds is theirs too.
export const BESIDE_MS = 500;
// No more than this waits in the channel, so that a check that ends is over at once.
const AHEAD = 32768;

const word = (kind, more = 0) => new Uint8Array([WIRE, CHECK, kind, more]);
const kindOf = (data, size) => {
	if (!(data instanceof ArrayBuffer) || data.byteLength < size) return -1;
	const bytes = new Uint8Array(data, 0, 4);
	return bytes[0] === WIRE && bytes[1] === CHECK ? bytes[2] : -1;
};

// What the acks say so far: `heard`, [ms since the first message arrived, bytes], in order, with
// (0, 0) before them; `least`, the soonest a message ever came, and `late` how much later than
// that the last did (ms); `since`, from when on every ack said late; `trip`, the shortest round
// trip; `lost`, how many messages never came. `spoiled`: a message was lost where no queue was, or
// the queue went away after one was. A connection that loses a message sends half as much from
// then on, whatever the way carries, so what arrives is its own doing and says nothing.
export const reading = () => ({heard: [[0, 0]], least: Infinity, late: 0, since: Infinity,
	trip: Infinity, lost: 0, spoiled: false});
// Takes an ack that came at `now`: `bytes` had arrived `ms` after the first message, the last of
// them, number `count`, sent at `sent`.
export const take = (state, now, bytes, ms, sent, count) => {
	const last = state.heard[state.heard.length - 1];
	if (!(ms >= last[0]) || !(bytes > last[1])) return;
	state.heard.push([ms, bytes]);
	state.trip = Math.min(state.trip, Math.max(0, now - sent));
	const took = ms - sent, lost = count - bytes / SIZE, more = lost > state.lost;
	state.least = Math.min(state.least, took);
	state.late = took - state.least;
	if (state.late < HIGH_MS / 2) state.since = Infinity;
	else state.since = Math.min(state.since, ms);
	state.lost = Math.max(state.lost, lost);
	if (state.lost > 0 && state.since === Infinity && (more || state.late < HIGH_MS / 4)) {
		state.spoiled = true;
	}
};
// The bytes that had arrived `ms` after the first message.
const at = ({heard}, ms) => {
	let i = heard.length - 1;
	while (i > 0 && heard[i][0] > ms) i--;
	const [from, bytes] = heard[i], next = heard[i + 1];
	return next && next[0] > from ? bytes + (next[1] - bytes) * (ms - from) / (next[0] - from) : bytes;
};
// The bits a second that arrived from `from` to `to` (ms after the first message), headers and
// all.
const rate = (state, from, to) => (to > from
	? (at(state, to) - at(state, from)) / SIZE * WIRE_SIZE * 8000 / (to - from) : 0);
const span = ({trip}) => Math.min(SPAN_MOST_MS, Math.max(SPAN_MS, 2 * (trip < Infinity ? trip : 0)));
const end = ({heard}, part = 0) => heard[heard.length - 1][part];
// The rate over the last span, or what there is of it.
export const arriving = (state) => {
	const to = end(state);
	return rate(state, Math.max(0, to - span(state)), to);
};
// What the uplink carries as far as the acks say: Infinity for a quick one, its bits a second, or
// 0 while they do not say.
export const judge = (state) => {
	const to = end(state), wide = span(state);
	if (to < wide) return 0;
	const now = rate(state, to - wide, to);
	if (now >= FAST) return Infinity;
	if (to < 2 * wide || state.since > to - wide) return 0;
	const before = rate(state, to - 2 * wide, to - wide);
	return now <= before * SAME && before <= now * SAME ? now : 0;
};
// What a check that ran out of time or bytes makes of the acks: over a round trip of 100 ms and more
// the pace takes most of both to double its way up. An uplink that was still keeping up at NOMINAL,
// what an unmeasured one counts as, is quick; else nothing is known (null).
export const settle = (state) => judge(state)
	|| (state.since > end(state) - span(state) && arriving(state) >= NOMINAL ? Infinity : null);
// The pace `ms` after the last one, `pace`.
export const paced = (state, pace, ms) => {
	if (state.late >= HIGH_MS) return Math.min(TOP, Math.max(START / 4, arriving(state) * OVER));
	const twice = Math.max(DOUBLE_MS, state.trip < Infinity ? state.trip * 1.2 : 0);
	return Math.min(TOP, pace * 2 ** (ms / twice));
};

// The most bytes to have on the way at once: what arrives in a round trip and ROOM_MS more, so a
// pace that doubles past what the uplink carries fills no more than that of its queue before the
// first late word is back.
export const ROOM_MS = 80;
export const inFlight = (state) => Math.max(START, arriving(state)) / 8000
	* ((state.trip < Infinity ? state.trip : ROOM_MS) + ROOM_MS);

// Checks the uplink over channel `dc`, just made, and gives what `judge` found to `done` once:
// null where nothing was found in `most` ms of sending. The channel closes with it. Returns
// `step`, for the page's tick: a hidden page's timers are held back, and the acks carry it on
// between ticks.
export const check = (dc, done, most = MOST_MS) => {
	const state = reading(), made = performance.now();
	let begun = 0, said = -Infinity, sent = 0, due = 0, pace = START, last = 0, timer = 0, over = 0;
	const finish = (found) => {
		if (!done) return;
		const tell = done;
		done = null;
		clearTimeout(timer);
		dc.onopen = dc.onmessage = dc.onclose = null;
		try { dc.close(); } catch (e) { /* already closed */ }
		// For the tests: what every check that is answered finds, in bits a second.
		tell(found && globalThis.__hywtMediaUplink ? globalThis.__hywtMediaUplink : found);
	};
	const step = () => {
		if (!done) return;
		const now = performance.now();
		clearTimeout(timer);
		if (!begun) {
			if (now - made > WAIT_MS) return finish(null);
			if (dc.readyState !== 'open' || now - said < HELLO_MS) return;
			said = now;
			try { dc.send(word(HELLO)); } catch (e) { finish(null); }
			return;
		}
		const ms = now - last;
		last = now;
		if (!over && (now - begun > most || sent >= MOST_BYTES)) {
			// What is still on the way says more than what came so far, and costs nothing more.
			over = now + ROOM_MS + (state.trip < Infinity ? state.trip : ROOM_MS);
		}
		if (over) {
			if (now >= over || end(state, 1) >= sent) return finish(settle(state));
			timer = setTimeout(step, 10);
			return;
		}
		pace = paced(state, pace, ms);
		due = Math.min(due + pace / 8000 * ms / WIRE_SIZE * SIZE, sent + AHEAD);
		try {
			while (sent < due && sent - end(state, 1) < inFlight(state) && dc.bufferedAmount < AHEAD) {
				const bytes = new ArrayBuffer(SIZE);
				new Uint8Array(bytes).set(word(DATA));
				sent += SIZE;
				new DataView(bytes).setFloat64(4, performance.now(), true);
				new DataView(bytes).setUint32(12, sent / SIZE, true);
				dc.send(bytes);
			}
		} catch (e) {
			return finish(null);
		}
		timer = setTimeout(step, 4);
	};
	dc.onopen = step;
	dc.onclose = () => finish(null);
	dc.onmessage = ({data}) => {
		const now = performance.now();
		if (!begun && kindOf(data, 4) === GO) {
			begun = now;
			last = now - 4;
			return step();
		}
		if (!begun || kindOf(data, ACK_BYTES) !== ACK) return;
		const view = new DataView(data);
		take(state, now, view.getUint32(4, true), view.getFloat32(8, true), view.getFloat64(12, true),
			view.getUint32(20, true));
		if (state.spoiled) return finish(null);
		const found = judge(state);
		if (found) finish(found);
		else step();
	};
	if (dc.readyState === 'open') step();
	return step;
};

// The checks other pages make to this one, the one whose turn it is first.
const turns = [];
const give = () => {
	const turn = turns[0];
	if (!turn) return;
	turn.at = turn.at || performance.now();
	try { turn.dc.send(word(GO)); } catch (e) { /* closing */ }
};
const leave = (turn) => {
	const place = turns.indexOf(turn);
	if (place < 0) return;
	turns.splice(place, 1);
	if (!place) give();
};
// What members said their uplinks carry: {bits, at} by id, good for UPLINK_MS.
const uplinks = new Map();
export const UPLINK_MS = 600000;
// What member `id` last said its uplink carries, in bits a second, 0 where it said nothing lately
// or that it is quick: what `holds` takes for an uplink nobody measured.
export const uplinkOf = (id, now = performance.now()) => {
	const last = uplinks.get(id);
	return last && now - last.at < UPLINK_MS ? last.bits : 0;
};
// Answers a check member `from` makes over `dc`, once it says HELLO and its turn has come, and
// takes what it says of its uplink.
export const answer = (dc, from = 0) => {
	const turn = {dc, at: 0};
	let first = 0, got = 0, said = -Infinity;
	dc.binaryType = 'arraybuffer';
	dc.onclose = () => leave(turn);
	dc.onmessage = ({data}) => {
		const now = performance.now();
		if (kindOf(data, 4) === HELLO) {
			if (!turns.includes(turn) && !turn.at) turns.push(turn);
			if (turns[0] !== turn && now - turns[0].at > TURN_MS) leave(turns[0]);
			else if (turns[0] === turn) give();
			return;
		}
		if (kindOf(data, 4) === TELL) {
			uplinks.set(from, {bits: fineOf(new Uint8Array(data)[3]), at: now});
			return;
		}
		if (kindOf(data, SIZE) !== DATA) return;
		first = first || now;
		got += data.byteLength;
		if (now - said < ACK_GAP_MS) return;
		said = now;
		const view = new DataView(new ArrayBuffer(ACK_BYTES));
		new Uint8Array(view.buffer).set(word(ACK));
		view.setUint32(4, got, true);
		view.setFloat32(8, now - first, true);
		view.setFloat64(12, new DataView(data).getFloat64(4, true), true);
		view.setUint32(20, new DataView(data).getUint32(12, true), true);
		try { dc.send(view.buffer); } catch (e) { /* closing */ }
	};
	return true;
};

// This page's own checks. `run` is the one under way: {ids, the members left to check with, best
// first; id, the one it goes to now; found, what it found so far; beside, whether the page was
// sending pictures as it began; tell, the sharers to tell; at, when it began; step}. `foundAt` is
// when one last found something, and `asked` how many times each member was asked since then
// without an answer that said anything.
const own = {run: null, foundAt: -Infinity, asked: new Map()};
// A member is asked at most TRIES times for a check that finds nothing, and all of them together
// at most ALL_TRIES times; a run that has not ended after RUN_MS found nothing. What a check found
// counts for FRESH_MS: a share started within it does not check again.
export const TRIES = 2, ALL_TRIES = 6, RUN_MS = 8000, FRESH_MS = 60000;
// For the tests: a page that neither checks nor answers (one from before this).
const off = () => !!globalThis.__hywtMediaNoCheck;
export const checking = () => !!own.run;
// Whether the page should check its uplink at `now`: it never has and sends nobody a picture yet
// (beside one a check cannot say what the uplink carries), or a share is about to start (`share`)
// and the last check is FRESH_MS old, or its measure has stood long enough to look again
// (capacity.js's `calmed`).
export const checkDue = (share, now = performance.now()) => {
	if (own.run || off()) return false;
	if (share) return !(now - own.foundAt < FRESH_MS);
	return page.upload && page.checks ? calmed(now)
		: own.foundAt === -Infinity && !carrying();
};
// Tells member `id` what the page found, once: a channel that did not carry it leaves that member
// knowing nothing, as before.
const TOLD_MS = 1000;
const tellOf = (id, upload) => {
	const dc = open(id, LABEL, OPTIONS);
	if (!dc) return;
	const close = () => { try { dc.close(); } catch (e) { /* already closed */ } };
	dc.onopen = () => {
		try { dc.send(word(TELL, fine(upload))); } catch (e) { /* closing */ }
		setTimeout(close, TOLD_MS);
	};
};
const next = () => {
	const {run} = own;
	while (run.ids.length && performance.now() - run.at < RUN_MS) {
		const id = run.ids.shift(), dc = open(id, LABEL, OPTIONS);
		if (!dc) continue;
		dc.binaryType = 'arraybuffer';
		run.id = id;
		run.step = check(dc, (found) => { if (own.run === run) ended(found); },
			run.beside ? BESIDE_MS : MOST_MS);
		return;
	}
	own.run = null;
	checked(null);
};
// An uplink a check calls short is checked once more, with another member where there is one, and
// the better of the two counts: what one way carries may be the other person's download, or a
// message lost at the wrong moment. A second that says nothing leaves nothing known. One made
// beside pictures that found no more than the page's measure is the end of it.
const ended = (found) => {
	const {run} = own;
	if (run.beside && page.upload && !(found >= page.upload * AGAIN)) {
		own.run = null;
		checked(null, true);
		return;
	}
	if (found === Infinity || (found && run.found)) {
		Object.assign(own, {run: null, foundAt: performance.now()});
		own.asked.clear();
		checked(Math.max(run.found, found), run.beside);
		for (const id of run.tell) tellOf(id, page.upload);
		return;
	}
	if (found) {
		run.found = found;
		run.ids.push(run.id);
	} else {
		own.asked.set(run.id, (own.asked.get(run.id) || 0) + 1);
	}
	next();
};
// Starts a check with the first of the members `ids`, best first, that answers, and has what it
// finds told to the members `tell`. Whether one is under way now.
export const checkUplink = (ids, tell = []) => {
	if (own.run || off()) return !!own.run;
	const left = [...new Set(ids)].filter((id) => (own.asked.get(id) || 0) < TRIES);
	const tried = [...own.asked.values()].reduce((sum, times) => sum + times, 0);
	if (!left.length || tried >= ALL_TRIES) {
		page.checks = false;
		return false;
	}
	const now = performance.now();
	own.run = {ids: left, id: 0, found: 0, beside: carrying(), tell, at: now, step: () => {}};
	next();
	return !!own.run;
};
// Each tick of the page.
export const checkTick = () => { if (own.run) own.run.step(); };
// A channel labelled LABEL that a member opened.
export const answerCheck = (dc, from) => !off() && answer(dc, from);
// Starts over, as a page that is someone new does.
export const resetChecks = () => {
	Object.assign(own, {run: null, foundAt: -Infinity});
	own.asked.clear();
	uplinks.clear();
};
