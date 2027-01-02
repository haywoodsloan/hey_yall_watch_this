// Ported from Untitled Friends Game (scripts/media/web_media_worker_js.gd).


// AES-256-GCM over relay bodies, one kit per link: `[u32 LE key id][12-byte IV][ciphertext and
// 16-byte tag]`, with `aad` (the header's version, kind and KEY|FULL flags) as additional data.
// An IV is 8 random bytes, drawn per kit and again after 2^32 seals, then a u32 LE count.
// `linger`: how long a key that left the list still counts, in ms. A sharer's kit forgets it at
// once, so nothing new is sealed with it; a watch's takes LINGER_MS, since the sharer may not have
// heard yet. A new list of secrets (room-keys.js's `cut`, for a password set, changed, or
// removed) waits for neither: every key that is not in it goes at once.
export function sealKit(linger = 0, clock = () => performance.now()) {
	const keys = new Map();
	const held = (id) => {
		const entry = keys.get(id);
		if (entry && entry.gone !== null && clock() - entry.gone >= linger) {
			keys.delete(id);
			return undefined;
		}
		return entry;
	};
	const idOf = (body) => (body.length >= 32
		? new DataView(body.buffer, body.byteOffset, 4).getUint32(0, true) : 0);
	let salt = null, count = 0, last;
	return {
		// Holds [[id, base64 key], ...] and forgets every other key, after `linger`, or at once
		// where `cut` changed.
		set(list, cut) {
			const wanted = new Map(list);
			if (cut !== undefined && cut !== last) {
				last = cut;
				for (const id of [...keys.keys()]) if (!wanted.has(id)) keys.delete(id);
			}
			for (const [id, entry] of keys) {
				if (wanted.has(id) && wanted.get(id) !== entry.raw) keys.delete(id);
				else if (wanted.has(id)) entry.gone = null;
				else if (entry.gone === null) entry.gone = clock();
				held(id);
			}
			for (const [id, raw] of wanted) {
				if (keys.has(id) || !(id > 0)) continue;
				let bytes;
				try {
					bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
				} catch (e) {
					continue;
				}
				if (bytes.length !== 32) continue;
				keys.set(id, {raw, gone: null, key: crypto.subtle.importKey('raw', bytes, 'AES-GCM', false,
					['encrypt', 'decrypt']).catch(() => null)});
			}
		},
		has: (id) => !!held(id),
		idOf,
		async seal(id, aad, plain) {
			const entry = held(id), key = entry && await entry.key;
			if (!key) return null;
			if (!salt || count > 0xFFFFFFFF) {
				salt = crypto.getRandomValues(new Uint8Array(8));
				count = 0;
			}
			const iv = new Uint8Array(12);
			iv.set(salt);
			new DataView(iv.buffer).setUint32(8, count++, true);
			const sealed = new Uint8Array(await crypto.subtle.encrypt(
				{name: 'AES-GCM', iv, additionalData: aad}, key, plain));
			const body = new Uint8Array(16 + sealed.length);
			new DataView(body.buffer).setUint32(0, id, true);
			body.set(iv, 4);
			body.set(sealed, 16);
			return body;
		},
		// The plaintext, or null for a body under a key the kit lacks or one that fails its tag.
		async open(body, aad) {
			const entry = held(idOf(body)), key = entry && await entry.key;
			if (!key) return null;
			try {
				return new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM',
					iv: body.subarray(4, 16), additionalData: aad}, key, body.subarray(16)));
			} catch (e) {
				return null;
			}
		},
	};
}

// How long a watch opens what is sealed with a key the room has let go: as long as the room holds
// a sharer whose connection to the server dropped (RESUME_GRACE_MS), which goes on sealing with
// the key it has.
export const LINGER_MS = 30000;

// How long a new key waits before anything is sealed with it, so everyone holds it first.
export const SWITCH_MS = 1500;

// The key that `kit` (a sharer's) seals with, as the room's keys change: `using`, 0 before the
// first. `moved` is called after each change of it.
export const keyTurn = (kit, moved = () => {}) => {
	// `pending` waits out SWITCH_MS.
	let using = 0, pending = 0, timer = 0;
	const move = (id) => {
		using = id;
		moved();
	};
	return {
		get using() {
			return using;
		},
		// The room's keys now, [[id, base64 key], ...], oldest first, and the newest one's id. The
		// first seals at once; a newer one after SWITCH_MS. Where the key sealing now is gone from
		// the list (people leaving together change the keys more often than it holds), or nothing
		// was sealed yet and the newest is `fresh` (a share that starts as someone leaves), the
		// oldest there seals meanwhile, as the one the others have held longest: the newest may
		// not have reached them yet.
		take(list, current, fresh = false, cut) {
			kit.set(list, cut);
			if (current === using) {
				clearTimeout(timer);
				pending = 0;
				return;
			}
			if (current === pending || !kit.has(current)) return;
			clearTimeout(timer);
			pending = current;
			const last = () => {
				pending = 0;
				move(current);
			};
			if (!using && !fresh) return last();
			if (!kit.has(using)) {
				const oldest = list.map(([id]) => id).find((id) => kit.has(id));
				if (oldest === current) return last();
				move(oldest);
			}
			timer = setTimeout(last, SWITCH_MS);
		},
		stop() {
			clearTimeout(timer);
		},
	};
};
