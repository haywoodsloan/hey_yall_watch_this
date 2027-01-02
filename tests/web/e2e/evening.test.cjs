// A busy evening: up to six people in one room, coming, leaving, closing their tabs, reloading,
// sharing screens, talking, chatting, and handing the room over, often two or three of them in the
// same moment, all through the real pages' own buttons, each as far from the server as a friend
// might be (10 to 150 ms). After each moment everyone still there must see everyone, get every
// screen, hear every voice, and have read every message; and the recorder (recorder.cjs) holds
// every page to what a person would put up with on the way there.
//
// The other tests here have two or three people and one thing happening. What went wrong for
// friends, and in the room owner's tests on their first night, was two things happening at once.
//
// Which moments an evening has comes from its number, so the same evening can be played again.
// Every push plays EVENINGS. HYWT_EVENING=<number> plays that one, and HYWT_EVENINGS=<count>
// that many new ones, as the nightly run does. A failure says the number and what had happened.
// Every fourth evening a TV (ui/tv-view.js) is in the room too, which only watches and listens.
// Every eighth, the owner also sets the room's password, changes it, and removes it: everyone
// types each new one, and after the removal leaves and joins again by the new link.

const assert = require('node:assert/strict');
// Named for the functions that run in the page.
/* global ClipboardEvent, DataTransfer, File */
const {after, before, test} = require('node:test');
const {
	WAIT_MS, create, fakeMic, fakeTabWithSound, join, launch, person, pickQuality, sleep, startServer,
} = require('./helpers.cjs');
const {changing, tell} = require('./recorder.cjs');

// 986425929 is a night's find: someone leaves just as a newcomer is sent to them for a screen.
// 7 is one with passwords.
const EVENINGS = [1, 2, 3, 986425929, 7];
// At which moments of such an evening the password changes, and to what; '' removes it.
const PASSWORDS = {4: 'correct horse', 7: 'battery staple', 10: ''};
const MOMENTS = 14, MOST = 6, MOST_SCREENS = 2;
const NAMES = ['Ana', 'Ben', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kit', 'Lou',
	'Max', 'Nia', 'Oz', 'Pam', 'Quin', 'Rae', 'Sam', 'Tia', 'Uma', 'Vic', 'Wes', 'Xan', 'Yao', 'Zoe'];

let server, browser;
before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

// The same numbers from 0 to 1 every time for the same `seed` (mulberry32).
const dice = (seed) => () => {
	seed = (seed + 0x6d2b79f5) | 0;
	let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
	return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};

// Friends are not on one machine: what the server says reaches this page `late` ms after it was
// sent, always in turn. Word of what happened in the room so comes to each page at another moment.
const lag = (late) => {
	const Made = window.WebSocket;
	window.WebSocket = class extends Made {
		set onmessage(take) { this.held('onmessage', take); }
		set onclose(take) { this.held('onclose', take); }
		held(name, take) {
			super[name] = take && ((event) => setTimeout(() => take.call(this, event), late));
		}
	};
};
const init = `(${fakeTabWithSound})();(${fakeMic})();`;

// Pastes a picture drawn in the page, of the hue `hue`, into the chat's box. Runs in the page.
const paste = async (hue) => {
	const canvas = document.createElement('canvas');
	canvas.width = 320;
	canvas.height = 200;
	const pen = canvas.getContext('2d');
	pen.fillStyle = `hsl(${hue} 60% 45%)`;
	pen.fillRect(0, 0, 320, 200);
	const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
	const data = new DataTransfer();
	data.items.add(new File([blob], 'shot', {type: 'image/png'}));
	const input = document.getElementById('chat-input');
	input.focus();
	input.dispatchEvent(new ClipboardEvent('paste',
		{clipboardData: data, bubbles: true, cancelable: true}));
};

// What one page still lacks of the room as it should be ('' for nothing): `wanted` is everyone in
// it, as {name, screen, mic}, and `lines` what was said while this page was there. A stream counts
// once more of it came than there was when this was first asked, so one that stopped does not pass
// for its past.
const lacking = (page, wanted, lines) => page.evaluate(([everyone, said]) => {
	const room = window.__hywtTest.room();
	if (!room) return 'no room';
	const others = [...room.members.values()].filter((each) => each.id !== room.me);
	const names = others.filter((each) => !each.away).map((each) => each.name);
	const mine = [...room.members.values()].find((each) => each.id === room.me).name;
	const missing = everyone.filter(({name}) => name !== mine && !names.includes(name));
	if (missing.length) return `${missing.map(({name}) => name)} not in the room`;
	if (names.length > everyone.length - 1) return `someone who left still there: ${names}`;
	window.__before = window.__before || {};
	for (const {name, ...on} of everyone) {
		if (name === mine) continue;
		const id = others.find((each) => each.name === name && !each.away).id;
		for (const kind of ['screen', 'mic']) {
			const watcher = room.streams.watchers.get(`${id}:${kind}`);
			if (!on[kind]) continue;
			if (!watcher || !watcher.live) return `${name}'s ${kind} not live`;
			const count = kind === 'mic' ? watcher.stats.audio : watcher.stats.frames;
			const key = `${id}:${kind}:${watcher.link}`;
			if (!(key in window.__before)) window.__before[key] = count;
			if (count < window.__before[key] + 5) return `${name}'s ${kind} stands still`;
		}
	}
	const read = [...document.querySelectorAll('#chat-list .chat-text')].map((node) => node.textContent);
	const unread = said.filter((line) => !read.includes(line));
	if (unread.length) return `the message "${unread[0]}" never came`;
	window.__before = null;
	return '';
}, [wanted, lines]);

const evening = async (number) => {
	const next = dice(number), pick = (list) => list[Math.floor(next() * list.length)];
	const names = [...NAMES], everyone = [];
	let code = '', lines = 0, tv = null, password = '';
	const changes = number % 8 === 7;
	const link = () => `${server.url}#${password ? '-' : ''}${code}`;
	tell(`Evening ${number}, again with HYWT_EVENING=${number}:`);

	const distance = () => 10 + Math.floor(next() * 140);
	let arrivals = 0;
	const arrive = async (name, late) => {
		// Every third to come is on a new browser, and agrees to the room rules on the way in
		// (ui/rules-dialog.js). Counted, not drawn, so that an evening's number still plays the
		// same moments.
		const fresh = !!code && arrivals++ % 3 === 1;
		const {page, close} = await person(browser, code ? link() : server.url,
			{init: `${init}(${lag})(${late});`, fresh});
		const one = {name, page, close, screen: false, mic: false, lines: [], turn: Promise.resolve()};
		if (fresh) {
			await page.fill('#lobby-name', name);
			if (password) await page.fill('#lobby-password', password);
			await page.click('#lobby-join');
			await page.click('#rules-agree');
			await page.waitForSelector('#room:not([hidden])');
		} else if (code) {
			await join(page, name, {password});
		} else {
			code = await create(page, name);
		}
		// So that a shared screen costs this machine little.
		await pickQuality(page, '540p · 30 fps');
		everyone.push(one);
	};
	const gone = (one) => everyone.splice(everyone.indexOf(one), 1);
	// A person does one thing at a time: a click meant for Share must not land on the question that
	// handing the room over puts in front of it.
	const byHand = (one, act) => (one.turn = one.turn.then(act, act));
	// What may happen to `one`, or to the room, each with how often it does. Each says what it does
	// and gives back the doing, so that several can be chosen first and then done together.
	const events = {
		join: {often: 5, can: () => everyone.length < MOST, choose: () => {
			const name = names.shift(), late = distance();
			names.push(name);
			return [`${name} joins`, () => arrive(name, late)];
		}},
		leave: {often: 4, can: (one, left) => left > 2, choose: (one) => {
			gone(one);
			return [`${one.name} leaves`, () => byHand(one, async () => {
				await one.page.click('#room-leave');
				await one.page.waitForSelector('#room', {state: 'hidden'});
				await one.close();
			})];
		}},
		tab: {often: 1, can: (one, left) => left > 2, choose: (one) => {
			gone(one);
			return [`${one.name} closes the tab`, () => one.close()];
		}},
		screen: {often: 4, can: (one) => one.screen
			|| everyone.filter((each) => each.screen).length < MOST_SCREENS, choose: (one) => {
			one.screen = !one.screen;
			return [`${one.name} ${one.screen ? 'shares' : 'stops sharing'}`,
				() => byHand(one, () => one.page.click('#tool-screen'))];
		}},
		mic: {often: 3, can: () => true, choose: (one) => {
			one.mic = !one.mic;
			const on = one.mic;
			// Until the button says so, a reload may well come before the microphone was on.
			return [`${one.name} turns the mic ${on ? 'on' : 'off'}`, () => byHand(one, async () => {
				await one.page.click('#tool-mic');
				await one.page.waitForSelector(`#tool-mic[aria-pressed="${on}"]`);
			})];
		}},
		say: {often: 3, can: () => true, choose: (one) => {
			const line = `Line ${++lines} from ${one.name}`;
			for (const each of everyone) each.lines.push(line);
			return [`${one.name} says line ${lines}`, () => byHand(one, async () => {
				await one.page.waitForSelector('#chat-input:not([aria-disabled])');
				await one.page.fill('#chat-input', line);
				await one.page.press('#chat-input', 'Enter');
				await one.page.waitForFunction((text) => [...document.querySelectorAll('#chat-list .chat-text')]
					.some((node) => node.textContent === text), line);
			})];
		}},
		reload: {often: 2, can: () => true, choose: (one) => {
			// A screen shared before a reload is not shared after it; a microphone is.
			one.screen = false;
			one.away = true;
			return [`${one.name} reloads`, () => byHand(one, async () => {
				await one.page.reload();
				// A reload with a password in use asks for it again.
				if (password) await join(one.page, one.name, {password});
				await one.page.waitForSelector('#room:not([hidden])');
			})];
		}},
		owner: {often: 2, can: (one, left) => left > 1, choose: (one) => [`the room goes to ${one.name}`,
			async () => {
				for (const owner of everyone) {
					const {page} = owner;
					const hand = page.locator(`[aria-label="Make ${one.name} the room owner"]:not([hidden])`);
					if (!(await hand.count())) continue;
					// Whoever owned it may be leaving at this moment, or `one` may.
					await byHand(owner, () => hand.click({timeout: 1000})
						.then(() => page.click('#owner-save', {timeout: 1000}))
						.catch(() => page.keyboard.press('Escape').catch(() => {})));
					return;
				}
			}]},
	};
	// What a person does with a screen they watch: zoom in, pop it out, or bring one back. These
	// have dice of their own, so that an evening's other moments stay as they were.
	const look = dice(number + 1);
	const press = (one, which) => byHand(one, async () => {
		const button = one.page.locator(which).first();
		// The share may stop, or a reload come, just as the person reaches for it.
		if (await button.count()) await button.click({force: true, timeout: 2000}).catch(() => {});
	});
	const looks = {
		zoom: (one) => [`${one.name} zooms in`, () => byHand(one, async () => {
			const picture = one.page.locator('#grid .tile-view').first();
			if (await picture.count()) await picture.press('Equal', {timeout: 2000}).catch(() => {});
		})],
		pop: (one) => [`${one.name} pops a screen out`,
			() => press(one, '#grid .tile [aria-label^="Pop out"]')],
		back: (one) => [`${one.name} brings a screen back`, () => press(one, '#stage-back .chip')],
		point: (one) => [`${one.name} points at a screen`, () => byHand(one, async () => {
			const picture = one.page.locator('#grid .tile-view').first();
			if (await picture.count()) {
				await picture.click({position: {x: 30, y: 60}, timeout: 2000}).catch(() => {});
			}
		})],
		draw: (one) => [`${one.name} draws on a screen`, () => byHand(one, async () => {
			// By the keys, which need no button to be showing.
			const picture = one.page.locator('#grid .tile:not(.mine) .tile-view').first();
			if (!await picture.count()) return;
			for (const key of ['d', 'Space', 'ArrowRight', 'ArrowDown', 'Space']) {
				await picture.press(key, {timeout: 2000}).catch(() => {});
			}
		})],
		clear: (one) => [`${one.name} clears marks`,
			() => press(one, '#grid .tile .tile-bar :is(.mark-clear-mine, .mark-clear-all)')],
	};
	// What a person changes of how sound reaches them, with dice of its own too.
	const mix = dice(number + 2);
	const mixes = [['spreads voices or not', (page) => page.click('#settings-spread')],
		['quiets screens or not', (page) => page.click('#settings-quiet-screens')],
		['moves the ceiling',
			(page) => page.fill('#settings-ceiling', String(Math.floor(mix() * 5)))],
		...['even', 'gentle', 'clear', 'gate', 'denoise'].map((name) => [
			`turns ${name} on or off`, (page) => page.click(`#settings-comfort-${name}`)]),
		...['standard', 'advanced', 'off'].map((level) => [`sets noise cancelling to ${level}`,
			(page) => page.click(`#settings-level-${level} + span`)]),
		['turns Only send my voice on or off', (page) => page.click('#settings-only-voice')],
		['moves Strictness, where it shows', async (page) => {
			const slider = page.locator('#settings-strictness');
			if (await slider.isVisible()) await slider.fill(String(Math.floor(mix() * 3)));
		}],
		// Recording, stopping, and playing it back, as far as it gets before the dialog closes.
		['records what friends hear and plays it', async (page) => {
			const main = page.locator('#settings-self-main');
			for (const wait of [1500, 300, 500]) {
				await main.click({timeout: 2000}).catch(() => {});
				await sleep(wait);
			}
		}]];
	const mixer = (one) => {
		const [words, change] = mixes[Math.floor(mix() * mixes.length)];
		return [`${one.name} ${words}`, () => byHand(one, async () => {
			await one.page.click('#room-settings');
			await change(one.page);
			await one.page.click('#settings-done');
		})];
	};
	// Polls, votes, and pictures, with dice of their own too, so that earlier evenings stay as
	// they were. A page that cannot send yet does not, as a person would not.
	const extra = dice(number + 3);
	let polls = 0;
	const extras = {
		poll: (one) => [`${one.name} posts a poll`, () => byHand(one, async () => {
			await one.page.waitForSelector('#chat-input:not([aria-disabled])');
			await one.page.fill('#chat-input', `/poll Question ${++polls}?`);
			await one.page.press('#chat-input', 'Enter');
			await one.page.fill('#poll-choices input >> nth=0', 'Loops');
			await one.page.fill('#poll-choices input >> nth=1', 'Functions');
			await one.page.click('#poll-post');
			// Refused or held back, its form is put away.
			await one.page.waitForSelector('#poll-dialog[open]', {state: 'hidden', timeout: 5000})
				.catch(() => one.page.click('#poll-cancel'));
		})],
		vote: (one) => [`${one.name} votes`, () => press(one,
			`#chat-list .chat-choice >> nth=${Math.floor(extra() * 2)}`)],
		picture: (one) => [`${one.name} pastes a picture`, () => byHand(one, async () => {
			await one.page.waitForSelector('#chat-input:not([aria-disabled])');
			await one.page.evaluate(paste, Math.floor(extra() * 360));
			await one.page.waitForSelector('#chat-tray-canvas:not([hidden])');
			await one.page.press('#chat-input', 'Enter');
		})],
		show: (one) => [`${one.name} shows a picture`, () => press(one, '#chat-list .chat-cover')],
	};
	const whole = async () => {
		const there = tv ? [...everyone, tv] : everyone;
		const wanted = there.map(({name, screen, mic}) => ({name, screen, mic}));
		const until = Date.now() + WAIT_MS;
		await Promise.all(there.map(async ({name, page, lines: said}) => {
			for (;;) {
				const lacks = await lacking(page, wanted, said);
				if (!lacks) return;
				assert.ok(Date.now() < until, `${name}, ${WAIT_MS / 1000} s later: ${lacks}`);
				await sleep(100);
			}
		}));
	};

	// A TV that agreed to the room rules on an earlier visit, as every TV but a new one has.
	const watchTv = async () => {
		const {page, close} = await person(browser, `${server.url}?tv#${code}`,
			{init: `(${lag})(${distance()});`});
		tv = {name: 'TV', page, close, screen: false, mic: false, lines: []};
		await page.waitForSelector('#room:not([hidden])');
	};
	// The owner sets, changes, or with '' removes the password, once the room is whole: what is
	// said as it changes is promised to nobody.
	const repassword = async (words) => {
		await whole();
		let owner = null;
		for (const until = Date.now() + WAIT_MS; !owner; await sleep(100)) {
			for (const one of everyone) {
				if (await one.page.evaluate(() => window.__hywtTest.room().isOwner)) owner = one;
			}
			assert.ok(owner || Date.now() < until, 'nobody can set the password');
		}
		tell(`${owner.name} ${words ? `sets the password "${words}"` : 'removes the password'}`);
		// On purpose, a page that waits for the password shows no screen until it is typed, and one
		// that has moved to new keys opens nothing still sealed under the old ones.
		const here = [...everyone, ...(tv ? [tv] : [])].map(({page}) => page);
		await changing(words ? here : [owner.page], ['freeze', 'unopened']);
		const settled = async (pages) => {
			await whole();
			await sleep(1000);
			await changing(pages, []);
		};
		await owner.page.click('#room-lock');
		if (words) {
			await owner.page.fill('#password-input', words);
			await owner.page.click('#password-save');
		} else await owner.page.click('#password-remove');
		password = words;
		const others = everyone.filter((each) => each !== owner);
		if (words) {
			await Promise.all([...others, ...(tv ? [tv] : [])].map(async ({page}) => {
				await page.waitForSelector('#question-field:not([hidden])');
				// A TV's box takes typing only from OK on it.
				if (await page.evaluate(() => document.getElementById('question-input').readOnly)) {
					await page.keyboard.press('ArrowDown');
					await page.keyboard.press('Enter');
					await page.keyboard.type(words);
				} else await page.fill('#question-input', words);
				await page.press('#question-input', 'Enter');
				await page.waitForSelector('#question-field', {state: 'hidden'});
			}));
			await settled(here);
			return;
		}
		// Everyone else leaves, and joins again by the new link.
		for (const one of others) {
			gone(one);
			await one.page.click('#room-leave');
			await one.close();
			await arrive(one.name, distance());
		}
		if (tv) {
			await tv.close();
			await watchTv();
		}
		await settled([owner.page]);
	};

	try {
		for (const name of names.splice(0, 3)) await arrive(name, distance());
		await everyone[0].page.click('#tool-screen');
		everyone[0].screen = true;
		// Evenings with passwords have the TV half the time.
		if (number % 4 === 2 || number % 16 === 7) await watchTv();
		tell(`Ana, Ben and Cy${tv ? ' and a TV' : ''}, Ana sharing`);
		await whole();
		for (let moment = 0; moment < MOMENTS; moment++) {
			if (changes && moment in PASSWORDS) await repassword(PASSWORDS[moment]);
			// One thing, or two or three within 0.3 seconds, to different people.
			const things = [], busy = new Set();
			for (let count = pick([1, 1, 2, 2, 3]); count > 0; count--) {
				const one = pick(everyone.filter((each) => !busy.has(each)));
				if (!one) break;
				const may = Object.values(events).filter(({can}) => can(one, everyone.length));
				const bag = may.flatMap((event) => new Array(event.often).fill(event));
				busy.add(one);
				const [words, act] = pick(bag).choose(one);
				things.push({words, act, wait: Math.round(next() * 300)});
			}
			if (everyone.length && look() < 0.6) {
				const one = everyone[Math.floor(look() * everyone.length)];
				const kinds = Object.values(looks);
				const [words, act] = kinds[Math.floor(look() * kinds.length)](one);
				things.push({words, act, wait: Math.round(look() * 300)});
			}
			if (everyone.length && extra() < 0.5) {
				const one = everyone[Math.floor(extra() * everyone.length)];
				const kinds = Object.values(extras);
				const [words, act] = kinds[Math.floor(extra() * kinds.length)](one);
				things.push({words, act, wait: Math.round(extra() * 300)});
			}
			if (everyone.length && mix() < 0.4) {
				const [words, act] = mixer(everyone[Math.floor(mix() * everyone.length)]);
				things.push({words, act, wait: Math.round(mix() * 300)});
			}
			// What is said while a page is loading, nobody promised it.
			for (const one of everyone.filter(({away}) => away)) Object.assign(one, {lines: [], away: false});
			tell(things.map(({words, wait}) => `${words} (${wait} ms)`).join(', '));
			await Promise.all(things.map(async ({act, wait}) => {
				await sleep(wait);
				await act();
			}));
			// Now and then the next thing does not wait until all is well again.
			if (next() < 0.7) await whole();
		}
		await whole();
		await sleep(2000);
		await whole();
	} finally {
		await Promise.all([...everyone, ...(tv ? [tv] : [])].map((one) => one.close()));
	}
};

const {HYWT_EVENING: one, HYWT_EVENINGS: count} = process.env;
const numbers = one ? one.split(",").map(Number)
	: count ? Array.from({length: Number(count)}, () => Math.floor(Math.random() * 1e9)) : EVENINGS;
for (const number of numbers) {
	test(`evening ${number}: everyone there sees and hears everyone, whatever happens at once`,
		() => evening(number));
}
