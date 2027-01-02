// Whether this page is on a TV, and the app around it there. The app for streaming sticks
// (tv/android) shows this same page and hands it `HywtTV`; a TV's own browser gets the same
// view at the address with `?tv`. On a TV a person only watches and listens, with a remote
// (Sloan, 2027-01-01: "The streaming sticks apps can be just for viewing"). ui/tv-view.js is
// what the page does with it.

const query = typeof location === 'object' && location ? new URLSearchParams(location.search) : null;
export const onTv = !!globalThis.HywtTV || (!!query && query.has('tv'));

// Calls one of the app's own methods: `plays`, `awake`, `updates`, or `update` (tv/android's
// Bridge.java says what each does). Undefined outside the app, and in one too old to have it.
export const app = (method, ...args) => {
	const bridge = globalThis.HywtTV;
	try {
		return bridge && typeof bridge[method] === 'function' ? bridge[method](...args) : undefined;
	} catch (e) {
		return undefined;
	}
};
