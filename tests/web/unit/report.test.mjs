// The connection report (web/js/report.js): what a journal counts from the engine's stats as a
// watch or share goes on, and the words it is written in.
import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	FREEZE_MS, Journal, browserName, codecName, duration, reportText, shareLines, watchLines,
} from '../../../web/js/report.js';

const live = (frames, extra = {}) => ({state: 'live', frames, bytes: frames * 1000, codec: 'av01',
	width: 1920, height: 1080, layer: 1, latency: 180, quality: {rate: 60}, ...extra});
// Notes a watch every 50 ms from `from` to `to` (ms), a new picture every `every` ms.
const play = (journal, {from, to, link = 1, every = 33, frames = 0, route = 'direct',
	seen = true, extra = {}}) => {
	let shown = frames, next = from;
	for (let now = from; now <= to; now += 50) {
		while (next <= now) {
			shown++;
			next += every;
		}
		journal.note(now, 1_700_000_000_000 + now, {link, route, seen, stats: live(shown, extra)});
	}
	return shown;
};

test('a picture that stops for longer than FREEZE_MS is a freeze, a move included', () => {
	const journal = new Journal();
	play(journal, {from: 0, to: 2000});
	// The watch moves: no link for 1.5 s, a new one connecting, then live on a forwarder.
	for (let now = 2050; now < 3550; now += 50) journal.note(now, now, {route: 'direct', seen: true});
	journal.note(3550, 3550, {link: 2, route: 'forwarded', seen: true,
		stats: {...live(0), state: 'connecting'}});
	play(journal, {from: 3600, to: 5000, link: 2, route: 'forwarded'});
	assert.equal(journal.freezes, 1);
	assert.ok(journal.longest > 1500 && journal.longest < 1700, `${journal.longest}`);
	assert.equal(journal.changes, 1);
	assert.ok(journal.routes.get('direct') >= 1950 && journal.routes.get('direct') <= 2050, 'only while live');
	assert.ok(journal.routes.get('forwarded') > 1000);
});

test('pictures a short while apart, or missed while the page was hidden, are no freeze', () => {
	const journal = new Journal();
	// A still desktop: a picture every half second.
	play(journal, {from: 0, to: 4000, every: 500});
	assert.equal(journal.freezes, 0);
	// Hidden for 3 s, then shown again.
	const shown = play(journal, {from: 4050, to: 7000, every: 3000, seen: false});
	play(journal, {from: 7050, to: 8000, frames: shown});
	assert.equal(journal.freezes, 0);
	assert.ok(FREEZE_MS > 500);
});

test('someone who stops sharing and shares again never froze', () => {
	const journal = new Journal();
	play(journal, {from: 0, to: 2000});
	// The link ends before the room says that the share did.
	for (let now = 2050; now < 2200; now += 50) journal.note(now, now, {route: 'direct', seen: true});
	for (let now = 2200; now < 6000; now += 50) journal.note(now, now, {route: 'direct'});
	play(journal, {from: 6000, to: 8000, link: 2});
	assert.equal(journal.freezes, 0);
});

test('what each link counted is summed over the links a watch had', () => {
	const journal = new Journal();
	journal.note(0, 0, {link: 1, route: 'relay', stats: live(10, {late: 3, keysAsked: 2,
		sound: {sounds: 0, lost: 0, saved: 0, concealed: 0}})});
	journal.note(50, 50, {link: 1, route: 'relay', stats: live(12, {late: 5, keysAsked: 2})});
	journal.note(100, 100, {link: 2, route: 'direct', stats: live(1, {late: 1, keysAsked: 1,
		sound: {sounds: 40, lost: 2, saved: 1, concealed: 1}})});
	assert.equal(journal.count('late'), 6);
	assert.equal(journal.count('keysAsked'), 3);
	assert.equal(journal.count('sound.sounds'), 40);
	assert.equal(journal.count('sound.lost'), 2);
});

test('a share counts its steps down and its relay socket lost', () => {
	const journal = new Journal();
	const share = (rung, lost) => ({state: 'live', frames: 1, bytes: 0, direct: 2, viewers: 3, lost,
		quality: {rung, height: 1080, rate: 60, codec: 'av01', lost: 4, slow: 1}});
	journal.note(0, 0, {link: 5, stats: share(1, false)});
	journal.note(50, 50, {link: 5, stats: share(2, false)});
	journal.note(100, 100, {link: 5, stats: share(2, true)});
	journal.note(150, 150, {link: 5, stats: share(2, true)});
	journal.note(200, 200, {link: 5, stats: share(1, false)});
	assert.equal(journal.stepsDown, 1);
	assert.equal(journal.losses, 1);
	const lines = shareLines(journal, {kind: 'screen', now: 60000});
	assert.match(lines[0], /^Your screen, shared for 1 min$/);
	assert.match(lines[1], /1080p at 60 fps in AV1, 2 viewers direct, 3 in all/);
	assert.match(lines[2], /Stepped down 1 time; pictures the upload had no room for: 4/);
	assert.match(lines[3], /Relay connection lost 1 time/);
	journal.note(250, 250, {link: 5, stats: {...share(1, false), queued: 1}});
	assert.match(shareLines(journal, {kind: 'screen', now: 60000})[1],
		/2 viewers direct, 3 in all, 1 of them getting it later than usual/);
});

test('a watch is written up in plain words', () => {
	const journal = new Journal();
	play(journal, {from: 0, to: 6000, extra: {sound: {sounds: 300, lost: 3, saved: 2, concealed: 1},
		unplayed: 4}});
	const lines = watchLines(journal, {name: 'Ana', kind: 'screen', now: 6000});
	assert.equal(lines[0], 'Ana\'s screen, watched for 6 s');
	assert.match(lines[1], /^ {2}Now: direct, AV1 1920x1080 at 60 fps, full picture, [\d.]+ Mbit\/s, 180 ms behind the sharer$/);
	assert.match(lines[2], /^ {2}Routes: direct 6 s; changed 0 times; first live after 0 s$/);
	assert.match(lines[3], /Freezes over 1 s: none/);
	assert.match(lines.at(-1), /Sound: 300 came on their own lane, 3 lost, 2 saved by a second copy, 1 gap covered, 4 too late to play/);
	assert.ok(lines.includes('  Pictures on their own lane: none'));
	// A stream that comes later than usual and on a picture lane says so.
	const lane = new Journal();
	play(lane, {from: 0, to: 2000, extra: {queue: 240, pictures: {messages: 900, lost: 12, open: true}}});
	const laneLines = watchLines(lane, {name: 'Ana', kind: 'screen', now: 2000});
	assert.match(laneLines[1], /180 ms behind the sharer, 240 ms later than usual$/);
	assert.ok(laneLines.includes('  Pictures on their own lane: 900 pieces came, 12 given up on the way'));
	// A voice on call audio has no lane counts to give.
	const call = new Journal();
	play(call, {from: 0, to: 1000, extra: {call: true}});
	assert.equal(watchLines(call, {name: 'Ben', kind: 'mic', now: 1000}).at(-1),
		'  Sound: on the browser\'s call audio');
	const forwarded = new Journal();
	play(forwarded, {from: 0, to: 1000, route: 'forwarded'});
	assert.match(watchLines(forwarded, {name: 'Ana', kind: 'screen', via: 'Ben', now: 1000})[1],
		/Now: through Ben,/);
	const voice = watchLines(journal, {name: 'Ben', kind: 'mic', now: 6000});
	assert.equal(voice[0], 'Ben\'s voice, watched for 6 s');
	assert.ok(!voice.some((line) => /Freezes|Pictures/.test(line)));
});

test('the report opens with when, the browser, and the room connection', () => {
	const text = reportText({wall: Date.UTC(2026, 11, 21, 8, 15), browser: 'Chrome 159 on Windows',
		since: 0, now: 42 * 60000, drops: 1, upload: 12.34e6}, [], []);
	assert.equal(text, 'Hey Y\'all Watch This connection report, 2026-12-21 08:15 UTC\n'
		+ 'Chrome 159 on Windows. In the room for 42 min; room connection dropped 1 time; upload '
		+ 'measured at 12.3 Mbit/s.\n\nNo streams shared or watched.');
	assert.equal(duration(65 * 60000), '1 h 5 min');
	assert.equal(codecName('avc1.640028'), 'H.264');
	assert.equal(codecName('hvc1'), 'HEVC');
});

test('the browser is named from its user agent', () => {
	const ua = (text) => ({userAgent: text});
	assert.equal(browserName(ua('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
		+ '(KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.4402.72')), 'Edge 159 on Windows');
	assert.equal(browserName(ua('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
		+ '(KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36')), 'Chrome 159 on Windows');
	assert.equal(browserName(ua('Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:135.0) '
		+ 'Gecko/20100101 Firefox/135.0')), 'Firefox 135 on macOS');
});
