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
// secrets over when the owner returns (`roster`), or from the owner before.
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

import {
	KEPT_SECRETS, OPEN_KEX, REKEY_BOX, SECRET_BYTES, boxKind, fromBase64, mediaKey, newKeyId,
	openBox, randomBytes, sealBox, toBase64,
} from './crypto/keys.js';

const REQUEST_MS = 2000, REPAIR_MS = 6000;
// An owner that is behind is sent this page's box at most this often.
const ANSWER_MS = 5000;
const ERA_BYTES = 16;
const newEra = () => toBase64(randomBytes(ERA_BYTES));

export const sameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

// What an opened box says, checked: {epoch, era, secrets, current}, or null.
const readPayload = (payload) => {
	if (!payload || !Array.isArray(payload.keys)) return null;
	const {epoch, current} = payload;
	if (!Number.isSafeInteger(epoch) || epoch < 1) return null;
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
	if (!secrets.has(current)) return null;
	const era = typeof payload.era === 'string' ? payload.era : '';
	return {epoch, era, secrets, current};
};

export class RoomKeys {
	// `send` posts a signaling message; `identity` is this page's ECDH identity.
	constructor(identity, send) {
		this.identity = identity;
		this.send = send;
		this.room = '';
		this.me = 0;
		this.owner = 0;
		// Who owned the room before the owner there is now.
		this.before = 0;
		this.kex = OPEN_KEX;
		// Whether a welcome has set `kex` yet: only the first does.
		this.begun = false;
		// The id of the list of secrets, which every box carries ('' for a page never told one),
		// the eras this page left, and the highest epoch taken from each sender's public key.
		this.era = '';
		this.left = new Set();
		this.taken = new Map();
		this.answeredAt = -Infinity;
		// The values `kex` had before, in this visit.
		this.earlier = [];
		// Counts the new lists of secrets. Work begun under the list before is thrown away.
		this.cut = 0;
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
		// `cut` rose: whatever was sealed or opened with the keys before must stop at once.
		this.onCut = () => {};
	}

	// Starts a membership: `kex` from the password the member joined with, if any. One that
	// joins again after losing its place keeps the `kex`, eras, and epochs it had: they last as
	// long as its key pair.
	begin(room, me, owner, kex) {
		this.room = room;
		this.me = me;
		this.owner = owner;
		this.before = 0;
		if (!this.begun) this.kex = kex || OPEN_KEX;
		this.begun = true;
		this.secrets = new Map();
		this.current = 0;
		this.derived.clear();
		this.version++;
		this.newList();
		// The owner sends a join box unasked; asking starts only if that one is late.
		this.requestedAt = performance.now();
		this.repairedAt = -Infinity;
	}

	get ready() {
		return this.current !== 0;
	}

	// One step at a time: boxes open and seal in the order the room's events arrived.
	queue(step) {
		this.chain = this.chain.then(step).catch(() => { /* the next step */ });
		return this.chain;
	}

	newList() {
		this.cut++;
		this.onCut();
	}

	// Whether `cut` or `kex` moved on since a step noted them, so what it worked out is stale.
	noted() {
		const cut = this.cut, kex = this.kex;
		return () => this.cut !== cut || this.kex !== kex;
	}

	// Starts an era of this page's own, and leaves the one before.
	startEra() {
		if (this.era) this.left.add(this.era);
		this.era = newEra();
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
		const payload = {epoch: this.epoch, current: this.current,
			keys: [...this.secrets].map(([id, secret]) => [id, toBase64(secret)])};
		if (this.era) payload.era = this.era;
		return payload;
	}

	// Sends `member` ({id, pub}) the secrets in a join box: sealed under `kex`, which the box
	// never carries.
	async give(member) {
		if (!this.ready || !member || member.id === this.me) return;
		const stale = this.noted();
		const box = await sealBox(this.identity, member.pub, this.room, this.me, member.id,
			{kex: this.kex}, this.payload());
		if (!stale()) this.send({type: 'key', to: member.id, box});
	}

	// The roster or the owner changed. `members` are the others in the room ({id, pub});
	// `joined` the ones new since last time; `left` whether anyone left for good.
	roster(owner, members, joined, left) {
		const was = this.owner;
		this.owner = owner;
		if (was !== owner) this.before = was;
		if (owner !== this.me) {
			// Whatever the last owner sent a member without secrets no longer counts.
			if (was !== owner && !this.ready) this.requestedAt = -Infinity;
			if (was !== this.me) return;
			// The owner is back, or this member made someone else the owner: it gets what
			// changed while this one owned the room.
			const back = members.find((member) => member.id === owner);
			this.queue(() => this.give(back));
			return;
		}
		this.queue(async () => {
			if (!this.ready) {
				// A room's first owner, or one that inherited a room without ever being handed
				// its secrets: everyone starts from a join box. With others there, which may
				// have been told an era, it starts none.
				if (!members.length) this.startEra();
				this.rotate();
				for (const member of members) await this.give(member);
				return;
			}
			if (left) {
				this.rotate();
				for (const member of members) await this.give(member);
				return;
			}
			for (const member of joined) await this.give(member);
		});
	}

	// The owner changed the password: a new `kex`, and a new list of secrets under it. That
	// happens before anything is queued, so nothing is sealed under an old secret from here on.
	repassword(kex, members) {
		if (this.owner !== this.me) return;
		const next = kex || OPEN_KEX;
		if (this.ready && sameBytes(next, this.kex)) return;
		this.earlier.push(this.kex);
		this.kex = next;
		this.secrets = new Map();
		this.current = 0;
		this.startEra();
		this.newList();
		this.rotate();
		this.queue(async () => {
			for (const member of members) await this.give(member);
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
			// A rekey box, which only an older page sends, is never opened. Its sender answers a
			// request with a join box.
			if (boxKind(text) === REKEY_BOX) {
				if (sender.id === owner && !owned) this.send({type: 'key_request'});
				return;
			}
			const stale = this.noted();
			const payload = await openBox(this.identity, sender.pub, this.room, sender.id,
				this.me, this.kex, new Map(), text);
			const read = !stale() && readPayload(payload);
			if (!read) return;
			if (read.era && this.left.has(read.era)) return this.answer(sender, owner);
			if (read.epoch < (this.taken.get(sender.pub) || 0)) return;
			if (sender.id !== owner && !(owned && read.epoch > this.epoch)) return;
			this.take(sender.pub, read);
			// The others heard that the room changed hands before this came, and took it from
			// nobody.
			if (!owned || sender.id !== this.before) return;
			const moved = this.noted();
			for (const member of members) {
				if (member.id !== sender.id && !moved()) await this.give(member);
			}
		});
	}

	// Takes the secrets a box from `pub` held.
	take(pub, {epoch, era, secrets, current}) {
		this.taken.set(pub, epoch);
		// A page's own epoch never goes down.
		this.epoch = Math.max(this.epoch, epoch);
		if (era && era !== this.era) {
			if (this.era) this.left.add(this.era);
			this.era = era;
			this.newList();
		}
		this.secrets = secrets;
		if (this.current !== current) this.since = performance.now();
		this.current = current;
		this.changed();
	}

	// A box of an era this page left came from `sender`: an owner that sent it is behind, and is
	// sent this page's own box so that it learns so.
	async answer(sender, owner) {
		const now = performance.now();
		if (sender.id !== owner || !this.ready || now - this.answeredAt < ANSWER_MS) return;
		this.answeredAt = now;
		await this.give(sender);
	}

	// Each tick: a member without secrets asks the owner for them, every REQUEST_MS.
	tick(now) {
		if (this.ready || !this.owner || this.owner === this.me) return;
		if (now - this.requestedAt < REQUEST_MS) return;
		this.requestedAt = now;
		this.send({type: 'key_request'});
	}

	// A stream arrives that these secrets do not open. A member asks the owner again; the
	// owner, whose secrets nobody else follows any more, starts everyone over.
	repair(now, members) {
		if (!this.ready || now - this.repairedAt < REPAIR_MS) return;
		this.repairedAt = now;
		if (this.owner !== this.me) {
			this.send({type: 'key_request'});
			return;
		}
		this.queue(async () => {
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
