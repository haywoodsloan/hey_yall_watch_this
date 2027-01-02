// The person behind a name: a key pair this browser makes once and keeps, so the others in a
// room know the same person again through a rename, a rejoin, or another room.
//
// The key pair is ECDSA P-256, which every browser's WebCrypto has. It is kept in localStorage
// under `hywt.person.v1` as {v: 1, key, pub}: the private key as PKCS#8 and the public key raw,
// both base64url. It is made extractable once, to be written down, and used afterwards only
// through a copy imported as not extractable. A browser that refuses storage gets a person for
// this page load only, and a stored value that does not work is replaced by a new person.
//
// The person ID is the first 16 bytes of SHA-256 over `hywt-person/1|` and the raw public key,
// as base64url. A card ({pub, sig}) proves a member is that person: the signature covers the
// room, the member's id, and the member's session public key, so a card copied by anyone else
// proves nothing for them. Cards travel sealed member to member (keys.js's card box), so the
// server never sees an ID.

import {fromBase64Url, toBase64Url} from './keys.js';

const KEY = 'hywt.person.v1';
const encoder = new TextEncoder();
const ALGORITHM = {name: 'ECDSA', namedCurve: 'P-256'};
const SIGNING = {name: 'ECDSA', hash: 'SHA-256'};
// A raw P-256 public key, and a raw r|s signature, as base64url.
const PUB_LENGTH = 87, SIG_LENGTH = 86;

const defaultStorage = () => {
	try {
		return localStorage;
	} catch (e) {
		return null;
	}
};

const cardText = (room, member, sessionPub) => `hywt-card/1|${room}|${member}|${sessionPub}`;

// The person ID of a public key (base64url).
export const personId = async (pub) => {
	const raw = fromBase64Url(pub);
	const label = encoder.encode('hywt-person/1|');
	const data = new Uint8Array(label.length + raw.length);
	data.set(label);
	data.set(raw, label.length);
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
	return toBase64Url(hash.subarray(0, 16));
};

// The person from a stored {v, key, pub}, or null for one that does not import, or whose two
// halves do not belong together.
const fromStored = async (stored) => {
	if (!stored || stored.v !== 1 || typeof stored.key !== 'string'
		|| typeof stored.pub !== 'string' || stored.pub.length !== PUB_LENGTH) return null;
	try {
		const key = await crypto.subtle.importKey('pkcs8', fromBase64Url(stored.key), ALGORITHM,
			false, ['sign']);
		const pub = await crypto.subtle.importKey('raw', fromBase64Url(stored.pub), ALGORITHM,
			true, ['verify']);
		const probe = encoder.encode('hywt-person/1');
		const sig = await crypto.subtle.sign(SIGNING, key, probe);
		if (!await crypto.subtle.verify(SIGNING, pub, sig, probe)) return null;
		return {id: await personId(stored.pub), pub: stored.pub, key};
	} catch (e) {
		return null;
	}
};

// The ID of the person this browser already keeps, or '' where it keeps none.
export const knownPersonId = async (storage = defaultStorage()) => {
	try {
		const {pub} = JSON.parse(storage.getItem(KEY));
		return typeof pub === 'string' && pub.length === PUB_LENGTH ? await personId(pub) : '';
	} catch (e) {
		return '';
	}
};

// This browser's person: {id, pub, key, kept}, `kept` false when it lasts for this page load
// only. `storage` is localStorage unless a test gives another.
export const loadPerson = async (storage = defaultStorage()) => {
	let stored = null;
	try {
		stored = JSON.parse(storage.getItem(KEY));
	} catch (e) { /* none, or none to read */ }
	const found = await fromStored(stored);
	if (found) return {...found, kept: true};
	const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify']);
	const value = {v: 1,
		key: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))),
		pub: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))};
	let kept = false;
	try {
		storage.setItem(KEY, JSON.stringify(value));
		kept = true;
	} catch (e) { /* private browsing or full: this page load only */ }
	// Used from here on only through a copy that cannot be exported.
	const key = await crypto.subtle.importKey('pkcs8', fromBase64Url(value.key), ALGORITHM, false,
		['sign']);
	return {id: await personId(value.pub), pub: value.pub, key, kept};
};

// The card that says member `member` of `room`, with the session key `sessionPub`, is
// `person`: {pub, sig}, and `want: true` when it asks for the other's card back.
export const makeCard = async (person, room, member, sessionPub, want = false) => {
	const sig = new Uint8Array(await crypto.subtle.sign(SIGNING, person.key,
		encoder.encode(cardText(room, member, sessionPub))));
	const card = {pub: person.pub, sig: toBase64Url(sig)};
	if (want) card.want = true;
	return card;
};

// The person ID a card proves for member `member` of `room` with the session key
// `sessionPub` (its roster entry), or '' for one that does not.
export const readCard = async (card, room, member, sessionPub) => {
	if (!card || typeof card !== 'object' || typeof card.pub !== 'string'
		|| typeof card.sig !== 'string' || card.pub.length !== PUB_LENGTH
		|| card.sig.length !== SIG_LENGTH || typeof sessionPub !== 'string') return '';
	try {
		const pub = await crypto.subtle.importKey('raw', fromBase64Url(card.pub), ALGORITHM, false,
			['verify']);
		const good = await crypto.subtle.verify(SIGNING, pub, fromBase64Url(card.sig),
			encoder.encode(cardText(room, member, sessionPub)));
		return good ? await personId(card.pub) : '';
	} catch (e) {
		return '';
	}
};
