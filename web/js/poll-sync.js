// Catching up on polls: what a page that may have missed something asks about, whom it answers
// and how often, which answers count, which polls it holds meanwhile, and whether one closed
// while it was away. It holds no polls, keys, or sockets: the room's events go in, and `ask`
// and `tick` say what to send. Times are Date.now's.
//
// - Asking. After a welcome a page asks about its newest ASKED polls, in the cards it sends the
//   members present: every card to one of them in the next CATCH_UP_MS lists the polls it has
//   not answered, at most once every ASK_AGAIN_MS. Someone away at that welcome is asked once,
//   when back, with a window of their own. Nobody else gets a later window, so a page that
//   never left asks no one.
// - Answers. A page answers one member at most once every ANSWER_MS, and after ANSWERS of them
//   once every LATER_MS, until that member joins anew or comes back from away.
// - Taking them. Only from a member asked, about a poll asked about, inside that window. The
//   creator's word on whether it closed counts alone; with none, any one member's does.
// - Holding. A poll asked about at a welcome takes no vote here until its creator says it is
//   open, or the window ends. With nobody to ask, none is held. A creator catching up on a poll
//   answers once done, if that is within CREATOR_MS of the ask, and otherwise not at all.

export const CATCH_UP_MS = 10000, ASK_AGAIN_MS = 3000, ASKED = 3;
export const ANSWER_MS = 2000, LATER_MS = 60000, ANSWERS = 3;
export const CREATOR_MS = 9000;

export class PollSync {
	// `env`: {isCreator(member, poll), has(poll), mine(poll), closed(poll)}: whether that member
	// wrote the poll, and of this page's own messages, whether it holds the poll, wrote it, and
	// has it closed.
	constructor(env) {
		this.env = env;
		this.reset();
	}

	reset() {
		// When this page's own catching up ends, and whether it has been decided.
		this.end = -Infinity;
		this.decided = true;
		this.polls = [];
		// The members away at the last welcome, and whether anyone was there to ask.
		this.away = new Set();
		this.anyone = false;
		// member -> {end, main, asked, askedAt, answered}
		this.windows = new Map();
		// poll -> (member -> {closed, creator}): what they say, and whether they wrote it.
		this.words = new Map();
		// member -> {count, at, want}: what this page owes them.
		this.turns = new Map();
		// {to, poll, due}: answers a creator gives once it has caught up.
		this.later = [];
	}

	// A welcome: `polls` the newest poll ids not let go of, `present` and `away` the others.
	welcomed(now, {polls, present, away}) {
		this.end = now + CATCH_UP_MS;
		this.decided = false;
		this.polls = polls.slice(0, ASKED);
		this.away = new Set(away);
		this.anyone = present.length > 0;
		this.words = new Map(this.polls.map((poll) => [poll, new Map()]));
		this.windows.clear();
		if (this.polls.length) for (const id of present) this.open(id, this.end, true);
	}

	open(id, end, main) {
		this.windows.set(id, {end, main, asked: false, askedAt: -Infinity, answered: new Set()});
	}

	// Member `id` is back from away: what this page owes them counts afresh, and one away at
	// the last welcome is asked now.
	back(id, now) {
		this.turns.delete(id);
		if (this.away.delete(id) && this.polls.length) this.open(id, now + CATCH_UP_MS, false);
	}

	// Member `id` joined, or left for good.
	forget(id) {
		this.turns.delete(id);
		this.windows.delete(id);
		this.away.delete(id);
		this.later = this.later.filter((each) => each.to !== id);
	}

	// What a card to member `id` asks about now.
	ask(id, now) {
		const window = this.windows.get(id);
		if (!window || now >= window.end || now - window.askedAt < ASK_AGAIN_MS) return [];
		const polls = this.polls.filter((poll) => !window.answered.has(poll));
		if (polls.length) {
			window.asked = true;
			window.askedAt = now;
		}
		return polls;
	}

	// Whether member `from`'s answer about `poll`, saying whether it closed, is taken.
	answer(from, poll, closed, now) {
		const window = this.windows.get(from);
		if (!window || !window.asked || now >= window.end || !this.words.has(poll)) return false;
		window.answered.add(poll);
		// Noted now: one who leaves is no longer known by their member id.
		this.words.get(poll).set(from, {closed, creator: this.env.isCreator(from, poll)});
		return true;
	}

	// A card arrived: an answer before it may turn out to be the creator's.
	known() {
		for (const [poll, words] of this.words) {
			for (const [from, word] of words) {
				if (!word.creator) word.creator = this.env.isCreator(from, poll);
			}
		}
	}

	catchingUp(now) {
		return now < this.end;
	}

	// Whether `poll` takes no vote here yet.
	held(poll, now) {
		if (now >= this.end || !this.anyone || !this.words.has(poll)) return false;
		return ![...this.words.get(poll).values()].some((word) => word.creator && !word.closed);
	}

	// Member `from` asks about `polls`.
	asked(from, polls, now) {
		for (const poll of polls.slice(0, ASKED)) {
			if (!this.env.has(poll)) continue;
			if (this.env.mine(poll) && !this.env.closed(poll) && this.held(poll, now)) {
				if (this.end - now <= CREATOR_MS) this.later.push({to: from, poll, due: this.end});
			} else {
				this.owe(from, poll);
			}
		}
	}

	owe(to, poll) {
		let turn = this.turns.get(to);
		if (!turn) this.turns.set(to, turn = {count: 0, at: -Infinity, want: new Set()});
		turn.want.add(poll);
	}

	// The creator's word on whether `poll` closed, or else anyone's among `said`.
	verdict(poll, said) {
		const creator = [...this.words.get(poll).values()].find((word) => word.creator);
		return creator ? creator.closed : said.some((word) => word.closed);
	}

	// {answers: [{to, poll}], closes: [poll], ended}: what to send now, the polls found closed,
	// and whether a window of this page's ended.
	tick(now) {
		const answers = [], closes = [];
		let ended = false;
		for (const {to, poll, due} of this.later) if (now >= due) this.owe(to, poll);
		this.later = this.later.filter((each) => now < each.due);
		for (const [to, turn] of this.turns) {
			const wait = turn.count < ANSWERS ? ANSWER_MS : LATER_MS;
			if (!turn.want.size || now - turn.at < wait) continue;
			for (const poll of turn.want) answers.push({to, poll});
			turn.want.clear();
			turn.count++;
			turn.at = now;
		}
		if (!this.decided && now >= this.end) {
			this.decided = true;
			ended = true;
			for (const poll of this.polls) {
				if (this.verdict(poll, [...this.words.get(poll).values()])) closes.push(poll);
			}
		}
		for (const [id, window] of this.windows) {
			if (now < window.end) continue;
			this.windows.delete(id);
			if (window.main) continue;
			for (const poll of window.answered) {
				if (this.verdict(poll, [this.words.get(poll).get(id)])) closes.push(poll);
			}
		}
		return {answers, closes, ended};
	}
}
