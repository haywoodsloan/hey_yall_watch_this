// The room's media secrets on this page: who hands them out, when they change, and the keys
// each stream derives from them.
//
// The room's owner (the server names one present member: whom the last owner chose, else the
// one with the lowest id) is the one who hands out secrets. It makes the first, sends every
// member who joins a join box, and makes a new one whenever a member leaves or the password
// changes, so someone who left cannot open what is shared afterwards. It keeps the newest
// KEPT_SECRETS so a stream sealed a moment ago still opens, and a share moves to a new secret a
// moment after it arrives (the engine's SWITCH_MS) so every viewer holds it first.
//
// Every change raises the secrets' `epoch`. A member takes whatever the owner sends, and a box
// counts by who owned the room when it came. An owner takes a box from someone else only at a
// newer epoch: from a member that stood in for it while its connection was down, which hands the
// secrets over when the owner returns (`roster`), or from the owner before. It passes that on to
// everyone, who take keys from nobody else.
//
// An owner that hands the room to someone else has the server told only once everything it was
// still sealing has gone out (`queue`), so everyone holds the same secrets as the room changes
// hands. What it changes after that, before the server's word reaches it (someone left just
// then), the others no longer take from it: the new owner takes it, being newer, and passes it on.
//
// A member without secrets asks the owner (`key_request`) until it has them, and one whose
// secrets do not open a stream asks again (`repair`); an owner in that spot starts the room
// over with a new secret for everyone. When the owner leaves, the next owner carries on with
// the secrets it holds, or starts over if it holds none.
//
// A page keeps its password's key whatever the server says: only a box sealed under that key, or
// under a room secret this page still keeps, changes it. So while the room has no password, a join
// box also goes sealed under each of the last ones this page knew (`past`), for whoever was away as
// the password was removed. Until such a box comes, a page told of a room with no password is in
// `doubt` (room.js ends it if none does). In doubt it makes and hands out no keys, also as the
// owner: the others would take the old password's key back from it.
//
// A member that was away may have missed a change, and only a stream that will not open says
// so. Marks and chat cannot wait for one, so a resumed page asks (`ask`) and is told what the
// answer brought (`onAnswer`), without making anything new: marks-sync.js says when.

import {
	KEPT_SECRETS, OPEN_KEX, SECRET_BYTES, fromBase64, mediaKey, newKeyId, openBox, randomBytes,
	sealBox, toBase64,
} from './crypto/keys.js';

const REQUEST_MS = 2000, REPAIR_MS = 6000;

// How many replaced passwords' keys a page remembers.
const PAST_KEXES = 2;

const same = (a, b) => a.length === b.length && a.every((byte, at) => byte === b[at]);

export class RoomKeys {
	// `send` posts a signaling message; `identity` is this page's ECDH identity.
	constructor(identity, send) {
		this.identity = identity;
		this.send = send;
		this.room = '';
		this.me = 0;
		this.owner = 0;
		this.kex = OPEN_KEX;
		// The `kex` of the last passwords this one replaced, oldest first.
		this.past = [];
		// Whether the server says the password is gone, and no box has said so yet.
		this.doubt = false;
		// id -> 32 bytes, oldest first; `current` seals, and this page has had it since `since`.
		this.secrets = new Map();
		this.current = 0;
		this.since = 0;
		this.epoch = 0;
		// Bumped whenever the secrets change, so links know to take their keys again.
		this.version = 0;
		this.derived = new Map();
		this.requestedAt = -Infinity;
		this.repairedAt = -Infinity;
		this.chain = Promise.resolve();
		this.onChange = () => {};
		// The owner's secrets arrived, or a stand-in's handed to an owner that is back: `isNew`
		// when they hold a key this page did not.
		this.onAnswer = () => {};
	}

	// Starts a membership: `kex` from the password the member joined with, if any.
	begin(room, me, owner, kex) {
		this.room = room;
		this.me = me;
		this.owner = owner;
		this.kex = kex || OPEN_KEX;
		this.past = [];
		this.doubt = false;
		this.secrets = new Map();
		this.current = 0;
		this.epoch = 0;
		this.derived.clear();
		this.version++;
		// The owner sends a join box unasked; asking starts only if that one is late.
		this.requestedAt = performance.now();
		this.repairedAt = -Infinity;
	}

	get ready() {
		return this.current !== 0;
	}

	// Whether the room has no password, as far as this page knows.
	get open() {
		return same(this.kex, OPEN_KEX);
	}

	// The server says the room has no password, and this page still has one's key.
	doubted() {
		this.doubt = true;
		// It asks at once.
		this.requestedAt = -Infinity;
	}

	// The server says the room has a password after all.
	confirmed() {
		this.doubt = false;
	}

	// Takes another password's key, or none's, which is what ends a doubt.
	rekex(kex) {
		if (same(this.kex, kex)) return;
		if (!this.open) this.past = [...this.past, this.kex].slice(-PAST_KEXES);
		this.kex = kex;
		if (this.open) this.doubt = false;
	}

	// One step at a time: boxes open and seal in the order the room's events arrived.
	queue(step) {
		this.chain = this.chain.then(step).catch(() => { /* the next step */ });
		return this.chain;
	}

	// A new secret becomes the current one; the oldest past KEPT_SECRETS is forgotten.
	rotate() {
		const id = newKeyId([...this.secrets.keys()]);
		this.secrets.set(id, randomBytes(SECRET_BYTES));
		while (this.secrets.size > KEPT_SECRETS) {
			this.secrets.delete(this.secrets.keys().next().value);
		}
		this.current = id;
		this.since = performance.now();
		this.epoch++;
		this.changed();
	}

	changed() {
		this.version++;
		this.derived.clear();
		this.onChange();
	}

	payload() {
		return {epoch: this.epoch, current: this.current, kex: toBase64(this.kex),
			keys: [...this.secrets].map(([id, secret]) => [id, toBase64(secret)])};
	}

	// Sends `member` ({id, pub}) the secrets: sealed under `salt`, a secret it already holds,
	// or without one under `kex`, as a join box. With no password there is nothing to keep from
	// those who knew an earlier one, so it also goes under those.
	async give(member, salt) {
		if (!this.ready || this.doubt || !member || member.id === this.me) return;
		const salts = salt ? [salt] : [this.kex, ...(this.open ? this.past : [])]
			.map((kex) => ({kex}));
		for (const each of salts) {
			const box = await sealBox(this.identity, member.pub, this.room, this.me, member.id,
				each, this.payload());
			this.send({type: 'key', to: member.id, box});
		}
	}

	// The roster or the owner changed. `members` are the others in the room ({id, pub});
	// `joined` the ones new since last time; `left` whether anyone left for good.
	roster(owner, members, joined, left) {
		const was = this.owner;
		this.owner = owner;
		if (owner !== this.me) {
			// Whatever the last owner sent a member without secrets no longer counts.
			if (was !== owner && !this.ready) this.requestedAt = -Infinity;
			if (was !== this.me) return;
			// The owner is back, or this member made someone else the owner: it gets what
			// changed while this one owned the room, as a join box and sealed under the oldest
			// secret kept, whichever it can still open.
			const back = members.find((member) => member.id === owner);
			this.queue(async () => {
				const [oldest] = this.secrets.keys();
				await this.give(back);
				if (oldest) await this.give(back, {id: oldest, secret: this.secrets.get(oldest)});
			});
			return;
		}
		this.queue(async () => {
			if (this.doubt) return;
			if (!this.ready) {
				// A room's first owner, or one that inherited a room without ever being handed
				// its secrets: everyone starts from a join box.
				this.rotate();
				for (const member of members) await this.give(member);
				return;
			}
			if (left) {
				const fresh = new Set(joined.map((member) => member.id));
				const salt = {id: this.current, secret: this.secrets.get(this.current)};
				this.rotate();
				for (const member of members) {
					await this.give(member, fresh.has(member.id) ? null : salt);
				}
				return;
			}
			for (const member of joined) await this.give(member);
		});
	}

	// The owner changed the password: a new `kex`, and a new secret under it.
	repassword(kex, members) {
		if (this.owner !== this.me || this.doubt) return;
		this.queue(async () => {
			const salt = this.ready
				? {id: this.current, secret: this.secrets.get(this.current)} : null;
			this.rekex(kex || OPEN_KEX);
			this.rotate();
			for (const member of members) await this.give(member, salt);
		});
	}

	// A member asked the owner for the secrets: it holds none, or none that work.
	requested(member) {
		if (this.owner !== this.me || !member) return;
		this.queue(() => this.give(member));
	}

	// A box arrived from `sender` ({id, pub}); `members` are the others in the room now.
	received(sender, text, members = []) {
		if (!sender || sender.id === this.me) return;
		const owner = this.owner, owned = owner === this.me;
		this.queue(async () => {
			const payload = await openBox(this.identity, sender.pub, this.room, sender.id,
				this.me, this.kex, this.secrets, text);
			if (!payload || !Array.isArray(payload.keys)) return;
			const epoch = Number.isInteger(payload.epoch) ? payload.epoch : 0;
			if (sender.id !== owner && !(owned && epoch > this.epoch)) return;
			const secrets = new Map();
			for (const entry of payload.keys.slice(-KEPT_SECRETS)) {
				if (!Array.isArray(entry)) continue;
				const [id, raw] = entry;
				let secret = null;
				try {
					secret = fromBase64(String(raw));
				} catch (e) { /* skipped below */ }
				if (Number.isInteger(id) && id > 0 && id <= 0xFFFFFFFF && secret
					&& secret.length === SECRET_BYTES) secrets.set(id, secret);
			}
			if (!secrets.has(payload.current)) return;
			let kex = this.kex;
			try {
				const sent = fromBase64(String(payload.kex || ''));
				if (sent.length === SECRET_BYTES) kex = sent;
			} catch (e) { /* the kex it joined with stands */ }
			const isNew = [...secrets.keys()].some((id) => !this.secrets.has(id));
			// What this page holds already changes nothing: new keys for every stream, and
			// derived ones gone for a moment, for no reason.
			if (this.current === payload.current && this.epoch === epoch && same(this.kex, kex)
				&& secrets.size === this.secrets.size
				&& [...secrets].every(([id, secret]) => this.secrets.has(id)
					&& same(this.secrets.get(id), secret))) {
				this.onAnswer(isNew);
				return;
			}
			this.rekex(kex);
			this.secrets = secrets;
			if (this.current !== payload.current) this.since = performance.now();
			this.current = payload.current;
			this.epoch = epoch;
			this.changed();
			this.onAnswer(isNew);
			// The others take it from nobody but the owner.
			if (!owned) return;
			for (const member of members) {
				if (member.id !== sender.id) await this.give(member);
			}
		});
	}

	// Asks the owner for the secrets, whatever this page holds: the answer says whether it
	// missed a change (`onAnswer`). The owner's own page asks nobody and changes nothing.
	ask() {
		if (this.owner && this.owner !== this.me) this.send({type: 'key_request'});
	}

	// Each tick: a member without secrets, or in doubt of those it has, asks the owner for them,
	// every REQUEST_MS.
	tick(now) {
		if ((this.ready && !this.doubt) || !this.owner || this.owner === this.me) return;
		if (now - this.requestedAt < REQUEST_MS) return;
		this.requestedAt = now;
		this.send({type: 'key_request'});
	}

	// A stream arrives that these secrets do not open. A member asks the owner again; the
	// owner, whose secrets nobody else follows any more, starts everyone over.
	repair(now, members) {
		if (!this.ready || now - this.repairedAt < REPAIR_MS) return;
		if (this.doubt && this.owner === this.me) return;
		this.repairedAt = now;
		if (this.owner !== this.me) {
			this.send({type: 'key_request'});
			return;
		}
		this.queue(async () => {
			if (this.doubt) return;
			this.rotate();
			for (const member of members) await this.give(member);
		});
	}

	// The keys for `sharer`'s `kind` stream as the engine takes them: {version, current, since,
	// list}, or null until they are derived (a later call has them).
	keysFor(kind, sharer) {
		if (!this.ready) return null;
		const name = `${kind}|${sharer}`, version = this.version;
		const cached = this.derived.get(name);
		if (cached && cached.version === version) return cached.ready ? cached : null;
		const entry = {version, current: this.current, since: this.since, list: [],
			ready: false};
		this.derived.set(name, entry);
		Promise.all([...this.secrets].map(async ([id, secret]) =>
			[id, toBase64(await mediaKey(secret, kind, sharer))])).then((list) => {
			entry.list = list;
			entry.ready = true;
		}, () => { this.derived.delete(name); });
		return null;
	}
}
