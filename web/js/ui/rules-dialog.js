// The room rules on a computer: a dialog to read them in, opened from the front page and from
// Settings, and the same dialog asked before the first room in this browser, where the person
// agrees to them (`ask`, which is the lobby's `gate`; rules.js keeps the answer). Their first
// line says a person must be 18 or older. A TV has its own (ui/tv-rules.js).

import {$} from './dom.js';
import {Agreement} from '../rules.js';

export class RulesDialog {
	constructor(agreement = new Agreement()) {
		this.agreement = agreement;
		this.dialog = $('rules-dialog');
		// What the ask that is open waits for.
		this.answer = null;
		// Escape closes it too, and agrees to nothing.
		this.dialog.addEventListener('close', () => {
			const answer = this.answer;
			this.answer = null;
			if (!answer) return;
			const agreed = this.dialog.returnValue === 'agree';
			if (agreed) this.agreement.give();
			answer(agreed);
		});
	}

	// Resolves true once the person has agreed, now or earlier, and false when they close the
	// dialog without.
	ask() {
		if (this.agreement.given) return Promise.resolve(true);
		return new Promise((resolve) => this.open(resolve));
	}

	// To read them.
	view() {
		this.open(null);
	}

	// An ask that comes while another waits takes its place: the earlier one was not agreed to.
	open(answer) {
		const waiting = this.answer;
		this.answer = answer;
		if (waiting) waiting(false);
		const asking = !!answer;
		$('rules-agree').hidden = !asking;
		$('rules-cancel').hidden = !asking;
		$('rules-done').hidden = asking;
		$('rules-agreed').hidden = asking || !this.agreement.given;
		this.dialog.returnValue = '';
		if (!this.dialog.open) this.dialog.showModal();
		// An ask starts on the heading, not on a button: a second Enter after Join must not agree.
		$(asking ? 'rules-title' : 'rules-done').focus();
	}
}
