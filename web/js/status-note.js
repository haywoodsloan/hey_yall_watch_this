// The wait before a status is posted as a chat note: it must stay NOTE_WAIT_MS, so of a quick
// run only the last is posted, and a run that ends where it began posts nothing. No timers
// here: the room's upkeep tick asks (`tick`), so a hidden page posts too.

export const NOTE_WAIT_MS = 3000;

export class StatusNote {
	constructor() {
		this.clear();
	}

	clear() {
		// The status the run began at, null while no note waits.
		this.from = null;
		this.status = null;
		this.due = 0;
	}

	// The status went from `from` to `to` at `now`; `post` is whether this change posts a note.
	// One that does not cancels the note waiting.
	change(from, to, now, post) {
		if (!post) return this.clear();
		if (this.from === null) this.from = from;
		if (to === this.from) return this.clear();
		this.status = to;
		this.due = now + NOTE_WAIT_MS;
	}

	// The status to post now, or null: only once it is due and chat can send (`ready`).
	tick(now, ready) {
		if (this.from === null || now < this.due || !ready) return null;
		const status = this.status;
		this.clear();
		return status;
	}
}
