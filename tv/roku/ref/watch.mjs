// A Roku's watch of one stream: asking a source for it, taking it on a data channel, and
// opening what comes (`web/js/streams.js`, `engine/direct.js`, and `engine/watch.js` are the
// page's). To a source it is a viewer from before the lanes, reports, and timing: everything
// comes on the stream's one ordered channel, and nobody is ever put under it.

import {bodyKey, mediaKey, openBody} from './keys.mjs';

// state.js's: the wire's version, its kinds, and a message's flags.
const WIRE = 2, ACCEPTED = 0, CONFIG = 1, VIDEO = 2, AUDIO = 3, LAYER = 5, LEAVE = 8, KEY_ASK = 15;
const KEY = 1, START = 2, END = 4, FULL = 8, AAD_BITS = KEY | FULL, MAX_BODY = 16 << 20;
// What a source offers in ACCEPTED: the full layer, requests for a plain codec, and keyframe
// asks.
const LAYERS = 1, FORMS = 16, KEYS = 64;
const ASK_WORLD = 0, ASK_FULL = 1, ASK_PLAIN = 2;
const ASK_MS = 300, KEY_ASK_MS = 1000;
// How long a source has to answer an ask and then to bring its first message, how long a
// watch waits to ask again after its source let it go, and after it was sent to the relay,
// which a Roku does not use: twice as long each time, up to the last.
const ANSWER_MS = 8000, AGAIN_MS = 1000, RELAY_MS = [10000, 20000, 40000, 60000];
// A live stream is never this quiet: a still screen is sent again twice a second, and silence
// a few times a second. A source silent this long is gone, and the watch asks again.
const SILENT_MS = 5000;

export class Watch {
	// `onConfig(layer, config)` is a layer's configuration as the sharer's page wrote it,
	// `onPicture({layer, key, stamp, data})` one encoded picture (`stamp` in microseconds on
	// the sharer's clock), and `onSound({stamp, data})` one Opus packet. `full: false` keeps
	// to the small picture.
	constructor(room, sharer, kind, {onConfig = () => {}, onPicture = () => {},
		onSound = () => {}, full = true} = {}) {
		Object.assign(this, {room, sharer, kind, onConfig, onPicture, onSound, full});
		this.state = 'idle';
		this.keys = new Map();
		this.via = [];
		this.relays = 0;
		this.counts = {pictures: 0, sounds: 0, unopened: 0, bytes: 0};
		this.ask(sharer, performance.now());
	}

	signal(to, signal, extra = {}) {
		this.room.send({type: 'media_signal', sharer: this.sharer, kind: this.kind, to, signal,
			...extra});
	}

	// Asks member `to` for the stream: the sharer, or a viewer it named.
	ask(to, now) {
		this.release();
		const blind = !this.room.reachable(to);
		if (blind && to !== this.sharer) return this.next(now);
		Object.assign(this, {state: 'asking', source: to, since: now, caps: 0, accepted: false,
			asked: -1, askedAt: -Infinity, parts: null, needKey: true, keyAskedAt: -Infinity});
		this.signal(to, 'ask', blind ? {blind: true} : {});
	}

	// The next forwarder the sharer named, or the sharer again after `wait`.
	next(now, wait = AGAIN_MS) {
		if (this.via.length) return this.ask(this.via.shift(), now);
		this.release();
		this.state = 'waiting';
		this.retryAt = now + wait;
	}

	release() {
		const channel = this.channel;
		this.channel = null;
		if (channel) channel.close();
	}

	stop() {
		if (this.state === 'stopped') return;
		if (this.source && this.state !== 'waiting') this.signal(this.source, 'end');
		this.release();
		this.state = 'stopped';
	}

	// A signal about this stream from member `from`.
	signalled(from, kind, via) {
		const now = performance.now();
		if (kind === 'ask') return this.signal(from, 'relay');
		if (from === this.sharer && kind === 'forward') {
			// The sharer's seats are full, or it moves this watch: the viewers to ask instead.
			this.via = via.map(Number).filter((id) => id !== this.room.me && id !== this.source);
			if (this.state === 'live' || this.state === 'joining') this.signal(this.source, 'end');
			return this.next(now, 0);
		}
		if (from !== this.source || this.state === 'waiting' || this.state === 'stopped') return;
		if (kind === 'accept' && this.state === 'asking') {
			this.state = 'joining';
			this.since = now;
			this.join(from);
		} else if (kind === 'relay') {
			this.next(now, RELAY_MS[Math.min(this.relays++, RELAY_MS.length - 1)]);
		} else if (kind === 'end') {
			this.next(now);
		}
	}

	// Opens the stream's channel to the source that accepted, and speaks first: a source sends
	// nothing on a new channel until it hears a request, and this one is for the world layer.
	async join(source) {
		const channel = await this.room.open(source, `${this.sharer}:${this.kind}`);
		if (this.source !== source || this.state !== 'joining') return channel && channel.close();
		if (!channel) return this.next(performance.now());
		this.channel = channel;
		channel.onmessage = (bytes) => {
			if (this.channel === channel && typeof bytes !== 'string') this.arrived(bytes);
		};
		channel.onclose = () => {
			if (this.channel !== channel) return;
			this.channel = null;
			this.next(performance.now());
		};
		channel.send(Buffer.from([WIRE, LAYER, 0, ASK_WORLD]));
	}

	// The layer this watch wants: the full one in a codec a Roku plays, where the source can
	// promise that, and otherwise the full one only until it turns out to be in another.
	wanted() {
		if (!this.full || this.strong || !(this.caps & LAYERS)) return ASK_WORLD;
		return this.caps & FORMS ? ASK_PLAIN : ASK_FULL;
	}

	tick(now) {
		if (this.state === 'waiting' && now >= this.retryAt) return this.ask(this.sharer, now);
		if ((this.state === 'asking' || this.state === 'joining') && now - this.since > ANSWER_MS) {
			this.signal(this.source, 'end');
			return this.next(now);
		}
		if (this.state === 'live' && now - this.heardAt > SILENT_MS) {
			this.signal(this.source, 'end');
			return this.next(now, 0);
		}
		if (!this.channel || !this.accepted) return;
		const want = this.wanted();
		if (want !== this.asked && now - this.askedAt >= ASK_MS) {
			this.asked = want;
			this.askedAt = now;
			this.channel.send(Buffer.from([WIRE, LAYER, 0, want]));
		}
	}

	// A watch that lost its place asks its source for a keyframe, where the source takes asks.
	askKey() {
		const now = performance.now();
		this.needKey = true;
		if (!(this.caps & KEYS) || !this.channel || now - this.keyAskedAt < KEY_ASK_MS) return;
		this.keyAskedAt = now;
		this.channel.send(Buffer.from([WIRE, KEY_ASK, 0, 0]));
	}

	// The room's keys changed.
	rekeyed() {
		if (this.held) {
			const {kind, flags, body} = this.held;
			this.held = null;
			this.opened(kind, flags, body);
		}
	}

	key(id) {
		if (!this.keys.has(id)) {
			const secret = this.room.secrets.get(id);
			if (!secret) return null;
			this.keys.set(id, mediaKey(secret, this.kind, this.sharer));
			// A key the room let go still opens what a sharer seals with it for a while.
			if (this.keys.size > 8) this.keys.delete(this.keys.keys().next().value);
		}
		return this.keys.get(id);
	}

	// A message from the source: a word, or a part of the stream.
	arrived(bytes) {
		this.counts.bytes += bytes.length;
		this.heardAt = performance.now();
		if (bytes.length < 3 || bytes[0] !== WIRE) return;
		const kind = bytes[1], flags = bytes[2];
		if (this.state === 'joining') {
			this.state = 'live';
			this.relays = 0;
		}
		if (kind === ACCEPTED) {
			this.accepted = true;
			this.caps = bytes.length > 3 ? bytes[3] : 0;
			return;
		}
		// A forwarder letting go: its stream ended (1), or it only moved on.
		if (kind === LEAVE && bytes.length === 4) {
			if (bytes[3] === 1) return this.stop();
			return this.next(performance.now(), 0);
		}
		if (kind !== CONFIG && kind !== VIDEO && kind !== AUDIO) return;
		if (flags & START) {
			this.parts = [bytes.subarray(3)];
			this.partBytes = bytes.length - 3;
			this.partKind = kind;
			this.partFlags = flags;
		} else if (this.parts && kind === this.partKind
			&& this.partBytes + bytes.length - 3 <= MAX_BODY) {
			this.parts.push(bytes.subarray(3));
			this.partBytes += bytes.length - 3;
		} else {
			this.parts = null;
			return;
		}
		if (!(flags & END)) return;
		const body = this.parts.length > 1 ? Buffer.concat(this.parts) : this.parts[0];
		this.parts = null;
		this.opened(kind, this.partFlags, body);
	}

	// A whole sealed body, opened with the key it names.
	opened(kind, flags, body) {
		const key = this.key(bodyKey(body));
		const plain = key && openBody(key, Buffer.from([WIRE, kind, flags & AAD_BITS]), body);
		if (!plain) {
			this.counts.unopened += 1;
			// A configuration waits for its key. A picture is lost, and the next starts anew.
			if (kind === CONFIG) this.held = {kind, flags, body};
			else if (kind === VIDEO) this.askKey();
			this.room.repair();
			return;
		}
		const layer = flags & FULL ? 1 : 0;
		if (kind === CONFIG) {
			let config;
			try {
				config = JSON.parse(plain.toString());
			} catch (e) {
				return;
			}
			const video = config && config.video;
			// A full layer in a codec a Roku does not play, from a source that could not
			// promise otherwise: the watch goes back to the small picture.
			if (layer && video) this.strong = !String(video.codec).startsWith('avc1');
			this.layer = video ? layer : this.layer;
			return this.onConfig(layer, config);
		}
		if (plain.length <= 8) return;
		const stamp = plain.readDoubleLE(0), data = plain.subarray(8);
		if (kind === AUDIO) {
			this.counts.sounds += 1;
			return this.onSound({stamp, data});
		}
		if (layer && this.strong) return;
		const keyed = !!(flags & KEY);
		if (this.needKey && !keyed) return this.askKey();
		this.needKey = false;
		this.counts.pictures += 1;
		this.onPicture({layer, key: keyed, stamp, data});
	}
}
