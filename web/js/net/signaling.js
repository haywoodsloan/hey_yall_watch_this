// The signaling socket: joins a room, keeps the connection alive and takes the member's place
// back after a drop.
//
// One instance is one membership. `open` resolves with the server's welcome or rejects with a
// reason from `protocol.ERROR_TEXT`. After that every server message reaches `onMessage`, and
// `onState` hears 'open', 'reconnecting' and 'closed' (with why). A socket that drops is
// reconnected with the resume token, so the member keeps its id and its streams; if the server
// already gave the place away, the room is joined afresh and `onMessage` gets a new welcome
// whose `resumed` is false.
//
// A server that restarted knows no place. Every welcome and refusal says which start of the
// server it is from (`boot`), so a refusal with another `boot` than the last welcome's tells the
// page of the restart. Only then does it join with its `ticket`, the newest one the server gave
// it, which brings its room back, or its place there (rooms.py). Until GIVE_UP_MS after the loss,
// refusals that may pass (PASSING) are then tried again.
//
// Once there was a welcome, every retry runs from `tick`, never from a timer of the page's own,
// which a browser slows to one a minute in a hidden tab. Before it, nothing ticks a room yet.

import {
	LEAVE_CLOSE_CODE, MAX_TICKET_LENGTH, PING_INTERVAL_MS, RESUME_GRACE_MS, SOCKET_TIMEOUT_MS,
	VERSION,
} from './protocol.js';

// From the start of one try to the next; the last is for every one after. A try that hangs is
// dropped after ATTEMPT_MS. Both are short of the 4 s promised by more than a tick.
const ATTEMPT_MS = 3900;
const RETRY_MS = [250, 500, 1000, 2000, ATTEMPT_MS];
// How long a page that may only join by code waits between tries, and one the server told to
// slow down: each such try counts as a failed join, and an address has few.
const BY_CODE_MS = 10000;
// How long a lost page tries.
const GIVE_UP_MS = 120000;
// How long after the loss the server's grace is over, so the place is gone.
const PLACE_GONE_MS = RESUME_GRACE_MS + 5000;
const CONNECT_TIMEOUT_MS = 8000;
// What a server that restarted says while the room may still come back.
const PASSING = ['not_back_yet', 'room_not_found', 'server_full', 'slow_down', 'bad_ticket'];

const TICKET = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
// A ticket as the server gives them, or ''.
export const validTicket = (value) => (typeof value === 'string'
	&& value.length <= MAX_TICKET_LENGTH && TICKET.test(value) ? value : '');
const bootOf = (message) => (typeof message.boot === 'string' ? message.boot : '');

export class Signaling {
	constructor(url) {
		this.url = url;
		this.socket = null;
		this.state = 'idle';
		this.welcome = null;
		this.hello = null;
		this.onMessage = () => {};
		this.onState = () => {};
		this.heardAt = 0;
		this.pingedAt = 0;
		this.tickedAt = 0;
		this.attempt = 0;
		// When the connection was lost (0 while it is not), when the try under way began, and
		// when the next one is due.
		this.lostAt = 0;
		this.triedAt = 0;
		this.retryAt = 0;
		this.pending = null;
		// Whether the next hello asks for the place held, whether the one under way only asks
		// which start of the server this is, and why the server refused the last.
		this.resuming = false;
		this.probing = false;
		this.refused = '';
		// The newest ticket, '' for none, and the start of the server the last welcome was from.
		this.ticket = '';
		this.boot = '';
		// Whether the last refusal was from another start of the server, whether any was since
		// the connection was lost, and whether the server said that it stops.
		this.restarted = false;
		this.sawRestart = false;
		this.stopping = false;
	}

	// Creates a room, or joins `hello.room`: `hello` is {name, pub, room?, auth?, replaces?,
	// ticket?, boot?, noAv1?, noHevc?}, `noAv1` true where this browser cannot decode AV1 (every hello then says
	// `no_av1`) and `noHevc` where it cannot decode HEVC (`no_hevc`). `replaces` names the place
	// the page before this one held in the room (seat-memory.js), and goes only with the first
	// join, never a resume or a join after the place was lost. `ticket` and `boot` are that
	// page's too: the ticket goes only once a server that restarted says the room is not back.
	open(hello) {
		this.hello = {...hello};
		this.ticket = validTicket(hello.ticket);
		this.boot = hello.boot || '';
		this.state = 'connecting';
		return new Promise((resolve, reject) => {
			this.pending = {resolve, reject};
			this.connect();
		});
	}

	get id() {
		return this.welcome ? this.welcome.id : 0;
	}

	// Whether the server is known to have restarted, or to be about to, and this page is not back.
	get restarting() {
		return this.state !== 'closed' && (this.stopping || this.sawRestart);
	}

	get connected() {
		return this.state === 'open' && !!this.socket && this.socket.readyState === 1;
	}

	// Sends one message; false while the socket is down (the caller's timers ask again).
	send(message) {
		if (!this.connected) return false;
		try {
			this.socket.send(JSON.stringify(message));
			return true;
		} catch (e) {
			return false;
		}
	}

	// Leaves the room for good; `why` where that is not the person's own wish.
	leave(why = 'left') {
		const socket = this.socket;
		this.stop(why);
		if (socket && socket.readyState === 1) {
			try {
				socket.send(JSON.stringify({type: 'leave'}));
				socket.close(LEAVE_CLOSE_CODE);
			} catch (e) { /* already closing */ }
		}
	}

	// The hello to send now: a resume of the place held, else a join, with the ticket where the
	// server restarted, else the create. Never a resume and a ticket in one, which the server
	// takes for a broken join.
	greeting() {
		// No version is 0: the refusal says which start of the server it is from, and counts as no
		// failed join.
		if (this.probing) return {type: 'join', v: 0};
		const {name, pub, room, auth} = this.hello;
		const message = {type: room || this.welcome ? 'join' : 'create', v: VERSION, name, pub};
		if (message.type === 'join') message.room = this.welcome ? this.welcome.room : room;
		const resume = !!this.welcome && this.resuming;
		if (resume) message.resume = this.welcome.resume;
		else if (auth) message.auth = auth;
		if (message.type === 'join' && !this.welcome && this.hello.replaces) {
			message.replaces = this.hello.replaces;
		}
		if (!resume && this.restarted && this.ticket) message.ticket = this.ticket;
		if (this.hello.noAv1) message.no_av1 = true;
		if (this.hello.noHevc) message.no_hevc = true;
		return message;
	}

	connect() {
		this.triedAt = performance.now();
		this.refused = '';
		// Past the server's grace the place is gone, and a refused resume counts as a failed join:
		// many pages back at once behind one address would lock it out. So a page joins afresh. One
		// with a ticket first asks whether the server restarted, as a plain join would give its
		// place up.
		const gone = this.resuming && this.lostAt > 0 && this.triedAt - this.lostAt > PLACE_GONE_MS;
		this.probing = gone && !!this.ticket;
		if (gone && !this.ticket) this.resuming = false;
		let socket;
		try {
			socket = new WebSocket(this.url);
		} catch (e) {
			return this.dropped(null, 'unreachable');
		}
		this.socket = socket;
		const current = () => this.socket === socket;
		const timeout = this.welcome ? 0 : setTimeout(() => {
			if (current() && socket.readyState === 0) socket.close();
		}, CONNECT_TIMEOUT_MS);
		socket.onopen = () => {
			clearTimeout(timeout);
			if (!current()) return;
			this.heardAt = this.triedAt = performance.now();
			socket.send(JSON.stringify(this.greeting()));
		};
		socket.onmessage = (event) => {
			if (!current() || typeof event.data !== 'string') return;
			let message;
			try {
				message = JSON.parse(event.data);
			} catch (e) {
				return;
			}
			if (!message || typeof message.type !== 'string') return;
			this.heardAt = performance.now();
			this.receive(message);
		};
		socket.onclose = () => {
			clearTimeout(timeout);
			if (current()) this.dropped(socket, 'unreachable');
		};
	}

	receive(message) {
		if (message.type === 'pong') return;
		if (message.type === 'welcome') {
			const first = !this.welcome;
			this.welcome = message;
			this.resuming = true;
			// None while the room's change count is not on the disk: an older one is worthless, and
			// a new one comes by itself (`ticket`).
			this.ticket = validTicket(message.ticket);
			this.boot = bootOf(message);
			this.restarted = this.sawRestart = this.stopping = false;
			this.attempt = 0;
			this.lostAt = 0;
			this.state = 'open';
			this.pingedAt = performance.now();
			if (this.pending) {
				this.pending.resolve(message);
				this.pending = null;
			}
			if (!first) this.onMessage(message);
			this.onState('open', '');
			return;
		}
		if (message.type === 'error' && message.fatal) {
			this.refused = String(message.reason || 'unreachable');
			const boot = bootOf(message);
			this.restarted = !!boot && !!this.boot && boot !== this.boot;
			return;
		}
		if (this.state !== 'open') return;
		if (message.type === 'ticket') {
			this.ticket = validTicket(message.ticket);
			return;
		}
		if (message.type === 'stopping') this.stopping = true;
		this.onMessage(message);
	}

	// Pings while open, and gives up on a socket that has gone silent: on every upkeep tick
	// (room.js's `tick`, from ticker.worker.js), never on a timer of the page's own. Chrome
	// runs a repeating timer of a page hidden for a minute only once a minute, unless the page
	// plays sound or holds a live track or an open data channel, and the server closes a socket
	// silent for SOCKET_TIMEOUT_MS: a minimised member watching nothing directly was marked
	// away and joined again every 24 seconds (measured, 2026-12-20). While the connection is
	// lost, it tries again.
	tick(now) {
		const slept = now - this.tickedAt > ATTEMPT_MS;
		this.tickedAt = now;
		if (this.state === 'reconnecting') return this.tickLost(now, slept);
		if (this.state !== 'open' || !this.socket) return;
		if (now - this.heardAt > SOCKET_TIMEOUT_MS) {
			const socket = this.socket;
			this.dropped(socket, 'unreachable');
			try { socket.close(); } catch (e) { /* already closed */ }
			return;
		}
		if (now - this.pingedAt < PING_INTERVAL_MS) return;
		this.pingedAt = now;
		this.send({type: 'ping'});
	}

	// `slept` when the ticks had stopped, as on a computer that was asleep: it tries at once, and
	// once more however long ago it lost the server, since its room may be there.
	tickLost(now, slept) {
		const socket = this.socket;
		if (slept || (socket && now - this.triedAt >= ATTEMPT_MS)) {
			// Nobody hears of this socket any more. What it was told still counts.
			this.socket = null;
			if (socket) try { socket.close(); } catch (e) { /* already closed */ }
			if (slept) this.connect();
			else this.dropped(null, 'unreachable');
		} else if (!socket) {
			if (now - this.lostAt >= GIVE_UP_MS) this.giveUp();
			else if (now >= this.retryAt) this.connect();
		}
	}

	giveUp() {
		this.stop(this.sawRestart ? 'not_restored' : 'unreachable');
	}

	// The socket ended. A refusal settles the membership, unless the server restarted and it may
	// pass; anything else tries again.
	dropped(socket, why) {
		if (this.socket === socket) this.socket = null;
		if (this.state === 'closed' || this.state === 'idle') return;
		const refused = this.refused;
		this.refused = '';
		if (!this.welcome) {
			// A page that reloaded while the server was down: its room may come back with the
			// ticket of the page before it, which is tried once.
			if (refused === 'not_back_yet' && this.restarted && this.ticket && !this.sawRestart) {
				this.sawRestart = true;
				return this.connect();
			}
			return this.stop(refused || why);
		}
		if (refused && this.restarted && !this.sawRestart) {
			this.sawRestart = true;
			if (this.state === 'reconnecting') this.onState('reconnecting', '');
		}
		// The place is gone but the room may not be: join it again, as a new member or with the
		// ticket. Another start of the server never knew the place, whatever it refused for.
		const again = this.resuming
			&& refused === (this.probing ? 'protocol_version' : 'resume_expired');
		if (again || (refused && this.restarted)) this.resuming = false;
		if (again) return this.connect();
		if (refused && !(this.restarted && PASSING.includes(refused))) return this.stop(refused);
		// This server cannot read it, and never will.
		if (refused === 'bad_ticket') this.ticket = '';
		const now = performance.now(), lost = this.state !== 'reconnecting';
		if (!this.lostAt) this.lostAt = now;
		if (now - this.lostAt >= GIVE_UP_MS) return this.giveUp();
		this.state = 'reconnecting';
		this.onState('reconnecting', '');
		const byCode = this.restarted && !this.ticket;
		const wait = byCode || refused === 'slow_down' ? BY_CODE_MS
			: RETRY_MS[Math.min(this.attempt++, RETRY_MS.length - 1)];
		this.retryAt = (lost ? now : this.triedAt) + wait;
	}

	stop(why) {
		const was = this.state;
		this.state = 'closed';
		this.socket = null;
		if (this.pending) {
			this.pending.reject(new Error(why));
			this.pending = null;
		} else if (was !== 'closed') {
			this.onState('closed', why);
		}
	}
}
