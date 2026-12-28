// Reading one chat message aloud, when it starts with `/tts` or its speaker button is pressed:
// the message's
// markdown tree (markdown.js) as a list of utterances, and the one-at-a-time player for them on
// the robot voice (robot/voice.js) or one of the browser's own `speechSynthesis` voices.
// `utterances` is pure, with no
// page, so it imports in Node; `Speaker` touches the page only inside its methods.
//
// The markdown shapes the voice: bold is louder and a little lower, italic a little higher, a
// heading louder and slower, a quote lower and slower, inline code slower and flat, struck text
// is skipped, a link is read by its words and never its address, and a list is read item by
// item. A code block is skipped (`code block skipped`) unless the message's writer added
// `/code-aloud` after `/tts`, and then it is read whole, between `code block` and `end code block`.
//
// The robot voice plays on the speakers chosen in Settings. speechSynthesis plays on the
// system's default output, not on them.

import {speakRobot} from './robot/voice.js';

// The voice setting for the computer's own default voice; '' is the robot voice, and anything
// else a speechSynthesis voice's URI.
export const SYSTEM_VOICE = 'system';

// How a voice sounds with no markdown: the pitch and rate are the voice's own, and the volume a
// little under the most, so bold and headings can be louder.
const BASE = {pitch: 1, rate: 1, volume: 0.8};
// What each kind of markup changes, added to what surrounds it (`flat` sets the pitch to the
// voice's own).
const STYLES = {
	strong: {volume: 0.2, pitch: -0.1},
	em: {pitch: 0.15},
	code: {rate: -0.15, flat: true},
	heading: {volume: 0.2, rate: -0.15},
	quote: {pitch: -0.2, rate: -0.1},
};
const CODE = {pitch: 1, rate: 0.8, volume: BASE.volume};
// The longest a piece of a code block's text is spoken as one utterance: some browsers stop an
// utterance that runs long. A block is cut into pieces and never shortened.
export const CODE_CHUNK = 200;

const clamp = (value, least, most) => Math.min(most, Math.max(least, value));
const round = (value) => Math.round(value * 100) / 100;

const styled = (look, style) => ({
	pitch: style.flat ? 1 : clamp(look.pitch + (style.pitch || 0), 0.1, 2),
	rate: clamp(look.rate + (style.rate || 0), 0.1, 4),
	volume: clamp(look.volume + (style.volume || 0), 0, 1),
});
const sameLook = (a, b) => a.pitch === b.pitch && a.rate === b.rate && a.volume === b.volume;

// `text` cut into pieces of at most CODE_CHUNK characters, at line ends and then at spaces,
// which together hold all of it.
export const codePieces = (text) => {
	const pieces = [];
	let piece = '';
	const push = () => {
		if (piece.trim()) pieces.push(piece);
		piece = '';
	};
	for (const line of text.split('\n')) {
		let rest = line;
		while (rest.length > CODE_CHUNK) {
			let cut = rest.lastIndexOf(' ', CODE_CHUNK);
			if (cut <= 0) cut = CODE_CHUNK;
			if (piece.length + cut + 1 > CODE_CHUNK) push();
			piece += `${rest.slice(0, cut)} `;
			rest = rest.slice(cut).replace(/^ /, '');
		}
		if (piece.length + rest.length + 1 > CODE_CHUNK) push();
		piece += `${rest}\n`;
	}
	push();
	return pieces;
};

// The commands a message may start with: `/tts`, read aloud as it arrives, and after it
// `/code-aloud`, its code blocks too. `body` is the message without them: what is shown and
// read. Commands with nothing after them are ordinary text.
const COMMAND = /^\/tts(\s+\/code-aloud)?\s+(?=\S)/i;
export const ttsCommand = (text) => {
	const found = COMMAND.exec(text);
	return found ? {tts: true, code: !!found[1], body: text.slice(found[0].length)}
		: {tts: false, code: false, body: text};
};

// What introduces a message read aloud, as an utterance: its sender's name.
export const preface = (name) => ({text: `${name} says:`, ...BASE});

// A message's blocks (markdown.js's `parseMarkdown`) as the utterances to speak, in order:
// [{text, pitch, rate, volume}]. `readCode` is whether code blocks are read aloud.
export const utterances = (blocks, {readCode = false} = {}) => {
	const out = [];
	const say = (text, look) => {
		text = text.replace(/\s+/g, ' ');
		if (!text.trim()) return;
		const last = out[out.length - 1];
		if (last && last.joins && sameLook(last, look)) {
			last.text += text;
			return;
		}
		out.push({text, ...look, joins: true});
	};
	// A break ends what was said so far, so the next words are another utterance.
	const stop = () => {
		if (out.length) out[out.length - 1].joins = false;
	};
	const inline = (nodes, look) => {
		for (const node of nodes) {
			if (node.type === 'text') say(node.text, look);
			else if (node.type === 'code') say(node.text, styled(look, STYLES.code));
			else if (node.type === 'strike') continue;
			else if (node.type === 'link') inline(node.children, look);
			else if (STYLES[node.type]) inline(node.children, styled(look, STYLES[node.type]));
		}
	};
	const walk = (list, look) => {
		for (const block of list) {
			if (block.type === 'paragraph') inline(block.children, look);
			else if (block.type === 'heading') inline(block.children, styled(look, STYLES.heading));
			else if (block.type === 'quote') walk(block.children, styled(look, STYLES.quote));
			else if (block.type === 'list') {
				block.items.forEach((item, index) => {
					if (block.ordered) say(`${block.start + index}.`, look);
					stop();
					walk(item, look);
				});
			} else if (block.type === 'code') {
				if (!readCode) say('code block skipped', look);
				else {
					say('code block', look);
					stop();
					for (const piece of codePieces(block.text)) {
						out.push({text: piece.replace(/\s+/g, ' ').trim(), ...CODE, joins: false});
					}
					say('end code block', look);
				}
			}
			stop();
		}
	};
	walk(blocks, BASE);
	return out.map(({text, pitch, rate, volume}) => ({
		text: text.trim(), pitch: round(pitch), rate: round(rate), volume: round(volume),
	}));
};

// The voices this browser lists, as {uri, label}, by name: what a person may choose from.
export const voiceChoices = () => (canUseSystem() ? window.speechSynthesis.getVoices() : [])
	.map((voice) => ({uri: voice.voiceURI, label: `${voice.name} (${voice.lang})`}))
	.sort((a, b) => a.label.localeCompare(b.label));

// Whether this browser has voices of its own.
export const canUseSystem = () => typeof window !== 'undefined' && 'speechSynthesis' in window
	&& 'SpeechSynthesisUtterance' in window;
// Whether this browser can speak at all: the robot voice needs only the page's sound.
export const canSpeak = () => typeof window !== 'undefined'
	&& ('AudioContext' in window || canUseSystem());

// Speaks one message at a time. `speak(list, done)` starts a list of utterances, cutting off
// any being spoken; `done` runs once when it ends or is cut off. `stop()` ends it.
export class Speaker {
	constructor() {
		this.turn = 0;
		this.done = null;
		this.voice = null;
		// Cuts off the robot voice while it speaks.
		this.cut = null;
		// A browser may list its voices only after it starts, and says when it has.
		if (canUseSystem() && window.speechSynthesis.addEventListener) {
			window.speechSynthesis.addEventListener('voiceschanged', () => {
				this.voice = null;
			});
		}
	}

	get speaking() {
		return !!this.done;
	}

	// The voice the person chose (`uri`) while the browser lists it; else the one for the page's
	// language, once the browser lists any; until then the browser's own default speaks.
	pick(uri = '') {
		const voices = window.speechSynthesis.getVoices();
		const chosen = uri && voices.find((voice) => voice.voiceURI === uri);
		if (chosen) return chosen;
		if (this.voice) return this.voice;
		if (!voices.length) return null;
		const lang = (document.documentElement.lang || navigator.language || '').toLowerCase();
		const base = lang.split('-')[0];
		this.voice = voices.find((voice) => voice.lang.toLowerCase() === lang)
			|| voices.find((voice) => voice.lang.toLowerCase().split('-')[0] === base)
			|| voices.find((voice) => voice.default) || voices[0];
		return this.voice;
	}

	speak(list, done, uri = '', volume = 1) {
		this.stop();
		if (!canSpeak() || !list.length) {
			done();
			return;
		}
		const turn = ++this.turn;
		this.done = done;
		const finish = () => {
			if (turn !== this.turn) return;
			const run = this.done;
			this.done = null;
			if (run) run();
		};
		if (!uri || !canUseSystem()) {
			this.cut = speakRobot(list, finish, volume);
			return;
		}
		const voice = this.pick(uri === SYSTEM_VOICE ? '' : uri);
		list.forEach((item, index) => {
			const utterance = new window.SpeechSynthesisUtterance(item.text);
			utterance.pitch = item.pitch;
			utterance.rate = item.rate;
			utterance.volume = item.volume * volume;
			if (voice) {
				utterance.voice = voice;
				utterance.lang = voice.lang;
			}
			if (index === list.length - 1) utterance.onend = finish;
			utterance.onerror = finish;
			window.speechSynthesis.speak(utterance);
		});
	}

	stop() {
		const run = this.done;
		this.turn++;
		this.done = null;
		if (this.cut) this.cut();
		this.cut = null;
		if (canUseSystem()) window.speechSynthesis.cancel();
		if (run) run();
	}
}
