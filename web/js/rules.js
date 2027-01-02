// Whether the person here said they are 18 or older and agreed to the room rules, which everyone
// does before their first room: an app store asks both of an app that shows what other people
// share. A computer asks in the Room rules dialog (ui/rules-dialog.js) and a TV in its front
// page's place (ui/tv-rules.js). The browser keeps the answer (`hywt.rules.v1` holds the number
// of the rules agreed to), so it asks again only when the rules change (RULES). Nothing of it is
// sent to anyone.

const KEY = 'hywt.rules.v1';
// The rules' number. Raise it when their words change in a way a person should agree to anew.
export const RULES = 1;

const defaultStorage = () => {
	try {
		return localStorage;
	} catch (e) {
		return null;
	}
};

export class Agreement {
	// `storage` is localStorage unless a test gives another.
	constructor(storage = defaultStorage()) {
		this.storage = storage;
		// Agreed on this page load: all a browser that refuses storage remembers.
		this.here = false;
	}

	get given() {
		if (this.here) return true;
		try {
			return this.storage.getItem(KEY) === String(RULES);
		} catch (e) {
			return false;
		}
	}

	give() {
		this.here = true;
		try {
			this.storage.setItem(KEY, String(RULES));
		} catch (e) { /* this page load only */ }
	}
}
