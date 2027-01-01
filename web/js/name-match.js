// Whether a chat message names someone, for Focus mode (focus.js): such a message gets through
// as if the switches were off. The check is this page's own and never reaches the server, so it
// isn't one of the name rules the protocol mirrors, and may use Unicode classes.

import {ttsCommand} from './ui/speech.js';

// What may be left out at a name's start and end: punctuation, emoji, what holds an emoji
// together, and spaces. Not `\p{Emoji}`, which takes digits.
const EDGE = '(?:\\p{P}|\\p{Extended_Pictographic}|\\p{Regional_Indicator}|\\p{Emoji_Modifier}'
	+ '|\\u200D|\\uFE0F|\\u20E3|[\\u{E0020}-\\u{E007F}]|\\s)+';
const EDGES = new RegExp(`^${EDGE}|${EDGE}$`, 'gu');
// No letter, number, or combining mark may touch the name. The two marks that only end an emoji
// may be right before it ("❤️Sam").
const BEFORE = '(?<!(?!\\uFE0F|\\u20E3)[\\p{L}\\p{N}\\p{M}])';
const AFTER = '(?![\\p{L}\\p{N}\\p{M}])';

const fold = (text) => text.normalize('NFC').replace(/\s+/g, ' ').toLowerCase();

// What the sender wrote: never the page's own words around it, and nothing for a picture.
const written = (message) => {
	if (message.picture) return [];
	if (message.poll) return [message.poll.question, ...message.poll.choices];
	return [ttsCommand(message.text).body];
};

export const namesYou = (name, message) => {
	const whole = fold(name).trim();
	const bare = whole.replace(EDGES, '');
	const needles = [whole, /[\p{L}\p{N}]/u.test(bare) ? bare : ''].filter(Boolean);
	if (!needles.length) return false;
	const either = needles.map((each) => each.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
	const found = new RegExp(`${BEFORE}(?:${either})${AFTER}`, 'u');
	return written(message).some((text) => found.test(fold(text)));
};
