// The connection report: plain text that says how each stream this page shares or watches has
// gone since it started, for whoever looks into a problem. The feedback form (feedback.js) sends
// it along as the connection details. It is made only when asked and kept nowhere: each watch and
// share keeps a `Journal` in memory while the page is in the room, and the room writes the report
// from them. Feedback is public, so it numbers the room's people ("Person 2"), and never holds a
// name, a room's code, a password, an address, or anything said in chat.

// A picture shown more than FREEZE_MS after the one before, with the page showing and the
// picture on all along, is a freeze. A still desktop still sends a picture every half second.
export const FREEZE_MS = 1000;
// The rate a stream sends or arrives at now is taken over the last RATE_MS.
export const RATE_MS = 5000;
// What a link counts over its life (index.js's stats), summed over the links a watch or share
// had: a watch moves to a new link each time its route changes.
const COUNTS = ['keysAsked', 'remade', 'late', 'unplayed'];
const SOUND_COUNTS = ['sounds', 'lost', 'saved', 'concealed'];
// A watch's picture lane (engine/pictures.js): pieces of pictures that came on it, and that its
// source gave up.
const PICTURE_COUNTS = ['messages', 'lost'];

// A watch's stream coming QUEUE_MS later than usual or more is said to (engine/rise.js's
// CLEAR_MS, under which it stops counting).
const QUEUE_MS = 75;

// The route a watch takes, as the report names it.
const ROUTES = {direct: 'direct', forwarded: 'through another viewer', relay: 'server relay',
	turn: 'direct through the TURN server'};

// One stream's story, as seen from this page. `note` takes each upkeep's look at it.
export class Journal {
	constructor() {
		this.since = null;
		this.at = null;
		// Time live on each route (ms), the route live at the last look ('' for none), the last
		// one it was live on, and how many times that changed.
		this.routes = new Map();
		this.liveOn = '';
		this.route = '';
		this.changes = 0;
		// When it was first live (null before).
		this.firstLive = null;
		// The link noted last, what its counters said, and the sums of those before it.
		this.link = 0;
		this.current = {};
		this.banked = {};
		// The pictures shown on the link noted last, and when the last new one was seen
		// (null while the page or the picture was hidden since).
		this.frames = 0;
		this.shownAt = null;
		this.freezes = 0;
		this.frozen = 0;
		this.longest = 0;
		this.longestAt = 0;
		// Times the picture came lower than the page could take it, and the last reason.
		this.lowered = 0;
		this.wasLowered = false;
		this.cause = '';
		// For a share: the rung it sends, how many times it stepped down, and the relay
		// socket's losses.
		this.rung = -1;
		this.stepsDown = 0;
		this.wasLost = false;
		this.losses = 0;
		// [now, bytes] over the last RATE_MS, bytes summed over the links.
		this.bytes = [];
		this.bytesBanked = 0;
		this.stats = null;
	}

	// One look at the stream at `now` (performance.now(), ms) and `wall` (Date.now()): its
	// `link` id and `stats` (engine.tick's, null between links), the `route` it takes ('' while
	// it has none), and whether its picture can be seen now (`seen`: the page shows, the picture
	// is on).
	note(now, wall, {link = 0, stats = null, route = '', seen = false} = {}) {
		if (this.since === null) this.since = now;
		// Time counts towards a route while the stream is live on it, not while it is tried.
		if (this.at !== null && this.liveOn) {
			this.routes.set(this.liveOn, (this.routes.get(this.liveOn) || 0) + now - this.at);
		}
		this.at = now;
		this.liveOn = stats && stats.state === 'live' ? route : '';
		if (this.liveOn && this.firstLive === null) this.firstLive = now;
		if (this.liveOn && this.liveOn !== this.route && this.route) this.changes++;
		if (this.liveOn) this.route = this.liveOn;
		if (link !== this.link) this.bank();
		this.link = link;
		// Also between links: someone who stopped sharing and shared again never froze.
		if (!seen) this.shownAt = null;
		if (!stats) return;
		this.stats = stats;
		const counts = {};
		for (const name of COUNTS) counts[name] = stats[name] || 0;
		for (const name of SOUND_COUNTS) counts[`sound.${name}`] = (stats.sound && stats.sound[name]) || 0;
		const pictures = stats.pictures && typeof stats.pictures === 'object' ? stats.pictures : {};
		for (const name of PICTURE_COUNTS) counts[`pictures.${name}`] = pictures[name] || 0;
		const quality = stats.quality || {};
		counts.skipped = quality.skipped || 0;
		counts.lost = quality.lost || 0;
		counts.slow = quality.slow || 0;
		this.current = counts;
		this.watchPicture(now, wall, stats, seen);
		const lowered = !!quality.lowered;
		if (lowered && !this.wasLowered) this.lowered++;
		if (lowered) this.cause = quality.lowered.cause || '';
		this.wasLowered = lowered;
		if (Number.isInteger(quality.rung) && quality.rung >= 0) {
			if (this.rung >= 0 && quality.rung > this.rung) this.stepsDown++;
			this.rung = quality.rung;
		}
		if (stats.lost && !this.wasLost) this.losses++;
		this.wasLost = !!stats.lost;
		this.bytes.push([now, this.bytesBanked + (stats.bytes || 0)]);
		while (this.bytes.length > 2 && now - this.bytes[1][0] >= RATE_MS) this.bytes.shift();
	}

	// A freeze ends when a new picture shows after FREEZE_MS without one, the page having shown
	// and the picture having been on all the while; a link still connecting (a move) is part of
	// the freeze.
	watchPicture(now, wall, stats, seen) {
		const frames = stats.frames || 0;
		if (!seen || stats.state !== 'live') {
			this.frames = frames;
			return;
		}
		if (frames === this.frames && this.shownAt !== null) return;
		const grew = frames > this.frames || this.shownAt === null;
		this.frames = frames;
		if (!grew) return;
		if (this.shownAt !== null && now - this.shownAt > FREEZE_MS) {
			const gap = now - this.shownAt;
			this.freezes++;
			this.frozen += gap;
			if (gap > this.longest) {
				this.longest = gap;
				this.longestAt = wall;
			}
		}
		this.shownAt = now;
	}

	// A new link: what the last one counted joins the sums, and its pictures start afresh
	// (a freeze across the move is still one: `shownAt` stays).
	bank() {
		for (const [name, value] of Object.entries(this.current)) {
			this.banked[name] = (this.banked[name] || 0) + value;
		}
		this.current = {};
		this.frames = 0;
		if (this.bytes.length) this.bytesBanked = this.bytes[this.bytes.length - 1][1];
		this.stats = null;
	}

	// A count summed over every link so far.
	count(name) {
		return (this.banked[name] || 0) + (this.current[name] || 0);
	}

	// Bits a second over the last RATE_MS, or null before two looks.
	rate() {
		if (this.bytes.length < 2) return null;
		const [first, last] = [this.bytes[0], this.bytes[this.bytes.length - 1]];
		return last[0] > first[0] ? ((last[1] - first[1]) * 8000) / (last[0] - first[0]) : null;
	}
}

// Words for the report.
export const duration = (ms) => {
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) return `${seconds} s`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} min`;
	return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const count = (n) => n.toLocaleString('en-US');
const clock = (wall) => `${new Date(wall).toISOString().slice(11, 16)} UTC`;
const megabits = (bits) => `${(bits / 1e6).toFixed(1)} Mbit/s`;
const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
export const codecName = (codec) => {
	const family = String(codec || '').split('.')[0];
	return {av01: 'AV1', avc1: 'H.264', avc3: 'H.264', hvc1: 'HEVC', hev1: 'HEVC', vp09: 'VP9',
		vp8: 'VP8', opus: 'Opus'}[family] || family || 'unknown codec';
};
const CAUSES = {behind: 'this computer fell behind', browser: 'this browser cannot take it',
	waiting: 'waiting for a viewer to convert it'};

// The lines about one watch: `name` is whose stream, `kind` 'screen' or 'mic', `via` who it
// comes through when forwarded ('' otherwise).
export const watchLines = (journal, {name, kind, via = '', now}) => {
	const voice = kind === 'mic', stats = journal.stats;
	const lines = [`${name}'s ${voice ? 'voice' : 'screen'}, watched for ${duration(now - journal.since)}`];
	if (stats && stats.state === 'live') {
		const route = journal.route === 'forwarded' && via ? `through ${via}` : ROUTES[journal.route] || 'no route';
		const parts = [route];
		if (!voice && stats.codec) {
			const quality = stats.quality || {};
			parts.push(`${codecName(stats.codec)} ${stats.width}x${stats.height}`
				+ (quality.rate ? ` at ${quality.rate} fps` : ''));
			parts.push(stats.layer ? 'full picture' : 'small picture');
		}
		const rate = journal.rate();
		if (rate !== null) parts.push(megabits(rate));
		if (stats.latency > 0) parts.push(`${count(Math.round(stats.latency))} ms behind the sharer`);
		// How much later than usual it comes (engine/rise.js), once that counts as a queue.
		if (stats.queue >= QUEUE_MS) parts.push(`${count(stats.queue)} ms later than usual`);
		lines.push(`  Now: ${parts.join(', ')}`);
	} else {
		lines.push(`  Now: ${stats ? stats.state : 'not connected'}`);
	}
	const routes = [...journal.routes].filter(([, ms]) => ms >= 500)
		.map(([route, ms]) => `${ROUTES[route] || route} ${duration(ms)}`);
	if (routes.length) {
		lines.push(`  Routes: ${routes.join(', ')}; changed ${plural(journal.changes, 'time')}; `
			+ `first live after ${duration(journal.firstLive - journal.since)}`);
	}
	if (!voice) {
		lines.push(journal.freezes
			? `  Freezes over ${FREEZE_MS / 1000} s: ${count(journal.freezes)}, ${seconds(journal.frozen)} in all, `
				+ `longest ${seconds(journal.longest)} at ${clock(journal.longestAt)}`
			: `  Freezes over ${FREEZE_MS / 1000} s: none`);
		lines.push(`  Pictures too late to show: ${count(journal.count('late'))}; `
			+ `keyframes asked for: ${count(journal.count('keysAsked'))}; `
			+ `decoder set up again: ${count(journal.count('remade'))}`);
		const pieces = journal.count('pictures.messages');
		lines.push(pieces ? `  Pictures on their own lane: ${count(pieces)} pieces came, `
			+ `${count(journal.count('pictures.lost'))} given up on the way`
			: '  Pictures on their own lane: none');
		if (journal.lowered) {
			lines.push(`  Picture lowered ${plural(journal.lowered, 'time')}`
				+ (journal.cause ? ` (last because ${CAUSES[journal.cause] || journal.cause})` : ''));
		}
	}
	const lane = journal.count('sound.sounds');
	// A voice on call audio is played by the browser itself, which counts nothing here.
	if (stats && stats.call && !lane) {
		lines.push('  Sound: on the browser\'s call audio');
		return lines;
	}
	const sound = [lane ? `${count(lane)} came on their own lane` : 'none on their own lane'];
	if (lane) {
		sound.push(`${count(journal.count('sound.lost'))} lost`,
			`${count(journal.count('sound.saved'))} saved by a second copy`,
			`${plural(journal.count('sound.concealed'), 'gap')} covered`);
	}
	sound.push(`${count(journal.count('unplayed'))} too late to play`);
	lines.push(`  Sound: ${sound.join(', ')}`);
	return lines;
};

// The lines about one of this page's own shares.
export const shareLines = (journal, {kind, now}) => {
	const voice = kind === 'mic', stats = journal.stats;
	const lines = [`Your ${voice ? 'voice' : 'screen'}, shared for ${duration(now - journal.since)}`];
	if (stats && stats.state === 'live') {
		const parts = [];
		const quality = stats.quality || {};
		if (!voice && quality.height) {
			parts.push(`${quality.height}p at ${quality.rate} fps in ${codecName(quality.codec)}`);
		}
		parts.push(`${plural(stats.direct, 'viewer')} direct, ${count(stats.viewers)} in all`);
		// Direct viewers whose stream comes later than usual (engine/rise.js), as they say.
		if (stats.queued > 0) parts.push(`${count(stats.queued)} of them getting it later than usual`);
		const rate = journal.rate();
		if (rate !== null) parts.push(`sending ${megabits(rate)}`);
		lines.push(`  Now: ${parts.join(', ')}`);
	} else {
		lines.push(`  Now: ${stats ? stats.state : 'not connected'}`);
	}
	if (!voice) {
		lines.push(`  Stepped down ${plural(journal.stepsDown, 'time')}; `
			+ `pictures the upload had no room for: ${count(journal.count('lost'))}; `
			+ `pictures the encoder was too slow for: ${count(journal.count('slow'))}`);
	}
	lines.push(`  Relay connection lost ${plural(journal.losses, 'time')}`);
	return lines;
};

// The whole report. `page`: {wall, browser, since (ms the page joined, on `now`'s clock), now,
// drops (times the room connection went down), upload (bits a second measured, 0 for none)}.
// `shares` and `watches`: the lines of each.
export const reportText = ({wall, browser, since, now, drops, upload}, shares, watches) => {
	const head = [`Hey Y'all Watch This connection report, ${new Date(wall).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
		`${browser}. In the room for ${duration(now - since)}; room connection dropped ${plural(drops, 'time')}; `
			+ (upload ? `upload measured at ${megabits(upload)}.` : 'upload not measured (never short).')];
	const blocks = [...shares, ...watches];
	if (!blocks.length) blocks.push(['No streams shared or watched.']);
	return [head.join('\n'), ...blocks.map((lines) => lines.join('\n'))].join('\n\n');
};

// The browser and system, as plain words: "Chrome 159 on Windows".
export const browserName = (nav = globalThis.navigator) => {
	if (!nav) return 'Unknown browser';
	const ua = nav.userAgent || '';
	const found = [[/Edg\/(\d+)/, 'Edge'], [/OPR\/(\d+)/, 'Opera'], [/Firefox\/(\d+)/, 'Firefox'],
		[/Chrome\/(\d+)/, 'Chrome'], [/Version\/(\d+).*Safari/, 'Safari']]
		.map(([pattern, name]) => [pattern.exec(ua), name]).find(([match]) => match);
	const system = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android'
		: /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS'
			: /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : 'another system';
	return found ? `${found[1]} ${found[0][1]} on ${system}` : `Unknown browser on ${system}`;
};
