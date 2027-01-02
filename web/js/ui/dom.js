// Small helpers for building the page: the site has no framework and no build step.

const SVG = 'http://www.w3.org/2000/svg';

export const $ = (id) => document.getElementById(id);

// An element with `props` (className, text, title, and so on) and `children`.
export const el = (tag, props, ...children) => {
	const node = document.createElement(tag);
	for (const [name, value] of Object.entries(props || {})) {
		if (name === 'text') node.textContent = value;
		else if (name === 'on') {
			for (const [event, handler] of Object.entries(value)) node.addEventListener(event, handler);
		} else if (name in node) node[name] = value;
		else node.setAttribute(name, value);
	}
	for (const child of children) {
		if (child) node.append(child);
	}
	return node;
};

// An icon from the sprite in index.html; `swap(icon, name)` changes which.
export const icon = (name) => {
	const svg = document.createElementNS(SVG, 'svg');
	svg.setAttribute('class', 'icon');
	svg.setAttribute('aria-hidden', 'true');
	const use = document.createElementNS(SVG, 'use');
	use.setAttribute('href', `#i-${name}`);
	svg.append(use);
	return svg;
};
// A badge's word: shown, or with `unseen` kept only for a screen reader (app.css's
// `.visually-hidden`), as on a badge that shows just its icon.
export const label = (text, unseen) =>
	el('span', unseen ? {text, className: 'visually-hidden'} : {text});
export const swap = (svgOrUse, name) => {
	const use = svgOrUse.tagName.toLowerCase() === 'use' ? svgOrUse : svgOrUse.firstChild;
	const href = `#i-${name}`;
	if (use.getAttribute('href') !== href) use.setAttribute('href', href);
};

// A small button that is only an icon; `label` is what it does, for a pointer and a reader.
export const iconButton = (name, label, onClick) => {
	const button = el('button', {type: 'button', className: 'icon-button', title: label},
		icon(name));
	button.setAttribute('aria-label', label);
	button.addEventListener('click', (event) => {
		event.stopPropagation();
		onClick(event);
	});
	return button;
};
export const relabel = (button, name, label, off) => {
	swap(button.firstChild, name);
	if (button.title !== label) {
		button.title = label;
		button.setAttribute('aria-label', label);
	}
	button.classList.toggle('off', !!off);
};

// Cancels a timer of `win`, a window that may be gone: a popped-out screen's (ui/popouts.js)
// can be taken to another site, after which its old handle throws at any use. Its timers went
// with it.
export const clearTimer = (win, timer) => {
	try {
		win?.clearTimeout(timer);
	} catch (e) { /* gone */ }
};

// Sets a property only when it differs, so a redraw that changes nothing touches nothing.
export const set = (node, name, value) => {
	if (node[name] !== value) node[name] = value;
};
