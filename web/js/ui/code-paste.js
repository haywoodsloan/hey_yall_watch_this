// Whether something pasted into the chat's box is code, and the fence that then goes around it,
// so it shows as code and `/tts` reads it as code. Only a paste is looked at, never what is
// typed or sent: the fence goes in where its writer sees it, and one undo takes it off again
// (plain-box.js).
//
// An editor's own word comes first: VS Code, and the editors made from it, copy the language
// along (EDITOR_DATA). Anything else is told by its shape, which is a guess: at least two lines
// have to look like code and like nothing anyone writes, and they have to be at least half of
// all lines. Less than two lines is never fenced: a word or a call goes into a sentence.

import {openFence} from './markdown.js';

// What VS Code puts on the clipboard beside the text: JSON whose `mode` is the language. In
// these modes it says nothing about what was copied, so the shape decides.
export const EDITOR_DATA = 'vscode-editor-data';
const PROSE_MODES = new Set(['plaintext', 'markdown', 'log', 'git-commit', 'scminput']);

const SHAPES = [
	// A line ended by a brace, or that only closes what was opened; an arrow function.
	/[{}]\s*[;,]?\s*$/,
	/^\s*[\])}]+[;,]*\s*$/,
	/=>/,
	// A semicolon at the end counts only with code before it: verse ends lines so too.
	/[=()[\]+-].*;\s*$/,
	/^\s*[\w-]+:\s+[^;]+;\s*$/,
	/^\s*(break|continue|return|throw|import|export|package|using|use)\b.*;\s*$/,
	// Something given a value, or called, alone on its line.
	/^\s*(export\s+)?(const|let|var|val|auto|int|float|double|bool|string|char|long)\s+\w+.*=/,
	/^\s*[\w$.[\]'"]+\s*([-+*/%|&:]|\?\?|\|\||&&)?=\s*\S/,
	/^\s*(await\s+)?[\w$]+(\.[\w$]+)*\(.*\)\s*$/,
	// Python's and shell's blocks, and imports.
	/^\s*(async\s+)?(def|class)\s+\w+.*:\s*$/,
	/^\s*(if|elif|for|while|with|except)\b.*[\w)\]'"]:\s*$/,
	/^\s*(else|try|finally):\s*$/,
	/^\s*(from\s+[\w.]+\s+)?import\s+[\w.*]+(\s*,\s*\w+|\s+as\s+\w+)*\s*$/,
	/^\s*import\s.*\sfrom\s+['"]/,
	/^\s*#(include|define|ifdef|ifndef|endif|!\/)/,
	// A tag, and a named value in JSON.
	/^\s*<[/!]?[a-zA-Z][\w-]*(\s[^<>]*)?\/?>/,
	/^\s*"[^"]+"\s*:\s*\S/,
];

// Whether `text` has the shape of code. Text with a fence of its own never does: it is a
// message somebody already wrote as markdown.
export const looksLikeCode = (text) => {
	const lines = text.split('\n').filter((line) => line.trim());
	if (lines.length < 2 || lines.some((line) => /^\s*(`{3,}|~{3,})/.test(line))) return false;
	const code = lines.filter((line) => SHAPES.some((shape) => shape.test(line))).length;
	return code >= 2 && code * 2 >= lines.length;
};

// Whether an editor said `data` (its EDITOR_DATA, '' for none) was copied from code.
export const fromEditor = (data) => {
	try {
		const {mode} = JSON.parse(data);
		return typeof mode === 'string' && !!mode && !PROSE_MODES.has(mode);
	} catch {
		return false;
	}
};

// Pasted `text` with a fence around it, on lines of its own between `before` and `after`, what
// the box holds on either side of it; '' when it is not code, or goes into a code block already.
export const fenced = (text, {editor = '', before = '', after = ''} = {}) => {
	const code = text.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
	if (!code.includes('\n') || openFence(before)) return '';
	if (!fromEditor(editor) && !looksLikeCode(code)) return '';
	// Longer than any run of backticks inside, which would end it.
	const longest = Math.max(0, ...(code.match(/`+/g) || []).map((run) => run.length));
	const fence = '`'.repeat(Math.max(3, longest + 1));
	return `${before && !before.endsWith('\n') ? '\n' : ''}${fence}\n${code}\n${fence}${
		after.startsWith('\n') ? '' : '\n'}`;
};
