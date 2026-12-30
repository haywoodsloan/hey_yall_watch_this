// The sound controls for one stream someone shares: a mute button, a volume slider from 0% to
// 500%, and its percentage, which reads as plain words until it is pointed at and takes a number
// typed over it. A tile and the people panel each show one for the same stream, so both read the
// stream's watcher every redraw rather than keeping a value of their own.

import {el, iconButton, relabel, set} from './dom.js';

export const MAX_PERCENT = 500, STEP_PERCENT = 5;

// The percentage someone typed as `text`, with or without its sign, as a whole number no larger
// than MAX_PERCENT, or null for anything that is not one.
export const readPercent = (text) => {
	const typed = /^\s*(\d+(?:[.,]\d*)?)\s*%?\s*$/.exec(text);
	return typed ? Math.min(MAX_PERCENT, Math.round(Number(typed[1].replace(',', '.')))) : null;
};

// `what` names the sound for a label, such as "Ana's screen".
export const volumeControl = (watcher, what, changed) => {
	const mute = iconButton('sound', '', () => {
		watcher.muted = !watcher.muted;
		// Unmuting something turned all the way down would still be silent.
		if (!watcher.muted && watcher.level <= 0) watcher.level = 1;
		changed();
	});
	const slider = el('input', {type: 'range', min: '0', max: String(MAX_PERCENT),
		step: String(STEP_PERCENT)});
	slider.setAttribute('aria-label', `Volume of ${what}`);
	const value = el('input', {type: 'text', className: 'volume-value', inputMode: 'numeric',
		autocomplete: 'off', maxLength: 6});
	value.setAttribute('aria-label', `Volume of ${what}, as a percentage`);
	const take = (percent) => {
		watcher.level = percent / 100;
		// Turning it up is asking to hear it.
		if (percent > 0) watcher.muted = false;
	};
	slider.addEventListener('input', () => {
		take(Math.max(0, Math.min(MAX_PERCENT, Number(slider.value) || 0)));
		changed();
	});
	for (const node of [slider, value]) {
		for (const type of ['click', 'dblclick', 'pointerdown']) {
			node.addEventListener(type, (event) => event.stopPropagation());
		}
	}
	// The words the box opened with, while it is typed in: a redraw leaves it alone then.
	let opened = null;
	value.addEventListener('focus', () => {
		opened = `${Math.round(watcher.level * 100)}%`;
		value.value = opened;
		value.select();
	});
	// Enter, or leaving the box, keeps a number typed there. Escape, or anything else, does not.
	value.addEventListener('keydown', (event) => {
		if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === 'Escape') value.value = opened;
		value.blur();
	});
	value.addEventListener('blur', () => {
		const percent = value.value === opened ? null : readPercent(value.value);
		opened = null;
		if (percent !== null) take(percent);
		update();
		// Not at once: a stream that ends takes its controls away, which blurs this box while the
		// page is still being redrawn.
		queueMicrotask(changed);
	});
	const node = el('div', {className: 'volume'}, mute, slider, value);
	const update = () => {
		const percent = Math.round(watcher.level * 100);
		const silent = watcher.muted || percent <= 0;
		relabel(mute, silent ? 'sound-off' : 'sound', `${watcher.muted ? 'Unmute' : 'Mute'} ${what}`,
			watcher.muted);
		if (document.activeElement !== slider || Number(slider.value) !== percent) {
			set(slider, 'value', String(percent));
		}
		if (opened === null) set(value, 'value', watcher.muted ? 'Muted' : `${percent}%`);
	};
	update();
	return {node, update};
};
