// A stand-in for localStorage in Node: the same methods, a quota in characters if given, and a
// switch that makes every call throw, as a browser that refuses storage does.

export class FakeStorage {
	constructor({quota = Infinity} = {}) {
		this.items = new Map();
		this.quota = quota;
		this.broken = false;
	}

	check() {
		if (this.broken) throw new Error('SecurityError');
	}

	get length() {
		this.check();
		return this.items.size;
	}

	key(index) {
		this.check();
		return [...this.items.keys()][index] ?? null;
	}

	getItem(key) {
		this.check();
		return this.items.has(key) ? this.items.get(key) : null;
	}

	setItem(key, value) {
		this.check();
		const text = String(value);
		let used = key.length + text.length;
		for (const [each, held] of this.items) if (each !== key) used += each.length + held.length;
		if (used > this.quota) throw new Error('QuotaExceededError');
		this.items.set(key, text);
	}

	removeItem(key) {
		this.check();
		this.items.delete(key);
	}
}
