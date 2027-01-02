// The room's media secrets on this page: who hands them out, when they change, and the keys
// each stream derives from them.
//
// The room's owner (the server names one present member: whom the last owner chose, else the
// one with the lowest id) is the one who hands out secrets. It makes the first, sends every
// member who joins a join box, and makes a new one whenever a member leaves, so someone who left
// cannot open what is shared afterwards. It keeps the newest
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
// Each box also says which of its receiver's epochs the sender last took (`seen`). An owner
// takes a member's box that saw its present one, however their own counts compare.
//
// A join box is sealed under the room password's `kex`, which never travels. A password set,
// changed, or removed starts a new list of secrets under the new `kex`, in a new era: nothing
// from before it opens. A page that cannot open the owner's box with its `kex` waits until its
// person types the password (`hold`, `unlock`). No message takes a password off a page.
//
// A member without secrets asks the owner (`key_request`) until it has them, and one whose
// secrets do not open a stream asks again (`repair`); an owner in that spot starts the room
// over with a new secret for everyone. When the owner leaves, the next owner carries on with
// the secrets it holds, or starts over if it holds none.
//
// A member that was away may have missed a change, and only a stream that will not open says
// so. Marks and chat cannot wait for one, so a resumed page asks (`ask`) and is told what the
// answer brought (`onAnswer`), without making anything new: marks-sync.js says when.

import {
	JOIN_BOX, KEPT_SECRETS, OPEN_KEX, REKEY_BOX, SECRET_BYTES, boxKind, fromBase64, mediaKey, newKeyId,
	openBox, randomBytes, sealBox, toBase64,
} from './crypto/keys.js';

const REQUEST_MS = 2000, REPAIR_MS = 6000;
// A returning owner waits this long for whoever stood in to hand the secrets back.
export const HANDOVER_MS = 1000;
// How long, past that, a box from a member that a new owner cannot open still makes it wait.
const RETURN_MS = HANDOVER_MS + 5000;
// An owner that is behind is sent this page's box at most this often.
const ANSWER_MS = 5000;
const ERA_BYTES = 16;
// A page's epochs go on up from those it took, and past a safe integer nobody would take them.
// So it counts from no higher than MOST_COUNTED, whatever it is sent, and an owner takes nothing
// above MOST_EPOCH from someone else: no sender can use up what's between them.
const MOST_COUNTED = 2 ** 51, MOST_EPOCH = 2 ** 52;
const newEra = () => toBase64(randomBytes(ERA_BYTES));

export const sameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

// What an opened box says, checked: {epoch, seen, era, secrets, current}, or null. `seen` is 0
// in a box from a page from before it.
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
	const seen = Number.isSafeInteger(payload.seen) ? payload.seen : 0;
	return {epoch, seen, era, secrets, current};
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
		// While this page waits for its person to type the password: {box, mark, removed,
		// someoneLeft, owned}, else null. `box` is the newest that did not open, as {from, pub,
		// to, room, text}; `mark` the highest member id there was; `owned` whether the room was
		// this page's when the wait began.
		this.waiting = null;
		this.highest = 0;
		// {until} from when this page became the room's owner, while it is: until then a
		// member's box counts as one that stood in for it.
		this.returning = null;
		// Whether this page ever held secrets.
		this.had = false;
		// Whether this page removed the password, and none has been set since.
		this.removed = false;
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
		// The owner's secrets arrived, or a stand-in's handed to an owner that is back: `isNew`
		// when they hold a key this page did not.
		this.onAnswer = () => {};
		// `cut` rose: whatever was sealed or opened with the keys before must stop at once.
		this.onCut = () => {};
		// This page starts (true) or stops (false) waiting for the password.
		this.onWaiting = () => {};
		// This page waits for the password, owns the room, and `member` ({id, pub}) can run it.
		this.onHeir = () => {};
	}

	// Starts a membership: `kex` from the password the member joined with, if any. One that
	// joins again after losing its place keeps the `kex`, eras, and epochs it had: they last as
	// long as its key pair.
	begin(room, me, owner, kex) {
		this.room = room;
		this.me = me;
		this.owner = owner;
		this.before = 0;
		this.returning = null;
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
		this.had = true;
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
			{kex: this.kex}, {...this.payload(), seen: this.taken.get(member.pub) || 0});
		if (!stale()) this.send({type: 'key', to: member.id, box});
	}

	// The roster or the owner changed. `members` are the others in the room ({id, pub});
	// `joined` the ones new since last time; `left` whether anyone left for good.
	roster(owner, members, joined, left) {
		const was = this.owner;
		this.owner = owner;
		if (was !== owner) this.before = was;
		if (owner !== this.me) this.returning = null;
		else if (was !== this.me) this.resumed();
		this.see(members);
		if (this.waiting && left) this.waiting.someoneLeft = true;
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
			// A waiting page never starts the room over: only a password does.
			if (this.waiting) return;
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

	// This page took its place back and the server names it the owner, or it became the owner
	// just now. `owner` may still name a stand-in until the roster says otherwise.
	resumed() {
		this.returning = {until: performance.now() + RETURN_MS};
	}

	// A returning owner with no password, told the room is locked: someone set one meanwhile.
	// The one wait on the server's word, which can only make this page say less.
	wait(members) {
		this.see(members);
		this.hold(null, false, true);
	}

	see(members) {
		for (const {id} of members) this.highest = Math.max(this.highest, id);
	}

	// The owner changed the password: a new `kex`, and a new list of secrets under it. That
	// happens before anything is queued, so nothing is sealed under an old secret from here on.
	// A waiting owner starts over so.
	repassword(kex, members) {
		if (this.owner !== this.me && !this.returning) return;
		const next = kex || OPEN_KEX;
		if (this.ready && sameBytes(next, this.kex)) return;
		const waited = !!this.waiting;
		this.waiting = null;
		this.removed = sameBytes(next, OPEN_KEX) && (this.removed || !sameBytes(this.kex, OPEN_KEX));
		this.earlier.push(this.kex);
		this.kex = next;
		this.secrets = new Map();
		this.current = 0;
		this.startEra();
		this.newList();
		this.rotate();
		if (waited) this.onWaiting(false);
		this.resend(members);
	}

	// Sends everyone their box again, with the secrets, era, and epoch there are.
	resend(members) {
		this.queue(async () => {
			for (const member of members) await this.give(member);
		});
	}

	// A member asked the owner for the secrets: it holds none, or none that work.
	requested(member) {
		if (this.owner !== this.me || !member) return;
		if (this.waiting) {
			// This page has no secrets to give, and mustn't keep others out, so the room goes on
			// to whoever joined after its wait began: the server checked their password as they
			// did. Not where the room was this page's then, or a member could make an owner wait
			// and so pass the room on. A TV can't run a room.
			const {owned, mark} = this.waiting;
			if (!owned && member.id > mark && !member.tv) this.onHeir(member);
			return;
		}
		this.queue(() => this.give(member));
	}

	// A box arrived from `sender` ({id, pub}); `members` are the others in the room now.
	received(sender, text, members = []) {
		if (!sender || sender.id === this.me) return;
		// Who owned the room is read as the box arrives: by the time it is open it may have
		// changed hands.
		const owner = this.owner;
		const back = !!this.returning && performance.now() < this.returning.until;
		const owned = owner === this.me || back;
		this.see(members);
		this.queue(async () => {
			// A rekey box, which only an older page sends, is never opened. Its sender answers a
			// request with a join box.
			const kind = boxKind(text);
			if (kind === REKEY_BOX) {
				if (sender.id === owner && !owned && !this.waiting) {
					this.send({type: 'key_request'});
				}
				return;
			}
			if (kind !== JOIN_BOX) return;
			const stale = this.noted();
			const open = (kex) => openBox(this.identity, sender.pub, this.room, sender.id, this.me,
				kex, new Map(), text);
			const box = {from: sender.id, pub: sender.pub, to: this.me, room: this.room, text};
			const payload = await open(this.kex);
			if (stale()) return;
			if (payload) {
				const read = readPayload(payload);
				if (!read) return;
				if (read.era && this.left.has(read.era)) return this.answer(sender, owner);
				const taken = this.taken.get(sender.pub) || 0;
				if (read.epoch < taken) return;
				// A stand-in's: newer than this page's own and than any taken from them, or made
				// by someone who has the present one.
				const newer = read.epoch > this.epoch && read.epoch > taken;
				if (sender.id !== owner && !(owned && (newer || read.seen === this.epoch))) return;
				if (owned && read.epoch > MOST_EPOCH) return;
				if (this.waiting) {
					// A box that needs no password never ends a wait: it is kept as the newest.
					if (sameBytes(this.kex, OPEN_KEX)) return this.hold(box, true, owned);
					if (read.epoch <= taken) return;
				}
				const waited = !!this.waiting;
				const isNew = [...read.secrets.keys()].some((id) => !this.secrets.has(id));
				// What this page holds already changes nothing: new keys for every stream, and
				// derived ones gone for a moment, for no reason.
				if (!waited && this.current === read.current && this.epoch >= read.epoch
					&& (!read.era || read.era === this.era)
					&& read.secrets.size === this.secrets.size
					&& [...read.secrets].every(([id, secret]) => this.secrets.has(id)
						&& sameBytes(this.secrets.get(id), secret))) {
					this.taken.set(sender.pub, read.epoch);
					this.onAnswer(isNew);
					return;
				}
				this.waiting = null;
				this.take(sender.pub, read);
				if (waited) this.onWaiting(false);
				this.onAnswer(isNew);
				// The others heard that the room changed hands before this came, and took it
				// from nobody.
				if (!owned || sender.id !== this.before) return;
				const moved = this.noted();
				for (const member of members) {
					if (member.id !== sender.id && !moved()) await this.give(member);
				}
				return;
			}
			// Only to learn why it did not open. Nothing is ever taken from a box that opens so.
			let old = null, removed = false;
			for (const kex of [...this.earlier, OPEN_KEX]) {
				if (sameBytes(kex, this.kex)) continue;
				const found = await open(kex);
				if (stale()) return;
				if (!found) continue;
				old = readPayload(found);
				removed = sameBytes(kex, OPEN_KEX);
				break;
			}
			if (old && old.era && this.left.has(old.era)) return this.answer(sender, owner);
			// An older page that is behind.
			if (old && !old.era && !sameBytes(this.kex, OPEN_KEX) && this.ready) return;
			if (sender.id === owner || back) this.hold(box, removed, owned);
		});
	}

	// This page waits for the password, on the newest box that did not open. It drops its
	// secrets, so that nothing is sealed or opened with them.
	hold(box, removed, owned) {
		const mark = Math.max(this.me, this.highest);
		if (this.waiting) {
			Object.assign(this.waiting, {box, removed, mark: Math.max(mark, this.waiting.mark)});
			this.changed();
			return;
		}
		this.waiting = {box, mark, removed, someoneLeft: false, owned};
		this.secrets = new Map();
		this.current = 0;
		this.newList();
		this.changed();
		this.onWaiting(true);
	}

	// A typed password's `kex`, tried on the newest box that did not open: true once it opens
	// it, which ends the wait. The box is not held against this page's own epoch, since an owner
	// that lost changes may have gone past the stand-in that made them.
	unlock(kex, members = []) {
		return this.queue(async () => {
			while (this.waiting && this.waiting.box) {
				const box = this.waiting.box, stale = this.noted();
				const payload = await openBox(this.identity, box.pub, box.room, box.from, box.to,
					kex, new Map(), box.text);
				// A newer box, or a new list, came meanwhile: the newest is tried.
				if (stale() || !this.waiting || this.waiting.box !== box) continue;
				const read = readPayload(payload);
				if (!read || (read.era && this.left.has(read.era))
					|| read.epoch < (this.taken.get(box.pub) || 0)) return false;
				// An owner's box that waits is always someone else's.
				const mine = this.owner === this.me || this.returning;
				if (mine && read.epoch > MOST_EPOCH) return false;
				const {someoneLeft} = this.waiting;
				this.earlier.push(this.kex);
				this.kex = kex;
				this.waiting = null;
				this.removed = false;
				this.take(box.pub, read);
				this.onWaiting(false);
				if (this.owner !== this.me && !this.returning) return true;
				if (someoneLeft) this.rotate();
				const moved = this.noted();
				for (const member of members) if (!moved()) await this.give(member);
				return true;
			}
			return false;
		});
	}

	// Asks the owner for the secrets, whatever this page holds: the answer says whether it
	// missed a change (`onAnswer`). The owner's own page asks nobody and changes nothing.
	ask() {
		if (!this.waiting && this.owner && this.owner !== this.me) this.send({type: 'key_request'});
	}

	// Takes the secrets a box from `pub` held.
	take(pub, {epoch, era, secrets, current}) {
		this.taken.set(pub, epoch);
		// A page's own epoch never goes down.
		this.epoch = Math.max(this.epoch, Math.min(epoch, MOST_COUNTED));
		if (era && era !== this.era) {
			if (this.era) this.left.add(this.era);
			this.era = era;
			this.newList();
		}
		this.secrets = secrets;
		if (this.current !== current) this.since = performance.now();
		this.current = current;
		this.had = true;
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
		if (this.ready || this.waiting || !this.owner || this.owner === this.me) return;
		if (now - this.requestedAt < REQUEST_MS) return;
		this.requestedAt = now;
		this.send({type: 'key_request'});
	}

	// A stream arrives that these secrets do not open. A member asks the owner again; the
	// owner, whose secrets nobody else follows any more, starts everyone over, unless the
	// stream's sharer is `lacking` proof of the password (cards.js): one person who has not typed
	// it would change everyone's keys again and again.
	repair(now, members, lacking = false) {
		if (!this.ready || now - this.repairedAt < REPAIR_MS) return;
		if (lacking && this.owner === this.me) return;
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

	// The keys for `sharer`'s `kind` stream as the engine takes them: {version, cut, current,
	// since, list}, or null until they are derived (a later call has them).
	keysFor(kind, sharer) {
		if (!this.ready) return null;
		const name = `${kind}|${sharer}`, version = this.version;
		const cached = this.derived.get(name);
		if (cached && cached.version === version) return cached.ready ? cached : null;
		const entry = {version, cut: this.cut, current: this.current, since: this.since, list: [],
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
