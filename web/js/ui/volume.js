// The sound controls for one stream someone shares: a mute button and a volume slider from 0%
// to 500%. A tile and the people panel each show one for the same stream, so both read the
// stream's watcher every redraw rather than keeping a value of their own.

import {el, iconButton, relabel, set} from './dom.js';

export const MAX_PERCENT = 500, STEP_PERCENT = 5;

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
	const value = el('span', {className: 'volume-value'});
	const take = () => {
		const percent = Math.max(0, Math.min(MAX_PERCENT, Number(slider.value) || 0));
		watcher.level = percent / 100;
		// Moving the slider is asking to hear it.
		if (percent > 0) watcher.muted = false;
		changed();
	};
	slider.addEventListener('input', take);
	for (const type of ['click', 'dblclick', 'pointerdown']) {
		slider.addEventListener(type, (event) => event.stopPropagation());
	}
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
		set(value, 'textContent', watcher.muted ? 'Muted' : `${percent}%`);
	};
	update();
	return {node, update};
};
