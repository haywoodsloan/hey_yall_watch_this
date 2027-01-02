// Loading a worklet's module. Chromium remembers a module URL that failed to load for as long as
// the context lives, and never asks for it again, so each try after a failure asks under a URL of
// its own (`?retry=n`, which the server ignores).

// How often each URL has failed to load.
const failures = new Map();

export const addModule = async (ctx, url) => {
	const failed = failures.get(url.href) || 0;
	const asked = new URL(url);
	if (failed) asked.searchParams.set('retry', failed);
	try {
		await ctx.audioWorklet.addModule(asked);
	} catch (e) {
		failures.set(url.href, failed + 1);
		throw e;
	}
};
