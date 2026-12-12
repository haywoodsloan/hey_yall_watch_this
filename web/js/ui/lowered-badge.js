// The amber badge a viewer sees on someone else's screen while this page gets less of it than
// it could (engine/watch.js's `lowered`): "H.264" while the share goes out to everyone in H.264
// because of this page, "Half rate" at half the frame rate, "540p" with only the world layer.
// Its note (hover, focus, or tap) says why: this browser cannot play the stream as sent, or this
// computer could not keep up, in which case the page tries the better form again by itself.
//
// Only this page's viewer is told, of the streams it watches: it is their browser or computer
// that the stream was lowered for.

import {el, icon, set} from './dom.js';
import {closeTip, tip} from './tip.js';

const LABELS = {plain: 'H.264', half: 'Half rate', small: '540p'};

const note = (name, lowered) => {
	const {what, cause} = lowered;
	const lines = [];
	if (what === 'plain') {
		const why = cause === 'browser' ? 'This browser doesn\'t support AV1'
			: 'This computer couldn\'t keep up with AV1 video';
		lines.push(`${why}, so ${name}'s stream is automatically using H.264 for everyone `
			+ 'instead, which requires about twice as much bandwidth.');
		if (cause !== 'browser') lines.push('It will automatically try AV1 again every few minutes.');
	} else if (what === 'half') {
		lines.push(`This computer couldn't keep up with ${name}'s stream, so it is showing at `
			+ 'half the frame rate.');
		lines.push('It will automatically try the full frame rate again every few minutes.');
	} else if (cause === 'browser') {
		lines.push(`This browser can't play ${name}'s stream at full quality, so it is showing `
			+ 'at 540p.');
	} else {
		lines.push(`This computer couldn't keep up with ${name}'s stream, so it is showing at 540p.`);
		lines.push('It will automatically try a higher quality again every few minutes.');
	}
	return lines.map((text) => el('p', {text}));
};

// A badge that stays hidden until `show` is given what was lowered.
export const loweredBadge = (className) => {
	let who = '', now = null;
	const label = el('span');
	const node = el('span', {className: `lowered-badge ${className}`, hidden: true},
		icon('warning'), label);
	tip(node, () => note(who, now));
	return {
		node,
		// `name`'s screen as this page gets it: `lowered` is {what, cause}, or null for nothing
		// lowered, which takes the badge away.
		show(name, lowered) {
			who = name;
			now = lowered || null;
			if (!now) closeTip(node);
			else set(label, 'textContent', LABELS[now.what] || '');
			set(node, 'hidden', !now);
		},
	};
};
