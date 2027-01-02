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
// A card with `pub` is its sender's whole state. It carries the person's status (status.js),
// once it is not Here; their raised hand, `hand` (hand.js), absent while it is down; and `mark`,
// which topic they hold (topic.js). A member who joins, or is back from away, learns all of it
// with the card. A change of status or hand sends a fresh card to everyone present, at most once
// every STATUS_GAP_MS (a quicker change waits for the next tick). The owner's Lower is a card
// with `lower`.
//
// The topic goes in a box of its own, with no `pub`: to everyone present when this person saves
// it, and to a member whose card says `wantTopic`. A page that sees a newer mark than its own
// asks one holder for it after TOPIC_WAIT_MS, then the next every ASK_MS, up to ASK_TRIES.
//
// A box can be lost on its way. A member is stale once a box of theirs did not open, and every
// member present is after this page resumes: a stale member is asked as one with a missing
// card is, until a card of theirs arrives.
//
// At most MOST_A_SECOND boxes go in any second (the server closes a socket that floods), and at
// most one box of each kind waits for each member, sealed when it goes, so it says the newest
// state. All of it runs from `tick`, never a timer.
//
// Catching up on polls goes the same way (poll-sync.js): a card lists the polls its sender asks
// about in `askPolls`, and each answer is a box of its own with only `poll` and `pad`, which
// says nothing else of its sender.
//
// A message of the person's own that was typed under a password is left out of a box sealed
// without one, until they set their status again.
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
// A card can also carry a report to the room's owner (`report`, the member reported, and `why`
// for a graver reason), and the owner's answer to one (`heard`, with that `why`): reports.js.
// None is signed: the box itself says who sent it. Each goes in a card of its own (`tell`), as
// long as any other card, and an older page ignores them.
//
// Sealing, sending, and opening all go through one queue, shared with the chat (chat.js): a card
// leaves before a message typed after it, unless pacing holds it, and one that arrives is read
// before the messages behind it.

import {MAX_CARD_BOX_LENGTH} from './net/protocol.js';
import {OPEN_KEX, openCard, sealCard} from './crypto/keys.js';
import {makeCard, readCard} from './crypto/person.js';
import {MAX_HAND, nextRaise, orderQueue, readHand, readLower} from './hand.js';
import {noExtras} from './chat.js';
import {cardPad, noSignals, topicPad} from './pad.js';
import {CUSTOM, HERE, cleanStatus, statusOf} from './status.js';
import {TopicHold, cleanTopic, newer, readMark, readTopic} from './topic.js';

export const ASK_MS = 3000, ASK_TRIES = 3, ANSWER_MS = 2000, STATUS_GAP_MS = 500;
export const TOPIC_WAIT_MS = 1000, MOST_A_SECOND = 32;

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
	// `env`: {person, identity, kex, era?, removed?, waiting?, send, owner?, connected?, queue?, clock?}.
	// `person` is this browser's person, `identity` this membership's ECDH identity, `kex` and
	// `era` the room's (read when sealing; the era is '' while this page waits), `removed` whether
	// this page removed the password, `waiting` whether it waits for one, `send` posts a signaling message, `owner` is the member the
	// server names as the room's owner, nothing is sent while `connected` is false, `queue` is the
	// queue shared with the chat, and `clock` gives the time in milliseconds (performance.now
	// unless a test gives another).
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
		// This person's raised hand, {n, at} on this page's clock, and how many times they have
		// raised it. It outlasts a membership, and a reload drops it.
		this.hand = null;
		this.raises = 0;
		// The topic this page holds, which outlasts a membership too.
		this.topics = new TopicHold();
		// The topic being asked for: {mark, due, tries, last}, or null.
		this.asking = null;
		// id -> {id, pub, away, person, proof, status, since, tries, answeredAt, owed, topicAnsweredAt,
		// topicOwed, stale, held (a card of theirs was read), hand: {n, at} or null, mark}
		// `proof` is the last card's {kex, named, held}: the `kex` that opened it, the era it named
		// (null for an older page), and this page's era then.
		this.members = new Map();
		// `${kind}:${id}` -> {id, kind: 'card' or 'topic', queued, want, wantTopic, lower},
		// `poll:${id}:${poll}` -> {id, kind: 'poll', queued, poll}, and `card:${id}:${fields}` ->
		// {id, kind: 'card', queued, fields} for a report or its answer: the boxes not sent yet,
		// and when those of the last second went.
		this.pending = new Map();
		this.sends = [];
		// A member's person ID became known, or changed: (id, person).
		this.onChange = () => {};
		// A member's status became known, or changed: (id, status).
		this.onStatus = () => {};
		// A member's card reports someone to this page, or says it heard this page's report:
		// (sender, member reported, why).
		this.onReport = () => {};
		this.onHeard = () => {};
		// The speaker queue changed.
		this.onHand = () => {};
		// A member whose card this page held raised their hand: (id, since when).
		this.onRaise = () => {};
		// The owner, member `id`, lowered this person's hand: (id).
		this.onLowered = () => {};
		// The topic held changed.
		this.onTopic = () => {};
		// Catching up on polls: what a card to member (id) asks about, the box that answers
		// about a poll (or null), a member's questions (id, polls), and its answers (id, poll).
		this.askPolls = () => [];
		this.pollAnswer = () => null;
		this.onAskPolls = () => {};
		this.onPollAnswer = () => {};
	}

	// A new membership: nothing known about anyone yet, and nothing left to send.
	begin(room, me) {
		this.room = room;
		this.me = me;
		this.members.clear();
		this.pending.clear();
		this.asking = null;
	}

	// The roster from a welcome, the first of a membership or a resume (`members` are the
	// others, {id, pub, away}): this page's card to everyone present, who may have missed it.
	// After a resume, whose boxes this page may have missed, everyone present is stale.
	welcomed(members, resumed = false) {
		const now = this.clock();
		const ids = new Set(members.map((member) => member.id));
		for (const id of [...this.members.keys()]) if (!ids.has(id)) this.members.delete(id);
		for (const member of members) {
			const held = this.members.get(member.id);
			if (held && held.pub === member.pub) {
				held.away = !!member.away;
				held.since = now;
				held.tries = 0;
				if (resumed && !held.away && !noSignals()) held.stale = true;
			} else {
				this.add(member, now);
			}
			if (!member.away) this.give(member.id);
		}
		this.askAgain(now);
		this.flush();
	}

	add(member, now) {
		this.members.set(member.id, {id: member.id, pub: member.pub, away: !!member.away,
			person: '', proof: null, status: HERE, since: now, tries: 0, answeredAt: -Infinity, owed: false,
			topicAnsweredAt: -Infinity, topicOwed: false, stale: false, held: false, hand: null,
			mark: null});
	}

	// A member joined: it gets this page's card (and sends its own to everyone).
	joined(member) {
		if (member.id === this.me) return;
		this.add(member, this.clock());
		this.give(member.id);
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
		if (newer(member.mark, this.topics.mark)) this.askAgain(member.since);
		this.give(id);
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
		for (const member of this.members.values()) if (!member.away) this.give(member.id);
	}

	raiseHand() {
		if (this.hand || noSignals()) return;
		this.raises = nextRaise(this.raises);
		this.hand = {n: this.raises, at: this.clock()};
		this.handChanged();
	}

	// This person's own hand goes down.
	lowerOwn() {
		if (!this.hand) return;
		this.hand = null;
		this.handChanged();
	}

	handChanged() {
		this.statusDue = true;
		this.sendStatus(this.clock());
		this.onHand();
	}

	// The owner's Lower of member `id`'s hand: their page lowers it and tells everyone.
	lowerHand(id) {
		const member = this.members.get(id);
		if (member && member.hand) this.give(id, {lower: member.hand.n});
	}

	// The speaker queue: [{id, n, at}], longest wait first, this page's own hand included.
	queueOf() {
		const entries = [...this.members.values()].filter((member) => member.hand)
			.map(({id, hand}) => ({id, n: hand.n, at: hand.at}));
		if (this.hand) entries.push({id: this.me, n: this.hand.n, at: this.hand.at});
		return orderQueue(entries);
	}

	get topic() {
		return this.topics.topic;
	}

	// This person, called `name`, wrote `text` as the topic; '' removes it. Whether it changed
	// anything.
	saveTopic(text, name) {
		const clean = cleanTopic(text);
		if (noSignals() || clean === (this.topic ? this.topic.text : '')) return false;
		this.topics.save(clean, this.me, name);
		for (const member of this.members.values()) {
			if (!member.away) this.post(member.id, 'topic');
		}
		this.onTopic();
		return true;
	}

	// Member `id` is called `name` now: the topic they wrote is passed on under it.
	renamed(id, name) {
		if (this.topic && this.topic.by === id) this.topic.name = name;
	}

	// This page's `kex` changed: what the stale sent under the new one can open now.
	kexChanged() {
		const now = this.clock();
		for (const member of this.members.values()) {
			if (!member.stale || member.away) continue;
			member.since = now;
			member.tries = 0;
			this.give(member.id, {want: true});
		}
	}

	// A box of theirs was lost on us: they are asked as one whose card is missing is.
	stale(member) {
		if (member.stale || noSignals()) return;
		member.stale = true;
		member.since = this.clock();
		member.tries = 0;
	}

	// A topic whose asking ran out is asked for again.
	askAgain(now) {
		if (!this.asking || this.asking.tries < ASK_TRIES) return;
		this.asking.tries = 0;
		this.asking.due = now + TOPIC_WAIT_MS;
	}

	// Sends member `id` this page's card, asking for theirs (`want`), the topic (`wantTopic`),
	// or lowering their hand (`lower`); one already waiting to go takes those on.
	give(id, flags = {}) {
		this.post(id, 'card', flags);
	}

	// Sends member `id` this page's card with `fields` added: a report, or the answer to one
	// (reports.js). Each waits by itself, so one never takes another's place.
	tell(id, fields) {
		this.post(id, 'card', {fields}, JSON.stringify(fields));
	}

	post(id, kind, flags = {}, part = flags.poll) {
		const key = part ? `${kind}:${id}:${part}` : `${kind}:${id}`;
		const entry = this.pending.get(key) || {id, kind, queued: false};
		for (const [flag, value] of Object.entries(flags)) if (value) entry[flag] = value;
		this.pending.set(key, entry);
		if (!entry.queued) this.step(key, entry);
	}

	// What pacing, or a connection down, held goes now if it may.
	flush() {
		for (const [key, entry] of this.pending) if (!entry.queued) this.step(key, entry);
	}

	// Seals one waiting box and sends it, in the queue's order. A box past what the server
	// takes is never sent.
	step(key, entry) {
		const room = this.room, me = this.me;
		entry.queued = true;
		this.queue(async () => {
			entry.queued = false;
			if (this.pending.get(key) !== entry || room !== this.room || me !== this.me) return;
			const member = this.members.get(entry.id);
			// One away gets a card on its return.
			if (!member || member.away) {
				this.pending.delete(key);
				return;
			}
			// A page that waits for the password sends nothing.
			if (this.env.waiting) {
				this.pending.delete(key);
				return;
			}
			if (this.env.connected === false) return;
			const now = this.clock();
			this.sends = this.sends.filter((at) => at > now - 1000);
			if (this.sends.length >= MOST_A_SECOND) return;
			this.sends.push(now);
			this.pending.delete(key);
			const payload = entry.kind === 'topic' ? this.topicBox()
				: entry.kind === 'poll' ? this.pollAnswer(entry.poll) : await this.card(entry);
			// The wait may have begun meanwhile.
			if (!payload || this.env.waiting) return;
			const box = await sealCard(this.env.identity, member.pub, room, me, entry.id,
				this.env.kex, payload);
			if (!this.env.waiting && box.length <= MAX_CARD_BOX_LENGTH) {
				this.env.send({type: 'card', to: entry.id, box});
			}
		});
	}

	// The status a box says: one typed under a password is not said without one.
	get sharedStatus() {
		return this.statusPrivate && sameBytes(this.env.kex, OPEN_KEX) ? HERE : this.status;
	}

	async card({id, want, wantTopic, lower, fields}) {
		const card = await makeCard(this.env.person, this.room, this.me, this.env.identity.pub,
			!!want);
		// Before the padding, so a page that waits sends a box as long as any other.
		const {era} = this.env;
		if (era !== undefined) card.era = era;
		if (wantTopic) card.wantTopic = true;
		const polls = noExtras() ? [] : this.askPolls(id);
		if (polls.length) card.askPolls = polls;
		if (this.sharedStatus !== HERE) card.status = this.sharedStatus;
		if (fields) Object.assign(card, fields);
		if (noSignals()) return card;
		if (this.hand) {
			const ms = Math.min(MAX_HAND, Math.max(0, Math.round(this.clock() - this.hand.at)));
			card.hand = {n: this.hand.n, ms};
		}
		if (this.topic) card.mark = this.topics.mark;
		if (lower) card.lower = lower;
		card.pad = cardPad(card);
		return card;
	}

	// `status` is there since a page from before the topic reads a card without one as Here.
	topicBox() {
		const box = {};
		if (this.sharedStatus !== HERE) box.status = this.sharedStatus;
		box.topic = {...this.topic};
		const pad = topicPad(box);
		if (pad !== undefined) box.pad = pad;
		return box;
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
			if (this.members.get(sender.id) !== member) return;
			if (!card) {
				this.stale(member);
				return;
			}
			// An answer about a poll says nothing of who sent it: no status, hand, or topic.
			if (card.poll !== undefined) {
				if (!noExtras()) this.onPollAnswer(member.id, card.poll);
				return;
			}
			const person = await readCard(card, room, sender.id, sender.pub);
			if (this.members.get(sender.id) !== member) return;
			if (person) {
				const proof = {kex, named: typeof card.era === 'string' ? card.era : null, held};
				// A card from before never takes proof away.
				if (this.proves(proof) || !this.proves(member.proof)) member.proof = proof;
			}
			if (person && person !== member.person) {
				member.person = person;
				this.onChange(sender.id, person);
			}
			const status = cleanStatus(card.status);
			if (status !== member.status) {
				member.status = status;
				this.onStatus(sender.id, status);
			}
			if (Number.isInteger(card.report)) this.onReport(sender.id, card.report, card.why);
			if (Number.isInteger(card.heard)) this.onHeard(sender.id, card.heard, card.why);
			const now = this.clock();
			if (!noSignals()) this.signals(member, card, now);
			if (Array.isArray(card.askPolls) && !noExtras()) {
				this.onAskPolls(member.id,
					card.askPolls.filter((poll) => typeof poll === 'string'));
			}
			if (card.want === true) this.answer(member, now);
			if (card.wantTopic === true && !noSignals()) this.answerTopic(member, now);
		});
	}

	// What a box says of the hand and the topic.
	signals(member, card, now) {
		if (card.topic !== undefined) {
			const topic = readTopic(card.topic);
			if (topic && this.topics.offer(topic)) this.onTopic();
		}
		// Only a card says anything of its sender's hand and mark.
		if (typeof card.pub !== 'string') return;
		const wasStale = member.stale;
		member.stale = false;
		this.heardHand(member, readHand(card.hand), now);
		this.heardMark(member, readMark(card.mark), wasStale, now);
		const lower = readLower(card.lower);
		if (lower === null || member.id !== this.env.owner) return;
		if (this.hand && this.hand.n === lower) {
			this.lowerOwn();
			this.onLowered(member.id);
		} else {
			// Theirs is out of date: this card puts it right.
			this.answer(member, now);
		}
	}

	heardHand(member, hand, now) {
		const known = member.held, was = member.hand;
		member.held = true;
		if (hand && was && was.n === hand.n) return;
		if (!hand && !was) return;
		// The first start worked out for a raise is kept, so a resent card never moves it.
		member.hand = hand ? {n: hand.n, at: now - hand.ms} : null;
		if (hand && known) this.onRaise(member.id, member.hand.at);
		this.onHand();
	}

	heardMark(member, mark, wasStale, now) {
		member.mark = mark;
		if (!mark) return;
		this.topics.see(mark[0]);
		if (!newer(mark, this.topics.mark)) return;
		if (!this.asking || newer(mark, this.asking.mark)) {
			this.asking = {mark, due: now + (wasStale ? 0 : TOPIC_WAIT_MS), tries: 0, last: 0};
		} else if (wasStale) {
			// We missed it: no wait, and asking that ran out starts again.
			if (this.asking.tries >= ASK_TRIES) this.asking.tries = 0;
			if (!this.asking.tries) this.asking.due = Math.min(this.asking.due, now);
		}
	}

	// A card for one that asked, at most once every ANSWER_MS; one the limit blocks goes when
	// it is up.
	answer(member, now) {
		member.owed = now - member.answeredAt < ANSWER_MS;
		if (member.owed) return;
		member.answeredAt = now;
		this.give(member.id);
	}

	// The topic box, with a limit of its own, so a card answered without one does not hold up
	// the first.
	answerTopic(member, now) {
		if (!this.topic) return;
		member.topicOwed = now - member.topicAnsweredAt < ANSWER_MS;
		if (member.topicOwed) return;
		member.topicAnsweredAt = now;
		this.post(member.id, 'topic');
	}

	// Asks the next holder of the newest mark for its topic.
	askTopic(now) {
		const asking = this.asking;
		if (!asking) return;
		if (!newer(asking.mark, this.topics.mark)) {
			this.asking = null;
			return;
		}
		if (asking.tries >= ASK_TRIES || now < asking.due) return;
		const present = [...this.members.values()].filter((member) => !member.away && member.mark)
			.sort((a, b) => a.id - b.id);
		const holders = present.filter((member) => !newer(asking.mark, member.mark)
			&& !newer(member.mark, asking.mark));
		if (!holders.length) {
			// Its holders are gone: the newest someone here holds, if it is still news.
			let best = null;
			for (const {mark} of present) if (newer(mark, best)) best = mark;
			if (newer(best, this.topics.mark)) {
				this.asking = {mark: best, due: now, tries: 0, last: 0};
			}
			return;
		}
		const next = holders.find((member) => member.id > asking.last) || holders[0];
		asking.tries++;
		asking.last = next.id;
		asking.due = now + ASK_MS;
		this.give(next.id, {want: true, wantTopic: true});
	}

	// Each tick while connected: what is owed is sent, and a present member whose card is still
	// missing, or stale, is asked again.
	tick(now) {
		this.sendStatus(now);
		for (const member of this.members.values()) {
			if (member.away) continue;
			if (member.owed) this.answer(member, now);
			if (member.topicOwed) this.answerTopic(member, now);
			if ((member.person && !member.stale && !this.lacksProof(member.id))
				|| member.tries >= ASK_TRIES) continue;
			if (now - member.since < ASK_MS * (member.tries + 1)) continue;
			member.tries++;
			this.give(member.id, {want: true});
		}
		this.askTopic(now);
		this.flush();
	}
}
