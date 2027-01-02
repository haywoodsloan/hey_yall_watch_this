// Waiting to speak: the raised hands above People in the side panel, longest wait first, each
// with Lower where this person may lower it (their own, and every one for the room's owner while
// their connection is open and that person's is). Drawn only while a hand is up.
//
// An entry already drawn is never moved, since moving it would drop the keyboard's focus: a
// new raise (another `n`) is a new entry. Before a focused Lower goes or is hidden, the focus
// moves to the next one, or else to Raise hand (`fallback`).

import {$, el, set} from './dom.js';

export class HandQueue {
	// `fallback()` puts the focus on Raise hand.
	constructor(fallback) {
		this.fallback = fallback;
		this.section = $('hands');
		this.list = $('hands-list');
		this.owned = $('hands-owner');
		this.room = null;
		// `${id}:${n}` -> {id, node, number, name, lower}
		this.entries = new Map();
	}

	open(room) {
		this.room = room;
		this.entries.clear();
		this.list.replaceChildren();
		set(this.section, 'hidden', true);
	}

	close() {
		this.open(null);
	}

	render() {
		const room = this.room;
		if (!room) return;
		const queue = room.queue();
		const keys = queue.map(({id, n}) => `${id}:${n}`);
		const lowers = (id) => {
			const member = room.members.get(id);
			return id === room.me || (room.canLower && !!member && !member.away);
		};
		this.keepFocus(new Set(queue.filter(({id}) => lowers(id)).map(({id, n}) => `${id}:${n}`)));
		for (const [key, entry] of [...this.entries]) {
			if (keys.includes(key)) continue;
			entry.node.remove();
			this.entries.delete(key);
		}
		let next = this.list.firstChild;
		queue.forEach(({id}, index) => {
			let entry = this.entries.get(keys[index]);
			if (!entry) {
				entry = this.entry(id);
				this.entries.set(keys[index], entry);
			}
			if (entry.node === next) next = next.nextSibling;
			else this.list.insertBefore(entry.node, next);
			const me = id === room.me, name = room.nameOf(id);
			set(entry.number, 'textContent', String(index + 1));
			set(entry.name, 'textContent', me ? 'You' : name);
			const label = me ? 'Lower your hand' : `Lower ${name}'s hand`;
			if (entry.lower.title !== label) {
				entry.lower.title = label;
				entry.lower.setAttribute('aria-label', label);
			}
			set(entry.lower, 'hidden', !lowers(id));
		});
		set(this.section, 'hidden', !queue.length);
		set(this.owned, 'hidden', !room.isOwner);
	}

	// Moves the focus off a Lower about to go: `stays` are the keys of the entries that keep
	// theirs.
	keepFocus(stays) {
		const focus = document.activeElement;
		if (!focus || !this.list.contains(focus)) return;
		const byNode = new Map([...this.entries].map(([key, {node, lower}]) => [node, {key, lower}]));
		const drawn = [...this.list.children].map((node) => byNode.get(node));
		const at = drawn.findIndex((entry) => entry.lower === focus);
		if (at < 0 || stays.has(drawn[at].key)) return;
		const next = drawn.slice(at + 1).find((entry) => stays.has(entry.key));
		if (next) next.lower.focus();
		else this.fallback();
	}

	entry(id) {
		// The list says each entry's place to a screen reader, so the drawn number does not.
		const number = el('span', {className: 'hand-number', 'aria-hidden': 'true'});
		const name = el('span', {className: 'hand-name'});
		const lower = el('button', {type: 'button', className: 'link hand-lower', text: 'Lower',
			on: {
				click: () => this.room && this.room.lowerHand(id),
				// A held key acts once.
				keydown: (event) => {
					if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
						event.preventDefault();
					}
				},
			}});
		return {node: el('li', {className: 'hand-entry'}, number, name, lower), number, name, lower};
	}
}
