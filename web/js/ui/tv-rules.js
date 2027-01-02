// The room rules on a TV, where a person says they are 18 or older and agrees to them before
// the first room there (rules.js keeps the answer). The front page's Room rules button shows
// them at any time.
//
// The rules take the front page's place inside its card (`.lobby.ruling` in app.css), so the
// remote's arrows find their buttons as they find the form's (ui/tv-view.js).

import {$} from './dom.js';
import {Agreement} from '../rules.js';

export class TvRules {
	constructor(agreement = new Agreement()) {
		this.agreement = agreement;
		this.root = $('tv-rules');
		this.lobby = $('lobby');
		// The words themselves are the ones a computer shows in a dialog (`#rules-dialog`).
		this.root.querySelector('h2').after($('rules-words'));
		// What the ask that is open waits for, and where the remote was before it.
		this.answer = null;
		this.from = null;
		$('tv-rules-agree').addEventListener('click', () => this.close(true));
		$('tv-rules-back').addEventListener('click', () => this.close(false));
		$('lobby-rules').addEventListener('click', () => this.open());
	}

	// Resolves true once the person has agreed, now or earlier, and false when they go back.
	ask() {
		if (this.agreement.given) return Promise.resolve(true);
		return new Promise((resolve) => this.open(resolve));
	}

	open(answer = null) {
		this.close(false);
		this.answer = answer;
		this.from = document.activeElement;
		const given = this.agreement.given;
		$('tv-rules-agree').hidden = given;
		$('tv-rules-agreed').hidden = !given;
		this.root.hidden = false;
		this.lobby.classList.add('ruling');
		$(given ? 'tv-rules-back' : 'tv-rules-agree').focus();
	}

	// Closes the rules, agreed to or not. False when they were not showing.
	close(agreed) {
		if (this.root.hidden) return false;
		if (agreed) this.agreement.give();
		this.root.hidden = true;
		this.lobby.classList.remove('ruling');
		const answer = this.answer, from = this.from;
		this.answer = null;
		this.from = null;
		if (from && this.lobby.contains(from)) from.focus();
		if (answer) answer(agreed);
		return true;
	}

	// Back on the remote.
	back() {
		return this.close(false);
	}
}
