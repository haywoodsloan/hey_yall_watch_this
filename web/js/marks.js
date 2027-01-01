// Marks on shared screens for one Room (room.js): points and lines that anyone in the room
// puts on a screen, sealed like chat and passed on by the server, and drawn by ui/marks-layer.js
// over the picture. Marks never touch the media wire or an encoder.
//
// A box opens to {n, top, k, ...}: `n` rises with every box its sender sends, `top` is the
// highest member id the sender has known, and `k` is its kind (`s` is the sharer's id):
//
//   point  s, c, m, clears, u, v
//   line   s, c, m, clears, keep, at, p, end
//   clear  s, upto
//   screen on, clears                  (from the sharer, about its own screen)
//   ask
//   state  c, screens: [[s, clearedUpTo, drawingNow]]
//
// `c` is a color (marks-board.js), `m` a mark's number, `u` and `v` a place as shares of the
// picture from 0 to 65535, `p` points from index `at` (base64url of little-endian 16-bit
// pairs), and `end` 'open', 'done', or 'more' (the sender's next line on the screen goes on
// from this one).
//
// marks-board.js holds what is on each screen, marks-sync.js says when to send what a page has,
// ask for what it lacks, and check its keys, and marks-send.js sends every box. `__hywtMediaNoMarks`
// makes a page one from before marks, for the tests.

import {serial} from './cards.js';
import {MAX_WAITING_BOXES, WAIT_MS} from './chat.js';
import {LATER, fromBase64Url, openMark, sealMark, toBase64Url} from './crypto/keys.js';
import {MarksBoard, LINE_POINTS, POINT_MS} from './marks-board.js';
import {MarksSend} from './marks-send.js';
import {MarksSync} from './marks-sync.js';
import {MAX_MARK_BOX_LENGTH, MAX_MEMBER_ID} from './net/protocol.js';

export const STORE_KEY = 'hywt.marks';
// How often a line being drawn takes a point: 20 a second, so 200 points are 10 seconds.
export const SAMPLE_MS = 50;
export const UNIT = 65535;
const COLOR_COUNT = 16;

export const encodePoints = (points) => {
	const bytes = new Uint8Array(points.length * 4);
	const view = new DataView(bytes.buffer);
	points.forEach(([u, v], at) => {
		view.setUint16(at * 4, u, true);
		view.setUint16(at * 4 + 2, v, true);
	});
	return toBase64Url(bytes);
};
// The points of `text`, or null for anything that is not whole pairs.
export const decodePoints = (text) => {
	if (typeof text !== 'string') return null;
	let bytes;
	try {
		bytes = fromBase64Url(text);
	} catch (e) {
		return null;
	}
	if (bytes.length % 4 || bytes.length > LINE_POINTS * 4) return null;
	const view = new DataView(bytes.buffer);
	return Array.from({length: bytes.length / 4}, (_, at) =>
		[view.getUint16(at * 4, true), view.getUint16(at * 4 + 2, true)]);
};

const whole = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const id = (value) => whole(value, 1, MAX_MEMBER_ID);
const count = (value) => whole(value, 0, MAX_MEMBER_ID);
const place = (value) => whole(value, 0, UNIT);
const color = (value) => whole(value, 0, COLOR_COUNT - 1);
const ENDS = ['open', 'done', 'more'];

const linePayload = (line, at, size, end) => ({k: 'line', s: line.s, c: line.c, m: line.m,
	clears: line.clears, keep: line.keep, at, p: encodePoints(line.points.slice(at, at + size)),
	end});

export class Marks {
	// `env` is the room: {keys, me, code, owner, connected, send(message), member(id),
	// members() (the roster, this page too), storage?, clock?}.
	constructor(env) {
		this.env = env;
		this.clock = env.clock || (() => performance.now());
		this.off = !!globalThis.__hywtMediaNoMarks;
		this.board = new MarksBoard();
		this.sync = new MarksSync();
		this.send = new MarksSend((line, at, size, end) => ({...linePayload(line, at, size, end),
			top: this.top}));
		this.queue = serial();
		// Seals in the order boxes are sent.
		this.sealing = serial();
		this.membership = 0;
		this.supported = false;
		// The highest member id this page has known in the room.
		this.top = 0;
		// The number of this page's last mark.
		this.m = 0;
		// Whether lines this person starts stay until cleared. One choice for all screens,
		// stored nowhere.
		this.keep = false;
		// This page's own screen: whether it is shared, whether marks are on, and how many
		// times they have been cleared.
		this.sharing = false;
		this.on = true;
		this.clears = 0;
		// Boxes waiting for a key this page does not hold yet, oldest first.
		this.held = [];
	}

	get me() {
		return this.env.me;
	}

	// Whether marks are offered here at all.
	get offered() {
		return !this.off && this.supported;
	}

	// A welcome, after the room has taken its roster.
	welcomed(welcome, resumed) {
		if (this.off) return this.queue.idle();
		const here = welcome.members.map((member) => ({id: member.id, away: !!member.away}));
		const screens = (welcome.streams || []).filter((stream) => stream.kind === 'screen'
			&& stream.sharer !== welcome.id).map((stream) => stream.sharer);
		if (!resumed) {
			this.membership++;
			this.held = [];
		}
		this.supported = welcome.marks === true;
		return this.queue(() => {
			if (!resumed) {
				this.board.reset();
				this.send.reset(this.clock());
				this.top = welcome.id;
				this.m = 0;
				this.clears = 0;
				this.sharing = false;
			}
			for (const member of here) this.top = Math.max(this.top, member.id);
			const present = new Set(here.map((member) => member.id));
			for (const sharer of this.board.screens.keys()) {
				if (sharer !== welcome.id && !screens.includes(sharer)) this.board.off(sharer);
			}
			for (const from of [...this.board.colors.keys()]) {
				if (!present.has(from)) this.forget(from);
			}
			this.sync.welcomed(this.clock(), {me: welcome.id, resumed, supported: this.supported,
				members: here, screens});
			if (!this.held.length) this.sync.cleared();
		});
	}

	joined(member) {
		return this.queue(() => {
			this.top = Math.max(this.top, member.id);
			this.sync.joined(member.id);
		});
	}

	left(from) {
		return this.queue(() => this.forget(from));
	}

	forget(from) {
		this.board.left(from);
		this.sync.left(from);
		this.send.queue = this.send.queue.filter((entry) => entry.to !== from);
		this.held = this.held.filter((entry) => entry.from !== from);
		if (!this.held.length) this.sync.cleared();
	}

	away(from, away) {
		return this.queue(() => this.sync.awayIs(this.clock(), from, away));
	}

	// The server says a screen is on or off.
	stream(sharer, kind, on) {
		if (this.off || kind !== 'screen') return this.queue.idle();
		return this.queue(() => {
			if (sharer === this.me) {
				if (!on) this.board.off(sharer);
				else if (this.sharing) this.newScreen();
				return;
			}
			if (!on) this.board.off(sharer);
			this.sync.screen(this.clock(), sharer, on);
		});
	}

	// This page captures a screen to share (again, too): a clean slate, at the choice kept.
	screenStarted() {
		if (this.off) return this.queue.idle();
		return this.queue(() => {
			this.sharing = true;
			this.on = this.choice();
			this.newScreen();
		});
	}

	screenStopped() {
		return this.queue(() => {
			this.sharing = false;
			this.board.off(this.me);
			this.send.drop('screen');
		});
	}

	newScreen() {
		this.clears++;
		this.say();
	}

	choice() {
		try {
			return this.env.storage.getItem(STORE_KEY) !== 'off';
		} catch (e) {
			return true;
		}
	}

	// This page's word on its own screen, to its own board and to everyone.
	say() {
		this.board.word(this.me, this.on, this.clears);
		this.send.add({key: 'screen', type: 'screen', alive: () => this.sharing,
			build: () => ({k: 'screen', on: this.on, clears: this.clears, top: this.top})});
	}

	// The sharer's own buttons.
	setOn(on) {
		this.on = !!on;
		try {
			this.env.storage.setItem(STORE_KEY, on ? 'on' : 'off');
		} catch (e) { /* kept for this page only */ }
		if (!this.sharing) return;
		if (!on) this.clears++;
		this.say();
	}

	clearAll() {
		if (!this.sharing) return;
		this.clears++;
		this.say();
	}

	// Whether `sharer`'s screen takes marks (this page's own too).
	takes(sharer) {
		return this.offered && this.board.takes(sharer);
	}

	// Whether `sharer` turned marks off.
	turnedOff(sharer) {
		const screen = this.board.screens.get(sharer);
		return this.offered && !!screen && screen.on === false;
	}

	// Why no new mark can be made now: 'down', 'fast', 'keys' (none here yet, which says
	// nothing), or ''.
	why() {
		if (!this.env.connected) return 'down';
		if (this.send.blocked(this.clock())) return 'fast';
		return this.env.keys.ready ? '' : 'keys';
	}

	view(sharer) {
		return this.offered ? this.board.view(sharer, this.clock()) : null;
	}

	// Who marked this page's own screen within `ms`: [{id, line, point}].
	writers(ms) {
		return this.offered ? this.board.writers(this.me, this.clock(), ms)
			.filter((writer) => writer.id !== this.me) : [];
	}

	// Points at (u, v), shares of the picture. False where the screen takes no mark now.
	point(sharer, u, v) {
		if (!this.takes(sharer) || this.why()) return false;
		const mark = {c: this.board.pick(this.me), m: ++this.m, clears: this.board.clearsOf(sharer),
			u, v};
		const at = this.clock();
		this.board.point(sharer, this.me, mark, at);
		this.send.add({key: `point:${sharer}`, type: 'point',
			alive: (now) => now - at < POINT_MS && this.board.takes(sharer)
				&& this.board.clearsOf(sharer) === mark.clears,
			build: () => ({k: 'point', s: sharer, ...mark, top: this.top})});
		return true;
	}

	// Starts a line at (u, v): {add(u, v), end(), drop(), alive()}, or null where the screen
	// takes no mark now. `hold` is how long it waits before others hear of it.
	startLine(sharer, u, v, {hold = 0} = {}) {
		if (!this.takes(sharer) || this.why()) return null;
		const c = this.board.pick(this.me), clears = this.board.clearsOf(sharer);
		const keep = this.keep, board = this.board;
		const holdUntil = this.clock() + hold;
		let line = null, sampled = -Infinity, waiting = null;
		const piece = (points) => {
			const m = ++this.m;
			const now = this.clock();
			board.line(sharer, this.me, {c, m, clears, keep, at: 0, p: points, end: 'open'}, now);
			line = board.screen(sharer).people.get(this.me).lines.get(m);
			Object.assign(line, {s: sharer, holdUntil});
			this.queueLine(sharer, line);
		};
		piece([[u, v]]);
		sampled = this.clock();
		const alive = () => board.screens.get(sharer)?.people.get(this.me)?.lines.get(line.m) === line
			&& line.end === 'open' && board.takes(sharer) && board.clearsOf(sharer) === clears;
		const push = (point) => {
			if (line.points.length >= LINE_POINTS) {
				const last = line.points[line.points.length - 1];
				this.endLine(sharer, line, 'more');
				piece([last]);
			}
			board.line(sharer, this.me, {c, m: line.m, clears, keep, at: line.points.length,
				p: [point], end: 'open'}, this.clock());
			this.queueLine(sharer, line);
		};
		return {
			alive,
			add: (x, y) => {
				if (!alive()) return;
				if (this.clock() - sampled < SAMPLE_MS) {
					waiting = [x, y];
					return;
				}
				sampled = this.clock();
				waiting = null;
				push([x, y]);
			},
			end: () => {
				if (!alive()) return;
				if (waiting) push(waiting);
				waiting = null;
				line.holdUntil = 0;
				this.endLine(sharer, line, 'done');
			},
			drop: () => {
				const lines = board.screens.get(sharer)?.people.get(this.me)?.lines;
				if (lines) lines.delete(line.m);
				this.send.drop(`line:${line.m}:`);
			},
		};
	}

	endLine(sharer, line, end) {
		this.board.line(sharer, this.me, {c: line.c, m: line.m, clears: line.clears,
			keep: line.keep, at: line.points.length, p: [], end}, this.clock());
		this.queueLine(sharer, line);
	}

	// `old` marks a line told again.
	queueLine(sharer, line, to, old) {
		const key = `line:${line.m}:${to ?? ''}`;
		this.send.add({key, type: 'line', to, line, old, alive: () => this.board.screens.get(sharer)
			?.people.get(this.me)?.lines.get(line.m) === line
			&& this.board.clearsOf(sharer) === line.clears});
	}

	// Removes this person's marks from a screen, for everyone.
	clearMine(sharer) {
		if (!this.offered) return;
		const upto = this.m;
		this.board.clear(sharer, this.me, upto);
		this.send.add({key: `clear:${sharer}`, type: 'clear', alive: () => true,
			build: () => ({k: 'clear', s: sharer, upto, top: this.top})});
	}

	// What this page has, to `to` or to everyone. `lines` false leaves them out, 'only' sends
	// nothing else.
	have(to, lines) {
		const mine = [];
		for (const [sharer, screen] of this.board.screens) {
			if (screen.people.has(this.me)) mine.push(sharer);
		}
		const color = this.board.colors.get(this.me);
		if (lines !== 'only') {
			if (color !== undefined) {
				this.send.add({key: `state:${to ?? ''}`, type: 'state', to, alive: () => true,
					build: () => ({k: 'state', c: color, top: this.top, screens: mine.map((sharer) => {
						const person = this.board.screens.get(sharer)?.people.get(this.me);
						const drawing = person && [...person.lines.values()]
							.find((line) => line.end === 'open');
						return [sharer, person ? person.cleared : 0, drawing ? drawing.m : 0];
					})})});
			}
			if (this.sharing) {
				this.send.add({key: to === undefined ? 'screen' : `screen:${to}`, type: 'screen', to,
					alive: () => this.sharing,
					build: () => ({k: 'screen', on: this.on, clears: this.clears, top: this.top})});
			}
		}
		if (lines === false) return;
		for (const sharer of mine) {
			for (const line of this.board.lasting(sharer, this.me)) this.queueLine(sharer, line, to, true);
		}
	}

	// A sealed mark the server passed on from member `from`.
	received(from, box) {
		if (!this.offered || !this.env.member(from) || typeof box !== 'string'
			|| box.length > MAX_MARK_BOX_LENGTH) return this.queue.idle();
		const entry = {from, box, at: this.clock(), membership: this.membership};
		return this.queue(() => this.take(entry));
	}

	async take(entry) {
		// Later boxes from a sender wait behind one that waits, so they stay in order.
		if (this.held.some((each) => each.from === entry.from) || !await this.open(entry)) {
			this.hold(entry);
		}
	}

	hold(entry) {
		if (entry.membership !== this.membership) return;
		this.held.push(entry);
		this.sync.held(this.clock());
		if (this.held.length > MAX_WAITING_BOXES) this.sync.gaveUp(this.held.shift().from);
	}

	// Opens a box and acts on it; false while its key is not here.
	async open(entry) {
		const {from} = entry;
		if (entry.membership !== this.membership || !this.env.member(from)) return true;
		const payload = await openMark(this.env.keys.secrets, this.env.code, from, entry.box);
		if (payload === LATER) return false;
		if (entry.membership === this.membership && this.env.member(from)) {
			this.apply(from, payload);
		}
		return true;
	}

	apply(from, payload) {
		if (!payload || typeof payload !== 'object'
			|| !this.sync.accept(from, payload.n, payload.top)) return;
		const {k, s, c, m, clears, u, v} = payload;
		const now = this.clock();
		const screen = id(s) && (s === this.me ? this.sharing : !!this.env.member(s));
		if (k === 'point') {
			if (screen && color(c) && id(m) && count(clears) && place(u) && place(v)) {
				this.counted(now, s, clears);
				this.board.point(s, from, {c, m, clears, u, v}, now);
			}
		} else if (k === 'line') {
			const points = decodePoints(payload.p);
			if (screen && color(c) && id(m) && count(clears) && typeof payload.keep === 'boolean'
				&& whole(payload.at, 0, LINE_POINTS) && points && ENDS.includes(payload.end)) {
				this.counted(now, s, clears);
				this.board.line(s, from, {c, m, clears, keep: payload.keep, at: payload.at, p: points,
					end: payload.end}, now);
			}
		} else if (k === 'clear') {
			if (screen && count(payload.upto)) this.board.clear(s, from, payload.upto);
		} else if (k === 'screen') {
			if (from !== this.me && typeof payload.on === 'boolean' && count(clears)) {
				this.board.word(from, payload.on, clears);
				this.sync.sharerSpoke(from, clears);
			}
		} else if (k === 'ask') {
			this.sync.asked(from);
		} else if (k === 'state') {
			const list = Array.isArray(payload.screens) ? payload.screens.slice(0, 64) : null;
			if (color(c) && list && list.every((each) => Array.isArray(each) && id(each[0])
				&& count(each[1]) && count(each[2]))) {
				this.board.state(from, c, list.filter(([sharer]) => sharer === this.me
					|| this.env.member(sharer)), now);
			}
		}
	}

	counted(now, sharer, clears) {
		if (sharer !== this.me && clears > this.board.clearsOf(sharer)) {
			this.sync.newerCount(now, sharer, clears);
		}
	}

	// The server refused a box.
	refused() {
		return this.queue(() => this.sync.refused(this.send.refused(this.clock())));
	}

	// The room's keys changed: boxes that waited are tried again, in order.
	keysChanged() {
		return this.queue(async () => {
			const waiting = this.held;
			this.held = [];
			const stuck = new Set();
			for (const entry of waiting) {
				if (stuck.has(entry.from) || !await this.open(entry)) {
					stuck.add(entry.from);
					this.held.push(entry);
				}
			}
			if (!this.held.length) this.sync.cleared();
		});
	}

	keyAnswered(isNew) {
		return this.queue(() => this.sync.keyAnswered(isNew));
	}

	// Each tick: what waited too long goes, and what is due is sent.
	tick() {
		if (this.off) return;
		const now = this.clock();
		this.board.prune(now);
		if (this.held.some((entry) => now - entry.at > WAIT_MS)) {
			const late = this.held.filter((entry) => now - entry.at > WAIT_MS);
			this.held = this.held.filter((entry) => !late.includes(entry));
			for (const entry of late) this.sync.gaveUp(entry.from);
			// What waited behind those is tried now.
			this.keysChanged();
		}
		const connected = this.env.connected;
		if (!connected) this.endMine();
		const actions = this.sync.tick(now, {connected, keysReady: this.env.keys.ready,
			owner: this.env.owner, share: this.send.share(now)});
		for (const action of actions) {
			if (action.type === 'key') this.env.keys.ask();
			else if (action.type === 'have') this.have(action.to, action.lines);
			else {
				this.send.add({key: `ask:${action.to ?? ''}`, type: 'ask', to: action.to,
					alive: () => true, build: () => ({k: 'ask', top: this.top})});
			}
		}
		if (!this.offered || !this.env.keys.ready) return;
		const others = this.env.members().filter((member) => member.id !== this.me
			&& !member.away).length;
		for (const made of this.send.tick(now, {connected, others, me: this.me})) {
			this.seal(made);
		}
	}

	// The connection is lost: lines being drawn end, to go whole once it is back.
	endMine() {
		for (const [sharer, screen] of this.board.screens) {
			const person = screen.people.get(this.me);
			if (!person) continue;
			for (const line of person.lines.values()) {
				if (line.end === 'open') this.endLine(sharer, line, 'done');
			}
		}
	}

	seal({payload, to}) {
		const keys = this.env.keys, membership = this.membership;
		const key = keys.current, secret = keys.secrets.get(key);
		this.sealing(async () => {
			const box = await sealMark(key, secret, this.env.code, this.me, payload);
			if (membership !== this.membership) return;
			const message = {type: 'mark', box};
			if (to !== undefined) message.to = to;
			this.env.send(message);
		});
	}
}
