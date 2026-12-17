// What this person set for other people, by their person ID (crypto/person.js): a screen's
// volume, mute, and hidden picture, and a microphone's volume and mute. They follow the person
// through renames, rejoins, and other rooms, in this browser only.
//
// Kept in localStorage under `hywt.people.v1` as {<person id>: {at, screen?: {level?, muted?,
// off?}, mic?: {level?, muted?}}}. Only what differs from the defaults is stored, and a person
// with nothing set has no entry. At most MAX_PEOPLE are kept, the one seen longest ago going
// first; `at` is refreshed at most once a day, so seeing someone rarely writes anything. A
// browser that refuses storage remembers for this page load only.

const KEY = 'hywt.people.v1';
export const MAX_PEOPLE = 200;
const DAY_MS = 24 * 3600 * 1000;
const PERSON = /^[A-Za-z0-9_-]{22}$/;
export const DEFAULTS = {level: 1, muted: false, off: false};
// What each kind of stream remembers.
const FIELDS = {screen: ['level', 'muted', 'off'], mic: ['level', 'muted']};
const MAX_LEVEL = 5;

const defaultStorage = () => {
	try {
		return localStorage;
	} catch (e) {
		return null;
	}
};

const valid = (field, value) => field === 'level'
	? typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_LEVEL
	: typeof value === 'boolean';

// The fields of `choice` for `kind` that differ from the defaults, or null when none do.
const differences = (kind, choice) => {
	const kept = {};
	for (const field of FIELDS[kind]) {
		const value = choice && choice[field];
		if (valid(field, value) && value !== DEFAULTS[field]) kept[field] = value;
	}
	return Object.keys(kept).length ? kept : null;
};

export class PersonPrefs {
	// `storage` is localStorage unless a test gives another; `clock` gives Date.now's time.
	constructor(storage = defaultStorage(), clock = Date.now) {
		this.storage = storage;
		this.clock = clock;
		// What was last written, read instead while storage refuses it.
		this.memory = null;
		this.failed = false;
	}

	// Every stored person, checked entry by entry.
	read() {
		let stored;
		if (this.failed) return structuredClone(this.memory);
		try {
			stored = JSON.parse(this.storage.getItem(KEY) || '{}');
		} catch (e) {
			return this.memory ? structuredClone(this.memory) : {};
		}
		const people = {};
		if (!stored || typeof stored !== 'object') return people;
		for (const [person, entry] of Object.entries(stored)) {
			if (!PERSON.test(person) || !entry || typeof entry !== 'object') continue;
			const at = typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0;
			const kept = {at};
			for (const kind of Object.keys(FIELDS)) {
				const set = differences(kind, entry[kind]);
				if (set) kept[kind] = set;
			}
			if (kept.screen || kept.mic) people[person] = kept;
		}
		return people;
	}

	write(people) {
		const entries = Object.entries(people);
		if (entries.length > MAX_PEOPLE) {
			entries.sort((a, b) => b[1].at - a[1].at);
			people = Object.fromEntries(entries.slice(0, MAX_PEOPLE));
		}
		this.memory = people;
		try {
			this.storage.setItem(KEY, JSON.stringify(people));
			this.failed = false;
		} catch (e) {
			// Private browsing or full: this page load only.
			this.failed = true;
		}
	}

	// What this person set for `person`'s `kind` stream ('screen' or 'mic'), with the defaults
	// for anything not set: {level, muted, off}.
	get(person, kind) {
		const entry = PERSON.test(person) ? this.read()[person] : null;
		return {...DEFAULTS, ...(entry && entry[kind])};
	}

	// Whether anything is set for `person`'s `kind` stream.
	has(person, kind) {
		const entry = PERSON.test(person) ? this.read()[person] : null;
		return !!(entry && entry[kind]);
	}

	// Remembers `choice` ({level, muted, off}) for `person`'s `kind` stream: what differs from
	// the defaults is kept, and the rest forgotten.
	set(person, kind, choice) {
		if (!PERSON.test(person) || !FIELDS[kind]) return;
		const people = this.read();
		const entry = people[person] || {at: this.clock()};
		const set = differences(kind, choice);
		if (set) entry[kind] = set;
		else delete entry[kind];
		if (!entry.screen && !entry.mic) {
			if (!people[person]) return;
			delete people[person];
		} else {
			people[person] = entry;
			this.touch(entry);
		}
		this.write(people);
	}

	// `person` was seen: they stay among those kept. Written at most once a day.
	seen(person) {
		if (!PERSON.test(person)) return;
		const people = this.read();
		const entry = people[person];
		if (!entry || !this.touch(entry)) return;
		this.write(people);
	}

	// Refreshes `entry.at` if a day has passed; true when it did.
	touch(entry) {
		const now = this.clock();
		if (now - entry.at < DAY_MS) return false;
		entry.at = now;
		return true;
	}
}
