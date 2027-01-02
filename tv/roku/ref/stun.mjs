// STUN messages (RFC 8489), as far as ICE's connectivity checks need them: binding requests and
// their answers, with the short-term MESSAGE-INTEGRITY and the FINGERPRINT.

import {createHmac} from 'node:crypto';

const COOKIE = 0x2112a442;
export const BINDING = 0x0001, SUCCESS = 0x0101, FAILURE = 0x0111;
export const USERNAME = 0x0006, INTEGRITY = 0x0008, ERROR_CODE = 0x0009, XOR_MAPPED = 0x0020;
export const PRIORITY = 0x0024, USE_CANDIDATE = 0x0025, FINGERPRINT = 0x8028;
export const CONTROLLED = 0x8029, CONTROLLING = 0x802a;

const TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();
export const crc32 = (bytes) => {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
};

// Whether a datagram is a STUN message and not DTLS (whose first byte is 20 to 63).
export const isStun = (bytes) => bytes.length >= 20 && bytes[0] < 4
	&& bytes.readUInt32BE(4) === COOKIE;

// A message's type, transaction id, and attributes (the first of each kind), or null.
export const parse = (bytes) => {
	const length = bytes.readUInt16BE(2);
	if (20 + length > bytes.length) return null;
	const attrs = new Map(), at = new Map();
	let offset = 20;
	while (offset + 4 <= 20 + length) {
		const kind = bytes.readUInt16BE(offset), size = bytes.readUInt16BE(offset + 2);
		if (offset + 4 + size > bytes.length) return null;
		if (!attrs.has(kind)) {
			attrs.set(kind, bytes.subarray(offset + 4, offset + 4 + size));
			at.set(kind, offset);
		}
		offset += 4 + size + ((4 - (size % 4)) % 4);
	}
	return {type: bytes.readUInt16BE(0), id: Buffer.from(bytes.subarray(8, 20)), attrs, at,
		raw: bytes};
};

// Whether a parsed message carries a MESSAGE-INTEGRITY made with `key`.
export const verified = (message, key) => {
	const offset = message.at.get(INTEGRITY);
	if (offset === undefined || message.attrs.get(INTEGRITY).length !== 20) return false;
	const head = Buffer.from(message.raw.subarray(0, offset));
	head.writeUInt16BE(offset + 24 - 20, 2);
	return createHmac('sha1', key).update(head).digest().equals(message.attrs.get(INTEGRITY));
};

// A message of `type` with transaction `id` and `attrs` ([kind, bytes] pairs), signed with
// `key` where one is given, and fingerprinted.
export const build = (type, id, attrs, key) => {
	const parts = [];
	for (const [kind, value] of attrs) {
		const part = Buffer.alloc(4 + value.length + ((4 - (value.length % 4)) % 4));
		part.writeUInt16BE(kind, 0);
		part.writeUInt16BE(value.length, 2);
		value.copy(part, 4);
		parts.push(part);
	}
	let body = Buffer.concat(parts);
	const head = Buffer.alloc(20);
	head.writeUInt16BE(type, 0);
	head.writeUInt32BE(COOKIE, 4);
	id.copy(head, 8);
	if (key) {
		head.writeUInt16BE(body.length + 24, 2);
		const attr = Buffer.alloc(24);
		attr.writeUInt16BE(INTEGRITY, 0);
		attr.writeUInt16BE(20, 2);
		createHmac('sha1', key).update(head).update(body).digest().copy(attr, 4);
		body = Buffer.concat([body, attr]);
	}
	head.writeUInt16BE(body.length + 8, 2);
	const print = Buffer.alloc(8);
	print.writeUInt16BE(FINGERPRINT, 0);
	print.writeUInt16BE(4, 2);
	print.writeUInt32BE((crc32(Buffer.concat([head, body])) ^ 0x5354554e) >>> 0, 4);
	return Buffer.concat([head, body, print]);
};

// An IPv4 address and port as an XOR-MAPPED-ADDRESS value, and back.
export const xorAddress = (ip, port) => {
	const value = Buffer.alloc(8);
	value[1] = 1;
	value.writeUInt16BE(port ^ (COOKIE >>> 16), 2);
	const parts = ip.split('.').map(Number);
	value.writeUInt32BE(((((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0)
		^ COOKIE) >>> 0, 4);
	return value;
};
export const readXorAddress = (value) => {
	if (!value || value.length < 8 || value[1] !== 1) return null;
	const address = (value.readUInt32BE(4) ^ COOKIE) >>> 0;
	return {ip: [address >>> 24, (address >>> 16) & 255, (address >>> 8) & 255, address & 255]
		.join('.'), port: value.readUInt16BE(2) ^ (COOKIE >>> 16)};
};
