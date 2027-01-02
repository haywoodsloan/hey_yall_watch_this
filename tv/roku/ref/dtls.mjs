// DTLS 1.2 (RFC 6347), the client's side only, as a browser's WebRTC needs it: an ECDHE
// exchange on P-256, certificates on both sides checked against the descriptions' fingerprints,
// and one of two cipher suites. AES-128-CBC with HMAC-SHA1 comes first because a Roku has both
// built in. AES-128-GCM is the other.

import {createCipheriv, createDecipheriv, createECDH, createHash, createHmac, createSign,
	createVerify, randomBytes, X509Certificate} from 'node:crypto';

const VERSION = 0xfefd;
const CHANGE = 20, ALERT = 21, HANDSHAKE = 22, DATA = 23;
const CLIENT_HELLO = 1, SERVER_HELLO = 2, HELLO_VERIFY = 3, CERTIFICATE = 11;
const SERVER_KEYS = 12, CERTIFICATE_REQUEST = 13, HELLO_DONE = 14, CERTIFICATE_VERIFY = 15;
const CLIENT_KEYS = 16, FINISHED = 20;
export const CBC_SHA = 0xc009, GCM = 0xc02b;
const P256 = 0x0017, ECDSA_SHA256 = 0x0403;
const MTU = 1200, RETRY_MS = 500, MAX_RETRY_MS = 4000;

const u8 = (n) => Buffer.from([n]);
const u16 = (n) => Buffer.from([n >> 8, n & 255]);
const u24 = (n) => Buffer.from([n >> 16, (n >> 8) & 255, n & 255]);
const hmac = (name, key, ...parts) => {
	const mac = createHmac(name, key);
	for (const part of parts) mac.update(part);
	return mac.digest();
};
// TLS 1.2's PRF with SHA-256.
const prf = (secret, label, seed, size) => {
	const all = Buffer.concat([Buffer.from(label), seed]), out = [];
	let a = all, have = 0;
	while (have < size) {
		a = hmac('sha256', secret, a);
		out.push(hmac('sha256', secret, a, all));
		have += 32;
	}
	return Buffer.concat(out).subarray(0, size);
};
const extension = (kind, body) => Buffer.concat([u16(kind), u16(body.length), body]);

export class Dtls {
	// `send(bytes)` puts a datagram on the wire. `identity` is this end's {key, cert}.
	// `fingerprint` is the other end's, as hex, which its certificate must match.
	constructor({send, identity, fingerprint, suites = [CBC_SHA, GCM], onOpen, onData, onClose}) {
		Object.assign(this, {out: send, identity, suites, onOpen, onData, onClose});
		this.fingerprint = (fingerprint || '').replace(/:/g, '').toLowerCase();
		this.state = 'new';
		this.epoch = 0;
		this.sent = [0, 0];
		this.nextOut = 0;
		this.nextIn = 0;
		this.partial = new Map();
		this.transcript = [];
		this.flight = [];
		this.flightAt = 0;
		this.retry = RETRY_MS;
		this.random = randomBytes(32);
		this.cookie = Buffer.alloc(0);
		this.ecdh = createECDH('prime256v1');
		this.ecdh.generateKeys();
		this.keys = null;
		this.suite = 0;
	}

	// A handshake message with this end's next number, whole.
	message(type, body) {
		const whole = Buffer.concat([u8(type), u24(body.length), u16(this.nextOut++), u24(0),
			u24(body.length), body]);
		this.transcript.push(whole);
		return whole;
	}

	hello() {
		const extensions = Buffer.concat([
			extension(0x000a, Buffer.concat([u16(2), u16(P256)])),
			extension(0x000b, Buffer.from([1, 0])),
			extension(0x000d, Buffer.concat([u16(2), u16(ECDSA_SHA256)])),
			extension(0x0017, Buffer.alloc(0)),
			extension(0xff01, Buffer.from([0])),
			// One SRTP profile, so a browser that bundles audio with the data finds the handshake
			// complete. Nothing is ever sent with it.
			extension(0x000e, Buffer.from([0, 2, 0, 1, 0])),
		]);
		return this.message(CLIENT_HELLO, Buffer.concat([u16(VERSION), this.random, u8(0),
			u8(this.cookie.length), this.cookie, u16(this.suites.length * 2),
			...this.suites.map(u16), Buffer.from([1, 0]), u16(extensions.length), extensions]));
	}

	start(now) {
		this.state = 'hello';
		this.fly([{type: HANDSHAKE, epoch: 0, body: this.hello()}], now);
	}

	// One record around `body`, sealed where its epoch is.
	record(type, epoch, body) {
		const count = this.sent[epoch]++;
		const number = Buffer.alloc(8);
		number.writeUInt16BE(epoch, 0);
		number.writeUInt32BE(count, 4);
		const inside = epoch ? this.seal(type, number, body) : body;
		return Buffer.concat([u8(type), u16(VERSION), number, u16(inside.length), inside]);
	}

	// Sends a flight, and keeps it to send again until the other end's next one comes.
	fly(flight, now) {
		this.flight = flight;
		this.retry = RETRY_MS;
		this.again(now);
	}

	again(now) {
		this.flightAt = now;
		let datagram = [], size = 0;
		for (const {type, epoch, body} of this.flight) {
			const record = this.record(type, epoch, body);
			if (size && size + record.length > MTU) {
				this.out(Buffer.concat(datagram));
				datagram = [];
				size = 0;
			}
			datagram.push(record);
			size += record.length;
		}
		if (size) this.out(Buffer.concat(datagram));
	}

	tick(now) {
		if (this.flight.length && now - this.flightAt >= this.retry) {
			this.retry = Math.min(this.retry * 2, MAX_RETRY_MS);
			this.again(now);
		}
	}

	seal(type, number, plain) {
		const {mine} = this.keys;
		if (this.suite === GCM) {
			const cipher = createCipheriv('aes-128-gcm', mine.key, Buffer.concat([mine.iv, number]));
			cipher.setAAD(Buffer.concat([number, u8(type), u16(VERSION), u16(plain.length)]));
			return Buffer.concat([number, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
		}
		const mac = hmac('sha1', mine.mac, number, u8(type), u16(VERSION), u16(plain.length), plain);
		const pad = 16 - ((plain.length + 20) % 16), iv = randomBytes(16);
		const cipher = createCipheriv('aes-128-cbc', mine.key, iv);
		cipher.setAutoPadding(false);
		return Buffer.concat([iv, cipher.update(Buffer.concat([plain, mac,
			Buffer.alloc(pad, pad - 1)])), cipher.final()]);
	}

	// A sealed record's contents, or null where it does not open.
	open(type, number, body) {
		const {theirs} = this.keys;
		try {
			if (this.suite === GCM) {
				if (body.length < 24) return null;
				const cipher = createDecipheriv('aes-128-gcm', theirs.key,
					Buffer.concat([theirs.iv, body.subarray(0, 8)]));
				cipher.setAAD(Buffer.concat([number, u8(type), u16(VERSION), u16(body.length - 24)]));
				cipher.setAuthTag(body.subarray(body.length - 16));
				return Buffer.concat([cipher.update(body.subarray(8, body.length - 16)),
					cipher.final()]);
			}
			if (body.length < 48 || body.length % 16) return null;
			const cipher = createDecipheriv('aes-128-cbc', theirs.key, body.subarray(0, 16));
			cipher.setAutoPadding(false);
			const all = Buffer.concat([cipher.update(body.subarray(16)), cipher.final()]);
			const pad = all[all.length - 1] + 1;
			if (pad + 20 > all.length) return null;
			for (let i = all.length - pad; i < all.length; i++) if (all[i] !== pad - 1) return null;
			const plain = all.subarray(0, all.length - pad - 20);
			const mac = hmac('sha1', theirs.mac, number, u8(type), u16(VERSION), u16(plain.length),
				plain);
			return mac.equals(all.subarray(plain.length, plain.length + 20)) ? plain : null;
		} catch (e) {
			return null;
		}
	}

	// A datagram from the other end: one record or several.
	receive(datagram, now) {
		let offset = 0;
		while (offset + 13 <= datagram.length && this.state !== 'closed') {
			const type = datagram[offset], epoch = datagram.readUInt16BE(offset + 3);
			const number = datagram.subarray(offset + 3, offset + 11);
			const length = datagram.readUInt16BE(offset + 11);
			if (offset + 13 + length > datagram.length) return;
			let body = datagram.subarray(offset + 13, offset + 13 + length);
			offset += 13 + length;
			if (epoch > 1 || (epoch === 1 && !this.keys)) continue;
			if (epoch === 1) {
				body = this.open(type, number, body);
				if (!body) continue;
			}
			if (type === HANDSHAKE) this.pieces(body, now);
			else if (type === DATA && epoch === 1 && this.state === 'open') this.onData(body);
			else if (type === ALERT && body.length >= 2 && (body[0] === 2 || body[1] === 0)) {
				this.end();
			}
		}
	}

	// Handshake messages, whole or in pieces, taken in the order of their numbers.
	pieces(body, now) {
		let offset = 0;
		while (offset + 12 <= body.length) {
			const type = body[offset], length = body.readUIntBE(offset + 1, 3);
			const number = body.readUInt16BE(offset + 4), from = body.readUIntBE(offset + 6, 3);
			const size = body.readUIntBE(offset + 9, 3);
			const piece = body.subarray(offset + 12, offset + 12 + size);
			offset += 12 + size;
			if (piece.length !== size || from + size > length) return;
			if (number < this.nextIn) {
				// The other end is sending an earlier flight again: it missed this end's answer.
				if (this.flight.length && now - this.flightAt >= RETRY_MS / 2) this.again(now);
				continue;
			}
			let held = this.partial.get(number);
			if (!held) {
				held = {type, data: Buffer.alloc(length), have: new Uint8Array(length), count: 0};
				this.partial.set(number, held);
			}
			for (let i = 0; i < size; i++) {
				if (!held.have[from + i]) {
					held.have[from + i] = 1;
					held.count++;
				}
			}
			piece.copy(held.data, from);
		}
		for (;;) {
			const held = this.partial.get(this.nextIn);
			if (!held || held.count < held.data.length || this.state === 'closed') return;
			this.partial.delete(this.nextIn);
			const whole = Buffer.concat([u8(held.type), u24(held.data.length), u16(this.nextIn),
				u24(0), u24(held.data.length), held.data]);
			this.nextIn++;
			this.handle(held.type, held.data, whole, now);
		}
	}

	fail() {
		if (this.state === 'closed') return;
		// A fatal handshake_failure, in the clear or sealed as the moment has it.
		try {
			this.out(this.record(ALERT, this.keys && this.epoch ? 1 : 0, Buffer.from([2, 40])));
		} catch (e) { /* nothing to seal with */ }
		this.end();
	}

	end() {
		if (this.state === 'closed') return;
		this.state = 'closed';
		this.flight = [];
		this.onClose();
	}

	handle(type, body, whole, now) {
		if (type === HELLO_VERIFY && this.state === 'hello') {
			// The server wants its cookie back. Neither hello so far counts toward the hashes.
			this.cookie = Buffer.from(body.subarray(3, 3 + body[2]));
			this.transcript = [];
			this.fly([{type: HANDSHAKE, epoch: 0, body: this.hello()}], now);
			return;
		}
		if (type === FINISHED) {
			if (this.state !== 'wait-finished') return;
			const expected = prf(this.master, 'server finished',
				createHash('sha256').update(Buffer.concat(this.transcript)).digest(), 12);
			if (!expected.equals(body)) return this.fail();
			this.flight = [];
			this.state = 'open';
			this.onOpen();
			return;
		}
		this.transcript.push(whole);
		if (type === SERVER_HELLO && this.state === 'hello') {
			this.serverRandom = Buffer.from(body.subarray(2, 34));
			let offset = 35 + body[34];
			this.suite = body.readUInt16BE(offset);
			if (!this.suites.includes(this.suite)) return this.fail();
			offset += 3;
			this.extended = false;
			if (offset + 2 <= body.length) {
				const end = offset + 2 + body.readUInt16BE(offset);
				offset += 2;
				while (offset + 4 <= end) {
					if (body.readUInt16BE(offset) === 0x0017) this.extended = true;
					offset += 4 + body.readUInt16BE(offset + 2);
				}
			}
			this.state = 'wait-done';
		} else if (type === CERTIFICATE && this.state === 'wait-done') {
			const size = body.readUIntBE(3, 3);
			this.peerCert = Buffer.from(body.subarray(6, 6 + size));
			const print = createHash('sha256').update(this.peerCert).digest('hex');
			if (this.fingerprint && print !== this.fingerprint) return this.fail();
		} else if (type === SERVER_KEYS && this.state === 'wait-done') {
			if (body[0] !== 3 || body.readUInt16BE(1) !== P256 || !this.peerCert) return this.fail();
			const params = body.subarray(0, 4 + body[3]);
			this.peerPoint = Buffer.from(body.subarray(4, 4 + body[3]));
			let offset = params.length;
			if (body.readUInt16BE(offset) !== ECDSA_SHA256) return this.fail();
			const signature = body.subarray(offset + 4, offset + 4 + body.readUInt16BE(offset + 2));
			offset = 0;
			const known = createVerify('SHA256').update(this.random).update(this.serverRandom)
				.update(params).verify(new X509Certificate(this.peerCert).publicKey, signature);
			if (!known) return this.fail();
		} else if (type === CERTIFICATE_REQUEST && this.state === 'wait-done') {
			this.asked = true;
		} else if (type === HELLO_DONE && this.state === 'wait-done') {
			if (!this.peerPoint) return this.fail();
			this.answer(now);
		}
	}

	// The client's second flight: its certificate, its half of the exchange, proof that it
	// holds the certificate's key, and the first sealed message.
	answer(now) {
		const flight = [];
		const add = (type, body) => flight.push({type: HANDSHAKE, epoch: 0,
			body: this.message(type, body)});
		const cert = this.identity.cert;
		if (this.asked) {
			add(CERTIFICATE, Buffer.concat([u24(cert.length + 3), u24(cert.length), cert]));
		}
		const point = this.ecdh.getPublicKey();
		add(CLIENT_KEYS, Buffer.concat([u8(point.length), point]));
		const shared = this.ecdh.computeSecret(this.peerPoint);
		const randoms = Buffer.concat([this.random, this.serverRandom]);
		this.master = this.extended
			? prf(shared, 'extended master secret',
				createHash('sha256').update(Buffer.concat(this.transcript)).digest(), 48)
			: prf(shared, 'master secret', randoms, 48);
		const seed = Buffer.concat([this.serverRandom, this.random]);
		if (this.suite === GCM) {
			const block = prf(this.master, 'key expansion', seed, 40);
			this.keys = {mine: {key: block.subarray(0, 16), iv: block.subarray(32, 36)},
				theirs: {key: block.subarray(16, 32), iv: block.subarray(36, 40)}};
		} else {
			const block = prf(this.master, 'key expansion', seed, 72);
			this.keys = {mine: {mac: block.subarray(0, 20), key: block.subarray(40, 56)},
				theirs: {mac: block.subarray(20, 40), key: block.subarray(56, 72)}};
		}
		if (this.asked) {
			const signature = createSign('SHA256').update(Buffer.concat(this.transcript))
				.sign(this.identity.key);
			add(CERTIFICATE_VERIFY, Buffer.concat([u16(ECDSA_SHA256), u16(signature.length),
				signature]));
		}
		flight.push({type: CHANGE, epoch: 0, body: Buffer.from([1])});
		const proof = prf(this.master, 'client finished',
			createHash('sha256').update(Buffer.concat(this.transcript)).digest(), 12);
		flight.push({type: HANDSHAKE, epoch: 1, body: this.message(FINISHED, proof)});
		this.epoch = 1;
		this.state = 'wait-finished';
		this.fly(flight, now);
	}

	// Application data for the other end, once the handshake is done.
	write(bytes) {
		if (this.state === 'open') this.out(this.record(DATA, 1, bytes));
	}

	close() {
		if (this.state === 'open') this.out(this.record(ALERT, 1, Buffer.from([1, 0])));
		this.end();
	}
}
