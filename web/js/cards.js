// Who is who in the room: this page hands its person's card (crypto/person.js) to each other
// member, sealed for that member alone, and holds the person ID each member's card proves.
//
// A card goes to everyone present when a membership starts and again after this page resumes
// its place, to a member who joins, and to a member back from away, since the server sends
// nothing to a member that is away. A present member whose card is still missing after
// ASK_MS is sent this page's card again with `want` in it, up to ASK_TRIES times, which heals
// a card lost to a password changed at that moment or to a dropped socket. A card that says
// `want` is answered with a card that never says it, at most once every ANSWER_MS for one
// member, so two pages never ask each other back and forth.
//
// A card also carries its person's status (status.js), once it is not Here: a member who joins,
// or is back from away, learns it with the card. A change sends a fresh card to everyone present,
// at most once every STATUS_GAP_MS (a quicker change waits for the next tick), and a card with
// no status says Here. A message of the person's own that was typed under a password is left out
// of a card sealed without one, until they set their status again.
//
// Where the room has a password, a card is also the proof that its sender typed it: one that
// opens under the present `kex`, passes its signature check, and names the present era
// (room-keys.js), which every card carries. An older page's names none and counts without one.
// Proof is compared when it is read, since a card can arrive before the box that starts its
// era. Every new era sends the card again (`eraChanged`), and a member whose proof is missing
// is asked like one whose card is. A card that names '' has no era to name, and counts like an
// older page's, except on the page that removed the password. A page that waits for the password
// sends no card.
//
// Sealing, sending, and opening all go through one queue, shared with the chat (chat.js): a card
// leaves before a message typed after it, and one that arrives is read before the messages
// behind it.

import {MAX_CARD_BOX_LENGTH} from './net/protocol.js';
import {OPEN_KEX, openCard, sealCard} from './crypto/keys.js';
import {makeCard, readCard} from './crypto/person.js';
import {CUSTOM, HERE, cleanStatus, statusOf} from './status.js';

export const ASK_MS = 3000, ASK_TRIES = 3, ANSWER_MS = 2000, STATUS_GAP_MS = 500;

const sameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

// One queue of steps run in order; a step that fails does not stop the ones after it.
export const serial = () => {
	let chain = Promise.resolve();
	const queue = (step) => {
		chain = chain.then(step).catch(() => { /* the next step */ });
		return chain;
	};
	queue.idle = () => chain;
	return queue;
};

export class Cards {
	// `env`: {person, identity, kex, era?, removed?, waiting?, send, queue?, clock?}. `person` is this
	// browser's person, `identity` this membership's ECDH identity, `kex` and `era` the room's
	// (read when sealing; the era is '' while this page waits), `removed` whether this page
	// removed the password, `waiting` whether it waits for one, `send`
	// posts a signaling message, `queue` is the queue shared with the chat, and `clock` gives
	// the time in milliseconds (performance.now unless a test gives another).
	constructor(env) {
		this.env = env;
		this.queue = env.queue || serial();
		this.clock = env.clock || (() => performance.now());
		this.room = '';
		this.me = 0;
		// This page's person's status, a code from status.js; it outlasts a membership.
		this.status = HERE;
		// Whether it is a message of their own, typed under a password.
		this.statusPrivate = false;
		this.statusSentAt = -Infinity;
		this.statusDue = false;
		// id -> {id, pub, away, person, proof, status, since, tries, answeredAt}; `proof` is the
		// last card's {kex, named, held}: the `kex` that opened it, the era it named (null for an
		// older page), and this page's era then.
		this.members = new Map();
		// A member's person ID became known, or changed: (id, person).
		this.onChange = () => {};
		// A member's status became known, or changed: (id, status).
		this.onStatus = () => {};
	}

	// A new membership: nothing known about anyone yet.
	begin(room, me) {
		this.room = room;
		this.me = me;
		this.members.clear();
	}

	// The roster from a welcome, the first of a membership or a resume (`members` are the
	// others, {id, pub, away}): this page's card to everyone present, who may have missed it.
	welcomed(members) {
		const now = this.clock();
		const ids = new Set(members.map((member) => member.id));
		for (const id of [...this.members.keys()]) if (!ids.has(id)) this.members.delete(id);
		for (const member of members) {
			const held = this.members.get(member.id);
			if (held && held.pub === member.pub) {
				held.away = !!member.away;
				held.since = now;
				held.tries = 0;
			} else {
				this.add(member, now);
			}
			if (!member.away) this.give(member.id, false);
		}
	}

	add(member, now) {
		this.members.set(member.id, {id: member.id, pub: member.pub, away: !!member.away,
			person: '', proof: null, status: HERE, since: now, tries: 0, answeredAt: -Infinity});
	}

	// A member joined: it gets this page's card (and sends its own to everyone).
	joined(member) {
		if (member.id === this.me) return;
		this.add(member, this.clock());
		this.give(member.id, false);
	}

	left(id) {
		this.members.delete(id);
	}

	// A member's connection dropped (`away`) or came back: one back gets the card again, and
	// is asked for its own afresh if it is still missing.
	away(id, away) {
		const member = this.members.get(id);
		if (!member) return;
		member.away = !!away;
		if (away) return;
		member.since = this.clock();
		member.tries = 0;
		this.give(id, false);
	}

	// The person ID member `id`'s card proved, or '' while there is none.
	personOf(id) {
		const member = this.members.get(id);
		return member ? member.person : '';
	}

	// Whether member `id`'s card shows that they typed the password this page uses now.
	proven(id) {
		const member = this.members.get(id);
		return !!member && this.proves(member.proof);
	}

	proves(proof) {
		if (!proof || !sameBytes(proof.kex, this.env.kex)) return false;
		const era = this.env.era || '';
		const named = proof.named === '' && !this.env.removed ? null : proof.named;
		return !era || named === era || (named === null && proof.held === era);
	}

	// Whether proof is wanted of member `id` and missing. It is wanted with a password, and on
	// the page that removed one, of whoever joins again.
	lacksProof(id) {
		return (!sameBytes(this.env.kex, OPEN_KEX) || !!this.env.removed) && !this.proven(id);
	}

	// Whether member `id` is to be named for it: only once their card is late.
	unproven(id, now = this.clock()) {
		const member = this.members.get(id);
		return !!member && this.lacksProof(id) && now - member.since >= ASK_MS;
	}

	// A new era, or a password typed: everyone present gets the card again, and is asked for
	// theirs if `want`.
	eraChanged(now, want) {
		for (const member of this.members.values()) {
			member.since = now;
			member.tries = 0;
			if (!member.away) this.give(member.id, want);
		}
	}

	// Member `id`'s status, Here while none is known.
	statusOf(id) {
		const member = this.members.get(id);
		return member ? member.status : HERE;
	}

	// This page's person set their status: everyone present is sent the card again.
	setStatus(status) {
		status = cleanStatus(status);
		// A page that waits had a password, whatever `kex` it holds.
		const typed = statusOf(status).code === CUSTOM
			&& (!!this.env.waiting || !sameBytes(this.env.kex, OPEN_KEX));
		// The same words set again without a password are sent from then on.
		if (status === this.status && typed === this.statusPrivate) return;
		this.status = status;
		this.statusPrivate = typed;
		this.statusDue = true;
		this.sendStatus(this.clock());
	}

	sendStatus(now) {
		if (!this.statusDue || now - this.statusSentAt < STATUS_GAP_MS) return;
		this.statusDue = false;
		this.statusSentAt = now;
		for (const member of this.members.values()) if (!member.away) this.give(member.id, false);
	}

	// Seals this page's card for member `id` and sends it, in the queue's order. A box past
	// what the server takes is never sent.
	give(id, want) {
		const room = this.room, me = this.me;
		this.queue(async () => {
			const member = this.members.get(id);
			if (!member || room !== this.room || me !== this.me || this.env.waiting) return;
			const card = await makeCard(this.env.person, room, me, this.env.identity.pub, want);
			// The wait may have begun meanwhile.
			if (this.env.waiting) return;
			const {kex} = this.env;
			if (this.status !== HERE && !(this.statusPrivate && sameBytes(kex, OPEN_KEX))) {
				card.status = this.status;
			}
			const {era} = this.env;
			if (era !== undefined) card.era = era;
			const box = await sealCard(this.env.identity, member.pub, room, me, id, kex, card);
			if (!this.env.waiting && box.length <= MAX_CARD_BOX_LENGTH) {
				this.env.send({type: 'card', to: id, box});
			}
		});
	}

	// A card box from `sender` (its roster entry, {id, pub}).
	received(sender, box) {
		if (!sender || sender.id === this.me || typeof box !== 'string'
			|| box.length > MAX_CARD_BOX_LENGTH) return;
		const room = this.room, me = this.me;
		this.queue(async () => {
			const member = this.members.get(sender.id);
			if (!member || member.pub !== sender.pub || room !== this.room) return;
			const {kex} = this.env, held = this.env.era || '';
			const card = await openCard(this.env.identity, sender.pub, room, sender.id, me, kex,
				box);
			if (!card) return;
			const person = await readCard(card, room, sender.id, sender.pub);
			if (person && this.members.get(sender.id) === member) {
				const proof = {kex, named: typeof card.era === 'string' ? card.era : null, held};
				// A card from before never takes proof away.
				if (this.proves(proof) || !this.proves(member.proof)) member.proof = proof;
			}
			if (person && person !== member.person && this.members.get(sender.id) === member) {
				member.person = person;
				this.onChange(sender.id, person);
			}
			const status = cleanStatus(card.status);
			if (status !== member.status && this.members.get(sender.id) === member) {
				member.status = status;
				this.onStatus(sender.id, status);
			}
			if (card.want !== true) return;
			const now = this.clock();
			if (now - member.answeredAt < ANSWER_MS) return;
			member.answeredAt = now;
			this.give(sender.id, false);
		});
	}

	// Each tick while connected: a present member whose card is still missing is asked again.
	tick(now) {
		this.sendStatus(now);
		for (const member of this.members.values()) {
			if (member.away || member.tries >= ASK_TRIES) continue;
			if (member.person && !this.lacksProof(member.id)) continue;
			if (now - member.since < ASK_MS * (member.tries + 1)) continue;
			member.tries++;
			this.give(member.id, true);
		}
	}
}
