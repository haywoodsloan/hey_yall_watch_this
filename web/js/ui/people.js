// The people panel: everyone in the room, what each one shares, and this person's own controls
// over it: a screen's picture on or off, and each sound's mute and volume.

import {el, icon, iconButton, relabel, set} from './dom.js';
import {people, relayFlag, watchFlag} from './relay.js';
import {volumeControl} from './volume.js';

class Person {
	constructor(room, id, changed) {
		this.room = room;
		this.id = id;
		this.changed = changed;
		this.avatar = el('div', {className: 'avatar'});
		this.name = el('span', {className: 'person-name'});
		this.tags = el('div', {className: 'person-tags'});
		this.note = el('p', {className: 'person-note'});
		// This person's own streams that the server relays to someone.
		this.relay = relayFlag('person-relay mine');
		this.root = el('li', {className: 'person'},
			el('div', {className: 'person-head'}, this.avatar, this.name, this.tags), this.note,
			this.relay.node);
		this.screen = null;
		this.mic = null;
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
		// Under the row, while the stream reaches this person through the relay.
		const flag = relayFlag('person-relay');
		node.after(flag.node);
		return {node, volume, eye, watcher, who, flag, what: `${who}'s ${kind}`};
	}

	sync(name, kind, label, on) {
		let row = this[name];
		if (row && !on) {
			row.node.remove();
			row.flag.node.remove();
			row = null;
		} else if (!row && on) {
			row = this.row(kind, label, this.room.streams.watcher(this.id, kind));
		}
		this[name] = row;
		if (!row) return;
		row.volume.update();
		const [flag, title] = watchFlag(row.watcher, row.what);
		row.flag.show(flag === 'Relayed' ? 'Relayed through the server' : flag, title);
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
			};
			if (owner) tag('star', 'owner', 'Started this room and can set its password');
			if (screen) tag('screen', 'live', 'Sharing a screen');
			if (mic) tag('mic', 'live', 'Microphone on');
		}
		if (!me) {
			this.sync('screen', 'screen', 'Screen', screen);
			this.sync('mic', 'mic', 'Mic', mic);
		} else {
			const sent = ['screen', 'mic'].map((kind) => {
				const share = room.streams.shares.get(kind);
				const count = share && share.stats ? share.stats.relayed : 0;
				return count ? `your ${kind} to ${people(count)}` : '';
			}).filter(Boolean);
			this.relay.show(sent.length ? `The server relays ${sent.join(' and ')}` : '',
				'These people could not connect to you directly, so your stream reaches them '
				+ 'through the server. It can be slower for them.');
		}
		const notes = [];
		if (member.away) notes.push('Reconnecting…');
		else if (!screen && !mic) notes.push(me ? 'Not sharing anything' : 'Watching');
		set(this.note, 'textContent', notes.join(' · '));
		set(this.note, 'hidden', !notes.length);
	}
}

export class People {
	constructor(list, changed) {
		this.list = list;
		this.changed = changed;
		this.room = null;
		this.rows = new Map();
	}

	open(room) {
		this.room = room;
		this.rows.clear();
		this.list.replaceChildren();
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
				row = new Person(room, member.id, this.changed);
				this.rows.set(member.id, row);
			}
			if (row.root !== before) this.list.insertBefore(row.root, before);
			else before = before.nextSibling;
			row.update(member);
		}
	}
}
