// ICE (RFC 8445), kept to what one UDP socket carrying one connection needs: answer the other
// end's checks, check every address it names or is heard from, and settle on the first pair
// that works both ways and is nominated. A controlling end nominates on every check.

import {randomBytes} from 'node:crypto';
import * as stun from './stun.mjs';

export const CHECK_MS = 50, KEEP_MS = 2000;
// A peer-reflexive candidate's priority: type preference 110, local preference 65535,
// component 1.
const PRIORITY = ((110 << 24) | (65535 << 8) | 255) >>> 0;

export class Ice {
	// `send(bytes, ip, port)` puts a datagram on the socket. `onReady()` is called once, when
	// a pair is settled on.
	constructor({send, controlling, ufrag, pwd, onReady}) {
		Object.assign(this, {out: send, controlling, ufrag, pwd, onReady});
		this.tiebreaker = randomBytes(8);
		this.remote = null;
		this.remotes = new Map();
		this.selected = null;
	}

	// The other end's user fragment and password, from its description.
	setRemote(ufrag, pwd) {
		this.remote = {ufrag, pwd};
	}

	// An address the other end named, or was heard from.
	add(ip, port) {
		const key = `${ip}:${port}`;
		if (!this.remotes.has(key)) {
			this.remotes.set(key, {ip, port, works: false, nominated: false, asked: new Set(),
				at: -Infinity});
		}
		return this.remotes.get(key);
	}

	check(remote, now) {
		if (!this.remote) return;
		remote.at = now;
		const id = randomBytes(12), priority = Buffer.alloc(4);
		priority.writeUInt32BE(PRIORITY, 0);
		const attrs = [[stun.USERNAME, Buffer.from(`${this.remote.ufrag}:${this.ufrag}`)],
			[stun.PRIORITY, priority],
			[this.controlling ? stun.CONTROLLING : stun.CONTROLLED, this.tiebreaker]];
		if (this.controlling) attrs.push([stun.USE_CANDIDATE, Buffer.alloc(0)]);
		remote.asked.add(id.toString('hex'));
		if (remote.asked.size > 64) remote.asked.delete(remote.asked.values().next().value);
		this.out(stun.build(stun.BINDING, id, attrs, Buffer.from(this.remote.pwd)), remote.ip,
			remote.port);
	}

	settle() {
		if (this.selected) return;
		for (const remote of this.remotes.values()) {
			if (remote.works && remote.nominated) {
				this.selected = remote;
				this.onReady();
				return;
			}
		}
	}

	// A STUN message from `ip:port`.
	receive(bytes, ip, port, now) {
		const message = stun.parse(bytes);
		if (!message) return;
		if (message.type === stun.BINDING) {
			const name = message.attrs.get(stun.USERNAME);
			if (!name || !name.toString().startsWith(`${this.ufrag}:`)) return;
			if (!stun.verified(message, Buffer.from(this.pwd))) return;
			this.out(stun.build(stun.SUCCESS, message.id,
				[[stun.XOR_MAPPED, stun.xorAddress(ip, port)]], Buffer.from(this.pwd)), ip, port);
			const remote = this.add(ip, port);
			if (message.attrs.has(stun.USE_CANDIDATE) && !this.controlling) remote.nominated = true;
			if (!remote.works && now - remote.at >= CHECK_MS / 2) this.check(remote, now);
			this.settle();
		} else if (message.type === stun.SUCCESS) {
			const remote = this.remotes.get(`${ip}:${port}`);
			if (!remote || !remote.asked.has(message.id.toString('hex')) || !this.remote) return;
			if (!stun.verified(message, Buffer.from(this.remote.pwd))) return;
			remote.asked.clear();
			remote.works = true;
			if (this.controlling) remote.nominated = true;
			this.settle();
		} else if (message.type === stun.FAILURE) {
			// 487: both ends took the same role. The other end says to switch.
			const error = message.attrs.get(stun.ERROR_CODE);
			if (error && error.length >= 4 && error[2] * 100 + error[3] === 487) {
				this.controlling = !this.controlling;
			}
		}
	}

	// Each tick: check every address until one is settled on, then keep that one alive.
	tick(now) {
		if (this.selected) {
			if (now - this.selected.at >= KEEP_MS) this.check(this.selected, now);
			return;
		}
		for (const remote of this.remotes.values()) {
			if (now - remote.at >= CHECK_MS) this.check(remote, now);
		}
	}
}

// The addresses in a candidate line that this end can check: IPv4 over UDP.
export const candidateAddress = (line) => {
	const parts = line.replace(/^a=/, '').replace(/^candidate:/, '').trim().split(/\s+/);
	if (parts.length < 6 || parts[2].toLowerCase() !== 'udp') return null;
	if (!/^\d+\.\d+\.\d+\.\d+$/.test(parts[4])) return null;
	return {ip: parts[4], port: Number(parts[5])};
};
