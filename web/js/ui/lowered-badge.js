// The accent-colored badge a viewer sees on someone else's screen while this page gets less
// of it than it could (engine/watch.js's `lowered`): "H.264" while the share goes out to
// everyone in H.264 because of this page, the codec this page gets ("H.264", "HEVC", or
// "AV1") while another viewer's computer converts the share to it for this page
// (engine/convert.js), "Half rate" at half the frame rate, and the small picture's height
// ("720p", or "540p" where the sharer chose a 540p quality) with only the world layer. Its
// note (hover, focus, or tap) says why: this browser cannot play the stream as sent, or this
// computer could not keep up, in which case the page tries the better form again by itself,
// and a "Try again now" button in the note tries it at once (`Watcher.restore`), or the
// computer that was converting the stream for this browser has stopped for a moment (the
// small picture while the room finds it a converter again: engine/cover.js's SPARE_MS), with
// no button.
//
// Where the person could do something about a browser that cannot play HEVC (browser.js's
// `codecFix`), the note says what: Edge on Windows gets a button that opens the Microsoft Store
// on the HEVC extensions, and a browser with graphics acceleration off is told to switch it on.
//
// Only this page's viewer is told: labelled on the stream's own tile (ui/tiles.js), and as a
// compact icon in the sharer's row of the people panel (ui/people.js), whose note has the same
// words and button. It is their browser or computer that the stream was lowered for, and a
// stream they cannot see is no concern of theirs.

import {codecHelp, openHevcStore} from '../browser.js';
import {codecName} from '../engine/ladder.js';
import {el, icon, label, set} from './dom.js';
import {closeTip, tip} from './tip.js';

// What this browser could use, once it is known: 'hevc', 'gpu', or ''.
let fix = '';
codecHelp.then((found) => { fix = found; });

const LABELS = {plain: 'H.264', half: 'Half rate'};
// The line for each thing a person could do (`codecFix`).
const HELP = {
	hevc: 'Edge can play HEVC once Microsoft\'s HEVC Video Extensions are installed and Edge is '
		+ 'restarted.',
	gpu: 'It can play HEVC once "Use graphics acceleration when available" is switched on in its '
		+ 'settings.',
};
// The small picture's height as the person reads it, 720p where the watch does not know it.
const small = (lowered) => `${lowered.height > 0 ? lowered.height : 720}p`;
// A converted stream is named by the codec this page gets it in.
const labelOf = (lowered) => (lowered.what === 'small' ? small(lowered)
	: lowered.what === 'converted' ? codecName(lowered.to) || 'H.264'
		: LABELS[lowered.what] || '');

const note = (name, lowered, restore) => {
	const {what, cause} = lowered;
	// What the person could do so this browser plays the stream as sent: only ever for HEVC it
	// was kept from, sent as H.264 or converted.
	const help = (what === 'plain' || what === 'converted') && cause === 'browser'
		&& codecName(lowered.codec) === 'HEVC' ? fix : '';
	const lines = [];
	if (what === 'plain') {
		// The stronger codec the stream would be in: AV1, or the sharer's GPU's HEVC.
		const codec = codecName(lowered.codec) || 'AV1';
		const why = cause === 'browser' ? `This browser doesn't support ${codec}`
			: `This computer couldn't keep up with ${codec} video`;
		lines.push(`${why}, so it gets ${name}'s stream in H.264 instead, which requires about `
			+ 'twice as much bandwidth.');
		if (cause !== 'browser') {
			lines.push(`It will automatically try ${codec} again every few minutes.`);
		} else if (help) lines.push(HELP[help]);
	} else if (what === 'converted') {
		// The codec the stream is in, and the one this page gets instead.
		const codec = codecName(lowered.codec) || 'AV1', to = codecName(lowered.to) || 'H.264';
		const why = cause === 'browser' ? `This browser doesn't support ${codec}`
			: `This computer couldn't keep up with ${codec} video`;
		lines.push(`${why}, so another viewer's computer is converting ${name}'s stream to ${to} `
			+ `for it. Everyone else still gets ${codec}.`);
		if (cause !== 'browser') {
			lines.push(`It will automatically try ${codec} again every few minutes.`);
		} else if (help) lines.push(HELP[help]);
	} else if (what === 'half') {
		lines.push(`This computer couldn't keep up with ${name}'s stream, so it is showing at `
			+ 'half the frame rate.');
		lines.push('It will automatically try the full frame rate again every few minutes.');
	} else if (cause === 'waiting') {
		lines.push(`The computer that was converting ${name}'s stream for this browser has stopped `
			+ `for a moment, so it is showing at ${small(lowered)}. A higher quality will come back `
			+ 'by itself within a few seconds.');
	} else if (cause === 'browser') {
		lines.push(`This browser can't play ${name}'s stream at full quality, so it is showing `
			+ `at ${small(lowered)}.`);
	} else {
		lines.push(`This computer couldn't keep up with ${name}'s stream, so it is showing at `
			+ `${small(lowered)}.`);
		lines.push('It will automatically try a higher quality again every few minutes.');
	}
	const nodes = lines.map((text) => el('p', {text}));
	if (help === 'hevc') {
		const store = el('button', {className: 'button tip-action', type: 'button',
			text: 'Open the Microsoft Store'});
		store.addEventListener('click', () => {
			openHevcStore(store.ownerDocument);
			closeTip();
		});
		nodes.push(store);
	}
	if (cause === 'behind' && restore) {
		const again = el('button', {className: 'button tip-action', type: 'button',
			text: 'Try again now'});
		again.addEventListener('click', () => {
			restore();
			closeTip();
		});
		nodes.push(again);
	}
	return nodes;
};

// A badge that stays hidden until `show` is given what was lowered. `restore` tries the stream
// at its best again at once, for a computer that fell behind. A `compact` one shows only its
// icon; its words stay as its name for a screen reader (ui/dom.js's `label`).
export const loweredBadge = (className, restore, {compact = false} = {}) => {
	let who = '', now = null;
	const words = label('', compact);
	const node = el('span', {className: `lowered-badge ${className}`, hidden: true},
		icon('warning'), words);
	node.classList.toggle('compact', compact);
	tip(node, () => note(who, now, restore));
	return {
		node,
		// `name`'s screen as this page gets it: `lowered` is {what, cause}, or null for nothing
		// lowered, which takes the badge away.
		show(name, lowered) {
			who = name;
			now = lowered || null;
			if (!now) closeTip(node);
			else set(words, 'textContent', labelOf(now));
			set(node, 'hidden', !now);
		},
	};
};
