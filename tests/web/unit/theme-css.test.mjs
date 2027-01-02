// The themes' colors in web/css/app.css: the palettes and their two copies against the table
// in specs/011-color-themes/spec.md, every contrast pair of that spec in all eleven themes, and
// no color written anywhere else but where the spec keeps one fixed.

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

const read = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const css = read('web/css/app.css').replace(/\/\*[\s\S]*?\*\//g, '');
const spec = read('specs/011-color-themes/spec.md');
const script = read('web/js/theme.js');

const squeeze = (text) => text.trim().replace(/\s+/g, ' ');

// Every rule, with the at-rules around it; the frames of @keyframes among them.
const parse = (text, media = '') => {
	const rules = [];
	let at = 0;
	for (let open = text.indexOf('{'); open >= 0; open = text.indexOf('{', at)) {
		let depth = 1, end = open + 1;
		for (; depth; end++) {
			if (text[end] === '{') depth++;
			else if (text[end] === '}') depth--;
		}
		const selector = squeeze(text.slice(at, open)), body = text.slice(open + 1, end - 1);
		if (selector.startsWith('@')) rules.push(...parse(body, `${media}${selector} `));
		else {
			rules.push({media: media.trim(), selector, decls: body.split(';').map(squeeze)
				.filter(Boolean).map((decl) => [decl.slice(0, decl.indexOf(':')),
					decl.slice(decl.indexOf(':') + 1).trim()])});
		}
		at = end;
	}
	return rules;
};
const rules = parse(css);
const declares = (rule, name) => rule.decls.some(([prop]) => prop === name);
const value = (rule, name) => (rule.decls.find(([prop]) => prop === name) || [])[1];
const selectors = (rule) => rule.selector.split(/,\s*/);

const idOf = (name) => name.toLowerCase().replace(/ /g, '-');

// The spec's two palette tables: id -> {name: hex}.
const table = (() => {
	const themes = {};
	let columns = null;
	for (const line of spec.split(/\r?\n/)) {
		const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
		if (cells[0] === 'Theme' && (cells[1] === 'bg' || cells[1] === 'accent')) columns = cells;
		else if (!cells.length) columns = null;
		else if (columns && !cells[0].startsWith('---')) {
			const theme = themes[idOf(cells[0])] || (themes[idOf(cells[0])] = {});
			columns.slice(1).forEach((name, index) => {
				theme[name] = cells[index + 1].replace(/`/g, '');
			});
		}
	}
	return themes;
})();
const ids = Object.keys(table);

const palettes = rules.filter((rule) => !rule.media && declares(rule, '--bg'));
const paletteOf = (id) => palettes.find((rule) => selectors(rule).includes(`[data-theme="${id}"]`));
const derived = rules.find((rule) => !rule.media && declares(rule, '--soft'));
const MIX = /^color-mix\(in srgb, var\(--([\w-]+)\) (\d+)%, var\(--([\w-]+)\)\)$/;

// A theme's color by its name in the spec, as [r, g, b].
const colorOf = (id, name) => {
	const own = value(paletteOf(id), name === 'control-border' ? '--edge' : `--${name}`);
	if (own) return [1, 3, 5].map((at) => parseInt(own.slice(at, at + 2), 16));
	const [, one, share, other] = MIX.exec(value(derived, `--${name}`));
	const a = colorOf(id, one), b = colorOf(id, other);
	return a.map((part, at) => part * share / 100 + b[at] * (1 - share / 100));
};
const luminance = (color) => {
	const [r, g, b] = color.map((part) => part / 255)
		.map((part) => (part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4));
	return .2126 * r + .7152 * g + .0722 * b;
};
const contrast = (one, other) => {
	const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
	return (light + .05) / (dark + .05);
};

test('the palettes, the script\'s bg, and the arrows are the spec\'s table', () => {
	assert.equal(ids.length, 11);
	assert.equal(palettes.length, 11);
	for (const id of ids) {
		const rule = paletteOf(id);
		assert.ok(rule, id);
		assert.equal(Object.keys(table[id]).length, 14, id);
		for (const [name, hex] of Object.entries(table[id])) {
			const prop = name === 'control-border' ? '--edge' : `--${name}`;
			assert.equal(value(rule, prop), hex, `${id} ${name}`);
		}
		assert.equal(value(rule, 'color-scheme'), id === 'solarized-light' ? 'light' : 'dark', id);
		assert.ok(value(rule, '--arrow').includes(`stroke='%23${table[id].muted.slice(1)}'`),
			`${id}'s arrow is its muted`);
	}
	const bg = Object.fromEntries([...script.slice(script.indexOf('const BG'),
		script.indexOf('};')).matchAll(/'?([\w-]+)'?: '(#[0-9a-f]{6})'/g)].map((m) => [m[1], m[2]]));
	assert.deepEqual(bg, Object.fromEntries(ids.map((id) => [id, table[id].bg])));
});

test('the mixes are the spec\'s, and declared wherever a theme is', () => {
	const recipes = [...spec.matchAll(/^\| ([a-z-]+) \| ([a-z-]+) (\d+)% ([a-z-]+) \|/gm)];
	assert.equal(recipes.length, 16);
	for (const [, name, one, share, other] of recipes) {
		assert.deepEqual(MIX.exec(value(derived, `--${name}`)).slice(1), [one, share, other], name);
	}
	assert.equal(value(derived, '--control-border'), 'var(--edge)');
	const everywhere = [':root', '[data-theme]', '.room.immersive .empty', '.sign-mark',
		'[data-theme="solarized-light"] #room-hands'];
	assert.deepEqual(selectors(derived), everywhere);
	assert.deepEqual(selectors(paletteOf('dark')), [':root', '[data-theme="dark"]',
		...everywhere.slice(2)]);
});

// The spec's contrast table: fronts, backs, and the least ratio.
const PAIRS = [
	[['text'], ['bg', 'surface', 'raised', 'hover'], 4.5],
	[['text'], ['note-bg', 'tip-hover', 'glow'], 4.5],
	[['soft'], ['surface', 'raised'], 4.5],
	[['muted'], ['bg', 'surface', 'raised', 'hover'], 4.5],
	[['muted'], ['note-bg', 'glow'], 4.5],
	[['accent'], ['bg', 'surface', 'raised', 'hover', 'note-bg'], 4.5],
	[['accent-strong'], ['surface', 'raised'], 4.5],
	[['accent-ink'], ['accent', 'accent-strong'], 4.5],
	[['on'], ['surface', 'raised', 'hover'], 4.5],
	[['on-text'], ['on-bg', 'on-hover'], 4.5],
	[['green'], ['surface', 'raised', 'hover', 'on-bg', 'on-hover'], 4.5],
	[['danger'], ['bg', 'surface', 'danger-bg'], 4.5],
	[['danger'], ['raised', 'hover'], 3],
	[['danger-text'], ['surface', 'raised', 'danger-bg', 'danger-hover'], 4.5],
	[['note-text'], ['note-bg', 'note-btn', 'note-btn-hover'], 4.5],
	[['accent'], ['bg', 'surface', 'raised', 'hover', 'note-bg', 'danger-bg', 'on-bg', 'glow'], 3],
	[['control-border'], ['bg', 'surface', 'raised', 'glow'], 3],
	[['muted'], ['note-bg', 'bg'], 3],
	[['on'], ['on-bg', 'surface'], 3],
	[['accent-strong'], ['hover'], 3],
];

test('every contrast pair passes in all eleven themes', () => {
	const failed = [];
	for (const id of ids) {
		for (const [fronts, backs, least] of PAIRS) {
			for (const front of fronts) {
				for (const back of backs) {
					const ratio = contrast(colorOf(id, front), colorOf(id, back));
					if (ratio < least) failed.push(`${id}: ${front} on ${back} ${ratio.toFixed(2)}`);
				}
			}
		}
	}
	assert.deepEqual(failed, []);
});

// A picture's cover is `raised` with a fifth of the picture's own color (chat-picture-view.js).
test('a picture\'s cover keeps its words readable on any picture\'s color in every theme', () => {
	const colors = {white: [255, 255, 255], black: [0, 0, 0], red: [255, 0, 0], green: [0, 255, 0],
		blue: [0, 0, 255], yellow: [255, 255, 0]};
	const failed = [];
	for (const id of ids) {
		const raised = colorOf(id, 'raised');
		for (const [name, color] of Object.entries(colors)) {
			const cover = raised.map((part, at) => part * .8 + color[at] * .2);
			const ratio = contrast(colorOf(id, 'text'), cover);
			if (ratio < 4.5) failed.push(`${id}: ${name} ${ratio.toFixed(2)}`);
		}
	}
	assert.deepEqual(failed, []);
});

test('over a white picture, what a tile draws can still be read', () => {
	const shade = (alpha) => [255, 255, 255].map((part) => part * (1 - alpha));
	const root = rules.find((rule) => !rule.media && declares(rule, '--backing'));
	const alpha = (name) => Number(/rgba\(0, 0, 0, (\.\d+)\)/.exec(value(root, name))[1]);
	const white = [255, 255, 255], dark = (name) => colorOf('dark', name);
	assert.ok(contrast(white, shade(alpha('--backing'))) >= 4.5);
	const bar = shade(alpha('--bar-backing'));
	assert.ok(contrast(white, bar) >= 4.5);
	assert.ok(contrast(dark('muted'), bar) >= 3, 'the slider\'s track');
	assert.ok(contrast(dark('accent'), bar) >= 3, 'the focus ring');
	for (const front of ['text', 'accent', 'danger']) {
		for (const back of ['raised', 'hover']) {
			assert.ok(contrast(dark(front), dark(back)) >= 4.5, `${front} on ${back}`);
		}
	}
	const relay = value(rules.find((rule) => declares(rule, '--relay')), '--relay');
	assert.ok(contrast(white, [1, 3, 5].map((at) => parseInt(relay.slice(at, at + 2), 16))) >= 4.5);
});

test('danger text is never on raised or hover, where it fails', () => {
	const drawn = rules.filter((rule) => value(rule, 'color') === 'var(--danger)')
		.flatMap(selectors);
	assert.deepEqual(drawn.sort(), ['.button.danger-quiet', '.chat-count.over', '.error',
		'.icon-button.off', '.people .icon-button.off', '.person-end .person-kick:hover',
		'.person-end .person-report.on', '.person-end .person-report:hover',
		'.person-tags .reported']);
});

// The colors the spec keeps the same in every theme, by the rule that writes them.
const SHADE = 'rgba(0, 0, 0, ';
const FIXED = {
	':root': ['#c62828', `${SHADE}.62)`, `${SHADE}.72)`],
	// High contrast's backings, on every element that sets a theme.
	':root, [data-theme], .room.immersive .empty, .sign-mark, [data-theme="solarized-light"] #room-hands':
		[`${SHADE}.85)`, `${SHADE}.85)`],
	// A picture's frame, full screen, and what a tile draws over a picture.
	'.tile-frame': ['#05060a'],
	'.tile:fullscreen': ['#000'],
	'.room.immersive': ['#000'],
	'.room.immersive .tile-frame': ['#000'],
	'.tile-wait': ['#fff', '#000'],
	'.tile-bar': ['#fff'],
	'.tile-name': ['#fff'],
	'.tile-name .status-sign.custom': ['#c9cedb'],
	'.tile-badge': ['#fff'],
	'.tile .volume-value': ['#fff'],
	'.relay-badge, .plain-badge, .lowered-badge': ['#fff'],
	'.tile-badges > :focus-visible, #stage-hidden:focus-visible, #stage-sound:focus-visible, .tile-view:focus-visible::after, .tile-reset:focus-visible, .tile-corner-reset:focus-visible, .tile-pop:focus-visible, .tile-back:focus-visible, #stage-back .chip:focus-visible, .mark-button:focus-visible, #stage-note-show:focus-visible':
		['#fff', '#000'],
	// Shadows, the page behind a dialog, and fade masks.
	'.card': [`${SHADE}.45)`],
	'.tip': [`${SHADE}.55)`],
	'.menu': [`${SHADE}.55)`],
	'.room.immersive .toolbar, .room.immersive .people': [`${SHADE}.6)`],
	'.dialog': [`${SHADE}.6)`],
	'.dialog::backdrop': [`${SHADE}.6)`],
	'.toast': [`${SHADE}.5)`],
	'.tip.small': [`${SHADE}.45)`],
	'.tv-menu': [`${SHADE}.6)`],
	'.people': [`${SHADE}.5)`],
	'.chat-list.scrolled': ['#000'],
	'.chat-box.scrolls .chat-scroll': ['#000', '#000'],
};

test('no other color is written outside the palettes', () => {
	const found = {};
	for (const rule of rules) {
		if (declares(rule, '--bg')) continue;
		for (const [, decl] of rule.decls) {
			const literals = decl.replace(/url\("[^"]*"\)/g, '')
				.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)|(?<![\w-])(?:white|black)(?![\w-])/gi);
			if (literals) (found[rule.selector] ||= []).push(...literals);
		}
	}
	assert.deepEqual(found, FIXED);
});
