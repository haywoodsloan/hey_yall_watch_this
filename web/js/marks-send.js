// What this page sends for marks, and when. Every `mark` message goes through here: the page's
// own count of its allowance (`limits.py`'s MARKS), the caps on how often a box goes, what
// waits, and what is sent again after the server refuses one. It holds no keys or sockets:
// `tick(now, facts)` returns the boxes to seal and send, in order.
//
// A box is built when it is sent, not when it is asked for, so a growing line carries what it
// has by then, and one sent again says the newest state. An entry is
// {key, type, to, build(n), alive(now)}, `type` one of 'point', 'line', 'clear', 'screen', 'ask',
// or 'state'; a line's entry carries `line` in place of `build`.
//
// - With less than half the allowance left, each line goes once, when it ends.
// - With too little left for a whole line, the page takes no new marks (`blocked`).
// - After a refusal the count is emptied, and the page takes no new marks for at least
//   WAIT_MS, and until the count covers what it sent in the last AGAIN_MS and one whole line.
//   Clears and the screen's state go first, each as soon as the count covers that one box.
// - Lines sent again (to one member, or `old` kept ones to all) go after everything else, and
//   while any waits, new lines take at most LIVE_BOXES of the LINE_BOXES.

import {MARKS_BURST, MARKS_PER_SECOND, MAX_MARK_BOX_LENGTH} from './net/protocol.js';

export const BOXES = 16, LINE_BOXES = 5, POINT_BOXES = 5, LINE_POINTS = 20;
const LIVE_BOXES = 3;
export const WAIT_MS = 5000, AGAIN_MS = 2000;
const WINDOW_MS = 1000;
// What a sealed box is beyond the bytes of its JSON: a key id, an IV, and a tag.
const SEALED = 32;
const FIRST = ['clear', 'screen'];
// A line that has ended and is only being told again.
const again = ({line, to, old}) => !!line && line.end !== 'open'
	&& (to !== undefined || (!!old && line.keep));

const utf8 = new TextEncoder();
export const boxLength = (payload) =>
	Math.ceil((utf8.encode(JSON.stringify(payload)).length + SEALED) * 4 / 3);
// What the server charges for a box of `length` characters sent to `copies` others: the
// message as sent, and as passed on once for each.
export const charge = (length, copies, from, to) => {
	const box = 'x'.repeat(length);
	const sent = to === undefined ? {type: 'mark', box} : {type: 'mark', box, to};
	return JSON.stringify(sent).length + JSON.stringify({type: 'mark', from, box}).length * copies;
};

export class MarksSend {
	// `linePayload(line, at, count, end)` is the box of `line`'s points from `at`.
	constructor(linePayload) {
		this.linePayload = linePayload;
		this.n = 0;
		this.reset(0);
	}

	// A new membership: nothing waits, and the allowance is this page's to count afresh.
	reset(now) {
		this.queue = [];
		this.history = [];
		this.recent = [];
		this.left = MARKS_BURST;
		this.countedAt = now;
		this.refusedAt = null;
		this.facts = {others: 0, me: 0};
	}

	refill(now) {
		const elapsed = Math.max(0, now - this.countedAt);
		this.left = Math.min(MARKS_BURST, this.left + elapsed / 1000 * MARKS_PER_SECOND);
		this.countedAt = now;
	}

	// The part of the allowance left, 0 to 1.
	share(now) {
		this.refill(now);
		return this.left / MARKS_BURST;
	}

	wholeLine() {
		return charge(MAX_MARK_BOX_LENGTH, this.facts.others, this.facts.me);
	}

	// Whether the page takes no new marks now.
	blocked(now) {
		this.refill(now);
		if (this.refusedAt !== null) {
			const again = this.queue.filter((entry) => entry.again)
				.reduce((sum, entry) => sum + this.costOf(entry), 0);
			if (now - this.refusedAt < WAIT_MS
				|| this.left < Math.min(MARKS_BURST, again + this.wholeLine())) return true;
			this.refusedAt = null;
		}
		return this.left < this.wholeLine();
	}

	// What an entry sent whole would cost now.
	costOf(entry) {
		const {line, to} = entry;
		const payload = line ? this.linePayload(line, 0, line.points.length, line.end)
			: entry.build();
		return charge(boxLength({n: this.n + 1, ...payload}),
			to === undefined ? this.facts.others : 1, this.facts.me, to);
	}

	// Asks for a box to go. One already waiting under the same key is replaced in its place.
	add(entry) {
		const at = this.queue.findIndex((each) => each.key === entry.key);
		if (at < 0) this.queue.push(entry);
		else this.queue[at] = {...entry, sent: this.queue[at].sent, again: this.queue[at].again};
	}

	drop(key) {
		this.queue = this.queue.filter((entry) => entry.key !== key);
	}

	// The server refused a box. Returns the asks that went in the last AGAIN_MS ({to}), which
	// are not to be counted (marks-sync.js's `refused`).
	refused(now) {
		this.refill(now);
		this.left = 0;
		this.refusedAt = now;
		const again = this.history.filter((each) => now - each.at <= AGAIN_MS);
		this.history = [];
		const asks = [];
		for (const {entry} of again.reverse()) {
			if (entry.type === 'ask') asks.push({to: entry.to});
			const waiting = this.queue.findIndex((each) => each.key === entry.key);
			const back = {...entry, sent: 0, ended: false, again: true};
			if (waiting < 0) this.queue.unshift(back);
			else this.queue[waiting] = {...this.queue[waiting], sent: 0, ended: false, again: true};
		}
		return asks;
	}

	// The boxes to send now: [{payload, to, type}]. `facts` is {connected, others, me}, `others`
	// the members present besides this page.
	tick(now, facts) {
		this.facts = facts;
		this.refill(now);
		this.recent = this.recent.filter((each) => now - each.at < WINDOW_MS);
		this.history = this.history.filter((each) => now - each.at <= AGAIN_MS);
		this.queue = this.queue.filter((entry) => entry.alive(now));
		const out = [];
		if (!facts.connected) return out;
		const waiting = this.refusedAt !== null && this.blocked(now);
		const rank = (entry) => FIRST.includes(entry.type) ? 0 : again(entry) ? 2 : 1;
		const order = [...this.queue].sort((a, b) => rank(a) - rank(b));
		const behind = this.queue.some(again);
		for (const entry of order) {
			if (this.recent.length >= BOXES) break;
			if (waiting && !FIRST.includes(entry.type)) continue;
			if (entry.type === 'point'
				&& this.recent.filter((each) => each.type === 'point').length >= POINT_BOXES) continue;
			const made = entry.line ? this.lineBox(entry, now, behind && !again(entry)) : {payload: entry.build(), done: true};
			if (!made) continue;
			const to = entry.to;
			const cost = charge(boxLength({n: this.n + 1, ...made.payload}),
				to === undefined ? facts.others : 1, facts.me, to);
			// In order: what cannot be paid for holds back what is behind it.
			if (cost > this.left) break;
			this.left -= cost;
			const payload = {n: ++this.n, ...made.payload};
			out.push({payload, to, type: entry.type});
			this.recent.push({at: now, type: entry.type, points: made.points || 0,
				live: !!entry.line && !again(entry)});
			this.history.push({at: now, entry: {...entry}});
			entry.again = false;
			if (entry.line) {
				entry.sent = made.upto;
				entry.ended = made.end !== 'open';
			}
			if (made.done) this.queue.splice(this.queue.indexOf(entry), 1);
		}
		return out;
	}

	// The next box of a line's entry, or null while it is not to go.
	lineBox(entry, now, capped) {
		const {line} = entry;
		const sent = entry.sent || 0;
		const open = line.end === 'open';
		if (open && (now < (line.holdUntil || 0) || this.left < MARKS_BURST / 2)) return null;
		if (this.recent.filter((each) => each.type === 'line').length >= LINE_BOXES) return null;
		if (capped && this.recent.filter((each) => each.live).length >= LIVE_BOXES) return null;
		let upto = line.points.length;
		if (open) {
			const points = this.recent.reduce((sum, each) => sum + each.points, 0);
			upto = Math.min(upto, sent + Math.max(0, LINE_POINTS - points));
			if (upto <= sent) return null;
		}
		const all = upto === line.points.length;
		const end = all ? line.end : 'open';
		return {payload: this.linePayload(line, sent, upto - sent, end), upto, end,
			points: open ? upto - sent : 0, done: all && !open};
	}
}
