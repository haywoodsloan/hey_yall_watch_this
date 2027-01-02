// When a page sends what it has, asks for what it lacks, and checks that it holds the room's
// keys, for the marks on shared screens (marks.js). It holds no marks, keys, or sockets: the
// room's events go in, and each `tick(now, facts)` returns what to send. `facts` is
// {connected, keysReady, owner, share}, `share` being the part (0 to 1) of the page's marks
// allowance left.
//
// - Catching up. A page that joins asks everyone for what they have, and each answers that
//   page alone (`have`). One that resumes first sends what it has, then asks, since what it
//   sent while away was lost and so was what the others sent. A page answers one member at
//   most once every ANSWER_MS, and after ANSWERS of them once every LATER_MS; a question that
//   waits is never dropped, so a page that keeps asking cannot use up others' allowances.
// - The key check. A page away while the room's keys changed never gets the new ones by
//   itself. A resumed page asks the owner for them (`key`), and so does one that has held a box
//   for HELD_MS without its key. The check stays open until the owner answers, asked again
//   RETRY_MS later, and after TRIES that brought no new key every SLOW_MS, so boxes that will
//   never open cost next to nothing. A resume's ask goes at once whatever the count says.
// - Replay. `accept` takes each sender's boxes only in rising order, and only those made since
//   this page joined (`top`, the highest member id their sender had known).
// - A screen with no word from its sharer is asked about, a few times.

export const ANSWER_MS = 2000, LATER_MS = 30000, ANSWERS = 3;
export const HELD_MS = 2000, RETRY_MS = 6000, SLOW_MS = 60000, TRIES = 3;
export const HANDOVER_MS = 2000, SENDER_MS = 30000;
export const SCREEN_MS = 5000, SCREEN_ASKS = 3;

export class MarksSync {
	constructor() {
		this.reset();
	}

	reset() {
		this.me = 0;
		this.owner = 0;
		this.supported = false;
		this.awaitingJoinAsk = false;
		// The open key check: {resume, since, pending (what it has, still to send)}.
		this.check = null;
		this.forced = false;
		// Whether what this page has is to go again.
		this.again = false;
		// Asks that brought no new key, and when the last went.
		this.tries = 0;
		this.lastKey = -Infinity;
		// When the oldest box still held arrived, or null.
		this.heldSince = null;
		// Members to ask for a box that never opened, and when each was last asked.
		this.gaveUpOn = new Set();
		this.askedSender = new Map();
		// member id -> {count, last, pending, linesOwed}: the answers it was given.
		this.answers = new Map();
		// sharer id -> {since, heard, clears, newer, asks, last}.
		this.screens = new Map();
		// member id -> the number of the last box accepted from it.
		this.numbers = new Map();
		this.away = new Set();
		this.now = 0;
	}

	// A welcome. `screens` are the sharers (not this page) whose screens are on.
	welcomed(now, {me, resumed, supported, members = [], screens = []}) {
		if (!resumed) {
			this.reset();
			this.me = me;
			this.awaitingJoinAsk = true;
		}
		this.now = now;
		this.me = me;
		this.supported = supported;
		this.away = new Set(members.filter((member) => member.away).map((member) => member.id));
		const on = new Set(screens);
		for (const sharer of this.screens.keys()) if (!on.has(sharer)) this.screens.delete(sharer);
		for (const sharer of on) {
			const screen = this.screens.get(sharer);
			if (screen) Object.assign(screen, {asks: 0, since: now});
			else this.screen(now, sharer, true);
		}
		if (resumed) {
			this.check = {resume: true, since: now, pending: true};
			this.forced = true;
		}
	}

	keyAnswered(isNew) {
		const check = this.check;
		if (isNew) this.tries = 0;
		if (!check) return;
		this.check = null;
		this.forced = false;
		// What it has goes now if it still waited, and again if a key it lacked came.
		if (check.pending || isNew) this.again = true;
	}

	ownerIs(id) {
		if (id === this.owner) return;
		const was = this.owner;
		this.owner = id;
		if (was && this.check && id !== this.me) this.forced = true;
	}

	held(now) {
		if (this.heldSince === null) this.heldSince = now;
	}

	// No box is held any more.
	cleared() {
		this.heldSince = null;
	}

	// A box from `from` waited too long for its key, or was pushed out.
	gaveUp(from) {
		this.gaveUpOn.add(from);
	}

	asked(from) {
		const answer = this.answers.get(from) || {count: 0, last: -Infinity};
		answer.pending = true;
		this.answers.set(from, answer);
	}

	screen(now, sharer, on) {
		if (!on) {
			this.screens.delete(sharer);
			return;
		}
		if (sharer === this.me) return;
		this.screens.set(sharer, {since: now, heard: false, clears: -1, newer: -1, asks: 0,
			last: -Infinity});
	}

	// The sharer's own word on its screen, with its count of clears.
	sharerSpoke(sharer, clears) {
		const screen = this.screens.get(sharer);
		if (!screen) return;
		screen.heard = true;
		screen.clears = clears;
	}

	// A mark on a screen carries a count of clears the sharer has not said yet.
	newerCount(now, sharer, clears) {
		const screen = this.screens.get(sharer);
		if (!screen || clears <= screen.clears || clears <= screen.newer) return;
		if (screen.heard && screen.newer <= screen.clears) screen.since = now;
		screen.newer = clears;
	}

	joined(id) {
		this.answers.delete(id);
		this.away.delete(id);
	}

	left(id) {
		this.answers.delete(id);
		this.away.delete(id);
		this.numbers.delete(id);
		this.screens.delete(id);
		this.gaveUpOn.delete(id);
		this.askedSender.delete(id);
	}

	awayIs(now, id, away) {
		if (away) {
			this.away.add(id);
			return;
		}
		if (!this.away.delete(id)) return;
		this.answers.delete(id);
		const screen = this.screens.get(id);
		if (screen) Object.assign(screen, {asks: 0, since: now});
	}

	// The server refused these asks ({to}), so they are not counted.
	refused(asks) {
		for (const {to} of asks) {
			const screen = this.screens.get(to);
			if (screen && screen.asks) {
				screen.asks--;
				screen.last = -Infinity;
			}
			this.askedSender.delete(to);
		}
	}

	// Whether box `n` from `from`, which knew members up to `top`, is new to this page.
	accept(from, n, top) {
		if (!Number.isInteger(n) || !Number.isInteger(top) || top < this.me) return false;
		if (n <= (this.numbers.get(from) ?? 0)) return false;
		this.numbers.set(from, n);
		return true;
	}

	tick(now, facts) {
		this.now = now;
		this.ownerIs(facts.owner);
		const actions = [];
		if (!facts.connected) return actions;
		this.tickKeys(now, facts, actions);
		if (!this.supported || !facts.keysReady) {
			this.again = false;
			return actions;
		}
		const check = this.check;
		if (check && check.pending && now - check.since >= HANDOVER_MS) {
			check.pending = false;
			this.again = true;
			// A resumed owner has nobody left to hear from.
			if (this.owner === this.me) this.check = null;
		}
		if (this.again) {
			this.again = false;
			actions.push({type: 'have', lines: true}, {type: 'ask'});
		}
		if (this.awaitingJoinAsk) {
			this.awaitingJoinAsk = false;
			actions.push({type: 'ask'});
		}
		this.tickAnswers(now, facts, actions);
		this.tickAsks(now, actions);
		return actions;
	}

	tickKeys(now, facts, actions) {
		if (this.owner === this.me) {
			this.forced = false;
			// Its own boxes open nothing: a resumed owner only waits for the handover.
			if (this.check && !this.check.pending) this.check = null;
			return;
		}
		if (!this.owner) return;
		if (!this.check && this.heldSince !== null && now - this.heldSince >= HELD_MS) {
			this.check = {resume: false, since: now, pending: false};
		}
		if (!this.check) return;
		if (!this.forced && now - this.lastKey < (this.tries >= TRIES ? SLOW_MS : RETRY_MS)) return;
		this.forced = false;
		this.lastKey = now;
		this.tries++;
		actions.push({type: 'key'});
	}

	tickAnswers(now, facts, actions) {
		for (const [to, answer] of this.answers) {
			if (this.away.has(to)) continue;
			if (answer.pending && now - answer.last >= (answer.count >= ANSWERS ? LATER_MS : ANSWER_MS)) {
				const lines = facts.share >= 1 / 4;
				answer.pending = false;
				answer.count++;
				answer.last = now;
				answer.linesOwed = !lines;
				actions.push({type: 'have', to, lines});
			} else if (answer.linesOwed && facts.share >= 1 / 4) {
				answer.linesOwed = false;
				actions.push({type: 'have', to, lines: 'only'});
			}
		}
	}

	tickAsks(now, actions) {
		for (const [sharer, screen] of this.screens) {
			const wanting = !screen.heard || screen.newer > screen.clears;
			if (!wanting || this.away.has(sharer) || screen.asks >= SCREEN_ASKS
				|| now - screen.since < SCREEN_MS || now - screen.last < SCREEN_MS) continue;
			screen.asks++;
			screen.last = now;
			actions.push({type: 'ask', to: sharer});
		}
		for (const from of this.gaveUpOn) {
			if (now - (this.askedSender.get(from) ?? -Infinity) < SENDER_MS) continue;
			this.gaveUpOn.delete(from);
			this.askedSender.set(from, now);
			actions.push({type: 'ask', to: from});
		}
	}
}
