// Watches every page of every browser test the whole time it is open, and fails the test
// afterwards for what a person there would have complained about, whatever the test was looking
// at: a stream that was slow to start, pictures or sound that could not be opened, a picture that
// stood still, an error in the page or a worker, a page that crashed, a file the server did not
// give.
//
// Tests say where a stream ends up ("Ben watches Ana directly"). A stream that got there after
// six seconds of a frozen picture, or after losing half a second of it, passes those. The page
// already keeps each watch's story for the connection report (`Journal` in web/js/report.js);
// this reads it.
//
// `person` (helpers.cjs) attaches it, so a test has nothing to do. A test that breaks something
// on purpose says so on the page that suffers for it: `person(browser, url, {rough: ['freeze']})`,
// with any of the names in RULES. A harm that lasts only while something changes is excused for
// those moments alone, with `changing`: 'freeze' and 'unopened' can be. HYWT_SEEN_OUT=<file> also adds what each page went through
// to that file, one page a line, to see how far from its limits good code stays.

const fs = require('node:fs');
const path = require('node:path');

// The limits, from four runs of every browser test on GitHub's machines (Dec 27: 1,318 pages, 688
// watches). The longest stop nobody made on purpose was 2.6 s; the freezes friends reported were
// 6 to 23 s.
const FREEZE_MS = 3000;
// A stream that could go straight to its viewer started within 2.5 s, in 5,700 watches. One whose
// way fails takes 4 s to find another (8 s straight from the sharer), so a slow start is what a
// viewer sees of a way that failed for no reason: a dropped opening message (Dec 19), or a friend
// who was to pass the stream on and had just left (Dec 27).
const START_MS = 3500;

// The names `rough` takes.
const RULES = ['start', 'unopened', 'freeze', 'errors', 'files'];

// What a browser says in its console on good code.
const EXPECTED = [
	// `Permissions-Policy` names the camera so that nothing may ask for it (static.py).
	/Permissions policy violation: camera is not allowed/,
	// 'files' says which.
	/Failed to load resource: the server responded with a status of/,
];
// About one share in a hundred that stops leaves one captured picture on its way to the worker,
// which nothing closes and nothing waits for. More than one on a page is a leak: a decoder whose
// pictures are not closed stops for good.
const LEFT_OPEN = /A VideoFrame was garbage collected without being closed/;

// Runs in the page: looks at every watch four times a second and hands over what each went
// through. A watch is told apart by its journal, which is made with it.
const lookOn = () => {
	const seen = new Map(), asked = new Map(), links = new Map(), excused = new Map();
	setInterval(() => {
		const room = window.__hywtTest && window.__hywtTest.room && window.__hywtTest.room();
		const me = room && room.members && room.members.get(room.me);
		if (room && room.streams && room.streams.watchers) {
			const now = performance.now();
			// Set by `changing`: the rules that count nothing meanwhile.
			const rules = window.__hywtChanging || [];
			const still = rules.includes('freeze'), shut = rules.includes('unopened');
			for (const [key, watcher] of room.streams.watchers) {
				const journal = watcher.journal, stats = watcher.stats;
				// The longest stop there was, and when, as the last such moment ended.
				if (still) excused.set(journal, {longest: journal.longest, until: now});
				const skip = excused.get(journal) || {longest: 0, until: 0};
				if (!seen.has(journal)) {
					seen.set(journal, {key, voice: watcher.voice, start: 0, still: 0, unopened: {}});
				}
				const record = seen.get(journal);
				// How long the person has waited for it to start, or did.
				if (journal.firstLive === null) {
					const waits = watcher.wanted && room.streams.env.sharing(watcher.sharer, watcher.kind);
					if (!waits) asked.delete(journal);
					else if (!asked.has(journal)) asked.set(journal, now);
					else record.start = Math.round(now - asked.get(journal));
				}
				// A picture that never moved again is in no freeze the journal has counted yet.
				if (journal.shownAt !== null && !still) {
					record.still = Math.max(record.still, now - Math.max(journal.shownAt, skip.until));
				}
				if (journal.longest > skip.longest) record.still = Math.max(record.still, journal.longest);
				record.still = Math.round(record.still);
				record.routes = Object.fromEntries([...journal.routes]
					.map(([route, ms]) => [route, Math.round(ms)]));
				if (stats) {
					// What comes before the first picture or sound of a link that opens may well come
					// before the keys do, to someone who just joined. It costs time ('start'), no picture.
					const link = links.get(watcher.link)
						|| {begun: false, before: 0, last: 0, excused: 0};
					links.set(watcher.link, link);
					// What does not open before a link has shown anything is set aside below.
					if (shut && link.begun) link.excused += stats.unopened - link.last;
					link.last = stats.unopened;
					if (!link.begun) {
						link.before = stats.unopened;
						link.begun = (watcher.voice ? stats.audio : stats.frames) > 0;
					}
					record.unopened[watcher.link] = Math.max(0,
						stats.unopened - link.before - link.excused);
				}
			}
		}
		window.__hywtSeen(performance.timeOrigin, me ? me.name : '', [...seen.values()]);
	}, 250);
};

// The pages opened during the test that runs now, and what the test said happened in it.
let visits = [], told = [];
// Adds a line to say beside whatever the pages complain of.
const tell = (words) => told.push(words);

const attach = async (context, page, {rough = []} = {}) => {
	const unknown = rough.filter((name) => !RULES.includes(name));
	if (unknown.length) throw new Error(`No such rule: ${unknown.join(', ')}`);
	const loads = new Map();
	const visit = {name: '', rough, get watches() { return [...loads.values()].flat(); }, errors: [], files: []};
	visits.push(visit);
	let left = 0;
	const heard = (message) => {
		const text = message.text();
		if (LEFT_OPEN.test(text) && ++left === 1) return;
		if (message.type() === 'error' && !EXPECTED.some((each) => each.test(text))) {
			const {url, lineNumber} = message.location();
			visit.errors.push(`${text.slice(0, 300)} (${url.split('/').pop()}:${lineNumber + 1})`);
		}
	};
	const listen = (each) => {
		each.on('console', heard);
		each.on('pageerror', (error) => visit.errors.push(String((error && error.stack) || error)));
		each.on('crash', () => visit.errors.push('The page crashed'));
		each.on('response', (answer) => {
			if (answer.status() >= 400) {
				visit.files.push(`${answer.status()} ${new URL(answer.url()).pathname}`);
			}
		});
	};
	listen(page);
	// A window the page opens (a popped-out screen) is held to the same rules.
	context.on('page', (each) => {
		if (each !== page) listen(each);
	});
	// A page loaded again starts its watches over; what it went through before still counts.
	await context.exposeFunction('__hywtSeen', (load, name, watches) => {
		visit.name = name || visit.name;
		loads.set(load, watches);
	});
	await page.addInitScript(lookOn);
};

// What went wrong on one page, in words, leaving out what its test expected.
const complaints = ({rough, watches, errors, files}) => {
	const said = [];
	const check = (rule, wrong, words) => {
		if (wrong && !rough.includes(rule)) said.push(`${rule}: ${words}`);
	};
	for (const {key, voice, start, still, unopened} of watches) {
		const what = `${voice ? 'the voice' : 'the screen'} ${key}`;
		const lost = Object.values(unopened).reduce((most, count) => Math.max(most, count), 0);
		check('start', start > START_MS, `${what} took ${(start / 1000).toFixed(1)} s to start`);
		check('unopened', lost > 0, `${lost} pieces of ${what} could not be opened`);
		check('freeze', still > FREEZE_MS, `${what} stood still for ${(still / 1000).toFixed(1)} s`);
	}
	check('errors', errors.length > 0, errors.join(' | '));
	check('files', files.length > 0, files.join(', '));
	return said;
};

// Judges every page of the test that just ended.
const judge = (name) => {
	const pages = visits, story = told;
	visits = [];
	told = [];
	if (process.env.HYWT_SEEN_OUT) {
		const file = path.basename(require.main ? require.main.filename : '');
		fs.appendFileSync(process.env.HYWT_SEEN_OUT, pages.map((visit, at) =>
			`${JSON.stringify({file, test: name, page: at + 1, ...visit})}\n`).join(''));
	}
	return {story, said: pages.flatMap((visit, at) => complaints(visit)
		.map((words) => `${visit.name || `page ${at + 1}`}: ${words}`))};
};

// Only in a test file: live.cjs and the hand-run kits open pages through `person` too.
if (require.main && /\.test\.cjs$/.test(require.main.filename)) {
	require('node:test').afterEach((t) => {
		const {said, story} = judge(t.name);
		const words = ['What the pages went through (recorder.cjs):', ...said, ...story].join('\n');
		// A test that failed by itself keeps its own reason, with this beside it.
		if (t.passed === false) console.error(words);
		else if (said.length) throw new Error(words);
	});
}

// Says that `pages` go through a change that does the harm `rules` name on purpose; none, that it
// is over.
const changing = (pages, rules) => Promise.all(pages.map((page) =>
	page.evaluate((names) => { window.__hywtChanging = names; }, rules)));

module.exports = {attach, changing, lookOn, tell};
