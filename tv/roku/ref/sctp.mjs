// SCTP over DTLS (RFC 9260, RFC 8831) and the data channel protocol on it (RFC 8832), for an
// end that mostly receives. It never starts an association: a browser always sends INIT, and
// this end answers. It takes messages whole and in the order they were sent, and sends only
// small messages of its own.
//
// An acknowledgement goes out for every second piece of a stream or at the next tick (the
// caller calls `flush` after the packets of one read), at once only where something is
// missing, came twice, or was given up. A Roku pays for each packet it sends.

import {randomBytes} from 'node:crypto';

const DATA = 0, INIT = 1, INIT_ACK = 2, SACK = 3, HEARTBEAT = 4, HEARTBEAT_ACK = 5, ABORT = 6;
const SHUTDOWN = 7, SHUTDOWN_ACK = 8, COOKIE_ECHO = 10, COOKIE_ACK = 11, SHUTDOWN_COMPLETE = 14;
const RECONFIG = 130, FORWARD_TSN = 192;
// Payload kinds: the channel protocol's own messages, text, binary, and their empty forms.
const DCEP = 50, TEXT = 51, BINARY = 53, TEXT_EMPTY = 56, BINARY_EMPTY = 57;
const CHANNEL_OPEN = 3, CHANNEL_ACK = 2;
// Stream resets (RFC 6525): this end's request, the answer to one, and the answers' results.
const RESET = 13, RESET_ANSWER = 16, NOTHING = 0, DONE = 1, LATER = 6;
const WINDOW = 4 * 1024 * 1024, PIECE = 1100, RESEND_MS = 1000;

const TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();
export const crc32c = (bytes) => {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
};
// Whether serial number `a` comes after `b` (RFC 1982).
const after = (a, b) => a !== b && ((a - b) >>> 0) < 0x80000000;
const chunk = (type, flags, value) => {
	const length = 4 + value.length, out = Buffer.alloc(length + ((4 - (length % 4)) % 4));
	out[0] = type;
	out[1] = flags;
	out.writeUInt16BE(length, 2);
	value.copy(out, 4);
	return out;
};
const param = (type, value) => chunk(type >> 8, type & 255, value);

export class Sctp {
	// `send(bytes)` hands a packet to DTLS. `client` says this end is DTLS's client, which
	// gives the channels it opens even numbers. `onChannel(channel)` is one the other end
	// opened.
	constructor({send, client, onOpen, onChannel, onClose}) {
		Object.assign(this, {out: send, client, onOpen, onChannel, onClose});
		this.state = 'closed';
		this.channels = new Map();
		this.nextChannel = client ? 0 : 1;
		this.pending = new Map();
		this.building = new Map();
		this.unacked = new Map();
		this.ordered = new Map();
		this.closing = [];
		this.reset = null;
		this.now = 0;
		this.owed = 0;
		this.urgent = false;
		this.proven = false;
		this.peerPort = 5000;
		this.port = 5000;
	}

	// A packet of chunks. The other end counts the association as up only once it hears this
	// end's COOKIE_ACK, which can be lost or come late, and a browser handed this end's first
	// message before that shows its page a channel that is open and then isn't. So every packet
	// begins with a COOKIE_ACK until one comes that the other end could only send once up: one
	// that doesn't begin with its COOKIE_ECHO.
	packet(chunks, tag = this.peerTag) {
		const first = this.state === 'open' && !this.proven
			? [chunk(COOKIE_ACK, 0, Buffer.alloc(0))] : [];
		const out = Buffer.concat([Buffer.alloc(12), ...first, ...chunks]);
		out.writeUInt16BE(this.port, 0);
		out.writeUInt16BE(this.peerPort, 2);
		out.writeUInt32BE(tag, 4);
		out.writeUInt32LE(crc32c(out), 8);
		return out;
	}

	receive(packet, now) {
		if (packet.length < 16) return;
		this.now = now;
		const tag = packet.readUInt32BE(4);
		if (this.state === 'open' && tag === this.tag && packet[12] !== COOKIE_ECHO) this.proven = true;
		let offset = 12;
		while (offset + 4 <= packet.length) {
			const type = packet[offset], flags = packet[offset + 1];
			const length = packet.readUInt16BE(offset + 2);
			if (length < 4 || offset + length > packet.length) break;
			const value = packet.subarray(offset + 4, offset + length);
			offset += length + ((4 - (length % 4)) % 4);
			if (type === INIT) {
				if (tag === 0) this.init(packet.readUInt16BE(0), value);
				return;
			}
			if (tag !== this.tag) return;
			if (type === COOKIE_ECHO) {
				if (this.state === 'closed' || !value.equals(this.cookie)) return;
				const up = this.state === 'open';
				this.state = 'open';
				// Until the other end is known to be up, the packet brings its own COOKIE_ACK.
				this.out(this.packet(this.proven ? [chunk(COOKIE_ACK, 0, Buffer.alloc(0))] : []));
				if (!up) this.onOpen();
			} else if (this.state !== 'open') {
				continue;
			} else if (type === DATA) {
				this.data(flags, value);
			} else if (type === SACK) {
				this.acked(value);
			} else if (type === HEARTBEAT) {
				this.out(this.packet([chunk(HEARTBEAT_ACK, 0, value)]));
			} else if (type === FORWARD_TSN) {
				this.skip(value.readUInt32BE(0));
			} else if (type === RECONFIG) {
				this.reconfigure(value);
			} else if (type === SHUTDOWN) {
				this.out(this.packet([chunk(SHUTDOWN_ACK, 0, Buffer.alloc(0))]));
			} else if (type === ABORT || type === SHUTDOWN_COMPLETE || type === SHUTDOWN_ACK) {
				return this.end();
			}
		}
	}

	// Acknowledges what came, where it is time to: at once where something is missing or the
	// other end should know now, and otherwise at every second piece. The tick sees to a piece
	// that is left waiting.
	flush() {
		if (this.urgent || this.pending.size || this.owed >= 2) this.sack();
	}

	// The other end's INIT: answered the same way however often it comes.
	init(port, value) {
		if (value.length < 16) return;
		const peerTag = value.readUInt32BE(0);
		if (this.state === 'closed' || peerTag !== this.peerTag) {
			this.peerTag = peerTag;
			this.peerPort = port;
			this.tag = randomBytes(4).readUInt32BE(0) || 1;
			this.cookie = randomBytes(16);
			this.nextTsn = randomBytes(4).readUInt32BE(0);
			this.resets = this.nextTsn;
			this.cum = (value.readUInt32BE(12) - 1) >>> 0;
			this.heardReset = this.cum;
			this.state = 'cookie';
			this.proven = false;
		}
		const fixed = Buffer.alloc(16);
		fixed.writeUInt32BE(this.tag, 0);
		fixed.writeUInt32BE(WINDOW, 4);
		fixed.writeUInt16BE(1024, 8);
		fixed.writeUInt16BE(1024, 10);
		fixed.writeUInt32BE(this.nextTsn, 12);
		this.out(this.packet([chunk(INIT_ACK, 0, Buffer.concat([fixed, param(7, this.cookie),
			param(0xc000, Buffer.alloc(0)), param(0x8008, Buffer.from([FORWARD_TSN, RECONFIG]))]))]));
	}

	// One DATA chunk. Chunks are taken in the order of their numbers, so the pieces of a
	// message always arrive together.
	data(flags, value) {
		if (value.length < 12) return;
		const tsn = value.readUInt32BE(0);
		this.owed += 1;
		// One that came early, late, or twice: the other end should hear of it now.
		if (tsn !== ((this.cum + 1) >>> 0) || this.pending.size) this.urgent = true;
		if (!after(tsn, this.cum) || this.pending.has(tsn)) return;
		this.pending.set(tsn, {flags, stream: value.readUInt16BE(4), kind: value.readUInt32BE(8),
			bytes: value.subarray(12)});
		this.advance();
	}

	advance() {
		for (;;) {
			const next = (this.cum + 1) >>> 0, piece = this.pending.get(next);
			if (!piece) return;
			this.pending.delete(next);
			this.cum = next;
			this.piece(piece);
		}
	}

	piece({flags, stream, kind, bytes}) {
		const key = stream * 2 + (flags & 4 ? 1 : 0);
		if (flags & 2) this.building.set(key, []);
		const parts = this.building.get(key);
		if (!parts) return;
		parts.push(bytes);
		if (!(flags & 1)) return;
		this.building.delete(key);
		this.message(stream, kind, Buffer.concat(parts));
	}

	// The other end gave up on everything up to `to`: what came of it is delivered where it
	// is whole, and a message with a piece missing is dropped.
	skip(to) {
		this.urgent = true;
		while (after(to, this.cum)) {
			const next = (this.cum + 1) >>> 0, piece = this.pending.get(next);
			this.pending.delete(next);
			this.cum = next;
			if (piece) this.piece(piece);
			else this.building.clear();
		}
		this.advance();
	}

	sack() {
		this.owed = 0;
		this.urgent = false;
		const gaps = [], held = [...this.pending.keys()].map((tsn) => (tsn - this.cum) >>> 0)
			.filter((offset) => offset < 0xffff).sort((a, b) => a - b);
		for (const offset of held) {
			const last = gaps[gaps.length - 1];
			if (last && last[1] + 1 === offset) last[1] = offset;
			else gaps.push([offset, offset]);
		}
		const value = Buffer.alloc(12 + gaps.length * 4);
		value.writeUInt32BE(this.cum, 0);
		value.writeUInt32BE(WINDOW, 4);
		value.writeUInt16BE(gaps.length, 8);
		gaps.forEach(([from, to], i) => {
			value.writeUInt16BE(from, 12 + i * 4);
			value.writeUInt16BE(to, 14 + i * 4);
		});
		this.out(this.packet([chunk(SACK, 0, value)]));
	}

	// The other end's acknowledgement of what this end sent.
	acked(value) {
		if (value.length < 12) return;
		const cum = value.readUInt32BE(0), gaps = value.readUInt16BE(8);
		for (const tsn of [...this.unacked.keys()]) {
			if (!after(tsn, cum)) this.unacked.delete(tsn);
		}
		for (let i = 0; i < gaps && 16 + i * 4 <= value.length; i++) {
			for (let at = value.readUInt16BE(12 + i * 4); at <= value.readUInt16BE(14 + i * 4); at++) {
				this.unacked.delete((cum + at) >>> 0);
			}
		}
	}

	// A message for the other end on `stream`, in pieces where it is long.
	send(stream, kind, bytes, unordered) {
		const number = unordered ? 0 : this.ordered.get(stream) || 0;
		if (!unordered) this.ordered.set(stream, (number + 1) & 0xffff);
		for (let from = 0; from === 0 || from < bytes.length; from += PIECE) {
			const to = Math.min(bytes.length, from + PIECE), head = Buffer.alloc(12);
			head.writeUInt32BE(this.nextTsn, 0);
			head.writeUInt16BE(stream, 4);
			head.writeUInt16BE(number, 6);
			head.writeUInt32BE(kind, 8);
			const packet = this.packet([chunk(DATA, (from === 0 ? 2 : 0) | (to === bytes.length ? 1 : 0)
				| (unordered ? 4 : 0), Buffer.concat([head, bytes.subarray(from, to)]))]);
			this.unacked.set(this.nextTsn, {packet, at: this.now});
			this.nextTsn = (this.nextTsn + 1) >>> 0;
			this.out(packet);
		}
	}

	tick(now) {
		this.now = now;
		if (this.state !== 'open') return;
		if (this.owed || this.urgent) this.sack();
		for (const sent of this.unacked.values()) {
			if (now - sent.at >= RESEND_MS) {
				sent.at = now;
				this.out(sent.packet);
			}
		}
		if (this.reset && now - this.reset.at >= RESEND_MS) this.ask();
		else if (!this.reset && this.closing.length) {
			this.reset = {number: this.resets, streams: this.closing.splice(0)};
			this.resets = (this.resets + 1) >>> 0;
			this.ask();
		}
	}

	// Asks the other end to take this end's side of the closing streams as ended.
	ask() {
		const {number, streams} = this.reset, value = Buffer.alloc(12 + streams.length * 2);
		this.reset.at = this.now;
		value.writeUInt32BE(number, 0);
		value.writeUInt32BE(this.heardReset, 4);
		value.writeUInt32BE((this.nextTsn - 1) >>> 0, 8);
		streams.forEach((stream, i) => value.writeUInt16BE(stream, 12 + i * 2));
		this.out(this.packet([chunk(RECONFIG, 0, param(RESET, value))]));
	}

	// A whole message from the other end.
	message(stream, kind, bytes) {
		if (kind === DCEP) {
			if (bytes[0] === CHANNEL_OPEN && bytes.length >= 12) {
				const size = bytes.readUInt16BE(8);
				const channel = this.channel(stream, bytes.subarray(12, 12 + size).toString(),
					!(bytes[1] & 0x80));
				this.send(stream, DCEP, Buffer.from([CHANNEL_ACK]), false);
				this.onChannel(channel);
			}
			return;
		}
		const channel = this.channels.get(stream);
		if (!channel || !channel.onmessage) return;
		if (kind === TEXT) channel.onmessage(bytes.toString());
		else if (kind === TEXT_EMPTY) channel.onmessage('');
		else if (kind === BINARY) channel.onmessage(bytes);
		else if (kind === BINARY_EMPTY) channel.onmessage(Buffer.alloc(0));
	}

	channel(stream, label, ordered) {
		const channel = {id: stream, label, ordered, open: true, onmessage: null, onclose: null,
			send: (message) => {
				if (!channel.open || this.state !== 'open') return false;
				const text = typeof message === 'string', bytes = Buffer.from(message);
				this.send(stream, bytes.length ? (text ? TEXT : BINARY)
					: (text ? TEXT_EMPTY : BINARY_EMPTY), bytes.length ? bytes : Buffer.from([0]),
					!ordered);
				return true;
			},
			close: () => this.shut(channel, false)};
		this.channels.set(stream, channel);
		return channel;
	}

	// A channel this end opens: usable at once, as a browser's is.
	open(label, ordered = true) {
		const stream = this.nextChannel;
		this.nextChannel += 2;
		const name = Buffer.from(label), head = Buffer.alloc(12);
		head[0] = CHANNEL_OPEN;
		head[1] = ordered ? 0 : 0x80;
		head.writeUInt16BE(name.length, 8);
		this.send(stream, DCEP, Buffer.concat([head, name]), false);
		return this.channel(stream, label, ordered);
	}

	// Closing a channel ends this end's side of its stream, and the other end does the same.
	// `told` says the other end closed it.
	shut(channel, told) {
		if (!channel.open) return;
		channel.open = false;
		this.channels.delete(channel.id);
		this.ordered.delete(channel.id);
		if (this.state === 'open') this.closing.push(channel.id);
		if (told && channel.onclose) channel.onclose();
	}

	reconfigure(value) {
		let offset = 0;
		while (offset + 4 <= value.length) {
			const type = value.readUInt16BE(offset), length = value.readUInt16BE(offset + 2);
			if (length < 4 || offset + length > value.length) return;
			if (type === RESET && length >= 16) this.asked(value.subarray(offset + 4, offset + length));
			else if (type === RESET_ANSWER && length >= 12) {
				this.answered(value.readUInt32BE(offset + 4), value.readUInt32BE(offset + 8));
			}
			offset += length + ((4 - (length % 4)) % 4);
		}
	}

	// The other end closes streams. While something it sent on them has yet to come, the answer
	// is "later", and it asks again.
	asked(value) {
		const number = value.readUInt32BE(0), answer = Buffer.alloc(8);
		const early = after(value.readUInt32BE(8), this.cum);
		answer.writeUInt32BE(number, 0);
		answer.writeUInt32BE(early ? LATER : DONE, 4);
		this.out(this.packet([chunk(RECONFIG, 0, param(RESET_ANSWER, answer))]));
		if (early) return;
		this.heardReset = number;
		for (let at = 12; at + 2 <= value.length; at += 2) {
			const channel = this.channels.get(value.readUInt16BE(at));
			if (channel) this.shut(channel, true);
		}
	}

	// The other end's answer to this end's request. A "later" is asked again, as a new request.
	answered(number, result) {
		if (!this.reset || number !== this.reset.number) return;
		if (result === DONE || result === NOTHING) this.reset = null;
		else if (result === LATER) {
			this.reset.number = this.resets;
			this.resets = (this.resets + 1) >>> 0;
		} else this.reset = null;
	}

	// The end of the association. `tell` says so to the other end, which closes its channels.
	end(tell) {
		if (this.state === 'gone') return;
		if (tell && this.state === 'open') this.out(this.packet([chunk(ABORT, 0, Buffer.alloc(0))]));
		this.state = 'gone';
		for (const channel of [...this.channels.values()]) {
			channel.open = false;
			if (channel.onclose) channel.onclose();
		}
		this.channels.clear();
		this.onClose();
	}
}
