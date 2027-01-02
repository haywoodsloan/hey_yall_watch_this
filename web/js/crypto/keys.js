// The room's cryptography, all of it in the browser: the server relays sealed bytes it cannot
// open.
//
// - Media keys. A room holds a few 32-byte secrets, each with a u32 id. A stream is sealed with
//   AES-256-GCM (engine/seal.js) under a key derived from a secret for that stream: HKDF-SHA256
//   with an all-zero salt and the info `hywt-media/1|<kind>|<sharer id>`. A relay that handed
//   viewers another stream's bytes would hand them bodies that never open.
// - Passwords. The browser stretches the password with PBKDF2 (salted with the room code) and
//   derives two independent values from the result: `auth`, the verifier the server checks a
//   join against, and `kex`, which the server never sees.
// - Key boxes. The room's owner hands each member the secrets sealed under a key both derive
//   from an ECDH exchange of the public keys the server passed along, salted with `kex`: a join
//   box. `kex` never travels, so a server that swapped the public keys to sit in the middle
//   could not open one without the password. Older pages also sent rekey boxes, salted with a
//   secret both held, which this page seals only in tests and never opens (room-keys.js).
// - Chat. A message is sealed under a key derived from a room secret for its sender: HKDF-SHA256
//   with an all-zero salt and the info `hywt-chat/1|<room>|<sender id>`, so a box replayed under
//   another member's id does not open.
// - Marks. A point or a line on a shared screen is sealed the same way, under the info
//   `hywt-mark/1|<room>|<sender id>`, so a chat box never opens as a mark, nor a mark as chat.
// - Card boxes. A member's card (crypto/person.js) goes to one member at a time, sealed like a
//   join box under the pair's ECDH exchange salted with `kex`, but with its own label, so a card
//   box never opens as a key box or the reverse.
//
// Derived from Untitled Friends Game's media keys (scripts/media/media_keys.gd), whose secrets
// travelled over the game's own encrypted links instead.

const encoder = new TextEncoder();
const ZERO_SALT = new Uint8Array(32);
export const SECRET_BYTES = 32;
export const MEDIA_INFO = 'hywt-media/1|';
export const PBKDF2_ROUNDS = 200000;
export const KEPT_SECRETS = 3;

export const toBase64 = (bytes) => {
	let text = '';
	for (const byte of bytes) text += String.fromCharCode(byte);
	return btoa(text);
};
export const fromBase64 = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
export const toBase64Url = (bytes) =>
	toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromBase64Url = (text) => {
	const padded = text.replace(/-/g, '+').replace(/_/g, '/');
	return fromBase64(padded + '='.repeat((4 - padded.length % 4) % 4));
};
export const randomBytes = (count) => crypto.getRandomValues(new Uint8Array(count));
// A fresh key id in 1..0xFFFFFFFF that is not in `taken`.
export const newKeyId = (taken) => {
	for (;;) {
		const id = new DataView(randomBytes(4).buffer).getUint32(0, true);
		if (id !== 0 && !taken.includes(id)) return id;
	}
};

const hkdf = async (secret, salt, info, bytes = 32) => {
	const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
	return new Uint8Array(await crypto.subtle.deriveBits(
		{name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(info)}, key, bytes * 8));
};

// The key `sharer`'s `kind` stream seals with, from one room secret.
export const mediaKey = (secret, kind, sharer) =>
	hkdf(secret, ZERO_SALT, `${MEDIA_INFO}${kind}|${sharer}`);

// A password's two values for `room`: {auth, kex}. `auth` (base64url) is what the server
// verifies; `kex` (bytes) salts the key exchange and never leaves the browser.
export const passwordKeys = async (password, room) => {
	const material = await crypto.subtle.importKey(
		'raw', encoder.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
	const master = new Uint8Array(await crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256',
		salt: encoder.encode(`hywt/1|${room}`), iterations: PBKDF2_ROUNDS}, material, 256));
	const [auth, kex] = await Promise.all([
		hkdf(master, ZERO_SALT, 'hywt-auth/1'), hkdf(master, ZERO_SALT, 'hywt-kex/1')]);
	return {auth: toBase64Url(auth), kex};
};
// An open room's `kex`: no secret at all, so only the exchange itself protects the keys.
export const OPEN_KEX = ZERO_SALT;

// This page's ECDH identity for one membership: {keys, pub}, `pub` as the server takes it.
export const newIdentity = async () => {
	const keys = await crypto.subtle.generateKey({name: 'ECDH', namedCurve: 'P-256'}, false,
		['deriveBits']);
	const raw = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
	return {keys, pub: toBase64Url(raw)};
};

// The AES key two members seal a box with: their ECDH secret through HKDF, salted with `salt`,
// bound to the room, the direction and the box's kind.
const boxKey = async (identity, theirPub, salt, info) => {
	const theirs = await crypto.subtle.importKey('raw', fromBase64Url(theirPub),
		{name: 'ECDH', namedCurve: 'P-256'}, false, []);
	const shared = new Uint8Array(await crypto.subtle.deriveBits(
		{name: 'ECDH', public: theirs}, identity.keys.privateKey, 256));
	const raw = await hkdf(shared, salt, info);
	return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
};
const boxInfo = (room, from, to, kind) => `hywt-box/1|${room}|${from}|${to}|${kind}`;

// Box layout: [kind u8][salt key id u32 LE][12-byte IV][ciphertext and tag], base64url.
// Kind 0 is a join box (salted with `kex`), kind 1 a rekey box (salted with the room secret
// whose id follows).
export const JOIN_BOX = 0, REKEY_BOX = 1;

// The kind of a key box, or -1 for text that is none.
export const boxKind = (text) => {
	try {
		const box = fromBase64Url(String(text));
		return box.length ? box[0] : -1;
	} catch (e) {
		return -1;
	}
};

// Seals `payload` (a JSON value) from member `from` to member `to`. `salt` is {kex} for a
// member that holds no secret yet, or {id, secret} for one that does.
export const sealBox = async (identity, theirPub, room, from, to, salt, payload) => {
	const kind = salt.secret ? REKEY_BOX : JOIN_BOX;
	const info = boxInfo(room, from, to, kind);
	const key = await boxKey(identity, theirPub, salt.secret || salt.kex, info);
	const iv = randomBytes(12);
	const sealed = new Uint8Array(await crypto.subtle.encrypt(
		{name: 'AES-GCM', iv, additionalData: encoder.encode(info)}, key,
		encoder.encode(JSON.stringify(payload))));
	const box = new Uint8Array(17 + sealed.length);
	box[0] = kind;
	new DataView(box.buffer).setUint32(1, salt.secret ? salt.id : 0, true);
	box.set(iv, 5);
	box.set(sealed, 17);
	return toBase64Url(box);
};
// Opens a box from member `from` to this member `to`: the payload, or null for one that does
// not open. `kex` salts a join box; `secrets` (id -> bytes) holds what a rekey box may name.
export const openBox = async (identity, theirPub, room, from, to, kex, secrets, text) => {
	let box;
	try {
		box = fromBase64Url(text);
	} catch (e) {
		return null;
	}
	if (box.length < 34 || box[0] > REKEY_BOX) return null;
	const kind = box[0], id = new DataView(box.buffer).getUint32(1, true);
	const salt = kind === REKEY_BOX ? secrets.get(id) : kex;
	if (!salt) return null;
	const info = boxInfo(room, from, to, kind);
	try {
		const key = await boxKey(identity, theirPub, salt, info);
		const plain = await crypto.subtle.decrypt({name: 'AES-GCM', iv: box.subarray(5, 17),
			additionalData: encoder.encode(info)}, key, box.subarray(17));
		return JSON.parse(new TextDecoder().decode(plain));
	} catch (e) {
		return null;
	}
};

const chatInfo = (room, sender) => `hywt-chat/1|${room}|${sender}`;
const markInfo = (room, sender) => `hywt-mark/1|${room}|${sender}`;

const senderKey = async (secret, info) => crypto.subtle.importKey('raw',
	await hkdf(secret, ZERO_SALT, info), 'AES-GCM', false, ['encrypt', 'decrypt']);

// The key member `sender`'s messages in `room` are sealed with, from one room secret.
export const chatKey = (secret, room, sender) => senderKey(secret, chatInfo(room, sender));

// What openChat and openMark give for a box sealed under a secret this page does not hold
// (yet): one object, so a payload that happens to look the same is never taken for it.
export const LATER = Object.freeze({later: true});

// Seals `payload` (a JSON value, or bytes as they are) under room secret `id` for `info`:
// [secret id u32 LE][12-byte IV][ciphertext and tag], base64url.
const sealAs = async (id, secret, info, payload) => {
	const iv = randomBytes(12);
	const sealed = new Uint8Array(await crypto.subtle.encrypt(
		{name: 'AES-GCM', iv, additionalData: encoder.encode(info)},
		await senderKey(secret, info),
		payload instanceof Uint8Array ? payload : encoder.encode(JSON.stringify(payload))));
	const box = new Uint8Array(16 + sealed.length);
	new DataView(box.buffer).setUint32(0, id, true);
	box.set(iv, 4);
	box.set(sealed, 16);
	return toBase64Url(box);
};
// Opens such a box: its payload; LATER when it names a secret not in `secrets` (id -> bytes);
// null for anything else. `bytes(first)` says whether a plaintext starting so is given as it is.
const openAs = async (secrets, info, text, bytes = () => false) => {
	let box;
	try {
		box = fromBase64Url(String(text));
	} catch (e) {
		return null;
	}
	if (box.length < 32) return null;
	const secret = secrets.get(new DataView(box.buffer).getUint32(0, true));
	if (!secret) return LATER;
	try {
		const plain = await crypto.subtle.decrypt({name: 'AES-GCM', iv: box.subarray(4, 16),
			additionalData: encoder.encode(info)}, await senderKey(secret, info), box.subarray(16));
		const first = new Uint8Array(plain, 0, Math.min(1, plain.byteLength))[0];
		return bytes(first) ? new Uint8Array(plain) : JSON.parse(new TextDecoder().decode(plain));
	} catch (e) {
		return null;
	}
};

// A chat message and a mark from member `sender`.
export const sealChat = (id, secret, room, sender, payload) =>
	sealAs(id, secret, chatInfo(room, sender), payload);
// A pasted picture goes in a chat box as its bytes (chat-picture-file.js), whose first is 1.
export const sealChatBytes = (id, secret, room, sender, bytes) =>
	sealAs(id, secret, chatInfo(room, sender), bytes);
export const openChat = (secrets, room, sender, text) =>
	openAs(secrets, chatInfo(room, sender), text, (first) => first === 1);
export const sealMark = (id, secret, room, sender, payload) =>
	sealAs(id, secret, markInfo(room, sender), payload);
export const openMark = (secrets, room, sender, text) =>
	openAs(secrets, markInfo(room, sender), text);

const cardInfo = (room, from, to) => `hywt-card/1|${room}|${from}|${to}`;

// Seals a card (a JSON value) from member `from` to member `to`, salted with the room's `kex`:
// [12-byte IV][ciphertext and tag], base64url.
export const sealCard = async (identity, theirPub, room, from, to, kex, payload) => {
	const info = cardInfo(room, from, to);
	const key = await boxKey(identity, theirPub, kex, info);
	const iv = randomBytes(12);
	const sealed = new Uint8Array(await crypto.subtle.encrypt(
		{name: 'AES-GCM', iv, additionalData: encoder.encode(info)}, key,
		encoder.encode(JSON.stringify(payload))));
	const box = new Uint8Array(12 + sealed.length);
	box.set(iv, 0);
	box.set(sealed, 12);
	return toBase64Url(box);
};
// Opens a card box from member `from` to this member `to`: the payload, or null.
export const openCard = async (identity, theirPub, room, from, to, kex, text) => {
	let box;
	try {
		box = fromBase64Url(String(text));
	} catch (e) {
		return null;
	}
	if (box.length < 28) return null;
	const info = cardInfo(room, from, to);
	try {
		const key = await boxKey(identity, theirPub, kex, info);
		const plain = await crypto.subtle.decrypt({name: 'AES-GCM', iv: box.subarray(0, 12),
			additionalData: encoder.encode(info)}, key, box.subarray(12));
		return JSON.parse(new TextDecoder().decode(plain));
	} catch (e) {
		return null;
	}
};
