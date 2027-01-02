// A Roku's place in a room: the signaling socket, the room's keys, and the one connection it
// shares with each member it takes a stream from (`web/js/room.js`, `room-keys.js`, and
// `engine/peers.js` are the page's). A Roku only watches: it joins a room someone else made,
// is handed the keys, and never shares, forwards, or runs the room.

import {randomBytes} from 'node:crypto';
import {KEPT_SECRETS, OPEN_KEX, newIdentity, openBox, passwordKeys} from './keys.mjs';
import {Peer} from './peer.mjs';
import {Watch} from './watch.mjs';

// `server/hywt/protocol.py`'s, as `web/js/net/protocol.js` mirrors them.
export const VERSION = 4, PING_INTERVAL_MS = 2000, SOCKET_TIMEOUT_MS = 10000;
const LEAVE_CLOSE_CODE = 4001;
// room-keys.js's: how often a member without keys asks, and one whose keys open nothing.
const REQUEST_MS = 2000, REPAIR_MS = 6000;
// peers.js's: how long a connection has to form, and how long a pair that failed waits.
export const CONNECT_MS = 7000, BLOCK_MS = 15000, MAX_BLOCK_MS = 60000;
const TICK_MS = 50;

export class Room {
	// `url` is the server's signaling address (ws or wss). `onStream(sharer, kind, on)` says a
	// stream started or stopped, `onClosed(reason)` that the place in the room is gone.
	constructor({url, name, onStream = () => {}, onClosed = () => {}, plays = {}}) {
		Object.assign(this, {url, name, onStream, onClosed, plays});
		this.identity = newIdentity();
		this.state = 'idle';
		this.me = 0;
		this.owner = 0;
		this.code = '';
		this.members = new Map();
		this.streams = new Set();
		this.kex = OPEN_KEX;
		this.secrets = new Map();
		this.current = 0;
		this.pairs = new Map();
		this.blocked = new Map();
		this.watches = new Map();
		this.requestedAt = 0;
		this.repairedAt = -Infinity;
	}

	// Joins room `code`. Resolves with the server's welcome, or rejects with its reason
	// (`ERROR_TEXT` in protocol.js has the words).
	join(code, password = '') {
		const secret = password ? passwordKeys(password, code) : null;
		this.kex = secret ? secret.kex : OPEN_KEX;
		this.state = 'joining';
		return new Promise((resolve, reject) => {
			this.pending = {resolve, reject};
			const socket = this.socket = new WebSocket(this.url);
			socket.onopen = () => {
				this.heardAt = this.pingedAt = performance.now();
				// A Roku plays H.264 alone, unless `plays` says its model does more.
				const hello = {type: 'join', v: VERSION, room: code, name: this.name,
					pub: this.identity.pub, tv: true};
				if (secret) hello.auth = secret.auth;
				if (!this.plays.av1) hello.no_av1 = true;
				if (!this.plays.hevc) hello.no_hevc = true;
				if (!this.plays.large) hello.no_1440 = true;
				socket.send(JSON.stringify(hello));
			};
			socket.onmessage = (event) => {
				if (this.socket !== socket || typeof event.data !== 'string') return;
				let message;
				try {
					message = JSON.parse(event.data);
				} catch (e) {
					return;
				}
				this.heardAt = performance.now();
				if (message && typeof message.type === 'string') this.receive(message);
			};
			socket.onclose = () => {
				if (this.socket === socket) this.closed(this.refused || 'unreachable');
			};
			this.timer = setInterval(() => this.tick(performance.now()), TICK_MS);
		});
	}

	send(message) {
		if (!this.socket || this.socket.readyState !== 1) return false;
		this.socket.send(JSON.stringify(message));
		return true;
	}

	leave() {
		if (this.send({type: 'leave'})) this.socket.close(LEAVE_CLOSE_CODE);
		this.closed('left');
	}

	closed(reason) {
		if (this.state === 'closed') return;
		const joining = this.state === 'joining';
		this.state = 'closed';
		this.socket = null;
		clearInterval(this.timer);
		for (const watch of this.watches.values()) watch.stop();
		this.watches.clear();
		for (const pair of [...this.pairs.values()]) this.drop(pair, false, true);
		if (joining) this.pending.reject(new Error(reason));
		else this.onClosed(reason);
	}

	receive(message) {
		const {type} = message;
		if (type === 'welcome') return this.welcomed(message);
		if (type === 'error' && message.fatal) {
			this.refused = String(message.reason || 'unreachable');
			return;
		}
		if (this.state !== 'open') return;
		if (type === 'member_joined' && message.member) {
			this.members.set(message.member.id, message.member);
		} else if (type === 'member_left') {
			this.members.delete(message.id);
			const pair = this.pairs.get(message.id);
			if (pair) this.drop(pair, false, true);
			for (const key of [...this.streams]) {
				const [sharer, kind] = key.split(':');
				if (Number(sharer) === message.id) this.stream(message.id, kind, false);
			}
		} else if (type === 'room') {
			// What the last owner sent a member without keys no longer counts.
			if (this.owner !== message.owner && !this.current) this.requestedAt = -Infinity;
			this.owner = message.owner;
		} else if (type === 'stream') {
			this.stream(message.sharer, message.kind, !!message.on);
		} else if (type === 'key') {
			this.keyed(message.from, message.box);
		} else if (type === 'peer_signal') {
			this.signalled(message.from, message.signal, {session: message.session,
				...(message.description || message.candidate || {})});
		} else if (type === 'media_signal') {
			const watch = this.watches.get(`${message.sharer}:${message.kind}`);
			if (watch) watch.signalled(message.from, message.signal, message.via || []);
			// Nobody gets a stream from a Roku.
			else if (message.signal === 'ask') {
				this.send({type: 'media_signal', sharer: message.sharer, kind: message.kind,
					to: message.from, signal: 'relay'});
			}
		}
	}

	welcomed(welcome) {
		this.state = 'open';
		this.me = welcome.id;
		this.code = welcome.room;
		this.owner = welcome.owner;
		this.ice = Array.isArray(welcome.ice) ? welcome.ice : [];
		this.members = new Map(welcome.members.map((member) => [member.id, member]));
		// The owner sends the keys unasked. Asking starts only if they are late.
		this.requestedAt = performance.now();
		for (const {sharer, kind} of welcome.streams || []) this.stream(sharer, kind, true);
		this.pending.resolve(welcome);
	}

	stream(sharer, kind, on) {
		const key = `${sharer}:${kind}`;
		if (on === this.streams.has(key) || sharer === this.me) return;
		if (on) this.streams.add(key);
		else {
			this.streams.delete(key);
			const watch = this.watches.get(key);
			if (watch) watch.stop();
			this.watches.delete(key);
		}
		this.onStream(sharer, kind, on);
	}

	// A key box from `from`. A member takes the keys only from the room's owner.
	keyed(from, box) {
		const sender = this.members.get(from);
		if (!sender || from !== this.owner) return;
		const payload = openBox(this.identity, sender.pub, this.code, from, this.me, this.kex,
			this.secrets, box);
		if (!payload || !Array.isArray(payload.keys)) return;
		const secrets = new Map();
		for (const entry of payload.keys.slice(-KEPT_SECRETS)) {
			if (!Array.isArray(entry)) continue;
			const secret = Buffer.from(String(entry[1]), 'base64');
			if (Number.isInteger(entry[0]) && entry[0] > 0 && secret.length === 32) {
				secrets.set(entry[0], secret);
			}
		}
		if (!secrets.has(payload.current)) return;
		const kex = Buffer.from(String(payload.kex || ''), 'base64');
		if (kex.length === 32) this.kex = kex;
		this.secrets = secrets;
		this.current = payload.current;
		for (const watch of this.watches.values()) watch.rekeyed();
	}

	// A stream came that the keys do not open: the owner is asked for them again.
	repair() {
		const now = performance.now();
		if (!this.current || now - this.repairedAt < REPAIR_MS) return;
		this.repairedAt = now;
		this.send({type: 'key_request'});
	}

	// Watches `sharer`'s `kind` stream. `handlers` are watch.mjs's.
	watch(sharer, kind, handlers) {
		const key = `${sharer}:${kind}`;
		if (!this.watches.has(key)) this.watches.set(key, new Watch(this, sharer, kind, handlers));
		return this.watches.get(key);
	}

	tick(now) {
		if (this.state !== 'open') return;
		if (now - this.heardAt > SOCKET_TIMEOUT_MS) {
			const socket = this.socket;
			this.closed('unreachable');
			socket.close();
			return;
		}
		if (now - this.pingedAt >= PING_INTERVAL_MS) {
			this.pingedAt = now;
			this.send({type: 'ping'});
		}
		if (!this.current && this.owner && this.owner !== this.me
			&& now - this.requestedAt >= REQUEST_MS) {
			this.requestedAt = now;
			this.send({type: 'key_request'});
		}
		for (const pair of [...this.pairs.values()]) {
			if (pair.state !== 'open' && now - pair.since > CONNECT_MS) this.drop(pair, true);
		}
		for (const watch of this.watches.values()) watch.tick(now);
	}

	// The connections, one to a member ------------------------------------------------------

	// Whether a connection to member `id` may be tried: not while the pair is blocked.
	reachable(id) {
		if (this.pairs.has(id)) return true;
		const block = this.blocked.get(id);
		return !block || performance.now() >= block.until;
	}

	// The connection to member `id`, started if there is none; null where none may be tried.
	ensure(id) {
		if (!this.members.has(id) || !this.reachable(id)) return null;
		return this.pairs.get(id) || this.make(id, true);
	}

	// A channel named `label` to member `id`, once their connection is up; null where none may
	// be tried or the connection ends first.
	async open(id, label) {
		const pair = this.ensure(id);
		if (!pair) return null;
		const channel = await Promise.race([pair.peer.open(label), pair.ended]);
		return channel || null;
	}

	make(id, call) {
		let end;
		const pair = {id, session: 0, offers: this.me < id, state: 'connecting', answered: false,
			described: false, early: [], since: performance.now(),
			ended: new Promise((resolve) => { end = resolve; })};
		pair.end = end;
		pair.peer = new Peer({
			// A page opens its control channel, which says nothing, and may open others to ask
			// this member for something a Roku does not do: those are closed, as an older page
			// closes them.
			onChannel: (channel) => { if (channel.label !== 'hywt') channel.close(); },
			onState: (state) => {
				if (this.pairs.get(id) !== pair) return;
				if (state === 'connected') {
					pair.state = 'open';
					this.blocked.delete(id);
				} else this.drop(pair, pair.state !== 'open');
			}});
		this.pairs.set(id, pair);
		pair.ready = pair.peer.listen().then(() => {
			if (this.pairs.get(id) !== pair) return;
			// Only the member with the lower id offers. The other asks it to.
			if (!pair.offers) {
				if (call) this.signal(id, 'call', {});
				return;
			}
			pair.session = 1 + randomBytes(4).readUInt32BE(0) % 0x7ffffffe;
			this.signal(id, 'offer', {session: pair.session, sdp: pair.peer.offer()});
		});
		return pair;
	}

	drop(pair, failed, quiet) {
		if (this.pairs.get(pair.id) !== pair) return;
		this.pairs.delete(pair.id);
		pair.state = 'closed';
		if (failed) {
			const last = this.blocked.get(pair.id);
			const wait = last ? Math.min(last.wait * 2, MAX_BLOCK_MS) : BLOCK_MS;
			this.blocked.set(pair.id, {until: performance.now() + wait, wait});
		}
		if (!quiet && pair.session) this.signal(pair.id, 'bye', {session: pair.session});
		pair.peer.close();
		pair.end(null);
	}

	signal(to, signal, payload) {
		const message = {type: 'peer_signal', to, signal};
		if (signal !== 'call') message.session = payload.session;
		if (signal === 'offer' || signal === 'answer') {
			message.description = {type: signal, sdp: payload.sdp};
		}
		this.send(message);
	}

	// A handshake signal from member `from`.
	async signalled(from, kind, payload) {
		let pair = this.pairs.get(from);
		if (kind === 'call') {
			// An offer still unanswered is on its way. An answered one the caller no longer
			// holds is replaced.
			if (this.me > from || (pair && !pair.answered)) return;
			if (pair) this.drop(pair, false, true);
			this.blocked.delete(from);
			this.make(from, false);
			return;
		}
		if (kind === 'offer') {
			if (this.me < from) return;
			if (pair && pair.session) {
				this.drop(pair, false, true);
				pair = null;
			}
			this.blocked.delete(from);
			pair = pair || this.make(from, false);
			pair.session = payload.session;
			await pair.ready;
			if (this.pairs.get(from) !== pair) return;
			let answer;
			try {
				answer = pair.peer.answer(String(payload.sdp));
			} catch (e) {
				return this.drop(pair, true);
			}
			pair.described = true;
			for (const line of pair.early.splice(0)) pair.peer.candidate(line);
			this.signal(from, 'answer', {session: pair.session, sdp: answer});
			return;
		}
		if (!pair || payload.session !== pair.session) return;
		if (kind === 'bye') {
			this.drop(pair, pair.state !== 'open', true);
		} else if (kind === 'answer' && pair.offers && !pair.answered) {
			pair.answered = true;
			try {
				pair.peer.accept(String(payload.sdp));
			} catch (e) {
				return this.drop(pair, true);
			}
			pair.described = true;
			for (const line of pair.early.splice(0)) pair.peer.candidate(line);
		} else if (kind === 'candidate') {
			const line = String(payload.candidate || '');
			if (pair.described) pair.peer.candidate(line);
			else if (pair.early.length < 64) pair.early.push(line);
		}
	}
}
