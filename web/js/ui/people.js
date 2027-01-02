// The people panel: everyone in the room, what each one shares, and this person's own controls
// over it: a screen's picture on or off, and each sound's mute and volume. A row's head ends in
// its warnings, compact icons with notes (Relayed, the viewer's lowered screen, and the sharer's
// own H.264), then its tags (sharing a screen, microphone on, reported to this person, and last,
// at the row's right end, owns the room), and for the room's owner, two buttons on everyone
// else's: a star that makes them the owner instead, and one that kicks them from the room.
// Everyone else has one button there, a flag that reports the person to the room's owner
// (reports.js). A status is a sign by the name
// (ui/status-badge.js), and this person's own row has the list to pick theirs from. That row is
// told apart by its avatar, in the site's amber. With a password, someone who has not shown that
// they typed it (cards.js) is named for it under their name, and gets no star.

import {el, icon, iconButton, relabel, set} from './dom.js';
import {loweredBadge} from './lowered-badge.js';
import {micMeter} from './mic-meter.js';
import {plainBadge} from './plain-badge.js';
import {relayBadge} from './relay.js';
import {REASONS} from '../report-words.js';
import {statusBadge} from './status-badge.js';
import {onChange as onComfort, state as comfortState, unable} from '../engine/comfort.js';
import {settings} from '../settings.js';
import {hint} from './tip.js';
import {CUSTOM, HERE, MAX_STATUS_TEXT, STATUSES, customStatus, statusOf} from '../status.js';
import {volumeControl} from './volume.js';

// The cleanup switches on a friend's row, what they need, and what a failure says.
const SWITCHES = [
	{name: 'gate', label: 'Voice gate', needs: 'worklet', failed: 'Couldn\'t start.'},
	{name: 'denoise', label: 'Extra noise cancelling', needs: 'noise',
		failed: 'Noise cancelling couldn\'t start.'},
];
const LIMITED = 'Noise not cancelled: 4 voices at a time.';

class Person {
	constructor(room, id, changed, handOver, kick, report) {
		this.room = room;
		this.id = id;
		this.changed = changed;
		this.avatar = el('div', {className: 'avatar'});
		this.name = el('span', {className: 'person-name'});
		this.status = statusBadge('person-status', {compact: true});
		// Their raised hand, beside their status.
		this.raised = el('span', {className: 'person-raised', hidden: true},
			el('span', {className: 'sign-mark', text: '\u270b'}));
		this.raised.setAttribute('role', 'img');
		this.tags = el('div', {className: 'person-tags'});
		// This person's own row has the picker: their status is theirs to say, by hand.
		this.picker = null;
		this.note = el('p', {className: 'person-note', text: 'Reconnecting…', hidden: true});
		// Warnings, each a compact icon whose note says what it means: Relayed while any of this
		// member's streams reaches the person here through the relay (a relayed microphone has
		// no tile to show it on); the viewer's badge while this page gets this member's screen
		// in less than it could, whose note can try it at its best again; and, on this person's
		// own row only, the sharer's "H.264" while their screen goes out as H.264 instead of its
		// stronger codec.
		// The tiles show the same ones labelled (ui/tiles.js).
		this.relay = relayBadge('person-relay', {compact: true});
		this.lowered = loweredBadge('person-lowered', () => {
			if (this.screen) this.screen.watcher.restore();
			this.changed();
		}, {compact: true});
		this.plain = plainBadge('person-plain', {compact: true});
		// The warnings have their own box: `update` rebuilds the tags'.
		this.warnings = el('div', {className: 'person-warnings'}, this.relay.node,
			this.lowered.node, this.plain.node);
		// Asks this person, while they own the room, whether to make this member the owner.
		this.hand = this.ownerButton('star', 'person-hand', handOver);
		// And whether to kick them from the room.
		this.kick = this.ownerButton('kick', 'person-kick', kick);
		// Asks anyone else whether to report this member to the room's owner.
		this.report = this.ownerButton('flag', 'person-report', report);
		this.end = el('div', {className: 'person-end'}, this.warnings, this.tags, this.hand,
			this.kick, this.report);
		this.head = el('div', {className: 'person-head'}, this.avatar, this.name, this.status.node,
			this.raised, this.end);
		this.root = el('li', {className: 'person'}, this.head, this.note);
		this.screen = null;
		this.mic = null;
		// The row for where this member's voice sits, while voices are spread.
		this.place = null;
		// The "Cleanup" button at the end of the head's line, and the switches it opens, while this
		// member's microphone is on.
		this.cleanup = null;
		// The microphone tag's meter, while this member's microphone is on.
		this.meter = null;
		this.tagged = '';
	}

	// A button on this member's row which opens a question about them: the room owner's two, and
	// the one everyone else has.
	ownerButton(name, className, ask) {
		const button = iconButton(name, '', () => ask(this.id));
		button.classList.add(className);
		button.hidden = true;
		button.setAttribute('aria-haspopup', 'dialog');
		hint(button);
		return button;
	}

	// Shows one of those while `shown`, named for what it does.
	showOwnerButton(button, label, shown) {
		if (shown) set(button, 'ariaLabel', label);
		// A browser may leave the focus in a button that is gone, and full screen would hold this
		// panel out for it.
		else if (document.activeElement === button) button.blur();
		set(button, 'hidden', !shown);
	}

	// A row of controls for one of this member's streams, made when the stream starts.
	row(kind, label, watcher) {
		const who = this.room.nameOf(this.id);
		const volume = volumeControl(watcher, kind === 'screen' ? `${who}'s screen` : `${who}'s mic`,
			this.changed);
		const node = el('div', {className: 'person-row'},
			el('span', {className: 'person-row-label', text: label}));
		let eye = null;
		if (kind === 'screen') {
			eye = iconButton('eye', '', () => {
				watcher.videoOff = !watcher.videoOff;
				this.changed();
			});
			node.append(eye);
		}
		node.append(volume.node);
		// A screen's row sits above a microphone's, whichever started first.
		this.root.insertBefore(node, kind === 'screen' && this.mic ? this.mic.node : this.note);
		return {node, volume, eye, watcher, who};
	}

	sync(name, kind, label, on) {
		let row = this[name];
		if (row && !on) {
			row.node.remove();
			row = null;
		} else if (!row && on) {
			row = this.row(kind, label, this.room.streams.watcher(this.id, kind));
		}
		this[name] = row;
		if (!row) return;
		row.volume.update();
		if (row.eye) {
			const off = row.watcher.videoOff;
			relabel(row.eye, off ? 'eye-off' : 'eye',
				`${off ? 'Show' : 'Hide'} ${row.who}'s screen`, off);
		}
	}

	// A slider under the Mic row for where this member's voice sits between left and right, and,
	// once moved, Auto to put it back in its automatic place.
	makePlace() {
		const slider = el('input', {type: 'range', min: '-100', max: '100', step: '10'});
		slider.addEventListener('input', () => {
			this.room.choosePlace(this.id, Number(slider.value));
			this.changed();
		});
		for (const type of ['click', 'dblclick', 'pointerdown']) {
			slider.addEventListener(type, (event) => event.stopPropagation());
		}
		const auto = el('button', {type: 'button', className: 'link person-auto', text: 'Auto'});
		auto.addEventListener('click', (event) => {
			event.stopPropagation();
			// Auto is going: the focus moves to the slider beside it.
			slider.focus();
			this.room.choosePlace(this.id, null);
			this.changed();
		});
		const node = el('div', {className: 'person-row person-place'},
			el('span', {className: 'person-row-label', text: 'Left'}),
			el('span', {className: 'place-track'}, slider),
			el('span', {className: 'place-right', text: 'Right'}), auto);
		this.root.insertBefore(node, this.mic.node.nextSibling);
		return {node, slider, auto};
	}

	syncPlace(on) {
		let row = this.place;
		if (row && !on) {
			// A browser may leave the focus in a control that is gone (as an owner's button).
			if (row.node.contains(document.activeElement)) document.activeElement.blur();
			row.node.remove();
			row = null;
		} else if (!row && on) {
			row = this.makePlace();
		}
		this.place = row;
		if (!row) return;
		const at = this.room.placeOf(this.id), who = this.room.nameOf(this.id);
		const {slider, auto} = row;
		if (slider.ownerDocument.activeElement !== slider || Number(slider.value) !== at) {
			set(slider, 'value', String(at));
		}
		const where = at < 0 ? `${-at}% left` : at > 0 ? `${at}% right` : 'center';
		if (slider.getAttribute('aria-valuetext') !== where) {
			slider.setAttribute('aria-valuetext', where);
		}
		const name = `Left and right of ${who}'s mic`;
		if (slider.getAttribute('aria-label') !== name) {
			slider.setAttribute('aria-label', name);
			const back = `Auto: put ${who}'s mic back in its automatic place`;
			auto.setAttribute('aria-label', back);
			auto.title = back;
		}
		// Its room stays when it is not shown, so the slider does not move under a drag.
		const chosen = this.room.placeChosen(this.id);
		if (!chosen && document.activeElement === auto) auto.blur();
		auto.classList.toggle('unchosen', !chosen);
	}

	// "Cleanup" at the right of the name's line, and under the sliders the block it opens. Its
	// open state is not stored.
	makeCleanup() {
		const id = `person-cleanup-${this.id}`;
		const dot = el('span', {className: 'cleanup-dot'});
		dot.setAttribute('aria-hidden', 'true');
		const button = el('button', {type: 'button', className: 'cleanup-button'}, dot,
			el('span', {text: 'Cleanup'}));
		button.setAttribute('aria-expanded', 'false');
		button.setAttribute('aria-controls', id);
		const rows = SWITCHES.map((each) => {
			const toggle = el('button', {type: 'button', id: `${id}-${each.name}`, className: 'switch'});
			toggle.setAttribute('role', 'switch');
			const line = el('span', {id: `${id}-${each.name}-line`, className: 'cleanup-line',
				hidden: true});
			toggle.setAttribute('aria-describedby', line.id);
			toggle.addEventListener('click', (event) => {
				event.stopPropagation();
				this.room.switchCleanup(this.id, each.name);
				this.changed();
			});
			const label = el('label', {className: 'cleanup-label', htmlFor: toggle.id, text: each.label});
			return {...each, toggle, line,
				node: el('div', {className: 'cleanup-switch'}, toggle, el('div', {}, label, line))};
		});
		const limit = el('p', {className: 'cleanup-line', text: LIMITED, hidden: true});
		const usual = el('button', {type: 'button', className: 'link cleanup-usual',
			text: 'Use my usual settings'});
		usual.addEventListener('click', (event) => {
			event.stopPropagation();
			// The link is going: the focus moves to the button that opened it.
			button.focus();
			this.room.usualCleanup(this.id);
			this.changed();
		});
		const block = el('div', {id, className: 'person-cleanup', hidden: true},
			...rows.map((row) => row.node), limit, usual);
		button.addEventListener('click', (event) => {
			event.stopPropagation();
			block.hidden = !block.hidden;
			button.setAttribute('aria-expanded', String(!block.hidden));
			this.changed();
		});
		this.head.append(button);
		this.root.insertBefore(block, this.note);
		return {button, block, rows, limit, usual};
	}

	syncCleanup(on) {
		let row = this.cleanup;
		if (row && !on) {
			// A browser may leave the focus in a control that is gone (as an owner's button).
			if (row.button === document.activeElement || row.block.contains(document.activeElement)) {
				document.activeElement.blur();
			}
			row.button.remove();
			row.block.remove();
			row = null;
		} else if (!row && on) {
			row = this.makeCleanup();
		}
		this.cleanup = row;
		this.head.classList.toggle('cleanable', !!row);
		if (!row) return;
		const who = this.room.nameOf(this.id), now = this.room.cleanupOf(this.id);
		const name = `Cleanup for ${who}'s mic${now.own ? ', own settings' : ''}`;
		if (row.button.getAttribute('aria-label') !== name) {
			row.button.setAttribute('aria-label', name);
			row.usual.setAttribute('aria-label', `Use my usual settings for ${who}`);
		}
		row.button.classList.toggle('own', now.own);
		for (const each of row.rows) {
			const cannot = unable(each.needs);
			const checked = String(!cannot && now[each.name]);
			if (each.toggle.getAttribute('aria-checked') !== checked) {
				each.toggle.setAttribute('aria-checked', checked);
			}
			set(each.toggle, 'disabled', cannot);
			const label = `${each.label} for ${who}`;
			if (each.toggle.getAttribute('aria-label') !== label) {
				each.toggle.setAttribute('aria-label', label);
			}
			const words = cannot ? (each.needs === 'noise' ? 'This browser can\'t cancel noise here.'
				: 'This browser can\'t do this.')
				: now[each.name] && comfortState[each.needs] === 'failed' ? each.failed : '';
			set(each.line, 'textContent', words);
			set(each.line, 'hidden', !words);
		}
		set(row.limit, 'hidden', !now.limited);
		// Another tab, or a card, took the settings away under a focused link.
		if (!now.own && document.activeElement === row.usual) row.button.focus();
		set(row.usual, 'hidden', !now.own);
	}

	// The select on this person's own row: Here and the signs others see by their name, their own
	// message while it is their status, and "Custom…", which opens a box to type one.
	pick(status) {
		const {code, sign, label} = statusOf(status);
		const own = code === CUSTOM;
		if (own) {
			set(this.own, 'value', status);
			set(this.own, 'textContent', `${sign} ${label}`);
		}
		set(this.own, 'hidden', !own);
		set(this.picker, 'value', status);
	}

	// What only this person's own row has.
	makeOwn() {
		this.avatar.classList.add('me');
		this.avatar.setAttribute('role', 'img');
		this.avatar.setAttribute('aria-label', 'You');
		hint(this.avatar);
		this.makePicker();
	}

	makePicker() {
		this.picker = el('select', {id: 'person-status', className: 'person-status-pick'});
		this.picker.setAttribute('aria-label', 'Your status');
		for (const each of STATUSES) {
			this.picker.append(el('option', {value: each.code,
				text: each.sign ? `${each.sign} ${each.label}` : each.label}));
		}
		this.own = el('option', {hidden: true});
		this.picker.append(this.own, el('option', {value: CUSTOM, text: 'Custom…'}));
		this.picker.addEventListener('change', () => {
			if (this.picker.value === CUSTOM) {
				this.write();
				return;
			}
			this.room.setStatus(this.picker.value);
			this.changed();
		});
		// Chromium takes a click's focus on a list for the keyboard's. The list says which it has
		// (app.css), so that one picked from by pointer goes back to plain words.
		this.picker.addEventListener('pointerdown', () => this.pointed(true));
		this.picker.addEventListener('keydown', () => this.pointed(false));
		this.picker.addEventListener('blur', () => this.pointed(false));
		this.text = el('input', {type: 'text', id: 'person-status-text', hidden: true,
			maxLength: MAX_STATUS_TEXT, placeholder: 'Your message', autocomplete: 'off'});
		this.text.setAttribute('aria-label', 'Your status message');
		this.text.addEventListener('keydown', (event) => {
			if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
			event.preventDefault();
			event.stopPropagation();
			this.written(event.key === 'Enter');
			this.picker.focus();
			this.pointed(this.byPointer);
		});
		// Leaving the box keeps what was typed. Another window taking the focus is not leaving it.
		this.text.addEventListener('blur', () => {
			if (document.activeElement !== this.text) {
				this.written(customStatus(this.text.value) !== HERE);
			}
		});
		this.root.insertBefore(el('div', {className: 'person-status-row'},
			el('label', {className: 'person-row-label', htmlFor: 'person-status', text: 'Status:'}),
			this.picker, this.text), this.note);
	}

	// Notes whether the focus on the select is a pointer's.
	pointed(on) {
		this.picker.classList.toggle('pointed', on);
	}

	// The box for a message of one's own, in the select's place while it is typed.
	write() {
		this.byPointer = this.picker.classList.contains('pointed');
		const {code, label} = statusOf(this.room.statusOf(this.id));
		this.text.value = code === CUSTOM ? label : '';
		this.picker.hidden = true;
		this.text.hidden = false;
		this.text.focus();
	}

	// Closes that box; with `keep`, what it holds is the status, and nothing in it is Here.
	written(keep) {
		if (this.text.hidden) return;
		this.text.hidden = true;
		this.picker.hidden = false;
		if (keep) this.room.setStatus(customStatus(this.text.value));
		this.changed();
	}

	showHand(up, name) {
		set(this.raised, 'hidden', !up);
		const label = name ? `${name}: hand raised` : 'Your hand is raised';
		if (this.raised.title !== label) {
			this.raised.title = label;
			this.raised.setAttribute('aria-label', label);
		}
	}

	update(member) {
		const room = this.room, me = this.id === room.me;
		const screen = room.sharing(this.id, 'screen'), mic = room.sharing(this.id, 'mic');
		set(this.avatar, 'textContent', [...member.name][0] || '?');
		set(this.name, 'textContent', member.name);
		this.root.classList.toggle('away', !!member.away);
		const status = room.statusOf(this.id);
		this.status.show(status);
		if (me) {
			if (!this.picker) this.makeOwn();
			this.pick(status);
		}
		this.showHand(room.queue().some((each) => each.id === this.id), me ? '' : member.name);
		const owner = this.id === room.owner;
		// Who reported this member to this person, while they own the room.
		const reported = room.reports.by(this.id).join(', ');
		const why = REASONS[room.reports.worst(this.id)].named;
		const tagged = `${owner}|${screen}|${mic}|${reported}|${why}`;
		if (tagged !== this.tagged) {
			this.tagged = tagged;
			this.tags.replaceChildren();
			const tag = (name, className, title) => {
				const node = el('span', {className, title}, icon(name));
				this.tags.append(node);
				return node;
			};
			if (screen) tag('screen', 'live', 'Sharing a screen');
			// The microphone's icon fills with how loud it is (`People.frame`).
			this.meter = mic ? micMeter(tag('mic', 'live', 'Microphone on').firstChild) : null;
			if (reported) tag('flag', 'reported', `Reported by ${reported} for ${why}`);
			// Last, so it is always the row's right-most icon (Sloan, 2026-12-27).
			if (owner) tag('star', 'owner', 'Room owner: sets the password and can pick a new owner');
		}
		const here = !me && !member.away;
		// A page that waits for the password can't tell who has it.
		const named = here && !room.keys.waiting && room.cards.unproven(this.id);
		this.showOwnerButton(this.hand, `Make ${member.name} the room owner`,
			room.canHandOver && here && !member.tv && !room.cards.lacksProof(this.id));
		this.showOwnerButton(this.kick, `Kick ${member.name} from the room`,
			room.canKick && here);
		const told = ['sending', 'told'].includes(room.reports.state(this.id));
		this.showOwnerButton(this.report, told ? `You reported ${member.name} to the room's owner`
			: `Report ${member.name}`, !me && !room.isOwner);
		this.report.classList.toggle('on', told);
		// On the owner's row the flag comes before the tags, so that the star stays the row's
		// right-most icon there too.
		if ((this.end.firstChild === this.report) !== owner) {
			if (owner) this.end.prepend(this.report);
			else this.end.append(this.report);
		}
		if (!me) {
			this.sync('screen', 'screen', 'Screen', screen);
			this.sync('mic', 'mic', 'Mic', mic);
			this.syncPlace(mic && settings.get('spreadVoices'));
			this.syncCleanup(mic);
			this.relay.show(member.name, ['screen', 'mic'].filter((kind) =>
				this[kind] && this[kind].watcher.relayed));
			this.lowered.show(member.name, this.screen && this.screen.watcher.lowered);
		}
		this.plain.show(me && room.plainSent, room.plainFor, room.behindFor, room.plainCodec);
		set(this.note, 'textContent', member.away ? 'Reconnecting…' : room.keys.removed
			? 'Hasn\'t joined again yet' : 'Hasn\'t typed the password yet');
		set(this.note, 'hidden', !member.away && !named);
	}
}

export class People {
	// `handOver(id)` runs when this person, the owner, picks member `id` as the new one,
	// `kick(id)` when they pick member `id` to kick, and `report(id)` when anyone else picks
	// member `id` to report to the owner.
	constructor(list, changed, handOver, kick, report) {
		this.list = list;
		this.changed = changed;
		this.handOver = handOver;
		this.kick = kick;
		this.report = report;
		this.room = null;
		this.rows = new Map();
		// A file that loads or fails changes what a row's switches say.
		onComfort(() => this.render());
	}

	open(room) {
		this.room = room;
		this.rows.clear();
		this.list.replaceChildren();
	}

	// The room is left: a file that loads or fails later redraws nothing.
	close() {
		this.room = null;
	}

	// Once a display frame: each microphone that is on fills its icon with how loud it is, this
	// person's own as the room is sent it and anyone else's as it arrives.
	frame(now) {
		const room = this.room;
		if (!room) return;
		for (const row of this.rows.values()) {
			if (row.meter) row.meter.show(room.loudness(row.id), now);
		}
	}

	// This person first, then everyone else in the order they joined.
	render() {
		const room = this.room;
		if (!room) return;
		const members = [...room.members.values()].sort((a, b) =>
			(a.id === room.me ? -1 : b.id === room.me ? 1 : a.id - b.id));
		for (const [id, row] of [...this.rows]) {
			if (room.members.has(id)) continue;
			row.root.remove();
			this.rows.delete(id);
		}
		let before = this.list.firstChild;
		for (const member of members) {
			let row = this.rows.get(member.id);
			if (!row) {
				row = new Person(room, member.id, this.changed, this.handOver, this.kick, this.report);
				this.rows.set(member.id, row);
			}
			if (row.root !== before) this.list.insertBefore(row.root, before);
			else before = before.nextSibling;
			row.update(member);
		}
	}
}
