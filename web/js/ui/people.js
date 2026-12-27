// The people panel: everyone in the room, what each one shares, and this person's own controls
// over it: a screen's picture on or off, and each sound's mute and volume. A row's head ends in
// its warnings, compact icons with notes (Relayed, the viewer's lowered screen, and the sharer's
// own H.264), then its tags (owns the room, sharing a screen, and microphone on), and for the
// room's owner, a star on everyone else's that makes them the owner instead.

import {el, icon, iconButton, relabel, set} from './dom.js';
import {loweredBadge} from './lowered-badge.js';
import {micMeter} from './mic-meter.js';
import {plainBadge} from './plain-badge.js';
import {relayBadge} from './relay.js';
import {volumeControl} from './volume.js';

class Person {
	constructor(room, id, changed, handOver) {
		this.room = room;
		this.id = id;
		this.changed = changed;
		this.avatar = el('div', {className: 'avatar'});
		this.name = el('span', {className: 'person-name'});
		this.tags = el('div', {className: 'person-tags'});
		this.note = el('p', {className: 'person-note'});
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
		this.hand = iconButton('star', '', () => handOver(this.id));
		this.hand.classList.add('person-hand');
		this.hand.hidden = true;
		this.hand.setAttribute('aria-haspopup', 'dialog');
		this.root = el('li', {className: 'person'},
			el('div', {className: 'person-head'}, this.avatar, this.name,
				el('div', {className: 'person-end'}, this.warnings, this.tags, this.hand)),
			this.note);
		this.screen = null;
		this.mic = null;
		// The microphone tag's meter, while this member's microphone is on.
		this.meter = null;
		this.tagged = '';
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

	update(member) {
		const room = this.room, me = this.id === room.me;
		const screen = room.sharing(this.id, 'screen'), mic = room.sharing(this.id, 'mic');
		set(this.avatar, 'textContent', [...member.name][0] || '?');
		set(this.name, 'textContent', me ? `${member.name} (you)` : member.name);
		this.root.classList.toggle('away', !!member.away);
		const owner = this.id === room.owner;
		const tagged = `${owner}|${screen}|${mic}`;
		if (tagged !== this.tagged) {
			this.tagged = tagged;
			this.tags.replaceChildren();
			const tag = (name, className, title) => {
				const node = el('span', {className, title}, icon(name));
				this.tags.append(node);
				return node;
			};
			if (owner) tag('star', 'owner', 'Room owner: sets the password and can pick a new owner');
			if (screen) tag('screen', 'live', 'Sharing a screen');
			// The microphone's icon fills with how loud it is (`People.frame`).
			this.meter = mic ? micMeter(tag('mic', 'live', 'Microphone on').firstChild) : null;
		}
		const hands = room.canHandOver && !me && !member.away;
		if (hands) relabel(this.hand, 'star', `Make ${member.name} the room owner`);
		// A browser may leave the focus in a button that is gone, and full screen would hold this
		// panel out for it.
		else if (document.activeElement === this.hand) this.hand.blur();
		set(this.hand, 'hidden', !hands);
		if (!me) {
			this.sync('screen', 'screen', 'Screen', screen);
			this.sync('mic', 'mic', 'Mic', mic);
			this.relay.show(member.name, ['screen', 'mic'].filter((kind) =>
				this[kind] && this[kind].watcher.relayed));
			this.lowered.show(member.name, this.screen && this.screen.watcher.lowered);
		}
		this.plain.show(me && room.plainSent, room.plainFor, room.behindFor, room.plainCodec);
		const notes = [];
		if (member.away) notes.push('Reconnecting…');
		else if (!screen && !mic) notes.push(me ? 'Not sharing anything' : 'Watching');
		set(this.note, 'textContent', notes.join(' · '));
		set(this.note, 'hidden', !notes.length);
	}
}

export class People {
	// `handOver(id)` runs when this person, the owner, picks member `id` as the new one.
	constructor(list, changed, handOver) {
		this.list = list;
		this.changed = changed;
		this.handOver = handOver;
		this.room = null;
		this.rows = new Map();
	}

	open(room) {
		this.room = room;
		this.rows.clear();
		this.list.replaceChildren();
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
				row = new Person(room, member.id, this.changed, this.handOver);
				this.rows.set(member.id, row);
			}
			if (row.root !== before) this.list.insertBefore(row.root, before);
			else before = before.nextSibling;
			row.update(member);
		}
	}
}
