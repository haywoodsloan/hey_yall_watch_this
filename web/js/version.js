// Whether the site was deployed again since this page loaded, so a page that is back in the
// lobby can load the new version instead of taking the old one into its next room. A room
// that is open keeps the version it started with: the page only changes between rooms.
//
// The version is the page's own validator: the Static Web App gives every file of one
// deployment the same ETag, and the room server gives each file the hash of its content.

// How long a check may take before the page carries on as it is.
export const CHECK_MS = 2500;

// What names the version a response is: its ETag, else when it was last changed; '' for none.
export const stampOf = (response) => {
	if (!response || !response.ok) return '';
	return response.headers.get('etag') || response.headers.get('last-modified') || '';
};

// Whether `now` is another version than `loaded`. Either unknown is no change: a page that
// could not tell stays as it is.
export const differs = (loaded, now) => !!loaded && !!now && loaded !== now;

// The version served now, asked of the server past every cache; '' when it cannot be told.
const served = async () => {
	const stop = new AbortController();
	const timer = setTimeout(() => stop.abort(), CHECK_MS);
	try {
		return stampOf(await fetch(location.pathname, {cache: 'no-store', signal: stop.signal}));
	} catch (e) {
		return '';
	} finally {
		clearTimeout(timer);
	}
};

let loaded = null;

// Remembers the version this page is; call once as it loads.
export const remember = () => {
	loaded = served();
	return loaded;
};

// Whether a newer version is served than the one this page is.
export const updated = async () => differs(await (loaded || ''), await served());
