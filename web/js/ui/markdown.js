// Markdown in a chat message: the text a person wrote, read when it is drawn, as a small tree
// of plain objects the Chat section (chat-view.js) turns into elements. Pure: no page, no
// library, importable in Node.
//
// It is a chat's markdown, not a document's. One line break is a line break, `> ` and `# `
// need their space, a numbered list's number is 1 to 3 digits, and anything not recognised
// shows exactly as typed. A link only ever goes to an http or https address the browser's URL
// parser takes. Someone else wrote the text, so every step is bounded in time, nothing nests
// without limit, and `parseMarkdown` never throws.
//
// The tree, blocks:
//   {type: 'paragraph' | 'heading', level?, children: [inline…]}, {type: 'code', text},
//   {type: 'quote', children: [block…]}, {type: 'list', ordered, start, items: [[block…], …]},
//   {type: 'rule'}
// and inline nodes:
//   {type: 'text', text} (line breaks are '\n' inside it), {type: 'code', text},
//   {type: 'strong' | 'em' | 'strike', children: [inline…]}, {type: 'link', href, children}

// Longer text is one paragraph with only bare addresses linked. A message is at most 1000
// characters (chat.js), so this is a second fence.
export const MAX_MARKDOWN_LENGTH = 4000;
// How deep lists and quotes nest; deeper content is read as paragraphs only.
const MAX_CONTAINERS = 4;
// How deep bold, italic, struck text, and links nest; deeper markers show as typed.
const MAX_INLINE_DEPTH = 8;
// How many round brackets a link's destination may hold open at once.
const MAX_PARENS = 32;

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const WHITE = /\s/u;
const WORD = /[\p{L}\p{N}]/u;
const ASCII_WORD = /[A-Za-z0-9]/;

// Addresses

const HTTP = /https?:\/\/[^\s<>"]+/iy;
const WWW = /www\.[^\s<>"]+/iy;
const AUTOLINK = /<(https?:\/\/[^\s<>]*)>/iy;
// What an address may not end in: punctuation that closes the sentence around it, and the
// marks of bold, italic, and struck text around it.
const ENDS = new Set([...'.,;:!?\'"’”»)]}>*_~']);
const OPENS = {')': '(', ']': '[', '}': '{'};
const MARKS = new Set(['*', '_', '~']);

// The address `text` names as a link's `href`, or '' for anything that is not http or https
// with a host. `www.` alone goes to https.
const webHref = (text) => {
	const www = /^www\./i.test(text);
	let url;
	try {
		url = new URL(www ? `https://${text}` : text);
	} catch (error) {
		return '';
	}
	if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return '';
	return url.href;
};

// The bare address that starts at `at` in `text`, as {end, href}, or null. `http://` and
// `https://` start one anywhere but after a letter or digit; `www.` only at the start of a
// word, with a dot in the host after it. A square bracket the address did not open ends it,
// so `[words https://…](…)` stays a link with words. Punctuation that ends a sentence stays
// outside, and so does a closing bracket the address did not open or a run of `*`, `_`, or
// `~` it does not hold earlier.
const addressAt = (text, at) => {
	const first = text[at], previous = at > 0 ? text[at - 1] : '';
	const www = first === 'w' || first === 'W';
	if (!www && first !== 'h' && first !== 'H') return null;
	if (previous && (ASCII_WORD.test(previous) || (www && '@/.'.includes(previous)))) return null;
	const pattern = www ? WWW : HTTP;
	pattern.lastIndex = at;
	const match = pattern.exec(text);
	if (!match) return null;
	let address = match[0];
	let open = 0;
	for (let index = 0; index < address.length; index++) {
		if (address[index] === '[') open++;
		else if (address[index] === ']' && --open < 0) {
			address = address.slice(0, index);
			break;
		}
	}
	const counts = {};
	for (const character of address) {
		if ('()[]{}'.includes(character)) counts[character] = (counts[character] || 0) + 1;
	}
	while (address && ENDS.has(address[address.length - 1])) {
		const end = address[address.length - 1];
		if (OPENS[end] && (counts[OPENS[end]] || 0) >= counts[end]) break;
		if (MARKS.has(end)) {
			let run = address.length - 1;
			while (run > 0 && address[run - 1] === end) run--;
			const earlier = address.indexOf(end);
			if (earlier < run) break;
			address = address.slice(0, run);
			continue;
		}
		if (OPENS[end]) counts[end]--;
		address = address.slice(0, -1);
	}
	if (!address) return null;
	const href = webHref(address);
	if (!href) return null;
	if (www) {
		const host = new URL(href).hostname;
		if (!host.startsWith('www.') || !host.slice(4).includes('.') || host.split('.').includes('')) {
			return null;
		}
	}
	return {end: at + address.length, href};
};

// `text` as parts to show: {text} for plain text and {text, href} for a bare address. The
// parts always add up to the text.
export const splitText = (text) => {
	text = String(text);
	const parts = [];
	let at = 0;
	const plain = (end) => {
		if (end <= at) return;
		const last = parts[parts.length - 1];
		if (last && !last.href) last.text += text.slice(at, end);
		else parts.push({text: text.slice(at, end)});
		at = end;
	};
	const starts = /https?:\/\/|www\./gi;
	for (let match = starts.exec(text); match; match = starts.exec(text)) {
		const found = addressAt(text, match.index);
		if (!found) continue;
		plain(match.index);
		parts.push({text: text.slice(match.index, found.end), href: found.href});
		at = found.end;
		starts.lastIndex = found.end;
	}
	plain(text.length);
	return parts;
};

// A link's words may not name another site than the one it goes to. An address in the words
// is one way to name a site. A bare host is another (`example.com`), read only by the endings
// sites commonly have and files do not, so `[readme.md](…)` is still a link.
const SITE_ENDINGS = new Set(['com', 'org', 'net', 'edu', 'gov', 'io', 'co', 'tv', 'gg', 'me',
	'app', 'dev', 'info', 'xyz', 'uk', 'us', 'ca', 'de', 'fr', 'au', 'be', 'to', 'ly']);
const BARE_HOST = /(?<![A-Za-z0-9@./-])(?:[A-Za-z0-9-]+\.)+([A-Za-z]{2,})(?![A-Za-z0-9-])/g;
// Characters that show as nothing, which could split a host so it is not read as one.
const UNSEEN = /[\u00ad\u200b-\u200d\u2060\ufeff]/g;
const siteOf = (host) => host.toLowerCase().replace(/^www\./, '');

// Whether `words` (a link's words) may go to `href`: every site they name is the one `href`
// goes to, or one it is part of (`example.com` for `www.example.com` or `clips.example.com`).
const honest = (words, href) => {
	const site = siteOf(new URL(href).hostname);
	const names = (host) => {
		const said = siteOf(host);
		return said === site || site.endsWith(`.${said}`);
	};
	return splitText(String(words).replace(UNSEEN, '')).every((part) => {
		if (part.href) return names(new URL(part.href).hostname);
		for (const match of part.text.matchAll(BARE_HOST)) {
			if (SITE_ENDINGS.has(match[1].toLowerCase()) && !names(match[0])) return false;
		}
		return true;
	});
};

const textNode = (text) => ({type: 'text', text});
const linkNode = (href, children) => ({type: 'link', href, children});
const addressNodes = (text) => splitText(text).map((part) =>
	(part.href ? linkNode(part.href, [textNode(part.text)]) : textNode(part.text)));

// Adjacent text nodes as one.
const joinText = (nodes) => {
	const joined = [];
	for (const node of nodes) {
		const last = joined[joined.length - 1];
		if (node.type === 'text' && last && last.type === 'text') last.text += node.text;
		else if (node.type !== 'text' || node.text) joined.push(node);
	}
	return joined;
};

// Inline

// The character before `at` and the one at `at`, whole even outside the Basic Multilingual
// Plane, or '' at either end.
const before = (text, at) => {
	if (at <= 0) return '';
	const low = text.charCodeAt(at - 1);
	return at > 1 && low >= 0xdc00 && low <= 0xdfff ? text.slice(at - 2, at) : text[at - 1];
};
const after = (text, at) => (at < text.length ? String.fromCodePoint(text.codePointAt(at)) : '');

// One paragraph's or heading's text as inline nodes. It reads left to right into a list of
// entries (text, finished nodes, the runs of `*`, `_`, and `~~` that may open or close
// formatting, and `[` and `![`), then pairs the runs as CommonMark does: each closing run
// looks back for the nearest opening run of its character, a link's words are paired on their
// own when its `]` is reached, and a search that failed is not repeated.
class Inline {
	constructor(source) {
		this.source = source;
		// The entries, a doubly linked list after `head`.
		this.head = {prev: null, next: null};
		this.tail = this.head;
		this.buffer = '';
		// The runs that may still open or close, newest last, linked by `before` and `after`.
		this.lastRun = null;
		this.order = 0;
		// Open `[` and `![`, newest last.
		this.brackets = [];
		// The backtick runs, found once, and the lengths that have no closing run further on.
		this.ticks = null;
		this.noTicks = new Set();
		// How deep each formatting node nests.
		this.depths = new Map();
	}

	push(entry) {
		entry.prev = this.tail;
		entry.next = null;
		this.tail.next = entry;
		this.tail = entry;
		return entry;
	}

	flush() {
		if (!this.buffer) return;
		this.push({kind: 'text', text: this.buffer});
		this.buffer = '';
	}

	append(entry) {
		this.flush();
		return this.push(entry);
	}

	appendNode(node) {
		return this.append({kind: 'node', node});
	}

	remove(entry) {
		entry.prev.next = entry.next;
		if (entry.next) entry.next.prev = entry.prev;
		else this.tail = entry.prev;
	}

	unstack(run) {
		if (run.before) run.before.after = run.after;
		if (run.after) run.after.before = run.before;
		else this.lastRun = run.before;
		run.before = run.after = null;
		run.stacked = false;
	}

	parse() {
		const source = this.source;
		let at = 0;
		while (at < source.length) {
			const character = source[at];
			if (character === '\\') {
				const next = source[at + 1];
				if (next !== undefined && ASCII_PUNCTUATION.test(next)) {
					this.buffer += next;
					at += 2;
				} else {
					this.buffer += character;
					at++;
				}
			} else if (character === '`') {
				at = this.code(at);
			} else if (character === '<') {
				at = this.autolink(at);
			} else if (character === '*' || character === '_' || character === '~') {
				at = this.run(at);
			} else if (character === '[') {
				this.bracket(at, false);
				at++;
			} else if (character === '!' && source[at + 1] === '[') {
				this.bracket(at, true);
				at += 2;
			} else if (character === ']') {
				at = this.close(at);
			} else {
				const found = 'hHwW'.includes(character) ? addressAt(source, at) : null;
				if (found) {
					const text = source.slice(at, found.end);
					this.appendNode(linkNode(found.href, [textNode(text)]));
					this.depths.set(this.tail.node, 1);
					at = found.end;
				} else {
					this.buffer += character;
					at++;
				}
			}
		}
		this.flush();
		this.pair(0);
		return this.nodes(this.head.next, null);
	}

	// A code span: a run of backticks to the next run of exactly as many. With none, the run
	// is text.
	code(at) {
		const source = this.source;
		let end = at;
		while (source[end] === '`') end++;
		const length = end - at;
		if (!this.noTicks.has(length)) {
			const close = this.closingTicks(end, length);
			if (close >= 0) {
				let text = source.slice(end, close).replace(/\n/g, ' ');
				if (text.length > 1 && text[0] === ' ' && text[text.length - 1] === ' '
					&& /[^ ]/.test(text)) text = text.slice(1, -1);
				this.appendNode({type: 'code', text});
				return close + length;
			}
			this.noTicks.add(length);
		}
		this.buffer += source.slice(at, end);
		return end;
	}

	closingTicks(from, length) {
		if (!this.ticks) {
			this.ticks = [];
			const source = this.source;
			for (let at = source.indexOf('`'); at >= 0; at = source.indexOf('`', at)) {
				let end = at;
				while (source[end] === '`') end++;
				this.ticks.push({at, length: end - at});
				at = end;
			}
		}
		const ticks = this.ticks;
		let low = 0, high = ticks.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (ticks[middle].at < from) low = middle + 1;
			else high = middle;
		}
		for (let index = low; index < ticks.length; index++) {
			if (ticks[index].length === length) return ticks[index].at;
		}
		return -1;
	}

	// `<https://…>`: a link reading the address.
	autolink(at) {
		AUTOLINK.lastIndex = at;
		const match = AUTOLINK.exec(this.source);
		const href = match ? webHref(match[1]) : '';
		if (!href) {
			this.buffer += '<';
			return at + 1;
		}
		this.appendNode(linkNode(href, [textNode(match[1])]));
		this.depths.set(this.tail.node, 1);
		return at + match[0].length;
	}

	// A run of `*` or `_`, or exactly two `~`. `*` and `~~` open before a character that is not
	// white space and close after one; `_` also never opens or closes inside a word.
	run(at) {
		const source = this.source, character = source[at];
		let end = at;
		while (source[end] === character) end++;
		const count = end - at;
		const previous = before(source, at), next = after(source, end);
		let open = !!next && !WHITE.test(next);
		let close = !!previous && !WHITE.test(previous);
		if (character === '_') {
			open = open && !WORD.test(previous);
			close = close && !WORD.test(next);
		}
		if ((character === '~' && count !== 2) || (!open && !close)) {
			this.buffer += source.slice(at, end);
			return end;
		}
		const run = this.append({kind: 'run', character, count, length: count, open, close,
			order: ++this.order, stacked: true, before: this.lastRun, after: null});
		if (this.lastRun) this.lastRun.after = run;
		this.lastRun = run;
		return end;
	}

	bracket(at, picture) {
		const entry = this.append({kind: 'bracket', text: picture ? '![' : '['});
		this.brackets.push({entry, active: true, order: this.order, words: at + (picture ? 2 : 1)});
	}

	// `]`: a link when it closes an open `[` or `![` and a destination follows; otherwise text.
	close(at) {
		const opener = this.brackets[this.brackets.length - 1];
		const target = opener && opener.active ? this.destination(at + 1) : null;
		if (target && honest(this.source.slice(opener.words, at), target.href)) {
			this.flush();
			this.pair(opener.order);
			const words = unwrap(this.nodes(opener.entry.next, null));
			const deep = this.depthOf(words) + 1;
			// The words again as they will read, without their markers: `exam**ple**.com`.
			if (deep <= MAX_INLINE_DEPTH && honest(plainWords(words), target.href)) {
				const children = plainWords(words).trim() ? words : [textNode(target.href)];
				this.tail = opener.entry.prev;
				this.tail.next = null;
				const link = linkNode(target.href, children);
				this.depths.set(link, deep);
				this.appendNode(link);
				this.brackets.pop();
				// A link never holds another link.
				for (const each of this.brackets) each.active = false;
				return target.end;
			}
		}
		if (opener) this.brackets.pop();
		this.buffer += ']';
		return at + 1;
	}

	// `(destination "title")` at `at`: {href, end}, or null when it is not one or does not go
	// to an http or https address.
	destination(at) {
		const source = this.source;
		if (source[at] !== '(') return null;
		let index = at + 1;
		const skip = () => {
			while (source[index] === ' ' || source[index] === '\t') index++;
		};
		skip();
		let raw;
		if (source[index] === '<') {
			let end = index + 1;
			while (end < source.length && !'<>'.includes(source[end]) && !WHITE.test(source[end])) end++;
			if (source[end] !== '>') return null;
			raw = source.slice(index + 1, end);
			index = end + 1;
		} else {
			let open = 0, end = index;
			for (; end < source.length; end++) {
				const character = source[end];
				if (character === '\\' && ASCII_PUNCTUATION.test(source[end + 1] || '')) end++;
				else if (character === '(') {
					if (++open > MAX_PARENS) return null;
				} else if (character === ')') {
					if (!open) break;
					open--;
				} else if (WHITE.test(character) || character < ' ') break;
			}
			raw = source.slice(index, end).replace(/\\([!-/:-@[-`{-~])/g, '$1');
			index = end;
		}
		skip();
		const quote = source[index];
		if (quote === '"' || quote === '\'') {
			let end = index + 1;
			while (end < source.length && source[end] !== quote && source[end] !== '\n') end++;
			if (source[end] !== quote) return null;
			index = end + 1;
			skip();
		}
		if (source[index] !== ')' || !raw) return null;
		const href = webHref(raw);
		return href ? {href, end: index + 1} : null;
	}

	// Pairs the runs newer than `bottom` (an order), innermost first.
	pair(bottom) {
		let closer = this.lastRun;
		if (!closer || closer.order <= bottom) return;
		while (closer.before && closer.before.order > bottom) closer = closer.before;
		const floors = new Map();
		while (closer) {
			const next = closer.after;
			if (!closer.close) {
				closer = next;
				continue;
			}
			const key = `${closer.character}${closer.open ? 1 : 0}${closer.length % 3}`;
			const floor = Math.max(bottom, floors.get(key) || 0);
			let opener = closer.before;
			for (; opener && opener.order > floor; opener = opener.before) {
				if (opener.character !== closer.character || !opener.open) continue;
				// CommonMark's rule of three, for runs that may both open and close.
				const odd = closer.character !== '~' && (opener.close || closer.open)
					&& (opener.length + closer.length) % 3 === 0
					&& !(opener.length % 3 === 0 && closer.length % 3 === 0);
				if (!odd) break;
			}
			if (!opener || opener.order <= floor) {
				floors.set(key, closer.before ? closer.before.order : bottom);
				if (!closer.open) this.unstack(closer);
				closer = next;
				continue;
			}
			const use = closer.character === '~' ? 2
				: (opener.count >= 2 && closer.count >= 2 ? 2 : 1);
			const children = this.nodes(opener.next, closer);
			const deep = this.depthOf(children) + 1;
			if (deep > MAX_INLINE_DEPTH) {
				this.unstack(opener);
				this.unstack(closer);
				closer = next;
				continue;
			}
			const type = closer.character === '~' ? 'strike' : use === 2 ? 'strong' : 'em';
			const node = {type, children};
			this.depths.set(node, deep);
			// The entries between become the node, and the runs between are text now.
			const entry = {kind: 'node', node, prev: opener, next: closer};
			opener.next = entry;
			closer.prev = entry;
			for (let run = closer.before; run && run !== opener;) {
				const earlier = run.before;
				this.unstack(run);
				run = earlier;
			}
			opener.count -= use;
			closer.count -= use;
			if (!opener.count) {
				this.unstack(opener);
				this.remove(opener);
			}
			if (!closer.count) {
				this.unstack(closer);
				this.remove(closer);
				closer = next;
			}
		}
		while (this.lastRun && this.lastRun.order > bottom) this.unstack(this.lastRun);
	}

	depthOf(nodes) {
		let deepest = 0;
		for (const node of nodes) deepest = Math.max(deepest, this.depths.get(node) || 0);
		return deepest;
	}

	// The entries from `first` up to `end` (not included) as nodes.
	nodes(first, end) {
		const nodes = [];
		for (let entry = first; entry && entry !== end; entry = entry.next) {
			if (entry.kind === 'node') nodes.push(entry.node);
			else if (entry.kind === 'run') nodes.push(textNode(entry.character.repeat(entry.count)));
			else nodes.push(textNode(entry.text));
		}
		return joinText(nodes);
	}
}

// A link's words with the addresses in them as words.
const unwrap = (nodes) => joinText(nodes.flatMap((node) => {
	if (node.type === 'link') return unwrap(node.children);
	if (node.children) node.children = unwrap(node.children);
	return [node];
}));

const parseInline = (text) => new Inline(text).parse();

// Blocks

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
const RULE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;
const QUOTE = /^ {0,3}>(?:[ \t]|$)/;
const BULLET = /^( {0,3})([-*+])[ \t]+(?=\S)/;
const NUMBER = /^( {0,3})(\d{1,3})([.)])[ \t]+(?=\S)/;
const BLANK = /^[ \t]*$/;

// How many columns of white space `line` starts with; a tab counts to the next multiple of four.
const indentOf = (line) => {
	let width = 0;
	for (const character of line) {
		if (character === ' ') width++;
		else if (character === '\t') width += 4 - (width % 4);
		else break;
	}
	return width;
};

// `line` without up to `columns` columns of white space at its start.
const dedent = (line, columns) => {
	let width = 0, index = 0;
	while (index < line.length && width < columns) {
		if (line[index] === ' ') width++;
		else if (line[index] === '\t') {
			const next = width + 4 - (width % 4);
			if (next > columns) return ' '.repeat(next - columns) + line.slice(index + 1);
			width = next;
		} else break;
		index++;
	}
	return line.slice(index);
};

const fenceOf = (line) => {
	const match = FENCE.exec(line);
	if (!match || (match[2][0] === '`' && match[3].includes('`'))) return null;
	return {indent: match[1].length, character: match[2][0], length: match[2].length};
};
const closes = (line, fence) => {
	const match = FENCE.exec(line);
	return !!match && match[2][0] === fence.character && match[2].length >= fence.length
		&& BLANK.test(match[3]);
};

const itemOf = (line) => {
	const bullet = BULLET.exec(line);
	if (bullet) {
		return {ordered: false, marker: bullet[2], indent: bullet[1].length,
			offset: bullet[0].length, start: 1};
	}
	const number = NUMBER.exec(line);
	if (number) {
		return {ordered: true, marker: number[3], indent: number[1].length,
			offset: number[0].length, start: Number(number[2])};
	}
	return null;
};

const headingOf = (line) => {
	const match = HEADING.exec(line);
	if (!match) return null;
	let text = match[2].trimEnd();
	let end = text.length;
	while (end > 0 && text[end - 1] === '#') end--;
	// Closing #s go when they stand apart from the words.
	if (end < text.length && (end === 0 || text[end - 1] === ' ' || text[end - 1] === '\t')) {
		text = text.slice(0, end).trimEnd();
	}
	return text ? {type: 'heading', level: match[1].length, children: parseInline(text)} : null;
};

// The text as typed, as one paragraph.
const asTyped = (lines) => ({type: 'paragraph', children: [textNode(lines.join('\n'))]});

// `lines` as blocks, inside `depth` lists and quotes.
const parseBlocks = (lines, depth) => {
	const blocks = [];
	let paragraph = null;
	const flush = () => {
		if (paragraph) blocks.push({type: 'paragraph', children: parseInline(paragraph.join('\n'))});
		paragraph = null;
	};
	let index = 0;
	while (index < lines.length) {
		const line = lines[index];
		if (BLANK.test(line)) {
			flush();
			index++;
			continue;
		}
		if (depth < MAX_CONTAINERS) {
			const fence = fenceOf(line);
			const heading = !fence && headingOf(line);
			const item = !fence && !heading && !RULE.test(line) && itemOf(line);
			if (fence) {
				flush();
				index = readFence(lines, index, fence, blocks);
				continue;
			}
			if (RULE.test(line)) {
				flush();
				blocks.push({type: 'rule'});
				index++;
				continue;
			}
			if (heading) {
				flush();
				blocks.push(heading);
				index++;
				continue;
			}
			if (QUOTE.test(line)) {
				flush();
				index = readQuote(lines, index, depth, blocks);
				continue;
			}
			if (item) {
				flush();
				index = readList(lines, index, item, depth, blocks);
				continue;
			}
		}
		(paragraph = paragraph || []).push(line);
		index++;
	}
	flush();
	return blocks;
};

// A code block from its opening fence to a closing one, or to the end. One with nothing in it
// shows as typed.
const readFence = (lines, start, fence, blocks) => {
	const body = [];
	let index = start + 1;
	while (index < lines.length && !closes(lines[index], fence)) {
		body.push(dedent(lines[index], fence.indent));
		index++;
	}
	const end = index < lines.length ? index + 1 : index;
	if (body.every((line) => BLANK.test(line))) blocks.push(asTyped(lines.slice(start, end)));
	else blocks.push({type: 'code', text: body.join('\n')});
	return end;
};

// A quote: the run of lines starting with `> ` or `>` alone, read as blocks without them.
const readQuote = (lines, start, depth, blocks) => {
	const inner = [];
	let index = start;
	while (index < lines.length && QUOTE.test(lines[index])) {
		const line = lines[index];
		const rest = line.slice(line.indexOf('>') + 1);
		inner.push(rest[0] === ' ' || rest[0] === '\t' ? rest.slice(1) : rest);
		index++;
	}
	const children = parseBlocks(inner, depth + 1);
	blocks.push(children.length ? {type: 'quote', children} : asTyped(lines.slice(start, index)));
	return index;
};

// A list: items of one kind and one bullet (or one of `.` and `)`). An item's own further
// lines are indented two or more columns past its marker's line; blank lines between items
// keep one list; anything else ends it.
const readList = (lines, start, first, depth, blocks) => {
	const items = [];
	let index = start, item = first;
	while (item) {
		const body = [lines[index].slice(item.offset)];
		index++;
		let blanks = 0;
		while (index < lines.length) {
			const line = lines[index];
			if (BLANK.test(line)) blanks++;
			else if (indentOf(line) >= item.indent + 2) {
				for (; blanks; blanks--) body.push('');
				body.push(dedent(line, item.offset));
			} else break;
			index++;
		}
		items.push(parseBlocks(body, depth + 1));
		const next = index < lines.length && !RULE.test(lines[index]) ? itemOf(lines[index]) : null;
		item = next && next.ordered === first.ordered && next.marker === first.marker ? next : null;
	}
	blocks.push({type: 'list', ordered: first.ordered, start: first.start, items});
	return index;
};

// `text` (a message, cleaned by chat.js) as blocks. Never throws: anything unexpected is one
// paragraph of plain text.
export const parseMarkdown = (text) => {
	if (text === null || text === undefined) return [];
	const source = String(text);
	try {
		if (source.length > MAX_MARKDOWN_LENGTH) {
			return [{type: 'paragraph', children: addressNodes(source)}];
		}
		return parseBlocks(source.split('\n'), 0);
	} catch (error) {
		return source ? [asTyped([source])] : [];
	}
};

// Words

const plainWords = (nodes) => nodes.map((node) =>
	(node.type === 'text' || node.type === 'code' ? node.text : plainWords(node.children || [])))
	.join('');

const blockWords = (block) => {
	if (block.type === 'paragraph' || block.type === 'heading') return plainWords(block.children);
	if (block.type === 'code') return block.text;
	if (block.type === 'quote') return plainText(block.children);
	if (block.type === 'list') return block.items.map(plainText).filter(Boolean).join('\n');
	return '';
};

// The message as words only: no markers, a link as its words, a code block as its code, and
// blocks and list items one to a line.
export const plainText = (blocks) => (Array.isArray(blocks)
	? blocks.map(blockWords).filter(Boolean).join('\n') : '');

// What a link says in its title: its address, unless its words already are that address.
export const linkTitle = (node) => {
	const words = plainWords(node.children).trim();
	return words && webHref(words) === node.href ? '' : node.href;
};

// Whether `text` (what is before the caret in the box) ends inside a code block that is open:
// a fence with no closing one after it. In a quote or a list item too.
const ANY_FENCE = /^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})(.*)$/;
export const openFence = (text) => {
	let fence = null;
	for (const line of String(text).split('\n')) {
		const match = ANY_FENCE.exec(line);
		if (!match) continue;
		const [, marks, rest] = match;
		if (fence) {
			if (marks[0] === fence.character && marks.length >= fence.length && BLANK.test(rest)) {
				fence = null;
			}
		} else if (marks[0] !== '`' || !rest.includes('`')) {
			fence = {character: marks[0], length: marks.length};
		}
	}
	return !!fence;
};
