// A line of text as the robot voice's engine (flite.js) should be handed it: signs said by
// name, camelCase as two words, and in pieces short enough to be made while the one before
// plays. The engine itself says numbers and sounds out words it does not know. Pure.

// The signs said by name. Others only part words.
const SIGNS = {'>': 'greater than', '<': 'less than', '=': 'equals', '+': 'plus', '%': 'percent',
	'&': 'and', '@': 'at', '#': 'hash', '*': 'star', '/': 'slash', '\\': 'backslash',
	'|': 'pipe', '_': 'underscore', '^': 'caret', '~': 'tilde'};

// The longest piece made at once, in characters.
export const MOST = 200;

// `text` in plain ASCII, as it is said.
export const spoken = (text) => String(text)
	.normalize('NFKD').replace(/\p{M}/gu, '')
	.replace(/[’‘]/g, "'")
	.replace(/[–—]|--+/g, ', ')
	.replace(/([a-z])([A-Z])/g, '$1 $2')
	.replace(/([A-Za-z0-9])_+(?=[A-Za-z0-9])/g, '$1 ')
	.replace(/=>/g, ' arrow ')
	.replace(/''|""|``/g, ' ')
	.replace(/\.{2,}|…/g, ', ')
	// A dot inside a name or after a bracket, as in app.js and f().x, but not in e.g. or 1.5.
	.replace(/([A-Za-z0-9]{2}|[)\]}])\.(?=[A-Za-z])/g, '$1 dot ')
	.replace(/[<>=+%&@#*/\\|_^~]/g, (sign) => ` ${SIGNS[sign]} `)
	.replace(/[(){}[\]]/g, ', ')
	.replace(/[^\x20-\x7e]|["`]/g, ' ')
	// Of the marks in a row only the last is kept, and none at the start.
	.replace(/(?:[,;:]\s*)+(?=[.,;:!?])/g, '')
	.replace(/\s+([.,;:!?])/g, '$1')
	.replace(/\s+/g, ' ')
	.replace(/^[\s.,;:!?]+/, '')
	.trim();

// `text` as the pieces to make one at a time: sentences (the end of e.g. is not one's end), and
// a long one cut at a comma, or else at a space.
export const pieces = (text) => {
	const out = [];
	for (const sentence of spoken(text).split(/(?<=[!?;]|[A-Za-z0-9]{2}\.)\s+/)) {
		let rest = sentence;
		while (rest.length > MOST) {
			const start = rest.slice(0, MOST + 1);
			const cut = [start.lastIndexOf(', ') + 1, start.lastIndexOf(' ')].find((at) => at > 0)
				|| MOST;
			out.push(rest.slice(0, cut).trim());
			rest = rest.slice(cut).trim();
		}
		out.push(rest);
	}
	return out.filter((piece) => /[A-Za-z0-9]/.test(piece));
};
