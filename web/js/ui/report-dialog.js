// On a computer, the question whether to report someone to the room's owner (reports.js), opened
// from that person's row in the people panel. It asks what the report is about, says what one
// does before it is made, and afterwards what came of it. For child sexual abuse material it
// also says how to reach the authorities, which is all it can do about the room's owner: nobody
// in the room stands over them. What comes of a report made here is also said with a notice
// (`Room.reportAnswered`), so the question closes as soon as a report for breaking the rules is
// on its way. One for child sexual abuse material stays, with what to do next.

import {$, el, set} from './dom.js';
import {HELP, REASONS, TIPLINE, reportWords} from '../report-words.js';
import {CHILD, RULES} from '../reports.js';

export class ReportDialog {
	constructor() {
		this.dialog = $('report-dialog');
		this.room = null;
		// The member the question is about, while it is open.
		this.about = 0;
		// What the report is about: one choice for each reason, in the order they are offered.
		this.whys = [RULES, CHILD].map((why) => {
			const input = el('input', {type: 'radio', name: 'report-why', value: String(why),
				on: {change: () => this.render(this.room)}});
			$('report-why').append(el('label', null, input, el('span', {text: REASONS[why].label})));
			return input;
		});
		// The address is a link here: a new tab, which is told nothing of this one.
		$('report-help').append(HELP[0], el('a', {className: 'link', href: TIPLINE.href,
			target: '_blank', rel: 'noopener noreferrer', text: HELP[1]}), HELP[2]);
		$('report-form').addEventListener('submit', (event) => {
			event.preventDefault();
			this.report();
		});
		$('report-cancel').addEventListener('click', () => this.dialog.close());
		// The browser says so a moment after, when the question may be open again.
		this.dialog.addEventListener('close', () => {
			if (!this.dialog.open) this.about = 0;
		});
	}

	// The reason chosen.
	get why() {
		return this.whys[CHILD].checked ? CHILD : RULES;
	}

	// Asks about member `id` of `room`, starting on the button that reports nobody.
	ask(room, id) {
		if (!room || room.isOwner || id === room.me || !room.members.has(id) || this.dialog.open) {
			return;
		}
		this.room = room;
		this.about = id;
		this.whys[RULES].checked = true;
		$('report-error').hidden = true;
		this.dialog.showModal();
		this.render(room);
		$('report-cancel').focus();
	}

	// With the room's view: about the person under the name they have now, and gone once they
	// are, or once this person owns the room and has nobody to report anyone to.
	render(room) {
		if (!this.dialog.open) return;
		const member = room === this.room && room.members.get(this.about);
		if (!member || room.isOwner) {
			this.dialog.close();
			return;
		}
		// The room's owner has nobody over them, whatever it is about, so nothing is asked.
		const owns = member.id === room.owner;
		const {text, offers, help} = reportWords(room.reports.state(member.id, this.why), member.name,
			room.nameOf(room.owner), false, this.why);
		set($('report-title'), 'textContent', offers ? `Report ${member.name}?` : `Report ${member.name}`);
		set($('report-why'), 'hidden', owns);
		set($('report-text'), 'textContent', text);
		set($('report-help'), 'hidden', !help);
		set($('report-save'), 'hidden', !offers);
		set($('report-cancel'), 'textContent', offers ? 'Cancel' : 'Close');
	}

	// Yes: a notice says what came of it. The question goes, unless it still has to say how to
	// reach the authorities.
	report() {
		const room = this.room, why = this.why;
		if (!room || !this.about || $('report-save').hidden) return;
		if (room.reportPerson(this.about, why)) {
			if (why === CHILD) this.render(room);
			else this.dialog.close();
			return;
		}
		$('report-error').textContent = 'The server could not be reached. Try again in a moment.';
		$('report-error').hidden = false;
	}

	close() {
		if (this.dialog.open) this.dialog.close();
		this.room = null;
	}
}
