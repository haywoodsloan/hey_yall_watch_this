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
export const volumeControl = (watcher, sound, changed) => {
	let what = sound;
	const mute = iconButton('sound', '', () => {
		watcher.muted = !watcher.muted;
		// Unmuting something turned all the way down would still be silent.
		if (!watcher.muted && watcher.level <= 0) watcher.level = 1;
		changed();
	});
	const slider = el('input', {type: 'range', min: '0', max: String(MAX_PERCENT),
		step: String(STEP_PERCENT)});
	const value = el('input', {type: 'text', className: 'volume-value', inputMode: 'numeric',
		autocomplete: 'off', maxLength: 6});
	value.setAttribute('aria-label', `Volume of ${what}, as a percentage`);
	slider.addEventListener('input', () => {
		const percent = Math.max(0, Math.min(MAX_PERCENT, Number(slider.value) || 0));
		watcher.level = percent / 100;
		// Moving the slider is asking to hear it.
		if (percent > 0) watcher.muted = false;
		changed();
	});
	for (const node of [slider, value]) {
		for (const type of ['click', 'dblclick', 'pointerdown']) {
			node.addEventListener(type, (event) => event.stopPropagation());
		}
	}
	// Whether the box is open, when a redraw leaves it alone, and whether what it holds is to be
	// kept once it closes.
	let open = false, keep = false;
	value.addEventListener('focus', () => {
		if (open) return;
		open = true;
		keep = false;
		value.classList.remove('words');
		value.value = `${Math.round(watcher.level * 100)}%`;
		value.select();
	});
	value.addEventListener('input', () => { keep = true; });
	// Enter keeps the number there, and leaving the box keeps one that was typed. Escape does not,
	// and nor is anything kept that is no number.
	value.addEventListener('keydown', (event) => {
		if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
		event.preventDefault();
		event.stopPropagation();
		keep = event.key === 'Enter';
		value.blur();
	});
	value.addEventListener('blur', () => {
		// Another window taking the focus is not leaving the box.
		if (document.activeElement === value) return;
		const percent = keep ? readPercent(value.value) : null;
		open = false;
		if (percent !== null) {
			watcher.level = percent / 100;
			// Entering a number is asking to hear it, also the one it had while muted.
			watcher.muted = false;
		}
		update();
		// Not at once: a stream that ends takes its controls away, which blurs this box while the
		// page is still being redrawn.
		queueMicrotask(changed);
	});
	const node = el('div', {className: 'volume'}, mute, slider, value);
	// `renamed` where the sound's name has changed, such as with its sharer's.
	const update = (renamed = what) => {
		what = renamed;
		if (slider.getAttribute('aria-label') !== `Volume of ${what}`) {
			slider.setAttribute('aria-label', `Volume of ${what}`);
		}
		const percent = Math.round(watcher.level * 100);
		const silent = watcher.muted || percent <= 0;
		relabel(mute, silent ? 'sound-off' : 'sound', `${watcher.muted ? 'Unmute' : 'Mute'} ${what}`,
			watcher.muted);
		if (slider.ownerDocument.activeElement !== slider || Number(slider.value) !== percent) {
			set(slider, 'value', String(percent));
		}
		if (!open) set(value, 'value', watcher.muted ? 'Muted' : `${percent}%`);
		value.classList.toggle('words', watcher.muted && !open);
	};
	update();
	return {node, update};
};
