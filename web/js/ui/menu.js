// A menu a toolbar button opens: its items are the elements in it with a `data-level`, and
// picking one runs `choose(level)`. Noise cancelling's, while it is off, asks at which level to
// turn it on (while it is on, its button just turns it off; room-view.js decides which). The
// quality menu lists the qualities a screen can be shared at.
//
// The menu sits inside the toolbar, above the button, so in full screen it floats in and out
// with the toolbar. It is placed with `element.style` (the page's CSP allows no style
// attributes), kept inside the window where the button is near an edge.

const EDGE = 8;

export class Menu {
	// `choose(level)` runs when a level is picked.
	constructor(button, menu, choose) {
		this.button = button;
		this.menu = menu;
		this.items = [...menu.querySelectorAll('[data-level]')];
		for (const item of this.items) {
			item.addEventListener('click', (event) => {
				event.stopPropagation();
				this.close(true);
				choose(item.dataset.level);
			});
		}
		menu.addEventListener('keydown', (event) => this.key(event));
		// A press anywhere else closes it; the button's own click toggles it.
		document.addEventListener('pointerdown', (event) => {
			if (!this.open || menu.contains(event.target) || button.contains(event.target)) return;
			this.close(false);
		}, true);
		menu.addEventListener('focusout', (event) => {
			const next = event.relatedTarget;
			if (this.open && next && !menu.contains(next) && next !== button) this.close(false);
		});
	}

	get open() {
		return !this.menu.hidden;
	}

	// Opens it with its focus on `level`, the one last chosen. The menu marks what it needs to
	// itself (the quality menu, the quality in use; noise cancelling's, nothing, as it opens only
	// while neither level is on).
	show(level) {
		this.menu.hidden = false;
		this.button.setAttribute('aria-expanded', 'true');
		this.place();
		(this.items.find((item) => item.dataset.level === level) || this.items[0]).focus();
	}

	close(refocus) {
		if (!this.open) return;
		this.menu.hidden = true;
		this.button.setAttribute('aria-expanded', 'false');
		if (refocus) this.button.focus();
	}

	place() {
		this.menu.style.left = '';
		const box = this.menu.getBoundingClientRect();
		const over = box.right - (window.innerWidth - EDGE);
		const shift = over > 0 ? -over : Math.max(0, EDGE - box.left);
		if (shift) this.menu.style.left = `${Math.round(shift)}px`;
	}

	key(event) {
		const at = this.items.indexOf(document.activeElement);
		const count = this.items.length;
		const move = {ArrowDown: at + 1, ArrowUp: at - 1 + count, Home: 0, End: count - 1}[event.key];
		if (move !== undefined) {
			event.preventDefault();
			this.items[(move + count) % count].focus();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			this.close(true);
		} else if (event.key === 'Tab') {
			this.close(false);
		}
	}
}
