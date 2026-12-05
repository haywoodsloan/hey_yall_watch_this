// A microphone icon that fills from the bottom with how loud its microphone is: this person's
// own in the toolbar, and each person's in the people panel.

import {fillFor, settle} from './level.js';

const SVG = 'http://www.w3.org/2000/svg';
// The body of the sprite's microphone (index.html's #i-mic, and the #i-mic-body that clips the
// fill to its shape), in the icon's 24 unit box, and how many heights the fill is drawn at.
const TOP = 2.5, LEFT = 9, WIDTH = 6, HEIGHT = 11, STEPS = 22;

class MicMeter {
	constructor(fill) {
		this.fill = fill;
		this.shown = 0;
		this.at = 0;
		this.drawn = -1;
		this.draw();
	}

	// Draws how loud the microphone is at `now` (ms): `loudness` is its RMS, 0 to 1.
	show(loudness, now) {
		this.shown = settle(this.shown, fillFor(loudness), now - this.at);
		this.at = now;
		this.draw();
	}

	// Empties the icon at once: its microphone is off.
	clear() {
		this.shown = 0;
		this.draw();
	}

	// Touches the page only when the fill moved a step.
	draw() {
		const step = Math.round(this.shown * STEPS);
		if (step === this.drawn) return;
		this.drawn = step;
		const height = step * HEIGHT / STEPS;
		this.fill.setAttribute('y', String(TOP + HEIGHT - height));
		this.fill.setAttribute('height', String(height));
	}
}

// Puts a meter in `svg`, an icon that shows the sprite's microphone (dom.js's `icon`): a filled
// shape under the outline. The icon takes the sprite's own 24 unit box, so the two line up.
export const micMeter = (svg) => {
	const fill = document.createElementNS(SVG, 'rect');
	fill.setAttribute('class', 'mic-fill');
	fill.setAttribute('x', String(LEFT));
	fill.setAttribute('width', String(WIDTH));
	fill.setAttribute('clip-path', 'url(#i-mic-body)');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.prepend(fill);
	return new MicMeter(fill);
};
