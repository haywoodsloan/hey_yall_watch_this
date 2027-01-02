// One WebRTC connection as a Roku would hold it: a UDP socket, ICE to find the route, DTLS as
// the client, and SCTP for data channels. There is no media: an offer's other sections are
// turned down, so a browser's call audio falls back to its data channel.
//
// This is the reference for the BrightScript in the Roku app. It runs in Node so that tests
// can stand it in for a Roku against real browsers.

import {createSocket} from 'node:dgram';
import {randomBytes} from 'node:crypto';
import {networkInterfaces} from 'node:os';
import {fingerprint, identity} from './cert.mjs';
import {Dtls} from './dtls.mjs';
import {candidateAddress, Ice} from './ice.mjs';
import {Sctp} from './sctp.mjs';
import {isStun} from './stun.mjs';

const TICK_MS = 20;
const letters = (count) => randomBytes(count).toString('base64url').slice(0, count);

// What a description says that this end needs: the ICE names, the fingerprint, the DTLS role,
// its sections, and any candidates in it.
export const parseDescription = (sdp) => {
	const found = {ufrag: '', pwd: '', fingerprint: '', setup: '', sections: [], candidates: []};
	for (const line of sdp.split(/\r?\n/)) {
		const section = found.sections[found.sections.length - 1];
		if (line.startsWith('m=')) {
			const parts = line.slice(2).split(' ');
			found.sections.push({kind: parts[0], protocol: parts[2], formats: parts.slice(3), mid: '',
				maps: new Map()});
		} else if (line.startsWith('a=mid:') && section) section.mid = line.slice(6);
		else if (line.startsWith('a=rtpmap:') && section) {
			section.maps.set(line.slice(9).split(' ')[0], line);
		}
		else if (line.startsWith('a=ice-ufrag:')) found.ufrag = found.ufrag || line.slice(12);
		else if (line.startsWith('a=ice-pwd:')) found.pwd = found.pwd || line.slice(10);
		else if (/^a=fingerprint:sha-256 /i.test(line)) {
			found.fingerprint = found.fingerprint || line.slice(22).trim();
		} else if (line.startsWith('a=setup:')) found.setup = found.setup || line.slice(8).trim();
		else if (line.startsWith('a=candidate:')) found.candidates.push(line);
	}
	return found;
};

export class Peer {
	// `suites` are the DTLS cipher suites to offer, in order. `onChannel(channel)` is a data
	// channel the other end opened, `onState(state)` says 'connected' or 'closed'.
	constructor({suites, onChannel = () => {}, onState = () => {}} = {}) {
		Object.assign(this, {suites, onChannel, onState});
		this.identity = identity();
		this.ufrag = letters(4);
		this.pwd = letters(24);
		this.state = 'new';
		this.waiting = [];
	}

	// Opens the socket. Returns this end's candidate lines.
	async listen() {
		this.socket = createSocket('udp4');
		await new Promise((resolve, reject) => {
			this.socket.once('error', reject);
			this.socket.bind(0, '0.0.0.0', resolve);
		});
		this.socket.on('message', (bytes, from) => this.datagram(bytes, from.address, from.port));
		const port = this.socket.address().port, lines = [];
		for (const addresses of Object.values(networkInterfaces())) {
			for (const address of addresses) {
				if (address.family !== 'IPv4') continue;
				lines.push(`candidate:${lines.length + 1} 1 udp ${2130706431 - lines.length} `
					+ `${address.address} ${port} typ host`);
			}
		}
		this.candidates = lines;
		this.timer = setInterval(() => this.tick(), TICK_MS);
		return lines;
	}

	build(controlling) {
		this.ice = new Ice({controlling, ufrag: this.ufrag, pwd: this.pwd,
			send: (bytes, ip, port) => this.transmit(bytes, ip, port),
			onReady: () => this.dtls.start(performance.now())});
		this.sctp = new Sctp({client: true, send: (bytes) => this.dtls.write(bytes),
			onOpen: () => {
				this.state = 'connected';
				for (const open of this.waiting.splice(0)) open();
				this.onState('connected');
			},
			onChannel: (channel) => this.onChannel(channel), onClose: () => this.close()});
	}

	secure(print) {
		this.dtls = new Dtls({identity: this.identity, fingerprint: print, suites: this.suites,
			send: (bytes) => {
				const to = this.ice.selected;
				if (to) this.transmit(bytes, to.ip, to.port);
			},
			onOpen: () => {}, onData: (bytes) => this.sctp.receive(bytes, performance.now()),
			onClose: () => this.close()});
	}

	// The lines every section carries: the route's names, this end's certificate, and its role.
	// The first section also carries this end's addresses: a browser reads them only there,
	// since every section shares the first one's route.
	transport(mid, first) {
		return ['c=IN IP4 0.0.0.0', `a=ice-ufrag:${this.ufrag}`, `a=ice-pwd:${this.pwd}`,
			`a=fingerprint:sha-256 ${fingerprint(this.identity.cert)}`, 'a=setup:active',
			`a=mid:${mid}`, ...(first ? this.candidates.map((line) => `a=${line}`) : [])];
	}

	section(mid, first) {
		return ['m=application 9 UDP/DTLS/SCTP webrtc-datachannel', ...this.transport(mid, first),
			'a=sctp-port:5000', 'a=max-message-size:262144'];
	}

	// A sound or picture section of an offer, taken and kept silent both ways. Chromium's offer
	// puts its call audio first, and turning the first section of a bundle down leaves the
	// browser unable to apply the answer.
	silent(section, first) {
		const [format] = section.formats;
		return [`m=${section.kind} 9 ${section.protocol} ${format}`,
			...this.transport(section.mid, first),
			'a=inactive', 'a=rtcp-mux', ...(section.maps.has(format) ? [section.maps.get(format)] : [])];
	}

	describe(lines, mids) {
		return ['v=0', `o=- ${Date.now()} 2 IN IP4 127.0.0.1`, 's=-', 't=0 0',
			`a=group:BUNDLE ${mids.join(' ')}`, ...lines, ''].join('\r\n');
	}

	heard(remote) {
		this.ice.setRemote(remote.ufrag, remote.pwd);
		this.secure(remote.fingerprint);
		for (const line of remote.candidates) this.candidate(line);
	}

	// This end's offer: one section, for data.
	offer() {
		this.build(true);
		return this.describe(this.section('0', true), ['0']);
	}

	// The other end's answer to that offer.
	accept(sdp) {
		const remote = parseDescription(sdp);
		if (remote.setup === 'active') throw new Error('the other end wants to be the DTLS client');
		this.heard(remote);
	}

	// This end's answer to the other end's offer: its data section taken, and every other one
	// kept silent.
	answer(sdp) {
		const remote = parseDescription(sdp);
		if (remote.setup === 'active') throw new Error('the other end wants to be the DTLS client');
		if (!remote.sections.some((section) => section.kind === 'application')) {
			throw new Error('the offer has no data section');
		}
		this.build(false);
		const lines = [];
		remote.sections.forEach((section, index) => {
			lines.push(...(section.kind === 'application' ? this.section(section.mid, !index)
				: this.silent(section, !index)));
		});
		this.heard(remote);
		return this.describe(lines, remote.sections.map((section) => section.mid));
	}

	// A candidate the other end found.
	candidate(line) {
		const address = candidateAddress(line);
		if (address && this.ice) this.ice.add(address.ip, address.port);
	}

	transmit(bytes, ip, port) {
		if (this.state !== 'closed') this.socket.send(bytes, port, ip);
	}

	datagram(bytes, ip, port) {
		if (this.state === 'closed' || !this.ice) return;
		const now = performance.now();
		if (isStun(bytes)) this.ice.receive(bytes, ip, port, now);
		else if (bytes[0] >= 20 && bytes[0] <= 63 && this.dtls) {
			this.dtls.receive(bytes, now);
			this.sctp.flush();
		}
	}

	tick() {
		if (this.state === 'closed' || !this.ice) return;
		const now = performance.now();
		this.ice.tick(now);
		if (this.dtls) this.dtls.tick(now);
		this.sctp.tick(now);
	}

	// A data channel named `label`, once the connection is up.
	open(label, ordered = true) {
		return new Promise((resolve) => {
			const open = () => resolve(this.sctp.open(label, ordered));
			if (this.state === 'connected') open();
			else this.waiting.push(open);
		});
	}

	close() {
		if (this.ended) return;
		this.ended = true;
		clearInterval(this.timer);
		// The goodbyes go out before the socket closes, so a page knows at once.
		if (this.sctp) this.sctp.end(true);
		if (this.dtls) this.dtls.close();
		this.state = 'closed';
		const socket = this.socket;
		setTimeout(() => socket.close(), 50);
		this.onState('closed');
	}
}
