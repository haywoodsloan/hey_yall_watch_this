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
// Sealing, sending, and opening all go through one queue, shared with the chat (chat.js): a card
// leaves before a message typed after it, and one that arrives is read before the messages
// behind it.

import {MAX_CARD_BOX_LENGTH} from './net/protocol.js';
import {openCard, sealCard} from './crypto/keys.js';
import {makeCard, readCard} from './crypto/person.js';

export const ASK_MS = 3000, ASK_TRIES = 3, ANSWER_MS = 2000;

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
	// `env`: {person, identity, kex, send, queue?, clock?}. `person` is this browser's person,
	// `identity` this membership's ECDH identity and `kex` the room's (read when sealing), `send`
	// posts a signaling message, `queue` is the queue shared with the chat, and `clock` gives
	// the time in milliseconds (performance.now unless a test gives another).
	constructor(env) {
		this.env = env;
		this.queue = env.queue || serial();
		this.clock = env.clock || (() => performance.now());
		this.room = '';
		this.me = 0;
		// id -> {id, pub, away, person, since, tries, answeredAt}
		this.members = new Map();
		// A member's person ID became known, or changed: (id, person).
		this.onChange = () => {};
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
			person: '', since: now, tries: 0, answeredAt: -Infinity});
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

	// Seals this page's card for member `id` and sends it, in the queue's order. A box past
	// what the server takes is never sent.
	give(id, want) {
		const room = this.room, me = this.me;
		this.queue(async () => {
			const member = this.members.get(id);
			if (!member || room !== this.room || me !== this.me) return;
			const card = await makeCard(this.env.person, room, me, this.env.identity.pub, want);
			const box = await sealCard(this.env.identity, member.pub, room, me, id, this.env.kex,
				card);
			if (box.length <= MAX_CARD_BOX_LENGTH) this.env.send({type: 'card', to: id, box});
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
			const card = await openCard(this.env.identity, sender.pub, room, sender.id, me,
				this.env.kex, box);
			if (!card) return;
			const person = await readCard(card, room, sender.id, sender.pub);
			if (person && person !== member.person && this.members.get(sender.id) === member) {
				member.person = person;
				this.onChange(sender.id, person);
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
		for (const member of this.members.values()) {
			if (member.person || member.away || member.tries >= ASK_TRIES) continue;
			if (now - member.since < ASK_MS * (member.tries + 1)) continue;
			member.tries++;
			this.give(member.id, true);
		}
	}
}
