// Reporting someone to the room's owner: for breaking the room rules (RULES), or for child
// sexual abuse material (CHILD), which the person is also shown how to report to the
// authorities (report-words.js; Sloan, 2027-01-02).
//
// A report goes to the owner alone, as fields of this page's card sealed for them (cards.js:
// `report`, the member reported, and `why` with CHILD). The server passes the box along unread,
// so the site never learns of a report, and nothing of one is kept or made public. The owner's
// page answers with a card that says `heard`, and `why` as it took it. Until it does, the report
// is sent again every RETRY_MS, TRIES times in all, and then given up: a card can be lost to a
// password changed at that moment or to a dropped socket, and an older page never answers. A
// report that waits while the room changes hands goes to the new owner.
//
// The owner's page tells the owner once for each reporter, person, and graver reason
// (`received`), and marks the person in People (`by`, `worst`), where the owner can kick them.
// Nobody stands over the owner, so there is no one to report them to (`state` says 'owner'): the
// page shows how to reach the authorities, and tells nobody in the room.

export const RETRY_MS = 3000, TRIES = 3;
// What a report is about, the graver the higher. A person who reported someone for the one can
// still report them for a graver one.
export const RULES = 0, CHILD = 1;
const reason = (why) => (why === CHILD ? CHILD : RULES);

export class Reports {
	// `env`: {owner, has, name, send, clock?}. `owner()` is the room's owner now (a member ID, or
	// 0 for none), `has(id)` whether member `id` is in the room, `name(id)` their name,
	// `send(to, fields)` gives member `to` this page's card with `fields` added, and `clock`
	// gives the time in milliseconds (performance.now unless a test gives another).
	constructor(env) {
		this.env = env;
		this.clock = env.clock || (() => performance.now());
		this.me = 0;
		// Whom this person reported: member -> {owner, why, at, tries, heard, failed}.
		this.made = new Map();
		// What this page was told while it owned the room: member reported -> (reporter ->
		// {name, why}: the name they had then, and the gravest reason they gave).
		this.told = new Map();
		// A report of this person's was heard by the owner (member, true) or given up (member,
		// false).
		this.onAnswer = () => {};
	}

	// A new membership: nothing reported yet, by anyone.
	begin(me) {
		this.me = me;
		this.made.clear();
		this.told.clear();
	}

	// Where this person's report of member `id` for `why` stands: 'owner' while `id` owns the
	// room, '' with none that grave made to the owner there is now, 'sending', 'told', or
	// 'failed'.
	state(id, why = RULES) {
		const owner = this.env.owner();
		if (id === owner) return 'owner';
		const made = this.made.get(id);
		if (!made || made.why < reason(why)) return '';
		if (made.heard) return made.owner === owner ? 'told' : '';
		return made.failed ? 'failed' : 'sending';
	}

	// Whether this person can report member `id` for `why` now: someone else, to an owner who is
	// neither of them, and nothing the owner already knows of.
	can(id, why = RULES) {
		const owner = this.env.owner();
		return !!owner && owner !== this.me && id !== this.me && id !== owner && this.env.has(id)
			&& ['', 'failed'].includes(this.state(id, why));
	}

	// What a card that reports member `id` for `why` says.
	fields(id, why) {
		return why === CHILD ? {report: id, why} : {report: id};
	}

	// Reports member `id` to the room's owner for `why`. False where `can` says no.
	report(id, why = RULES) {
		why = reason(why);
		if (!this.can(id, why)) return false;
		const owner = this.env.owner();
		this.made.set(id, {owner, why, at: this.clock(), tries: 1, heard: false, failed: false});
		this.env.send(owner, this.fields(id, why));
		return true;
	}

	// A card from member `from` says it heard this person's report of member `about`, for `why`.
	// One that comes after the report was given up still counts. One for a lesser reason than
	// the report now has answers an earlier card, and says nothing of this one.
	heard(from, about, why) {
		const made = this.made.get(about);
		if (!made || made.heard || made.owner !== from || reason(why) < made.why) return;
		made.heard = true;
		made.failed = false;
		this.onAnswer(about, true);
	}

	// A card from member `from` reports member `about` to this page, for `why`. While this page
	// owns the room it answers every one, and returns whether this one is news for the owner: a
	// first report of that person by that member, or a graver one.
	received(from, about, why) {
		if (this.env.owner() !== this.me || !Number.isInteger(about) || about === this.me
			|| about === from || !this.env.has(about) || !this.env.has(from)) return false;
		why = reason(why);
		this.env.send(from, why === CHILD ? {heard: about, why} : {heard: about});
		let by = this.told.get(about);
		if (!by) this.told.set(about, by = new Map());
		const before = by.get(from);
		by.set(from, {name: this.env.name(from), why: Math.max(why, before ? before.why : RULES)});
		return !before || why > before.why;
	}

	// The names of those who reported member `id` to this page, while it owns the room: the name
	// each has now, or had when they left.
	by(id) {
		if (this.env.owner() !== this.me) return [];
		return [...(this.told.get(id) || [])].map(([from, {name}]) =>
			(this.env.has(from) ? this.env.name(from) : name));
	}

	// The gravest reason anyone gave this page for reporting member `id`.
	worst(id) {
		return Math.max(RULES, ...[...(this.told.get(id) || new Map()).values()].map(({why}) => why));
	}

	// Member `id` left the room: a report of them has nobody to be about. What they reported
	// stays with the owner.
	left(id) {
		this.made.delete(id);
		this.told.delete(id);
	}

	// With the room's upkeep, while connected: a report not heard yet is sent again, or to the
	// new owner, and given up after TRIES.
	tick(now = this.clock()) {
		const owner = this.env.owner();
		for (const [id, made] of this.made) {
			if (made.heard || made.failed) continue;
			if (made.owner !== owner) {
				// The room changed hands. There is nobody to tell where this person, or the one
				// reported, owns it now.
				if (!owner || owner === this.me || owner === id) {
					this.made.delete(id);
					continue;
				}
				Object.assign(made, {owner, at: now, tries: 1});
			} else if (now - made.at < RETRY_MS) {
				continue;
			} else if (made.tries >= TRIES) {
				made.failed = true;
				this.onAnswer(id, false);
				continue;
			} else {
				made.tries++;
				made.at = now;
			}
			this.env.send(owner, this.fields(id, made.why));
		}
	}
}
