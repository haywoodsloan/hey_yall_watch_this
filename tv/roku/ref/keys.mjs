// The room's cryptography as a Roku does it (`web/js/crypto/keys.js` and `engine/seal.js` say
// what each part is for). A Roku only ever joins a room, so this opens boxes and stream
// bodies and seals nothing.
//
// Node's `crypto` stands in for what the app has: HMAC-SHA256 and AES are the Roku's own, and
// the P-256 exchange is the app's arithmetic.

import {
	createDecipheriv, createECDH, createHmac, pbkdf2Sync,
} from 'node:crypto';

const ZERO = Buffer.alloc(32);
export const PBKDF2_ROUNDS = 200000, KEPT_SECRETS = 3;

const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
// HKDF-SHA256 for 32 bytes: one block of its expansion.
export const hkdf = (secret, salt, info) =>
	hmac(hmac(salt, secret), Buffer.concat([Buffer.from(info), Buffer.from([1])]));

export const toBase64Url = (bytes) => Buffer.from(bytes).toString('base64url');
export const fromBase64Url = (text) => Buffer.from(String(text), 'base64url');

// A password's two values for `room`: `auth` for the server, `kex` for the key exchange. The
// page normalizes the password first (NFKC), which a Roku cannot: a password typed with the
// remote is plain letters and digits, which that leaves as they are.
export const passwordKeys = (password, room) => {
	const master = pbkdf2Sync(Buffer.from(password), Buffer.from(`hywt/1|${room}`), PBKDF2_ROUNDS,
		32, 'sha256');
	return {auth: toBase64Url(hkdf(master, ZERO, 'hywt-auth/1')),
		kex: hkdf(master, ZERO, 'hywt-kex/1')};
};
// An open room's `kex`.
export const OPEN_KEX = ZERO;

// This member's key pair: `pub` as the server takes it, the point uncompressed.
export const newIdentity = () => {
	const ecdh = createECDH('prime256v1');
	ecdh.generateKeys();
	return {ecdh, pub: toBase64Url(ecdh.getPublicKey())};
};

// AES-256-GCM: the plain bytes, or null for a body that fails its tag.
const unseal = (key, iv, aad, sealed) => {
	if (sealed.length < 16) return null;
	try {
		const opener = createDecipheriv('aes-256-gcm', key, iv);
		opener.setAAD(aad);
		opener.setAuthTag(sealed.subarray(sealed.length - 16));
		return Buffer.concat([opener.update(sealed.subarray(0, sealed.length - 16)),
			opener.final()]);
	} catch (e) {
		return null;
	}
};

// Opens a key box from member `from` to this member `to`: its payload, or null. `kex` salts
// a join box, and `secrets` (id to bytes) holds what a rekey box may name.
export const openBox = (identity, theirPub, room, from, to, kex, secrets, text) => {
	const box = fromBase64Url(text);
	if (box.length < 34 || box[0] > 1) return null;
	const kind = box[0], salt = kind === 1 ? secrets.get(box.readUInt32LE(1)) : kex;
	if (!salt) return null;
	const info = `hywt-box/1|${room}|${from}|${to}|${kind}`;
	try {
		const shared = identity.ecdh.computeSecret(fromBase64Url(theirPub));
		const plain = unseal(hkdf(shared, salt, info), box.subarray(5, 17), Buffer.from(info),
			box.subarray(17));
		return plain && JSON.parse(plain.toString());
	} catch (e) {
		return null;
	}
};

// The key `sharer`'s `kind` stream is sealed with, from one room secret.
export const mediaKey = (secret, kind, sharer) => hkdf(secret, ZERO, `hywt-media/1|${kind}|${sharer}`);

// A stream body's key id, and its plain bytes under `key` with the header's three bytes as
// additional data: `[u32 LE key id][12-byte IV][ciphertext and tag]`.
export const bodyKey = (body) => (body.length >= 32 ? body.readUInt32LE(0) : 0);
export const openBody = (key, aad, body) => unseal(key, body.subarray(4, 16), aad, body.subarray(16));
