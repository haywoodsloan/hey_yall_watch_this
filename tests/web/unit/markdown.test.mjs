// What a chat message's markdown makes (ui/markdown.js): the tree of blocks and inline nodes
// the Chat section draws, the words a preview shows, which addresses are links, and whether
// the text before the caret is inside an open code block. A message is written by someone
// else, so hostile text, random text, and the slowest inputs known are here too.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
	MAX_MARKDOWN_LENGTH, linkTitle, openFence, parseMarkdown, plainText, splitText,
} from '../../../web/js/ui/markdown.js';

const t = (text) => ({type: 'text', text});
const strong = (...children) => ({type: 'strong', children});
const em = (...children) => ({type: 'em', children});
const strike = (...children) => ({type: 'strike', children});
const code = (text) => ({type: 'code', text});
const link = (href, ...children) => ({type: 'link', href, children});
const p = (...children) => ({type: 'paragraph', children});
const heading = (level, ...children) => ({type: 'heading', level, children});
const block = (text) => ({type: 'code', text});
const quote = (...children) => ({type: 'quote', children});
const ul = (...items) => ({type: 'list', ordered: false, start: 1, items});
const ol = (start, ...items) => ({type: 'list', ordered: true, start, items});
const rule = {type: 'rule'};

// The inline nodes of a message that is one paragraph.
const inline = (text) => {
	const blocks = parseMarkdown(text);
	assert.equal(blocks.length, 1, `one block for ${JSON.stringify(text)}`);
	assert.equal(blocks[0].type, 'paragraph', `a paragraph for ${JSON.stringify(text)}`);
	return blocks[0].children;
};
// The text exactly as typed: one paragraph, one text node.
const asTyped = (text) => assert.deepEqual(parseMarkdown(text), [p(t(text))], text);
// Every link in a tree.
const links = (nodes, found = []) => {
	for (const node of nodes) {
		if (node.type === 'link') found.push(node);
		for (const key of ['children', 'items']) {
			if (!node[key]) continue;
			for (const child of node[key]) links(Array.isArray(child) ? child : [child], found);
		}
	}
	return found;
};
// How deep bold, italic, struck text, and links nest.
const depth = (nodes) => Math.max(0, ...nodes.map((node) =>
	(node.children && node.type !== 'paragraph' ? 1 + depth(node.children) : 0)));

test('bold, italic, both, struck text, and code', () => {
	assert.deepEqual(inline('**bold**'), [strong(t('bold'))]);
	assert.deepEqual(inline('__bold__'), [strong(t('bold'))]);
	assert.deepEqual(inline('*italic*'), [em(t('italic'))]);
	assert.deepEqual(inline('_italic_'), [em(t('italic'))]);
	assert.deepEqual(inline('***both***'), [em(strong(t('both')))]);
	assert.deepEqual(inline('~~struck~~'), [strike(t('struck'))]);
	assert.deepEqual(inline('`code`'), [code('code')]);
	assert.deepEqual(inline('a ``co`de`` b'), [t('a '), code('co`de'), t(' b')]);
	assert.deepEqual(inline('```x``y```'), [code('x``y')]);
	assert.deepEqual(inline('so **very** much'), [t('so '), strong(t('very')), t(' much')]);
});

test('links with words, addresses in angle brackets, bare addresses, and pictures', () => {
	assert.deepEqual(inline('[the trailer](https://example.com/t)'),
		[link('https://example.com/t', t('the trailer'))]);
	assert.deepEqual(inline('<https://example.com>'),
		[link('https://example.com/', t('https://example.com'))]);
	assert.deepEqual(inline('see https://example.com now'),
		[t('see '), link('https://example.com/', t('https://example.com')), t(' now')]);
	assert.deepEqual(inline('http://example.com/a'),
		[link('http://example.com/a', t('http://example.com/a'))]);
	assert.deepEqual(inline('www.example.com/x'),
		[link('https://www.example.com/x', t('www.example.com/x'))]);
	// A picture is a link to it, never loaded.
	assert.deepEqual(inline('![a cat](https://example.com/cat.png)'),
		[link('https://example.com/cat.png', t('a cat'))]);
	assert.deepEqual(inline('![](https://example.com/cat.png)'),
		[link('https://example.com/cat.png', t('https://example.com/cat.png'))]);
});

test('a backslash before punctuation takes it literally', () => {
	assert.deepEqual(inline('\\*'), [t('*')]);
	assert.deepEqual(inline('\\*not italic\\*'), [t('*not italic*')]);
	assert.deepEqual(inline('\\_\\[x\\]\\`y\\`'), [t('_[x]`y`')]);
	assert.deepEqual(inline('\\a and C:\\Users'), [t('\\a and C:\\Users')]);
	assert.deepEqual(inline('\\\\*x*'), [t('\\'), em(t('x'))]);
});

test('lines, paragraphs, and headings', () => {
	assert.deepEqual(parseMarkdown('one\ntwo\n\nthree'), [p(t('one\ntwo')), p(t('three'))]);
	assert.deepEqual(parseMarkdown(''), []);
	for (let level = 1; level <= 6; level++) {
		assert.deepEqual(parseMarkdown(`${'#'.repeat(level)} Title`), [heading(level, t('Title'))]);
	}
	assert.deepEqual(parseMarkdown('# Title ##'), [heading(1, t('Title'))]);
	assert.deepEqual(parseMarkdown('## C# #'), [heading(2, t('C#'))]);
	assert.deepEqual(parseMarkdown('# **big** news'), [heading(1, strong(t('big')), t(' news'))]);
	asTyped('####### seven');
	// A heading needs its space.
	asTyped('#1 fan');
	asTyped('#hashtag');
	assert.deepEqual(parseMarkdown('so\n# then\nafter'),
		[p(t('so')), heading(1, t('then')), p(t('after'))]);
});

test('bullet lists, numbered lists, and where they start', () => {
	for (const bullet of ['-', '*', '+']) {
		assert.deepEqual(parseMarkdown(`${bullet} one\n${bullet} two`),
			[ul([p(t('one'))], [p(t('two'))])], bullet);
	}
	assert.deepEqual(parseMarkdown('1. one\n2. two'), [ol(1, [p(t('one'))], [p(t('two'))])]);
	assert.deepEqual(parseMarkdown('1) one\n2) two'), [ol(1, [p(t('one'))], [p(t('two'))])]);
	assert.deepEqual(parseMarkdown('7. seven\n1. eight'), [ol(7, [p(t('seven'))], [p(t('eight'))])]);
	assert.deepEqual(parseMarkdown('0. zero'), [ol(0, [p(t('zero'))])]);
	assert.deepEqual(parseMarkdown('999. last'), [ol(999, [p(t('last'))])]);
	asTyped('2020. What a year');
	asTyped('1.5 million');
	asTyped('-1 degrees');
	assert.deepEqual(parseMarkdown('- **bold** item'), [ul([p(strong(t('bold')), t(' item'))])]);
});

test('a list changing kind or bullet starts a new list', () => {
	assert.deepEqual(parseMarkdown('- a\n* b'), [ul([p(t('a'))]), ul([p(t('b'))])]);
	assert.deepEqual(parseMarkdown('- a\n1. b'), [ul([p(t('a'))]), ol(1, [p(t('b'))])]);
	assert.deepEqual(parseMarkdown('1. a\n2) b'), [ol(1, [p(t('a'))]), ol(2, [p(t('b'))])]);
});

test('a list straight after a paragraph, and a paragraph straight after a list', () => {
	assert.deepEqual(parseMarkdown('we need:\n- popcorn\n- drinks'),
		[p(t('we need:')), ul([p(t('popcorn'))], [p(t('drinks'))])]);
	assert.deepEqual(parseMarkdown('- popcorn\nthat is all'),
		[ul([p(t('popcorn'))]), p(t('that is all'))]);
	assert.deepEqual(parseMarkdown('ranked:\n1. this\n2. that'),
		[p(t('ranked:')), ol(1, [p(t('this'))], [p(t('that'))])]);
});

test('an item\'s own lines are indented, blank lines keep one list, and lists nest', () => {
	assert.deepEqual(parseMarkdown('- one\n  more of one\n- two'),
		[ul([p(t('one\nmore of one'))], [p(t('two'))])]);
	assert.deepEqual(parseMarkdown('- one\n\n- two'), [ul([p(t('one'))], [p(t('two'))])]);
	assert.deepEqual(parseMarkdown('- one\n\n  again\n- two'),
		[ul([p(t('one')), p(t('again'))], [p(t('two'))])]);
	assert.deepEqual(parseMarkdown('- a\n  - b\n    - c\n- d'),
		[ul([p(t('a')), ul([p(t('b')), ul([p(t('c'))])])], [p(t('d'))])]);
	assert.deepEqual(parseMarkdown('1. a\n   - b'), [ol(1, [p(t('a')), ul([p(t('b'))])])]);
	// A tab counts to the next multiple of four.
	assert.deepEqual(parseMarkdown('- a\n\t- b'), [ul([p(t('a')), ul([p(t('b'))])])]);
	// Not indented: the list ends, with no lazy continuation.
	assert.deepEqual(parseMarkdown('- a\n\nafter'), [ul([p(t('a'))]), p(t('after'))]);
});

test('a code block and a quote in a list item', () => {
	assert.deepEqual(parseMarkdown('- run this:\n  ```sh\n  npm test\n    indented\n  ```\n- done'),
		[ul([p(t('run this:')), block('npm test\n  indented')], [p(t('done'))])]);
	assert.deepEqual(parseMarkdown('- said:\n  > hi'), [ul([p(t('said:')), quote(p(t('hi')))])]);
});

test('a task box is an item reading as typed', () => {
	assert.deepEqual(parseMarkdown('- [ ] thing\n- [x] done'),
		[ul([p(t('[ ] thing'))], [p(t('[x] done'))])]);
});

test('quotes', () => {
	assert.deepEqual(parseMarkdown('> a\n> b'), [quote(p(t('a\nb')))]);
	assert.deepEqual(parseMarkdown('> a\n>\n> b'), [quote(p(t('a')), p(t('b')))]);
	assert.deepEqual(parseMarkdown('> **said** it\nme too'),
		[quote(p(strong(t('said')), t(' it'))), p(t('me too'))]);
	assert.deepEqual(parseMarkdown('> > nested\n> outer'),
		[quote(quote(p(t('nested'))), p(t('outer')))]);
	assert.deepEqual(parseMarkdown('> - a\n> - b'), [quote(ul([p(t('a'))], [p(t('b'))]))]);
	assert.deepEqual(parseMarkdown('so\n> quoted'), [p(t('so')), quote(p(t('quoted')))]);
	asTyped('>implying');
	asTyped('a > b');
});

test('code blocks: fences of backticks or tildes, the language dropped, unclosed to the end', () => {
	assert.deepEqual(parseMarkdown('```js\nconst a = 1;\n\nconst b = **2**;\n```'),
		[block('const a = 1;\n\nconst b = **2**;')]);
	assert.deepEqual(parseMarkdown('~~~\nx\n~~~'), [block('x')]);
	assert.deepEqual(parseMarkdown('````\n```\nstill code\n````'), [block('```\nstill code')]);
	assert.deepEqual(parseMarkdown('```\nnever closed\n  more'), [block('never closed\n  more')]);
	assert.deepEqual(parseMarkdown('see:\n```\nx\n```\nafter'), [p(t('see:')), block('x'),
		p(t('after'))]);
	// Indented up to three spaces, that much comes off its lines.
	assert.deepEqual(parseMarkdown('  ```\n  a\n    b\n c\n  ```'), [block('a\n  b\nc')]);
	// Tabs stay tabs.
	assert.deepEqual(parseMarkdown('```\nif x:\n\treturn\n```'), [block('if x:\n\treturn')]);
	// A fence of backticks has no backtick after it: that is code on one line.
	assert.deepEqual(inline('```code```'), [code('code')]);
	assert.deepEqual(parseMarkdown('```\n```'), [p(t('```\n```'))], 'an empty block is as typed');
});

test('a fence inside a quote', () => {
	assert.deepEqual(parseMarkdown('> ```\n> code\n> ```\n> words'),
		[quote(block('code'), p(t('words')))]);
	assert.deepEqual(parseMarkdown('> ```\n> open\nout'), [quote(block('open')), p(t('out'))]);
});

test('rules', () => {
	for (const line of ['---', '***', '___', '-----', '*****', '---  ']) {
		assert.deepEqual(parseMarkdown(`a\n${line}\nb`), [p(t('a')), rule, p(t('b'))], line);
	}
	asTyped('--');
	asTyped('-- signed');
});

test('emphasis nests, and opens and closes only beside text', () => {
	assert.deepEqual(inline('**bold *and italic***'),
		[strong(t('bold '), em(t('and italic')))]);
	assert.deepEqual(inline('*a **b** c*'), [em(t('a '), strong(t('b')), t(' c'))]);
	assert.deepEqual(inline('~~**gone**~~'), [strike(strong(t('gone')))]);
	assert.deepEqual(inline('**a `b` [c](https://example.com/)**'),
		[strong(t('a '), code('b'), t(' '), link('https://example.com/', t('c')))]);
	asTyped('snake_case_name');
	asTyped('2 * 3 * 4');
	asTyped('*');
	asTyped('a * b');
	asTyped('**not closed');
	asTyped('not opened**');
	asTyped('~one tilde~');
	asTyped('a ~~~x~~~ three');
	asTyped('x * spaced*');
	asTyped('_ spaced_');
	asTyped('~~ spaced~~');
	assert.deepEqual(inline('**a'), [t('**a')]);
	assert.deepEqual(inline('in_word_ and _out_'), [t('in_word_ and '), em(t('out'))]);
	assert.deepEqual(inline('mid*word*s'), [t('mid'), em(t('word')), t('s')]);
	assert.deepEqual(inline('a ****'), [t('a ****')]);
});

test('nothing inside code is formatted or linked, and its end spaces come off in pairs', () => {
	assert.deepEqual(inline('`**not bold** https://example.com`'),
		[code('**not bold** https://example.com')]);
	assert.deepEqual(inline('`` `x` ``'), [code('`x`')]);
	assert.deepEqual(inline('`  a  `'), [code(' a ')]);
	assert.deepEqual(inline('` a`'), [code(' a')]);
	assert.deepEqual(inline('`  `'), [code('  ')]);
	assert.deepEqual(inline('`one\ntwo`'), [code('one two')]);
	asTyped('`never closed');
	asTyped('``two then one`');
	assert.deepEqual(inline('*a `*` b*'), [em(t('a '), code('*'), t(' b'))]);
});

test('addresses are found before emphasis', () => {
	assert.deepEqual(inline('https://example.com/a_b_c'),
		[link('https://example.com/a_b_c', t('https://example.com/a_b_c'))]);
	assert.deepEqual(inline('https://example.com/*x*'),
		[link('https://example.com/*x*', t('https://example.com/*x*'))]);
	assert.deepEqual(inline('**https://example.com**'),
		[strong(link('https://example.com/', t('https://example.com')))]);
	assert.deepEqual(inline('_https://example.com/a_'),
		[em(link('https://example.com/a', t('https://example.com/a')))]);
	assert.deepEqual(inline('https://example.com/a_b_'),
		[link('https://example.com/a_b_', t('https://example.com/a_b_'))]);
	assert.deepEqual(inline('~~https://example.com~~'),
		[strike(link('https://example.com/', t('https://example.com')))]);
	assert.deepEqual(inline('*see www.example.com*'),
		[em(t('see '), link('https://www.example.com/', t('www.example.com')))]);
});

test('www. starts a link only at the start of a word, with a host that has a dot', () => {
	assert.deepEqual(inline('go to www.example.com.'),
		[t('go to '), link('https://www.example.com/', t('www.example.com')), t('.')]);
	assert.deepEqual(inline('(www.example.com/a)'),
		[t('('), link('https://www.example.com/a', t('www.example.com/a')), t(')')]);
	assert.deepEqual(inline('WWW.Example.com'),
		[link('https://www.example.com/', t('WWW.Example.com'))]);
	for (const text of ['awww.example.com', '1www.example.com', 'a@www.example.com',
		'/www.example.com', '.www.example.com', 'www.example', 'www.', 'example.com', 'readme.md',
		'see example.com/path', 'www..example']) {
		asTyped(text);
	}
});

test('a link\'s destination', () => {
	assert.deepEqual(inline('[a](<https://example.com/x>)'), [link('https://example.com/x', t('a'))]);
	assert.deepEqual(inline('[a](https://example.com "The title")'),
		[link('https://example.com/', t('a'))]);
	assert.deepEqual(inline('[a](https://example.com \'The title\')'),
		[link('https://example.com/', t('a'))]);
	assert.deepEqual(inline('[Mercury](https://en.wikipedia.org/wiki/Mercury_(planet))'),
		[link('https://en.wikipedia.org/wiki/Mercury_(planet)', t('Mercury'))]);
	assert.deepEqual(inline('[a](www.example.com/x)'), [link('https://www.example.com/x', t('a'))]);
	assert.deepEqual(inline('[a]( https://example.com )'), [link('https://example.com/', t('a'))]);
	assert.deepEqual(inline('[a](https://example.com/a_b*c*)'),
		[link('https://example.com/a_b*c*', t('a'))]);
	asTyped('[a](no where)');
	asTyped('[a]');
	asTyped('[a] (https)');
	asTyped('[]()');
	asTyped('[a]()');
});

test('a destination that is not http or https with a host shows as typed', () => {
	for (const text of ['[x](javascript:alert(1))', '[x](JavaScript:alert(1))',
		'[x](data:text/html,hi)', '[x](ftp://example.com)', '[x](/path)', '[x](#x)',
		'[x](mailto:a@example.com)', '[x](https://)', '[x](http://[bad)',
		'![x](javascript:alert(1))', '[x](vbscript:msgbox)', '[x](file:///etc/passwd)']) {
		asTyped(text);
	}
});

test('a link cannot dress up as another address', () => {
	assert.deepEqual(inline('[https://good.example](https://bad.example)'), [t('['),
		link('https://good.example/', t('https://good.example')), t(']('),
		link('https://bad.example/', t('https://bad.example')), t(')')]);
	assert.deepEqual(inline('[www.good.example](https://bad.example/x)'), [t('['),
		link('https://www.good.example/', t('www.good.example')), t(']('),
		link('https://bad.example/x', t('https://bad.example/x')), t(')')]);
	assert.deepEqual(inline('[ **https://good.example/login** ](https://bad.example)').length > 1,
		true);
	assert.equal(links(parseMarkdown('[ **https://good.example/login** ](https://bad.example)'))
		.every((each) => !each.children.some((child) => child.type === 'strong')), true);
	// An address anywhere in the words, not only at the start.
	assert.equal(links(parseMarkdown('[log in at https://good.example](https://bad.example)'))
		.some((each) => each.href === 'https://bad.example/'
			&& plainText([p(...each.children)]) !== 'https://bad.example'), false);
	// The same host is fine: a link reading its own address.
	assert.deepEqual(inline('[https://example.com/a](https://example.com/b)'),
		[link('https://example.com/b', t('https://example.com/a'))]);
	assert.deepEqual(inline('[www.example.com](https://www.example.com/)'),
		[link('https://www.example.com/', t('www.example.com'))]);
	assert.deepEqual(inline('[<https://example.com>](https://example.com/x)'),
		[link('https://example.com/x', t('https://example.com'))]);
});

test('a link\'s words cannot name another site without an address either', () => {
	// The only links are to where the text itself says: none reads as one site and goes to another.
	const posing = (text) => links(parseMarkdown(text)).filter((each) =>
		plainText([p(...each.children)]) !== text.slice(text.indexOf('](') + 2, -1));
	for (const text of ['[example.com](https://other.example)',
		'[example.tv/sloan](https://other.example/x)', '[go to Example.COM now](https://other.example)',
		// Split by formatting, or by a character that shows as nothing.
		'[exam**ple**.com](https://other.example)', '[exam\u200bple.com](https://other.example)',
		'[`example.com`](https://other.example)',
		// The site named must be the one gone to, not only the start of its name.
		'[example.com](https://example.com.other.example)',
		'[clips.example.com](https://example.com/a)']) {
		assert.deepEqual(posing(text), [], text);
		assert.equal(plainText(parseMarkdown(text)), text.replace('**', '').replace('**', '')
			.replace(/`/g, ''), text);
	}
	// The site itself, with or without www., and a part of it, are fine.
	assert.deepEqual(inline('[example.com](https://www.example.com/a)'),
		[link('https://www.example.com/a', t('example.com'))]);
	assert.deepEqual(inline('[see example.com.](https://clips.example.com/a)'),
		[link('https://clips.example.com/a', t('see example.com.'))]);
	// A file's name, a version, and a mail address are not sites.
	for (const words of ['readme.md', 'main.py and index.js', 'v1.2.3 notes', 'a.b',
		'write to me@example.com']) {
		assert.deepEqual(inline(`[${words}](https://other.example/x)`),
			[link('https://other.example/x', t(words))], words);
	}
});

test('a link\'s words may be formatted, but never hold another link', () => {
	assert.deepEqual(inline('[**the** _trailer_ `now`](https://example.com/t)'),
		[link('https://example.com/t', strong(t('the')), t(' '), em(t('trailer')), t(' '),
			code('now'))]);
	assert.deepEqual(inline('[a [b](https://example.com/b) c](https://example.com/a)'),
		[t('[a '), link('https://example.com/b', t('b')), t(' c]('),
			link('https://example.com/a', t('https://example.com/a')), t(')')]);
	assert.deepEqual(inline('*[a*](https://example.com/)'),
		[t('*'), link('https://example.com/', t('a*'))]);
});

test('a link says its address in its title when its words are not the address', () => {
	assert.equal(linkTitle(link('https://example.com/t', t('the trailer'))),
		'https://example.com/t');
	assert.equal(linkTitle(inline('https://example.com')[0]), '');
	assert.equal(linkTitle(inline('www.example.com/x')[0]), '');
	assert.equal(linkTitle(inline('<https://example.com/a>')[0]), '');
	assert.equal(linkTitle(inline('[https://example.com](https://example.com/)')[0]), '');
	assert.equal(linkTitle(inline('[https://example.com/a](https://example.com/b)')[0]),
		'https://example.com/b');
	assert.equal(linkTitle(inline('[](https://example.com)')[0]), '');
});

test('empty constructs show as typed', () => {
	asTyped('a **** b');
	asTyped('____x');
	asTyped('~~~~ wide');
	asTyped('``');
	assert.deepEqual(inline('[](https://example.com)'),
		[link('https://example.com/', t('https://example.com/'))]);
	assert.deepEqual(inline('[ ](https://example.com)'),
		[link('https://example.com/', t('https://example.com/'))]);
	asTyped('#');
	assert.deepEqual(parseMarkdown('# \nnext'), [p(t('# \nnext'))]);
	asTyped('# #');
	asTyped('-');
	asTyped('>>');
});

test('lists and quotes nest at most four deep, and inline formatting eight', () => {
	assert.deepEqual(parseMarkdown('> > > > > deep'),
		[quote(quote(quote(quote(p(t('> deep'))))))]);
	assert.deepEqual(parseMarkdown('- - - - - deep'),
		[ul([ul([ul([ul([p(t('- deep'))])])])])]);
	// Ten levels: the outer two show as typed.
	const marks = ['*', '_', '*', '_', '*', '_', '*', '_', '*', '_'];
	const nested = `${marks.map((mark) => `${mark}a `).join('')}x${
		[...marks].reverse().map((mark) => ` b${mark}`).join('')}`;
	const children = inline(nested);
	assert.equal(depth(children), 8);
	assert.deepEqual(children[0], t('*a _a '));
	assert.deepEqual(children[children.length - 1], t(' b_ b*'));
	assert.equal(plainText([p(...children)]), `*a _a ${'a '.repeat(8)}x${' b'.repeat(8)} b_ b*`);
});

test('markup is text', () => {
	for (const text of ['<b>hi</b>', '<img src=x onerror=alert(1)>', '<script>alert(1)</script>',
		'<a href="javascript:alert(1)">x</a>', '<!-- note -->', '&lt;b&gt; &amp;', '<ftp://example.com>',
		'| a | b |\n| - | - |', '[^1]', '[x][ref]', ':smile:']) {
		const blocks = parseMarkdown(text);
		assert.ok(blocks.every((each) => each.type === 'paragraph'), text);
		assert.equal(plainText(blocks), text, text);
		assert.equal(links(blocks).length, 0, text);
	}
	assert.deepEqual(inline('<a href="https://example.com">x</a>'), [t('<a href="'),
		link('https://example.com/', t('https://example.com')), t('">x</a>')]);
	// Underlined headings and indented code are text too.
	assert.deepEqual(parseMarkdown('Title\n==='), [p(t('Title\n==='))]);
	assert.deepEqual(parseMarkdown('    four spaces'), [p(t('    four spaces'))]);
});

test(`text over ${MAX_MARKDOWN_LENGTH} units is one paragraph with only bare addresses linked`, () => {
	assert.equal(MAX_MARKDOWN_LENGTH, 4000);
	const long = `${'x'.repeat(MAX_MARKDOWN_LENGTH)} **b** https://a.example\n# no`;
	assert.deepEqual(parseMarkdown(long), [p(t(`${'x'.repeat(MAX_MARKDOWN_LENGTH)} **b** `),
		link('https://a.example/', t('https://a.example')), t('\n# no'))]);
	assert.equal(parseMarkdown(`# ${'x'.repeat(MAX_MARKDOWN_LENGTH - 2)}`)[0].type, 'heading');
});

// A small seeded generator, so a failure can be found again.
const random = (seed) => () => {
	seed = (seed + 0x6d2b79f5) | 0;
	let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
	return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
};
const PIECES = ['*', '**', '_', '__', '~~', '~', '`', '```', '[', ']', '(', ')', '![', '<', '>',
	'\\', '#', '# ', '- ', '1. ', '> ', '\n', '\n\n', '  ', '\t', ' ', 'a', 'word', 'https://',
	'https://x.example', 'www.', 'www.x.example', 'javascript:', '"', '|', '!', '.', ':', '😀',
	'é', '\u00a0'];

test('never throws, and every link is http or https, on 2,000 random strings', () => {
	const next = random(20261217);
	for (let round = 0; round < 2000; round++) {
		let text = '';
		const length = 1 + Math.floor(next() * 60);
		for (let index = 0; index < length; index++) {
			text += PIECES[Math.floor(next() * PIECES.length)];
		}
		const blocks = parseMarkdown(text);
		assert.ok(Array.isArray(blocks), text);
		for (const each of links(blocks)) {
			assert.match(each.href, /^https?:\/\/[^/]/, text);
			assert.equal(new URL(each.href).href, each.href, text);
		}
		assert.equal(typeof plainText(blocks), 'string');
	}
});

test('anything unexpected is one paragraph of plain text', () => {
	assert.deepEqual(parseMarkdown(null), []);
	assert.deepEqual(parseMarkdown(undefined), []);
	assert.deepEqual(parseMarkdown(42), [p(t('42'))]);
});

test('the slowest inputs known parse in a few milliseconds', () => {
	const worst = {
		stars: '*'.repeat(1000), lines: '_'.repeat(1000), brackets: '['.repeat(1000),
		ticks: '`'.repeat(1000), ticksSpaced: '` '.repeat(1000), ticksGrowing:
			Array.from({length: 44}, (_, index) => '`'.repeat(index + 1)).join('a'),
		quotes: '>'.repeat(1000), quotesSpaced: '> '.repeat(1000), bullets: '- '.repeat(1000),
		bulletLines: Array.from({length: 500}, (_, index) => `${' '.repeat(index % 40)}- x`).join('\n'),
		links: '[]('.repeat(1000), linkOpens: '[a]('.repeat(1000), boldOpens: '**a'.repeat(1000),
		mixed: '*_'.repeat(1000), angles: '<'.repeat(1000), anglesAddress: '<https://'.repeat(400),
		addresses: 'https://%'.repeat(400), wwws: 'www.'.repeat(1000), tildes: '~~a'.repeat(1000),
		escapes: '\\'.repeat(1000), fences: '```\n'.repeat(1000), headings: '# '.repeat(1000),
		closers: `${'*a'.repeat(500)}${' a*'.repeat(500)}`, nest: `${'[*'.repeat(500)}x`,
		titles: '[a](https://x.example "'.repeat(150),
	};
	for (const [name, text] of Object.entries(worst)) {
		const capped = text.slice(0, MAX_MARKDOWN_LENGTH);
		const start = performance.now();
		parseMarkdown(capped);
		const took = performance.now() - start;
		assert.ok(took < 150, `${name} took ${took.toFixed(1)} ms`);
	}
});

test('plainText is the words only', () => {
	assert.equal(plainText(parseMarkdown('**bold** and _it_ ~~gone~~ `x`')), 'bold and it gone x');
	assert.equal(plainText(parseMarkdown('[the trailer](https://example.com/t) is out')),
		'the trailer is out');
	assert.equal(plainText(parseMarkdown('# Plan\n- one\n- two\n\n> said\n\n```\ncode\n```\n---\nend')),
		'Plan\none\ntwo\nsaid\ncode\nend');
	assert.equal(plainText(parseMarkdown('1. a\n   - b')), 'a\nb');
	assert.equal(plainText([]), '');
});

test('splitText: plain text is one text part, and an empty one is none', () => {
	assert.deepEqual(splitText('ok starting the movie'), [{text: 'ok starting the movie'}]);
	assert.deepEqual(splitText('two\nlines'), [{text: 'two\nlines'}]);
	assert.deepEqual(splitText(''), []);
});

test('splitText: an http or https address is a link, with the text around it left as text', () => {
	assert.deepEqual(splitText('see https://example.com/trailer now'), [
		{text: 'see '}, {text: 'https://example.com/trailer', href: 'https://example.com/trailer'},
		{text: ' now'}]);
	assert.deepEqual(splitText('http://example.com'), [
		{text: 'http://example.com', href: 'http://example.com/'}]);
	assert.deepEqual(splitText('HTTPS://Example.com/A?b=1#c'), [
		{text: 'HTTPS://Example.com/A?b=1#c', href: 'https://example.com/A?b=1#c'}]);
	const two = splitText('https://a.example and https://b.example');
	assert.deepEqual(two.map((part) => part.href || ''), ['https://a.example/', '',
		'https://b.example/']);
	assert.equal(two[1].text, ' and ');
});

test('splitText: a www. address goes to https', () => {
	assert.deepEqual(splitText('at www.example.com/a, now'), [{text: 'at '},
		{text: 'www.example.com/a', href: 'https://www.example.com/a'}, {text: ', now'}]);
	assert.ok(splitText('awww.example.com').every((part) => !part.href));
});

test('splitText: punctuation that ends a sentence stays outside the link', () => {
	for (const end of ['.', ',', '!', '?', ')', ';', ':', '...', '!?', '").', '*', '**', '_',
		'~~', '*.']) {
		const parts = splitText(`look at https://example.com/a${end}`);
		assert.equal(parts[1].text, 'https://example.com/a', end);
		assert.equal(parts[2].text, end, end);
	}
	assert.deepEqual(splitText('(https://example.com/a)').map((part) => part.text),
		['(', 'https://example.com/a', ')']);
	// A bracket the address opened is its own, and so is a mark it holds earlier.
	assert.equal(splitText('https://en.wikipedia.org/wiki/Mercury_(planet).')[0].text,
		'https://en.wikipedia.org/wiki/Mercury_(planet)');
	assert.equal(splitText('https://example.com/a_b_')[0].text, 'https://example.com/a_b_');
	// A square bracket the address did not open ends it.
	assert.equal(splitText('[https://example.com/a](x)')[1].text, 'https://example.com/a');
});

test('splitText: nothing else is ever a link', () => {
	for (const text of ['javascript:alert(1)', 'ftp://example.com', 'example.com',
		'https://', 'http:// spaced', 'data:text/html,hi', 'xhttps://example.com',
		'<a href="nothing">x</a>']) {
		assert.ok(splitText(text).every((part) => !part.href), text);
	}
	// Markup is text, and an address inside it stops at its quote or bracket.
	const markup = splitText('<b>hi</b> <a href="https://example.com">x</a>');
	assert.deepEqual(markup.filter((part) => part.href).map((part) => part.text),
		['https://example.com']);
	assert.equal(markup.map((part) => part.text).join(''),
		'<b>hi</b> <a href="https://example.com">x</a>');
});

test('splitText: the parts always add up to the text', () => {
	for (const text of ['a https://x.example b', 'https://x.example.', '((https://x.example))',
		'https://x.example/a(b)c) d', 'end https://', '[https://x.example]', 'www.x.example**']) {
		assert.equal(splitText(text).map((part) => part.text).join(''), text, text);
	}
});

test('whether the text before the caret is inside an open code block', () => {
	assert.equal(openFence(''), false);
	assert.equal(openFence('```'), true);
	assert.equal(openFence('```js'), true);
	assert.equal(openFence('look:\n```js\nconst a = 1;'), true);
	assert.equal(openFence('```\ncode\n```'), false);
	assert.equal(openFence('~~~\ncode\n```'), true, 'closed only by its own kind');
	assert.equal(openFence('````\n```'), true, 'closed only by as many or more');
	assert.equal(openFence('````\n`````'), false);
	assert.equal(openFence('```code```'), false, 'code on one line');
	assert.equal(openFence('  - item\n    ```'), true, 'inside a list item');
	assert.equal(openFence('```\na\n```\n```'), true, 'a second one opened');
});
