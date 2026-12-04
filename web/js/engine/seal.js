// Ported from Untitled Friends Game (scripts/media/web_media_worker_js.gd).


// AES-256-GCM over relay bodies, one kit per link: `[u32 LE key id][12-byte IV][ciphertext and
// 16-byte tag]`, with `aad` (the header's version, kind and KEY|FULL flags) as additional data.
// An IV is 8 random bytes, drawn per kit and again after 2^32 seals, then a u32 LE count.
export function sealKit() {
	const keys = new Map();
	const idOf = (body) => (body.length >= 32
		? new DataView(body.buffer, body.byteOffset, 4).getUint32(0, true) : 0);
	let salt = null, count = 0;
	return {
		// Holds [[id, base64 key], ...] and forgets every other key.
		set(list) {
			const wanted = new Map(list);
			for (const [id, entry] of keys) {
				if (wanted.get(id) !== entry.raw) keys.delete(id);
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
				keys.set(id, {raw, key: crypto.subtle.importKey('raw', bytes, 'AES-GCM', false,
					['encrypt', 'decrypt']).catch(() => null)});
			}
		},
		has: (id) => keys.has(id),
		idOf,
		async seal(id, aad, plain) {
			const entry = keys.get(id), key = entry && await entry.key;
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
			const entry = keys.get(idOf(body)), key = entry && await entry.key;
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
