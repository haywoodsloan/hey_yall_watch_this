// The marks on each shared screen as this page holds them (marks.js fills it, ui/marks-layer.js
// draws it). It takes checked values and a clock, and holds no keys or sockets.
//
// Screens are by their sharer's member id, whether or not a tile shows. Marks are drawn only
// once the sharer has said marks are on, and only those made at its count of clears: a mark
// with a lower count goes, and one with a higher waits for the sharer's word. Each person's
// marks on a screen are bounded, and what was cleared or has faded is remembered by number, so
// a box sent again never brings it back.

// The colors people's marks are drawn in, the same in every theme, each with a contrast of at
// least 8:1 with the dark edge and label text (`#0e1014`).
export const COLORS = ['#ffb020', '#3ddc84', '#5cc8ff', '#ff8fc7', '#fff176', '#b69cff',
	'#ff8a65', '#4de0d0', '#c6f06a', '#f5b8ff', '#8fb4ff', '#ffd3a6', '#a8f0c8', '#ff9d9d',
	'#d8d8e8', '#d9b36c'];
export const POINT_MS = 3000, STAY_MS = 5000, FADE_MS = 500, IDLE_LINE_MS = 30000;
export const MAX_LINES = 100, MAX_POINTS = 2000, LINE_POINTS = 200;
// Numbers of faded lines remembered for each person on a screen.
const MAX_FADED = 400;

const newPerson = () => ({lines: new Map(), point: null, pointTop: 0, cleared: 0,
	faded: new Set(), lastPoint: -Infinity, lastLine: -Infinity});

export class MarksBoard {
	constructor() {
		this.reset();
	}

	reset() {
		// sharer -> {on (null until the sharer says), clears, people: id -> person}
		this.screens = new Map();
		// member id -> the color index it was last seen with.
		this.colors = new Map();
	}

	screen(sharer) {
		let screen = this.screens.get(sharer);
		if (!screen) {
			screen = {on: null, clears: 0, people: new Map()};
			this.screens.set(sharer, screen);
		}
		return screen;
	}

	person(sharer, id) {
		const {people} = this.screen(sharer);
		let person = people.get(id);
		if (!person) {
			person = newPerson();
			people.set(id, person);
		}
		return person;
	}

	// Whether the sharer has said its screen takes marks.
	takes(sharer) {
		const screen = this.screens.get(sharer);
		return !!screen && screen.on === true;
	}

	// The sharer's count of clears, or 0 while it has said nothing.
	clearsOf(sharer) {
		const screen = this.screens.get(sharer);
		return screen ? screen.clears : 0;
	}

	// The sharer's own word on its screen: whether marks are on, and its count of clears.
	word(sharer, on, clears) {
		const screen = this.screen(sharer);
		screen.on = on;
		screen.clears = clears;
		for (const person of screen.people.values()) {
			for (const [number, line] of person.lines) {
				if (!on || line.clears < clears) person.lines.delete(number);
			}
			if (person.point && (!on || person.point.clears < clears)) person.point = null;
			// Marks off: no one is said to be writing.
			if (!on) person.lastPoint = person.lastLine = -Infinity;
		}
	}

	// The screen stopped: its marks and the sharer's word on it go.
	off(sharer) {
		this.screens.delete(sharer);
	}

	// Member `id` is gone: their screen, their marks, and their color.
	left(id) {
		this.screens.delete(id);
		for (const screen of this.screens.values()) screen.people.delete(id);
		this.colors.delete(id);
	}

	// Whether a mark at `clears` can still be of use.
	stale(sharer, clears) {
		const screen = this.screens.get(sharer);
		return !!screen && screen.on !== null && (clears < screen.clears
			|| (!screen.on && clears <= screen.clears));
	}

	point(sharer, from, {c, m, clears, u, v}, now) {
		const person = this.person(sharer, from);
		if (this.stale(sharer, clears) || m <= person.pointTop || m <= person.cleared) return false;
		person.pointTop = m;
		person.point = {m, c, clears, u, v, at: now};
		person.lastPoint = now;
		this.colors.set(from, c);
		return true;
	}

	// A piece of a line: `p` is its points from index `at`, `end` 'open', 'done', or 'more'.
	// True when it added points or ended the line.
	line(sharer, from, {c, m, clears, keep, at, p, end}, now) {
		const person = this.person(sharer, from);
		if (this.stale(sharer, clears) || m <= person.cleared || person.faded.has(m)) return false;
		let line = person.lines.get(m);
		if (!line) {
			if (at !== 0) return false;
			line = {m, c, clears, keep, points: [], end: 'open', endedAt: null, drawnAt: now};
			person.lines.set(m, line);
		}
		const held = line.points.length;
		// Points that would leave a gap are ignored.
		if (at > held) return false;
		const more = p.slice(held - at, LINE_POINTS - at);
		let changed = more.length > 0;
		if (more.length) {
			line.points.push(...more);
			line.drawnAt = now;
			person.lastLine = now;
		}
		if (line.end === 'open' && end !== 'open' && at + p.length >= line.points.length) {
			line.end = end;
			changed = true;
			if (end === 'done') this.finish(person, line, now);
		}
		// An older line told late says nothing of the color its person has now.
		if (m >= Math.max(...person.lines.keys())) this.colors.set(from, c);
		this.bound(person);
		return changed;
	}

	// A line ended at `when`: the pieces of the same drag before it end with it.
	finish(person, line, when) {
		const before = [...person.lines.values()].filter((each) => each.m < line.m)
			.sort((a, b) => b.m - a.m);
		line.end = 'done';
		line.endedAt = when;
		for (const piece of before) {
			if (piece.end !== 'more') break;
			piece.end = 'done';
			piece.endedAt = when;
		}
	}

	// Past a person's lines or points on a screen, their oldest line goes.
	bound(person) {
		let points = 0;
		for (const line of person.lines.values()) points += line.points.length;
		while (person.lines.size > MAX_LINES || points > MAX_POINTS) {
			const oldest = Math.min(...person.lines.keys());
			points -= person.lines.get(oldest).points.length;
			person.lines.delete(oldest);
			this.forget(person, oldest);
		}
	}

	forget(person, number) {
		person.faded.add(number);
		if (person.faded.size > MAX_FADED) person.faded.delete(person.faded.values().next().value);
	}

	// `from`'s marks on a screen go, up to number `upto`.
	clear(sharer, from, upto) {
		const person = this.person(sharer, from);
		person.cleared = Math.max(person.cleared, upto);
		for (const number of person.lines.keys()) {
			if (number <= person.cleared) person.lines.delete(number);
		}
		if (person.point && person.point.m <= person.cleared) person.point = null;
	}

	// What `from` says it has: for each screen [sharer, cleared up to, the line it draws now].
	// Lines of its that this page holds as unfinished end, but that one and the pieces before
	// it in the same drag.
	state(from, c, screens, now) {
		this.colors.set(from, c);
		const drawing = new Map();
		for (const [sharer, cleared, line] of screens) {
			if (cleared > 0) this.clear(sharer, from, cleared);
			drawing.set(sharer, line);
		}
		for (const [sharer, screen] of this.screens) {
			const person = screen.people.get(from);
			if (!person) continue;
			const current = drawing.get(sharer) || 0;
			const lines = [...person.lines.values()].sort((a, b) => a.m - b.m);
			const at = lines.findIndex((line) => line.m === current);
			const kept = new Set();
			if (at >= 0) {
				kept.add(current);
				for (let i = at - 1; i >= 0 && lines[i].end === 'more'; i--) kept.add(lines[i].m);
			}
			for (const line of lines) {
				if (line.end !== 'done' && !kept.has(line.m) && line.m < (current || Infinity)) {
					this.finish(person, line, now);
				}
			}
		}
	}

	// Ends lines that waited too long for a point, and drops what has had its time.
	prune(now) {
		for (const screen of this.screens.values()) {
			for (const person of screen.people.values()) {
				if (person.point && now - person.point.at >= POINT_MS) person.point = null;
				const lines = [...person.lines.values()].sort((a, b) => a.m - b.m);
				for (let i = 0; i < lines.length; i++) {
					const line = lines[i];
					// The last piece of a drag, still waiting for points or for the next piece.
					const waits = line.end === 'open' || (line.end === 'more' && i === lines.length - 1);
					if (waits && now - line.drawnAt >= IDLE_LINE_MS) {
						this.finish(person, line, line.drawnAt + IDLE_LINE_MS);
					}
				}
				for (const line of lines) {
					if (line.end === 'done' && !line.keep && now - line.endedAt >= STAY_MS + FADE_MS) {
						person.lines.delete(line.m);
						this.forget(person, line.m);
					}
				}
			}
		}
	}

	// What to draw on a screen now: {points, lines}, each with its sender `from`, or null while
	// the screen takes no marks. A line's `left` is 1 until it starts to fade, then down to 0.
	view(sharer, now) {
		this.prune(now);
		const screen = this.screens.get(sharer);
		if (!screen || screen.on !== true) return null;
		const points = [], lines = [];
		for (const [from, person] of screen.people) {
			if (person.point && person.point.clears === screen.clears) {
				points.push({from, ...person.point});
			}
			for (const line of person.lines.values()) {
				if (line.clears !== screen.clears || !line.points.length) continue;
				const fading = line.end === 'done' && !line.keep ? now - line.endedAt - STAY_MS : 0;
				lines.push({from, m: line.m, c: line.c, keep: line.keep, points: line.points,
					left: 1 - Math.min(1, Math.max(0, fading / FADE_MS))});
			}
		}
		lines.sort((a, b) => a.from - b.from || a.m - b.m);
		return {points, lines};
	}

	// A person's lines on a screen that someone joining should get: kept and unfinished ones.
	lasting(sharer, from) {
		const person = this.screens.get(sharer)?.people.get(from);
		if (!person) return [];
		return [...person.lines.values()].filter((line) => line.keep || line.end !== 'done')
			.sort((a, b) => a.m - b.m);
	}

	// Those whose last mark on a screen came within `ms`: [{id, line, point}], `line` when they
	// drew one in that time, and `point` when they pointed.
	writers(sharer, now, ms) {
		const screen = this.screens.get(sharer);
		if (!screen) return [];
		return [...screen.people].filter(([, person]) =>
			now - Math.max(person.lastPoint, person.lastLine) < ms)
			.map(([id, person]) => ({id, line: now - person.lastLine < ms,
				point: now - person.lastPoint < ms}));
	}

	// The color member `me` draws in: the one it holds, or at first the one at its id, or the
	// next that nobody is known to hold. Of two who hold the same, the higher id moves on.
	pick(me) {
		const held = this.colors.get(me);
		const taken = new Set();
		let clash = false;
		for (const [id, color] of this.colors) {
			if (id === me) continue;
			taken.add(color);
			if (color === held && id < me) clash = true;
		}
		if (held !== undefined && !clash) return held;
		const start = held ?? me % COLORS.length;
		let color = start;
		for (let step = 0; step < COLORS.length; step++) {
			const next = (start + step) % COLORS.length;
			if (!taken.has(next)) {
				color = next;
				break;
			}
		}
		this.colors.set(me, color);
		return color;
	}
}
