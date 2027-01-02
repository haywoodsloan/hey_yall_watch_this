// A TV's People menu, which the TV menu's People button opens (ui/tv-view.js): what an app store
// asks of an app that shows what other people share. For each person in the room it can hide
// their screen, block them, or report them to the room's owner.
//
// A hidden screen is that one picture and its sound left out, until it is shown again or the
// room is left.
//
// A block takes everything of that person's off this TV: their screen, their voice, their chat
// messages, and the notices that name them. It is kept by person ID (person-prefs.js), so it
// holds through renames and in other rooms, on this TV alone: nothing is sent to anyone, and the
// person is not told. Until a person's card says who they are, a block holds for their place in
// this room (`here`), which is also what still knows them as they leave.
//
// A report tells the room's owner, who can remove anyone (reports.js; Sloan, 2027-01-02: "reports
// go to the room owner so they can kick them if they want to"). It goes to the owner alone,
// sealed, and Report has a page of its own that says so before it is made. From there, a page
// for child abuse material also says how to reach the authorities, which is all there is to do
// about the room's owner. A TV that owns the room, which it does only while nobody but TVs is
// in it, has nobody to report to.

import {$, el, set} from './dom.js';
import {HELP, REASONS, reportWords} from '../report-words.js';
import {CHILD, RULES} from '../reports.js';

// What a person's page offers: [what it does, its words]. `person` is {name, sharing, hidden,
// blocked, owns}, and `owns` says this TV owns the room.
export const choices = ({name, sharing, hidden, blocked, owns}) => [
	...(sharing && !blocked ? [['hide', hidden ? `Show ${name}'s screen` : `Hide ${name}'s screen`]]
		: []),
	['block', blocked ? `Unblock ${name}` : `Block ${name}`],
	...(owns ? [] : [['report', `Report ${name}`]]),
];

// How long a TV that has blocked anyone holds a member's streams back for the card that says who
// they are (ms): past every ask cards.js makes for a card that went missing. Without the wait, a
// blocked person's screen showed in the next room until their card came.
export const UNSURE_MS = 10000;

// What a TV leaves out of a room: the screens hidden there, and everything of the people blocked.
export class LeftOut {
	// `clock` gives the time in milliseconds (performance.now unless a test gives another).
	constructor(clock = () => performance.now()) {
		this.clock = clock;
		this.room = null;
		// The members blocked in this room, and the sharers whose screen is hidden.
		this.here = new Set();
		this.hidden = new Set();
		// member -> when this page first saw them in the room.
		this.seen = new Map();
	}

	opened(room) {
		this.room = room;
		this.here.clear();
		this.hidden.clear();
		this.seen.clear();
		room.muted = (id) => this.blocks(id);
	}

	// The person member `id`'s card proved, or '' while there is none.
	personOf(id) {
		const cards = this.room && this.room.cards;
		return cards ? cards.personOf(id) : '';
	}

	// Whether member `id` may yet turn out to be someone blocked: the TV has blocked someone, and
	// this member's card has not come in the time one takes.
	unsure(id) {
		if (!this.room || this.personOf(id) || !this.room.prefs.blockedPeople().size) return false;
		const now = this.clock();
		return now - (this.seen.get(id) ?? now) < UNSURE_MS;
	}

	// Whether member `id` is blocked on this TV.
	blocks(id) {
		if (this.here.has(id)) return true;
		const person = this.personOf(id);
		return !!person && this.room.prefs.blocked(person);
	}

	// Whether a chat message came from someone blocked: a member here, or a person who left.
	blocksMessage(message) {
		if (!this.room || !message || message.gap) return false;
		const from = this.room.others()
			.find((member) => this.room.chat.whoOf(member.id) === message.who);
		return from ? this.blocks(from.id) : this.room.prefs.blocked(message.who);
	}

	// Whether a stream of member `id` is left out here: everything of someone blocked, and a
	// hidden screen.
	leavesOut(id, kind) {
		return this.blocks(id) || (kind === 'screen' && this.hidden.has(id));
	}

	// With the room's upkeep: a block follows its person into this room, and one made before
	// the person's card came is kept for them once it has. What was set for someone who left
	// goes, so the next person to get that place starts with none of it.
	tick() {
		if (!this.room) return;
		for (const set of [this.here, this.hidden, this.seen]) {
			for (const id of set.keys()) {
				if (!this.room.members.has(id)) set.delete(id);
			}
		}
		for (const member of this.room.others()) {
			if (!this.seen.has(member.id)) this.seen.set(member.id, this.clock());
			const person = this.personOf(member.id);
			if (!person) continue;
			if (this.room.prefs.blocked(person)) this.here.add(member.id);
			else if (this.here.has(member.id)) this.room.prefs.block(person, true);
		}
	}

	block(id, on) {
		const person = this.personOf(id);
		if (on) this.here.add(id);
		else this.here.delete(id);
		if (person) this.room.prefs.block(person, on);
	}

	hide(id, on) {
		if (on) this.hidden.add(id);
		else this.hidden.delete(id);
	}
}

// A page's words alone, to tell whether it has to be drawn again.
const said = ({title, text, more, buttons}) => JSON.stringify([title, text, more,
	buttons.map(([key, words]) => [key, words])]);

export class TvPeople extends LeftOut {
	// `changed` is called when what the TV shows changed.
	constructor(changed) {
		super();
		this.changed = changed;
		// The page showing ('people', 'person', 'report', 'child', or '' for none), and the member
		// it is about.
		this.page = '';
		this.about = 0;
		// What the page showing said when it was last drawn (`said`).
		this.drawn = '';
		this.panel = $('tv-panel');
	}

	closed() {
		this.show('');
		this.room = null;
	}

	// Shows `page` about member `about`, or with '', the TV menu's own buttons again.
	show(page, about = 0) {
		const was = this.page;
		this.page = page;
		this.about = about;
		this.panel.hidden = !page;
		this.panel.parentNode.classList.toggle('paging', !!page);
		// A page about a report has the most to read, under names of any length, and a remote
		// can't scroll words: it is wider, and the notices keep clear of it.
		const wide = page === 'report' || page === 'child';
		this.panel.parentNode.classList.toggle('wide', wide);
		$('toasts').classList.toggle('beside', wide);
		if (!page) {
			// Back where People was pressed, while the menu stays open.
			if (was && !this.panel.parentNode.hidden) $('tv-who').focus();
			return;
		}
		this.render();
		const first = this.panel.querySelector('button');
		if (first) first.focus();
	}

	// Back on the remote: one page up. False when no page shows.
	back() {
		if (!this.page) return false;
		if (this.page === 'child') this.show('report', this.about);
		else if (this.page === 'report') this.show('person', this.about);
		else this.show(this.page === 'person' ? 'people' : '');
		return true;
	}

	// A few times a second while a page shows: the room may have changed under it. Someone the
	// page is about may have gone, and a list is drawn again with the remote kept on its button.
	refresh() {
		if (!this.page || !this.room) return;
		if (this.about && !this.room.members.has(this.about)) {
			this.show('people');
			return;
		}
		// A TV that came to own the room has nobody to report anyone to.
		if (['report', 'child'].includes(this.page) && this.room.isOwner) {
			this.show('person', this.about);
			return;
		}
		if (said(this.lines()) === this.drawn) return;
		const on = document.activeElement, key = this.panel.contains(on) ? on.dataset.key : '';
		this.render();
		const buttons = [...this.panel.querySelectorAll('button')];
		// A button that went leaves the remote on the first, or where that would be the next
		// thing to report, on Back.
		const same = buttons.find((button) => button.dataset.key === key)
			|| (this.page === 'report' ? buttons.at(-1) : buttons[0]);
		if (same) same.focus();
	}

	// What the page showing says: its title, its text, and its buttons as [key, words, what it
	// does].
	lines() {
		const room = this.room, id = this.about;
		const back = (to) => ['back', 'Back', () => this.show(to)];
		if (this.page === 'people') {
			const others = room.others();
			return {title: 'People', text: others.length ? '' : 'Nobody else is here right now.',
				buttons: [...others.map((member) => [String(member.id),
					this.blocks(member.id) ? `${member.name} (blocked)` : member.name,
					() => this.show('person', member.id)]), back('')]};
		}
		const name = room.nameOf(id), blocked = this.blocks(id);
		if (this.page === 'report' || this.page === 'child') {
			// What a report does, before it is made, and then what came of it. The page for
			// breaking the rules leads on to the one for child abuse material. Each page's
			// heading says whom, and its button what. The room's owner has one page, which
			// says all there is to do.
			const why = this.page === 'child' ? CHILD : RULES, owns = id === room.owner;
			const {text, offers, help} = reportWords(room.reports.state(id, why), name,
				room.nameOf(room.owner), true, why);
			return {title: `Report ${name}`, text, more: help ? HELP.join('') : '', buttons: [
				...(offers ? [['report', REASONS[why].button, () => {
					room.reportPerson(id, why);
					this.refresh();
				}]] : []),
				...(why === RULES && !owns ? [['child', REASONS[CHILD].button,
					() => this.show('child', id)]] : []),
				['back', 'Back', () => this.show(why === CHILD && !owns ? 'report' : 'person', id)]]};
		}
		const acts = {
			hide: () => this.hide(id, !this.hidden.has(id)),
			block: () => this.block(id, !blocked),
			report: () => this.show('report', id),
		};
		const sharing = room.streams.remote('screen').some((watcher) => watcher.sharer === id);
		return {title: name, text: blocked ? `${name} is blocked on this TV.` : '',
			buttons: [...choices({name, sharing, hidden: this.hidden.has(id), blocked,
				owns: room.isOwner}).map(([what, words]) => [what, words, () => {
				acts[what]();
				// What the TV shows changed, and this page's own words with it.
				this.changed();
				this.refresh();
			}]), back('people')]};
	}

	render() {
		const lines = this.lines();
		this.drawn = said(lines);
		set($('tv-panel-title'), 'textContent', lines.title);
		set($('tv-panel-text'), 'textContent', lines.text);
		set($('tv-panel-text'), 'hidden', !lines.text);
		set($('tv-panel-more'), 'textContent', lines.more || '');
		set($('tv-panel-more'), 'hidden', !lines.more);
		$('tv-panel-list').replaceChildren(...lines.buttons.map(([key, text, act]) => {
			const button = el('button', {type: 'button', className: 'button', text, on: {click: act}});
			button.dataset.key = key;
			return button;
		}));
	}
}
