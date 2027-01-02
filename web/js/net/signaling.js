// The signaling socket: joins a room, keeps the connection alive and takes the member's place
// back after a drop.
//
// One instance is one membership. `open` resolves with the server's welcome or rejects with a
// reason from `protocol.ERROR_TEXT`. After that every server message reaches `onMessage`, and
// `onState` hears 'open', 'reconnecting' and 'closed' (with why). A socket that drops is
// reconnected with the resume token, so the member keeps its id and its streams; if the server
// already gave the place away, the room is joined afresh and `onMessage` gets a new welcome
// whose `resumed` is false.

import {
	LEAVE_CLOSE_CODE, PING_INTERVAL_MS, RESUME_GRACE_MS, SOCKET_TIMEOUT_MS, VERSION,
} from './protocol.js';

const RETRY_MS = [250, 500, 1000, 2000, 4000];
const CONNECT_TIMEOUT_MS = 8000;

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
		this.retryTimer = 0;
		this.attempt = 0;
		this.lostAt = 0;
		this.pending = null;
		// Whether the next hello asks for the place held, and why the server refused the last.
		this.resuming = false;
		this.refused = '';
	}

	// Creates a room, or joins `hello.room`: `hello` is {name, pub, room?, auth?, replaces?,
	// noAv1?, noHevc?, no1440?, tv?}, `noAv1` true where this browser cannot decode AV1 (every
	// hello then says `no_av1`), `noHevc` where it cannot decode HEVC (`no_hevc`), `no1440` where
	// the device plays nothing larger than 1080p (`no_1440`), and `tv` on a TV, which cannot run
	// a room. `replaces` names the place the page before this one held in the room
	// (seat-memory.js), and goes only with the first join, never a resume or a join after the
	// place was lost.
	open(hello) {
		this.hello = {...hello};
		this.state = 'connecting';
		return new Promise((resolve, reject) => {
			this.pending = {resolve, reject};
			this.connect();
		});
	}

	get id() {
		return this.welcome ? this.welcome.id : 0;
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

	// Leaves the room for good.
	leave() {
		const socket = this.socket;
		this.stop('left');
		if (socket && socket.readyState === 1) {
			try {
				socket.send(JSON.stringify({type: 'leave'}));
				socket.close(LEAVE_CLOSE_CODE);
			} catch (e) { /* already closing */ }
		}
	}

	// The hello to send now: a resume of the place held, else a join, else the create.
	greeting() {
		const {name, pub, room, auth} = this.hello;
		const message = {type: room || this.welcome ? 'join' : 'create', v: VERSION, name, pub};
		if (message.type === 'join') message.room = this.welcome ? this.welcome.room : room;
		if (this.welcome && this.resuming) message.resume = this.welcome.resume;
		else if (auth) message.auth = auth;
		if (message.type === 'join' && !this.welcome && this.hello.replaces) {
			message.replaces = this.hello.replaces;
		}
		if (this.hello.noAv1) message.no_av1 = true;
		if (this.hello.noHevc) message.no_hevc = true;
		if (this.hello.no1440) message.no_1440 = true;
		if (this.hello.tv) message.tv = true;
		return message;
	}

	connect() {
		clearTimeout(this.retryTimer);
		let socket;
		try {
			socket = new WebSocket(this.url);
		} catch (e) {
			return this.dropped(null, 'unreachable');
		}
		this.socket = socket;
		const current = () => this.socket === socket;
		const timeout = setTimeout(() => {
			if (current() && socket.readyState === 0) socket.close();
		}, CONNECT_TIMEOUT_MS);
		socket.onopen = () => {
			clearTimeout(timeout);
			if (!current()) return;
			this.heardAt = performance.now();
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
			return;
		}
		if (this.state === 'open') this.onMessage(message);
	}

	// Pings while open, and gives up on a socket that has gone silent: on every upkeep tick
	// (room.js's `tick`, from ticker.worker.js), never on a timer of the page's own. Chrome
	// runs a repeating timer of a page hidden for a minute only once a minute, unless the page
	// plays sound or holds a live track or an open data channel, and the server closes a socket
	// silent for SOCKET_TIMEOUT_MS: a minimised member watching nothing directly was marked
	// away and joined again every 24 seconds (measured, 2026-12-20).
	tick(now) {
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

	// The socket ended. A refusal settles the membership; anything else tries again.
	dropped(socket, why) {
		if (this.socket === socket) this.socket = null;
		if (this.state === 'closed' || this.state === 'idle') return;
		const refused = this.refused;
		this.refused = '';
		if (refused === 'resume_expired' && this.welcome && this.resuming) {
			// The place is gone but the room may not be: join it again as a new member.
			this.resuming = false;
			return this.connect();
		}
		if (refused) return this.stop(refused);
		if (!this.welcome) return this.stop(why);
		const now = performance.now();
		if (!this.lostAt) this.lostAt = now;
		// Past the server's grace the place is gone, so a later return joins afresh.
		if (now - this.lostAt > RESUME_GRACE_MS + 5000) this.resuming = false;
		if (now - this.lostAt > 120000) return this.stop('unreachable');
		this.state = 'reconnecting';
		this.onState('reconnecting', '');
		const wait = RETRY_MS[Math.min(this.attempt++, RETRY_MS.length - 1)];
		this.retryTimer = setTimeout(() => this.connect(), wait);
	}

	stop(why) {
		clearTimeout(this.retryTimer);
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
