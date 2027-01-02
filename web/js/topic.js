// The topic line's rules: one line of plain text that anyone in the room may write. It travels in
// a card box of its own, `{status, topic: {rev, by, name, text}}`, and every card says which
// topic its sender holds as `mark: [rev, by]` (cards.js). The higher `rev` wins, then the higher
// writer, so every page agrees. A topic removed is one with no text, which still has its mark,
// so an old copy cannot bring it back.

import {cleanName, cleanText} from './net/protocol.js';

export const MAX_TOPIC_LENGTH = 100;
export const MAX_REV = 2147483647;

// One line, cleaned as a name is: line breaks and tabs become spaces first, since cleaning
// alone would drop them and join words.
export const cleanTopic = (text) => (typeof text === 'string' ? cleanText(
	text.replace(/\r\n|[\t\n\v\f\r\u0085\u2028\u2029]/g, ' '), MAX_TOPIC_LENGTH) : '');

const whole = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_REV;

export const readMark = (value) => (Array.isArray(value) && value.length === 2
	&& whole(value[0]) && whole(value[1]) ? [value[0], value[1]] : null);

export const readTopic = (value) => (value && typeof value === 'object' && whole(value.rev)
	&& whole(value.by) && typeof value.text === 'string'
	? {rev: value.rev, by: value.by, name: cleanName(value.name) || 'Someone',
		text: cleanTopic(value.text)}
	: null);

// Whether mark `a` wins over mark `b`; no mark loses to any.
export const newer = (a, b) => !!a && (!b || a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]));

export class TopicHold {
	constructor() {
		// {rev, by, name, text}, or null while none was ever heard of.
		this.topic = null;
		// The highest `rev` seen, in a topic or a mark.
		this.seen = 0;
	}

	get mark() {
		return this.topic ? [this.topic.rev, this.topic.by] : null;
	}

	see(rev) {
		this.seen = Math.max(this.seen, rev);
	}

	// A topic heard from another page: held if it wins over the one held. Whether it did.
	offer(topic) {
		this.see(topic.rev);
		if (!newer([topic.rev, topic.by], this.mark)) return false;
		this.topic = topic;
		return true;
	}

	// This page's person, member `by` called `name`, wrote `text`, already clean.
	save(text, by, name) {
		const rev = Math.min(this.seen + 1, MAX_REV);
		this.see(rev);
		this.topic = {rev, by, name, text};
		return this.topic;
	}
}
