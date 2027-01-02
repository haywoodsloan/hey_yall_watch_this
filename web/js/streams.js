// This page's media links, kept in step a few times a second with what the room shares and
// what the person wants:
// - a share link for each thing this member shares (a screen, a microphone), for as long as it
//   is captured;
// - a watch link for each stream another member shares that this member has not turned off.
//
// A watch goes peer to peer first: a direct link asks the sharer for the stream, through the
// server, and once accepted opens a channel for it on the one WebRTC connection the two
// members share (engine/peers.js), which every other stream between them rides too. The
// server's relay is the fallback: for a sharer that sends the viewer there (its direct viewers
// are full or its upload to the viewer fell behind), a route that did not form within
// DIRECT_TIMEOUT_MS or failed, and a browser without WebRTC. A viewer that cannot connect to
// the sharer at all says so when it asks (it asks again as soon as it finds out), and is named
// forwarders it may reach instead. A share holds its relay socket throughout, as its claim on
// the stream; it uploads there only while the relay has viewers for it.
//
// A sharer whose direct viewers are full names up to four of them that keep up (`forward`),
// and the watch connects to each in turn, within FORWARD_TIMEOUT_MS apiece, before the relay.
// A direct viewer passes on what reaches it, without re-encoding, to at most two viewers so
// named, and forwarded viewers forward too (the relay tree). A voice never forwards: its
// sharer sends it to every listener. Nor does any watch of a page whose person turned the
// bandwidth saver on (settings.js): each is a leaf, an end of the tree.
//
// A forwarded watch that loses its source (the forwarder let it go, went silent or stayed
// held) keeps its picture, sound and own viewers and moves (`reparent`): to the sharer, which
// takes it or names forwarders with room, then to each of those, within REATTACH_TIMEOUT_MS
// apiece, never back to one it left. With none left the relay takes over; the canvas keeps
// its last picture until the relay shows its own.
//
// The sharer also moves a live forwarded watch to balance its tree (`onMove`): a `forward`
// naming the new source and then the current one, or the current one alone to mean the sharer
// itself. The watch moves the same way, telling its old source to let go, and a move that
// fails returns to that source before anything else.
//
// A watch that fell back to the relay tries the direct route again once return.js says it is
// due: a muted direct watch, the probe, beside the relay watch, which becomes the watch once
// it shows a frame, so the picture never drops (`promote`).
//
// Tickets come from the server over signaling and are redeemed at once. A watch that ends or
// fails retries while its sharer shares, and so does one that shows no picture or sound within
// its start wait (START_MS), however late the viewer joined. A share the relay drops is
// started again while its capture lasts; one whose relay socket was lost (`lost`: a network
// cut) keeps running for its direct viewers while it asks for a new ticket (RELINK_MS apart)
// for a socket that takes the relay's viewers back. Neither a share nor a watch asks the server
// for anything while the room's connection is down (`env.online`): what it sent then went
// nowhere, so a direct watch that asked then asks again once the connection is back.
// Ported from Untitled Friends Game (scripts/media/media_relay_links.gd), which kept one share
// and one watch for a player standing at a venue.

import {AutoQuality} from './auto-quality.js';
import {SPARE_MS} from './engine/cover.js';
import {engine} from './engine/index.js';
import {DEFAULT, fullHd, ladder, validRung} from './engine/ladder.js';
import {Journal} from './report.js';
import {Return} from './return.js';

const NONE = 0, REQUESTED = 1, LINKED = 2, REFUSED = 3;
// How long a ticket request may go unanswered before it is asked again.
export const TICKET_TIMEOUT_MS = 5000;
// Waits before asking again after a link ended, or after a failure or a refused ticket.
export const RETRY_MS = 2000, FAILED_RETRY_MS = 5000;
// How often a share whose relay socket was lost asks for a ticket for a new one.
export const RELINK_MS = 2000;
// How long a direct watch may stay connecting before the relay serves it instead, and a
// forwarded one before the next forwarder does.
export const DIRECT_TIMEOUT_MS = 8000, FORWARD_TIMEOUT_MS = 4000;
// How long a moving direct watch may wait for its new source's first message before it tries
// the next.
export const REATTACH_TIMEOUT_MS = 3000;
// How long a watch may stay open without showing a picture or playing a sound before it starts
// again (a direct watch gets its connect timeout on top): a configuration it never opened, a
// decoder that failed, a keyframe that never came. Each start of the same share that showed
// nothing doubles the wait, up to MAX_START_MS.
export const START_MS = 4000, MAX_START_MS = 16000;
// A watch whose stream arrives but does not open for this long asks for the room's keys again.
export const UNOPENED_MS = 3000;
// How long a watch waits to start for its stream's keys. A source sends a newcomer everything
// since the last keyframe the moment its channel opens, which on a connection the two already
// share is a few milliseconds after it is accepted: a watch that held no key yet would drop
// that and wait for the next keyframe.
export const KEYS_WAIT_MS = 1500;
// While a screen watch's own form holds its share to H.264 (engine/watch.js's `holds`) it tells
// the sharer so (`behind`) at once and every BEHIND_MS after. The sharer names it on its "H.264"
// badge (ui/plain-badge.js) for BEHIND_HOLD_MS after the last: one beat, the encoder worker's
// FORM_HOLD_MS (it keeps H.264 ten seconds after the last ask stops), and a second more. So a
// name stays as long as the share is still held to H.264 because of that member, and one lost
// beat does not drop it.
export const BEHIND_MS = 4000, BEHIND_HOLD_MS = 15000;
// Why the engine says a direct watch lost its source.
const ORPHANED = ['left', 'stall', 'hold', 'relay', 'unreachable'];
// Share failures that end the share for good; anything else starts it again.
const FATAL = ['unsupported', 'codec'];
const open = (stats) => !!stats && (stats.state === 'connecting' || stats.state === 'live');
// Whether the room's connection is up, so that what a stream sends the server arrives.
const online = (env) => !env.online || env.online();

export const streamKey = (sharer, kind) => `${sharer}:${kind}`;

// One stream another member shares, and this page's watch of it.
export class Watcher {
	constructor(env, sharer, kind) {
		this.env = env;
		this.sharer = sharer;
		this.kind = kind;
		this.voice = kind === 'mic';
		// The person's choices: volume (0 to 5), mute, the picture off, and whether its tile
		// is large enough for the full layer.
		this.level = 1;
		this.muted = false;
		this.videoOff = false;
		this.full = false;
		// A voice's place between left and right (room.js's `placeVoices`), a percent, or null
		// for none; `slide` for one a card moved, which is slid to.
		this.place = null;
		this.slide = false;
		// A voice's cleanup (room.js's `cleanVoices`), {gate, strictness}, or null for none.
		this.clean = null;
		// Whether it wants noise cancelling that the limit of four leaves it without.
		this.limited = false;
		// Left out for now by a TV (ui/tv-view.js): a screen while another one fills the TV, or
		// a voice while it plays none. Never one of the person's remembered choices.
		this.aside = false;
		// The picture: one canvas for the stream, whichever link draws on it.
		this.canvas = this.voice ? null : document.createElement('canvas');
		if (this.canvas) {
			// The usual screen's shape, until the first picture sizes it.
			this.canvas.width = 16;
			this.canvas.height = 9;
		}
		// The pop-out's view while a window of its own shows the screen (ui/popouts.js), which
		// then draws it and says whether it is seen; null while the page does.
		this.view = null;
		this.link = 0;
		this.stats = null;
		this.direct = false;
		this.phase = NONE;
		this.since = 0;
		this.retryAt = 0;
		// When what this watch sends its source last went nowhere (`reaches`), and when this
		// page's own room connection was last down (`offAt`).
		this.downAt = -Infinity;
		this.offAt = -Infinity;
		// Whether this share is watched through the relay only, after its direct route failed;
		// the member a direct watch connects to, its sharer or a forwarder; whether it is a
		// forwarder; and the forwarders the sharer named still to try.
		this.relayOnly = false;
		this.peer = 0;
		this.forwarded = false;
		this.forwardVia = [];
		// A direct watch that lost its source is `moving`: the members it left or gave up on
		// during this move, and whether it asked the sharer yet. A planned move remembers the
		// source it left, to return to if the move fails.
		this.moving = false;
		this.avoid = [];
		this.askedSharer = false;
		this.movedFrom = 0;
		this.moves = 0;
		// Whether, since this share last showed anything, the watch asked its sharer blind:
		// for forwarders alone, its own connection to the sharer having failed.
		this.askedBlind = false;
		// Whether the current link has shown a picture or played a sound, and how many starts
		// of this share's watch in a row showed nothing.
		this.started = false;
		this.startMisses = 0;
		this.liveSince = -1;
		this.keysFor = '';
		this.keylessSince = 0;
		this.progress = 0;
		this.progressAt = 0;
		// When this watch last told the sharer it holds the share to H.264.
		this.behindAt = -Infinity;
		// When it last had a converter's stream: within SPARE_MS of that it waits for another
		// on the small picture (engine/cover.js), and on the relay keeps its request for H.264 to
		// itself (`spared`). Kept here, since the link is replaced when the watch moves.
		this.coveredAt = -Infinity;
		this.ret = this.newReturn();
		// How the watch has gone since it started, for the connection report (report.js).
		this.journal = new Journal();
	}

	newReturn() {
		return new Return(this, {direct: DIRECT_TIMEOUT_MS, forward: FORWARD_TIMEOUT_MS});
	}

	// Whether the person wants this stream at all: a muted voice, or a screen with its picture
	// off and its sound muted, is not received. A screen a TV leaves out for now still is, without
	// its picture, so that it is back as soon as it is asked for.
	get wanted() {
		return this.voice ? !(this.muted || this.aside) : !(this.videoOff && this.muted);
	}

	get live() {
		return open(this.stats) && this.started;
	}

	// 'direct', 'forwarded' or 'relay' while a watch is under way, else ''.
	get path() {
		if (this.link && this.direct) return this.forwarded ? 'forwarded' : 'direct';
		return this.phase !== NONE ? 'relay' : '';
	}

	// The route as the connection report names it (report.js): `path`, or 'turn' for a direct
	// or forwarded watch through the room's TURN server.
	get route() {
		const path = this.path;
		return path && path !== 'relay' && this.relayed ? 'turn' : path;
	}

	// Whether the stream reaches this page by way of the server: through its relay, or from a
	// member this page connects to only through the room's TURN server.
	get relayed() {
		return this.path === 'relay'
			|| (!!this.link && this.direct && engine.peers.relayed(this.peer) === true);
	}

	// What this page gets of the screen less than it could, and why (engine/watch.js's
	// `lowered`): null, or {what, cause}.
	get lowered() {
		const quality = this.stats && this.stats.quality;
		return (quality && quality.lowered) || null;
	}

	// Tries the screen at its best again at once, after this computer fell behind on it.
	restore() {
		if (this.link) engine.restore(this.link);
	}

	// How loud a voice is as it arrives here, before this person's volume for it: its RMS, 0 to 1
	// of full scale. 0 for a screen, and for a voice that is not received (a muted one is not).
	get loudness() {
		return this.link ? engine.loudness(this.link) : 0;
	}

	signal(to, kind, payload) {
		this.env.signal(this.sharer, this.kind, to, kind, payload);
	}

	// A probe takes no viewers, and nor does any watch while the person saves their upload
	// (Settings' bandwidth saver) or the page is on a TV.
	options(probe, now) {
		return {level: probe || this.muted || this.aside ? 0 : this.level,
			full: this.full && !this.voice, videoOff: this.videoOff || this.aside,
			tree: !this.voice, leaf: !!probe || !!this.env.bandwidthSaver,
			no1440: !this.voice && this.env.no1440 ? this.env.no1440() : undefined,
			spared: now - this.coveredAt < SPARE_MS, view: this.view, place: this.place,
			slide: this.slide, clean: probe ? null : this.clean};
	}

	// Keeps the watch in step; call a few times a second.
	update(now) {
		this.stats = this.link ? engine.tick(this.link, this.options(false, now)) : null;
		this.ret.stats = this.ret.link ? engine.tick(this.ret.link, this.options(true, now)) : null;
		if (this.stats && this.stats.quality && this.stats.quality.converted) this.coveredAt = now;
		this.journal.note(now, Date.now(), {link: this.link, stats: this.stats, route: this.route,
			seen: !this.voice && !this.videoOff && !this.aside && (this.view ? this.view.shown : !document.hidden)
				&& this.wanted
				&& this.env.sharing(this.sharer, this.kind)});
		// Nor is anything watched while this page waits for the room's password: it could not
		// open it.
		const waiting = !!this.env.waiting && this.env.waiting();
		if (waiting || !this.wanted || !this.env.sharing(this.sharer, this.kind)) {
			if (this.phase !== NONE || this.link) this.forget();
			return;
		}
		if (!this.reaches()) this.downAt = now;
		if (!online(this.env)) this.offAt = now;
		if (this.phase === NONE) {
			if (now >= this.retryAt && online(this.env) && this.keyed(now) && !this.watchDirect(now)
				&& this.env.requestTicket(this.sharer, this.kind, 'watch')) {
				this.phase = REQUESTED;
				this.since = now;
			}
		} else if (this.phase === REQUESTED) {
			if (now - this.since > TICKET_TIMEOUT_MS) this.phase = NONE;
		} else if (this.stats) {
			if (this.liveSince < 0 && this.stats.state === 'live') this.liveSince = now;
			if (this.startStalled(now)) this.restart(now);
			else if (this.direct) this.checkDirect(now);
			else if (!open(this.stats)) {
				// A stream that had shown (a decoder that failed) is asked for again sooner.
				const soon = this.stats.state === 'ended' || this.started;
				this.endWatch();
				this.retryAt = now + (soon ? RETRY_MS : FAILED_RETRY_MS);
			} else {
				this.ret.check(now);
			}
		}
		this.updateKeys(now);
		this.flush();
		this.sayBehind(now);
	}

	// Tells the sharer, at once and then every BEHIND_MS, while this screen watch's own form
	// holds the share to H.264; nothing when it stops.
	sayBehind(now) {
		const quality = this.stats && this.stats.quality;
		if (this.voice || !quality || !quality.holds) {
			this.behindAt = -Infinity;
			return;
		}
		if (now - this.behindAt < BEHIND_MS) return;
		this.behindAt = now;
		this.signal(this.sharer, 'behind', {});
	}

	// Draws the due picture; call once a display frame. A return's probe plays its pictures too,
	// on no canvas: return.js takes the first one it plays for the stream showing there.
	show() {
		if (this.link) engine.show(this.link);
		if (this.ret.link) engine.show(this.ret.link);
	}

	// Whether a watch may start: once it holds the stream's keys, or has waited KEYS_WAIT_MS
	// for them (they may be on their way from the owner, and the watch asks again if not).
	keyed(now) {
		if (this.env.keysFor(this.kind, this.sharer)) {
			this.keylessSince = 0;
			return true;
		}
		this.keylessSince = this.keylessSince || now;
		return now - this.keylessSince > KEYS_WAIT_MS;
	}

	// Forgets the share watched until now: its links, its route and its returns.
	forget() {
		this.endWatch();
		this.ret = this.newReturn();
		this.retryAt = 0;
		this.relayOnly = false;
		this.forwardVia = [];
		this.moves = 0;
		this.startMisses = 0;
		this.askedBlind = false;
	}

	// The room's keys for this stream, handed to each link whenever the keys or the link
	// change, and asked for again when the stream does not open with them.
	updateKeys(now) {
		const keys = this.env.keysFor(this.kind, this.sharer);
		if (this.link && keys) {
			const stamp = `${this.link}|${keys.version}`, handed = this.keysFor;
			if (stamp !== handed) {
				engine.keys(this.link, keys.current, keys.list, -Infinity, keys.cut);
				this.keysFor = stamp;
				if (handed.startsWith(`${this.link}|`) && !this.started && !this.direct
					&& this.stats && this.stats.unopened > 0) {
					// The key landed after the watch asked and its burst was dropped unopened:
					// a new socket is sent the keyed cache at once, where the next keyframe
					// could be 2 s off. No miss of the start: the stream was there, unreadable.
					const misses = this.startMisses;
					this.restart(now);
					this.startMisses = misses;
				}
			}
		}
		if (this.ret.link && keys) {
			const stamp = `${this.ret.link}|${keys.version}`;
			if (stamp !== this.ret.keysFor) {
				engine.keys(this.ret.link, keys.current, keys.list, -Infinity, keys.cut);
				this.ret.keysFor = stamp;
			}
		}
		const stats = this.stats;
		if (!stats) return;
		const progress = stats.frames + stats.audio;
		if (progress !== this.progress || !stats.unopened) {
			this.progress = progress;
			this.progressAt = now;
		} else if (keys && now - this.progressAt > UNOPENED_MS) {
			this.progressAt = now;
			this.env.repairKeys(now, this.sharer);
		}
	}

	// Whether what this watch sends its source now arrives: the room's connection is up, and the
	// source's (the sharer, or the forwarder a direct watch asked) is not held away.
	reaches() {
		const source = this.direct && this.peer ? this.peer : this.sharer;
		return online(this.env) && !(this.env.away && this.env.away(source));
	}

	// Whether the forwarder this watch asked is not there to serve it: it left the room, or its
	// page's connection to the room dropped before it answered. Someone who closes their tab just
	// as they are named to a newcomer would otherwise cost them the whole wait for a route.
	forwarderGone() {
		const {env, peer, stats} = this;
		return this.forwarded && !!env.here && !env.here().includes(peer)
			&& !(stats.answered && env.away(peer));
	}

	// Starts a direct watch of the sharer, unless this share is watched through the relay.
	watchDirect(now) {
		if (this.relayOnly || !engine.rtc) return false;
		if (this.linkDirect(this.sharer, now, false)) return true;
		this.toRelay(now);
		return false;
	}

	// Connects the watch directly to `peer`, a forwarder when `forwarded`.
	linkDirect(peer, now, forwarded) {
		if (!engine.supported) return false;
		this.adopt(engine.direct(peer, forwarded, {voice: this.voice, place: this.place,
			clean: this.clean, stream: streamKey(this.sharer, this.kind)}), true, now);
		this.peer = peer;
		this.forwarded = forwarded;
		// Whether the last source could be reached says nothing about this one.
		this.downAt = this.reaches() ? -Infinity : now;
		return true;
	}

	adopt(link, direct, now) {
		this.link = link;
		this.direct = direct;
		this.stats = null;
		this.phase = LINKED;
		this.since = now;
		this.started = false;
		this.liveSince = -1;
		this.keysFor = '';
		this.progress = 0;
		this.progressAt = now;
		engine.canvas(link, this.canvas);
	}

	// Whether the link has gone its start wait without showing a picture or playing a sound:
	// START_MS, doubled for each start of this share that showed nothing up to MAX_START_MS,
	// plus a direct watch's own connect timeout. A watch that showed anything, or one moving
	// to another source, is never restarted here; nor is a voice whose call waits for this
	// page's own sound to start, which no other route would make heard sooner.
	startStalled(now) {
		if (this.started || this.moving || !open(this.stats)) return false;
		if (this.stats.frames > 0 || this.stats.audio > 0 || this.stats.callWaits) {
			this.started = true;
			this.startMisses = 0;
			this.askedBlind = false;
			return false;
		}
		const wait = Math.min(START_MS << Math.min(this.startMisses, 4), MAX_START_MS);
		// A direct watch's connect wait is checkDirect's; its start wait counts from when it
		// went live.
		if (this.direct) return this.liveSince >= 0 && now - this.liveSince > wait;
		return now - this.since > wait;
	}

	// Starts a watch that showed nothing again: a relay watch asks for a new ticket at once,
	// and a direct one goes on as after its connect timeout.
	restart(now) {
		const direct = this.direct, forwarded = this.forwarded;
		this.startMisses++;
		this.endWatch();
		if (direct) this.afterDirect(forwarded, now);
		else this.retryAt = now;
	}

	// Watches through the next forwarder the sharer named, or the relay once none is left.
	tryForwarder(now) {
		while (this.forwardVia.length) {
			if (this.linkDirect(this.forwardVia.shift(), now, true)) return;
		}
		this.toRelay(now);
	}

	// The sharer's direct viewers are full, and it named `payload.via` to forward its stream.
	// A watch that is moving keeps its picture and moves to one of them.
	onForward(payload) {
		this.forwardVia = [];
		for (const id of Array.isArray(payload.via) ? payload.via : []) {
			const peer = Number(id);
			if (peer !== this.env.me && peer !== this.peer && !this.forwardVia.includes(peer)
				&& !this.avoid.includes(peer)) this.forwardVia.push(peer);
		}
		const now = performance.now();
		if (this.moving) return this.reattachForwarder(now);
		// The sharer let go of this viewer when it answered.
		this.endWatch(false);
		this.tryForwarder(now);
	}

	// A source that closed the channel ended its stream: connect to the sharer again shortly.
	// A forwarded route that fails, is slower than FORWARD_TIMEOUT_MS to form, or whose forwarder
	// is gone (`forwarderGone`) goes to the next forwarder; any other failure, or a route slower
	// than DIRECT_TIMEOUT_MS, to the relay now. Those waits count only while this page's room
	// connection is up: a route can form only then. A live watch that lost its source moves
	// (`reparent`), as does one whose new source stays silent past REATTACH_TIMEOUT_MS or is gone;
	// its source's first message ends the move.
	checkDirect(now) {
		const forwarded = this.forwarded, stats = this.stats;
		if (open(stats)) {
			const stuck = stats.orphan === 'moving'
				&& (now - this.since > REATTACH_TIMEOUT_MS || this.forwarderGone());
			if (ORPHANED.includes(stats.orphan) || stuck) return this.reparent(now);
			if (stats.orphan === '' && this.moving) {
				this.moving = false;
				this.avoid = [];
				this.askedSharer = false;
				this.movedFrom = 0;
				this.moves++;
			}
			const limit = forwarded ? FORWARD_TIMEOUT_MS : DIRECT_TIMEOUT_MS;
			if (stats.state === 'connecting' && !stats.answered && this.downAt >= this.since
				&& this.reaches()) {
				// Its ask went out while the room's connection was down, or its source's was: ask
				// again now both are up.
				this.endWatch();
				this.retryAt = now;
			} else if (stats.state === 'connecting' && online(this.env)
				&& (now - Math.max(this.since, this.offAt) > limit || this.forwarderGone())) {
				this.endWatch();
				this.afterDirect(forwarded, now);
			}
			return;
		}
		const ended = stats.state === 'ended';
		this.endWatch();
		if (ended) {
			this.forwardVia = [];
			this.retryAt = now + RETRY_MS;
		} else {
			this.afterDirect(forwarded, now);
		}
	}

	// A viewer that has just found it cannot connect to the sharer asks it once more, blind,
	// for forwarders to watch through, before the relay.
	afterDirect(forwarded, now) {
		if (forwarded) return this.tryForwarder(now);
		if (!this.askedBlind && engine.rtc && !engine.peers.reachable(this.sharer)) {
			this.askedBlind = true;
			if (this.linkDirect(this.sharer, now, false)) return;
		}
		this.toRelay(now);
	}

	// Moves the watch off the source it lost, telling that source to let go: back to the source
	// a planned move left, then to the sharer, which takes it or names forwarders with room
	// (`onForward`), else to the next forwarder not yet left during this move, else the relay.
	reparent(now) {
		if (!this.moving) {
			this.moving = true;
			this.askedSharer = false;
		}
		if (this.peer && !this.avoid.includes(this.peer)) {
			this.avoid.push(this.peer);
			this.signal(this.peer, 'end', {});
		}
		const back = this.movedFrom, home = back === this.sharer;
		this.movedFrom = 0;
		if (back && !this.avoid.includes(back) && this.reattach(back, !home)) {
			this.askedSharer = this.askedSharer || home;
			return this.movedTo(back, !home, now);
		}
		if (!this.askedSharer && !this.avoid.includes(this.sharer)) {
			this.askedSharer = true;
			if (this.reattach(this.sharer, false)) return this.movedTo(this.sharer, false, now);
		}
		this.reattachForwarder(now);
	}

	reattach(peer, forwarded) {
		return engine.reattach(this.link, peer, forwarded);
	}

	reattachForwarder(now) {
		while (this.forwardVia.length) {
			const peer = this.forwardVia.shift();
			if (peer !== this.env.me && !this.avoid.includes(peer) && this.reattach(peer, true)) {
				return this.movedTo(peer, true, now);
			}
		}
		// No source is left for a watch that lost its own: the relay takes over. Every source
		// tried was told to let go, or let go itself.
		this.endWatch(false);
		this.toRelay(now);
	}

	movedTo(peer, forwarded, now) {
		this.peer = peer;
		this.forwarded = forwarded;
		this.since = now;
	}

	// The watch falls back to the relay for this share, until a return.
	toRelay(now) {
		this.relayOnly = true;
		this.ret.fellBack(now);
	}

	// The probe becomes the watch and the relay watch closes, once return.js sees it show the
	// stream: the relay's picture stayed up until the probe's first frame, and the sound moves
	// over now.
	promote(now) {
		const ret = this.ret;
		engine.stop(this.link);
		this.link = ret.link;
		this.stats = ret.stats;
		this.direct = true;
		this.keysFor = ret.keysFor;
		this.peer = ret.peer;
		this.forwarded = ret.forwarded;
		this.since = now;
		this.liveSince = now;
		this.started = true;
		this.askedBlind = false;
		this.relayOnly = false;
		this.forwardVia = [];
		this.progressAt = now;
		engine.canvas(this.link, this.canvas);
		ret.returned(now);
	}

	onTicket(ticket, reason) {
		if (this.phase !== REQUESTED) return;
		const now = performance.now();
		if (!ticket || !engine.supported) {
			// `idle`: the share ended before the ticket; the room's stream list catches up.
			this.phase = NONE;
			this.retryAt = now + (reason === 'idle' ? RETRY_MS : FAILED_RETRY_MS);
			return;
		}
		this.adopt(engine.watch(this.env.mediaUrl, ticket, {voice: this.voice, place: this.place,
			clean: this.clean}), false,
			now);
	}

	// Routes a direct link's signal: from the watch's source (its sharer, or the forwarder) to
	// the direct watch, and from a viewer the sharer named this page for to the direct watch it
	// forwards. An offer this page cannot answer is sent to the relay. The sharer's `forward`
	// to a watch it does not serve, or to a settled live one it does, is a planned move. A
	// return probe's source speaks to the probe.
	onSignal(from, kind, payload) {
		if (this.ret.link && from === this.ret.peer) return this.ret.receive(from, kind, payload);
		const watching = !!this.link && this.direct;
		const inbound = () => engine.inbound(this.link, from, kind, payload);
		if (from === this.sharer) {
			if (!watching) return;
			if (from !== this.peer) {
				if (kind === 'forward') this.onMove(payload);
			} else if (kind === 'forward' && !this.forwarded && this.settled()) {
				this.onMove(payload);
			} else if (kind === 'forward') {
				this.onForward(payload);
			} else {
				inbound();
			}
		} else if (watching && this.forwarded && from === this.peer) {
			inbound();
		} else if (watching && !this.voice && open(this.stats)) {
			inbound();
		} else if (kind === 'ask') {
			this.signal(from, 'relay', {});
		}
	}

	// The sharer moves this live watch to balance its tree: `via` names the new source and then
	// the current one, or the current one alone for the sharer itself; for a watch the sharer
	// serves, the new source alone. The watch moves as `reparent` does, keeping its picture,
	// sound and viewers, and tells its old source to let go; `movedFrom` brings it back there
	// if the move fails. A watch that is not settled on its source, cannot move, or cannot
	// connect to the source it is sent to, stays.
	onMove(payload) {
		const via = payload.via;
		if (!Array.isArray(via) || !via.length || !this.settled()) return;
		let peer = Number(via[0]);
		const toSharer = this.forwarded && peer === this.peer;
		if (toSharer) peer = this.sharer;
		else if ([0, this.sharer, this.env.me, this.peer].includes(peer)) return;
		if (!engine.peers.reachable(peer)) return;
		const old = this.peer;
		if (!this.reattach(peer, !toSharer)) return;
		this.moving = true;
		this.askedSharer = toSharer;
		this.movedFrom = old;
		this.signal(old, 'end', {});
		this.movedTo(peer, !toSharer, performance.now());
	}

	settled() {
		return !this.moving && !!this.stats && this.stats.state === 'live'
			&& this.stats.orphan === '';
	}

	// Sends what the links' WebRTC connections have to say, through the server.
	flush() {
		for (const link of [this.direct ? this.link : 0, this.ret.link]) {
			if (!link) continue;
			for (const entry of engine.signals(link)) {
				this.signal(entry.to, entry.signal, entry.payload);
			}
		}
	}

	// Closes the watch; `tell` lets a direct watch's source go at once rather than when its
	// channel times out.
	endWatch(tell = true) {
		this.ret.drop();
		if (this.link) {
			if (tell && this.direct && open(this.stats)) this.signal(this.peer, 'end', {});
			engine.stop(this.link);
			this.link = 0;
		}
		this.stats = null;
		this.direct = false;
		this.phase = NONE;
		this.forwarded = false;
		this.started = false;
		this.liveSince = -1;
		this.moving = false;
		this.avoid = [];
		this.askedSharer = false;
		this.movedFrom = 0;
	}
}

// One thing this member shares: `item` is its capture (capture.js).
export class Share {
	constructor(env, kind, item, options) {
		this.env = env;
		this.kind = kind;
		this.item = item;
		this.voice = kind === 'mic';
		// The sharer's chosen rung, and whether the sound is held back.
		this.choice = validRung(options && options.quality);
		this.muted = !!(options && options.muted);
		this.auto = new AutoQuality();
		this.strongOn = !this.voice && !!(options && options.strong);
		this.link = 0;
		this.stats = null;
		this.phase = NONE;
		this.since = 0;
		this.retryAt = 0;
		this.keysFor = '';
		this.tickedAt = 0;
		// Why the share ended for good ('' while it runs or retries), and the last failure.
		this.error = '';
		this.trouble = '';
		// Viewer id -> when it last said its computer holds this screen to H.264 (`behind`).
		this.behind = new Map();
		// When a share whose relay socket was lost, or may have been (`cut`: the room's
		// connection was down while it ran), last asked for a ticket for a new one or handed
		// one over, and whether that ask is out (`relinking`). It asks again RELINK_MS after a
		// new socket failed, but TICKET_TIMEOUT_MS after an ask, or a socket, that has not
		// answered yet: a newer ticket would only replace it.
		this.relinkAt = -Infinity;
		this.relinking = false;
		this.cut = false;
		this.journal = new Journal();
	}

	get live() {
		return !!this.stats && this.stats.state === 'live';
	}

	// The viewers that said `behind` within BEHIND_HOLD_MS of `now`.
	behindNow(now = performance.now()) {
		return [...this.behind].filter(([, at]) => now - at < BEHIND_HOLD_MS).map(([id]) => id);
	}

	// Whether a screen's full layer goes out with stronger compression (engine/ladder.js's
	// `strong`). Switching starts the stepping down afresh: the rung it stepped down to was found
	// for the other codec's load.
	get strong() {
		return this.strongOn;
	}

	set strong(on) {
		const next = !this.voice && !!on;
		if (next === this.strongOn) return;
		this.strongOn = next;
		this.auto.reset();
	}

	// The members here, by id, on a stick that plays nothing larger than 1080p (`no_1440`).
	get sticks() {
		const here = this.env.here ? this.env.here() : null;
		return (this.env.no1440 ? this.env.no1440() : []).filter((id) => !here || here.includes(id));
	}

	// The most this share goes out at: the choice, or 1080p while nobody in the room makes the
	// picture smaller for a stick that is here (engine/size.js's `tight`). Until that is known, it
	// is a guess: whether anyone else here has a browser that could.
	get top() {
		const {sticks} = this;
		if (!sticks.length) return this.choice;
		const tight = this.stats && this.stats.quality ? this.stats.quality.tight : null;
		const list = (ids) => (ids ? ids() : []);
		const noAv1 = list(this.env.noAv1), noHevc = list(this.env.noHevc);
		const held = typeof tight === 'boolean' ? tight : !list(this.env.here).some((id) =>
			!sticks.includes(id) && !(noAv1.includes(id) && noHevc.includes(id)));
		return held ? fullHd(this.choice) : this.choice;
	}

	// The rung sent now: the most it goes out at, or below it while the share steps down.
	get rung() {
		return Math.max(this.top, this.auto.cap);
	}

	update(now) {
		const delta = this.tickedAt ? (now - this.tickedAt) / 1000 : 0;
		this.tickedAt = now;
		for (const [id, at] of this.behind) if (now - at >= BEHIND_HOLD_MS) this.behind.delete(id);
		if (this.link) {
			const quality = this.voice ? undefined
				: this.auto.tick(delta, this.top, this.stats);
			const options = {tree: !this.voice, quality, choice: this.top};
			if (!this.voice) options.strong = this.strong;
			if (!this.voice && this.env.noAv1) options.plain = this.env.noAv1();
			if (!this.voice && this.env.noHevc) options.noHevc = this.env.noHevc();
			if (!this.voice && this.env.no1440) {
				Object.assign(options, {no1440: this.env.no1440(), wish: this.choice});
			}
			if (!this.voice && this.env.here) options.here = this.env.here();
			if (!this.voice && this.env.screens) options.sharers = this.env.screens();
			this.stats = engine.tick(this.link, options);
			engine.mute(this.link, this.muted);
		}
		this.journal.note(now, Date.now(), {link: this.link, stats: this.stats});
		if (this.phase === NONE) {
			if (now < this.retryAt) return;
			if (!engine.supported) return this.refuse('unsupported');
			if (online(this.env) && this.env.requestTicket(this.env.me, this.kind, 'share')) {
				this.phase = REQUESTED;
				this.since = now;
			}
		} else if (this.phase === REQUESTED) {
			if (now - this.since > TICKET_TIMEOUT_MS) this.phase = NONE;
		} else if (this.phase === LINKED && this.stats) {
			if (this.stats.state === 'failed') {
				if (FATAL.includes(this.stats.error)) return this.refuse(this.stats.error);
				this.again(now, this.stats.error, FAILED_RETRY_MS);
			} else if (this.stats.state === 'ended') {
				// The relay let go (a server restart, a rejoin): share again shortly.
				this.again(now, '', RETRY_MS);
			} else if (this.stats.state === 'live') {
				this.trouble = '';
				const wait = this.relinking || this.stats.dialing ? TICKET_TIMEOUT_MS : RELINK_MS;
				if (!online(this.env)) this.cut = true;
				else if ((this.stats.lost || this.cut) && now - this.relinkAt >= wait
					&& this.env.requestTicket(this.env.me, this.kind, 'share')) {
					this.relinkAt = now;
					this.relinking = true;
				}
			}
		}
		if (!this.link) return;
		const keys = this.env.keysFor(this.kind, this.env.me);
		if (keys) {
			const stamp = `${this.link}|${keys.version}`;
			if (stamp !== this.keysFor) {
				engine.keys(this.link, keys.current, keys.list, keys.since, keys.cut);
				this.keysFor = stamp;
			}
		}
		for (const entry of engine.signals(this.link)) {
			this.env.signal(this.env.me, this.kind, entry.to, entry.signal, entry.payload);
		}
	}

	again(now, trouble, wait) {
		this.relinking = this.cut = false;
		this.drop();
		this.trouble = trouble;
		this.phase = NONE;
		this.retryAt = now + wait;
	}

	onTicket(ticket, reason) {
		// A ticket for a new relay socket (`relink`); one refused is asked for again while the
		// socket stays lost.
		if (this.phase === LINKED && this.relinking) {
			this.relinking = false;
			this.relinkAt = performance.now();
			if (ticket && this.link) {
				engine.relink(this.link, this.env.mediaUrl, ticket);
				this.cut = false;
			}
			return;
		}
		if (this.phase !== REQUESTED) return;
		if (!ticket) return this.again(performance.now(), reason || 'capacity', FAILED_RETRY_MS);
		this.link = engine.share(this.item, this.env.mediaUrl, ticket,
			{voice: this.voice, muted: this.muted, ladder: this.voice ? null : ladder(),
				strong: this.strong});
		this.stats = null;
		this.keysFor = '';
		this.phase = LINKED;
	}

	// A viewer's signal to this share. An ask it cannot answer is sent to the relay. A `behind`
	// is for the badge, not the engine.
	onSignal(from, kind, payload) {
		if (kind === 'behind') {
			if (!this.voice && this.link) this.behind.set(from, performance.now());
			return;
		}
		if (this.link && (!this.stats || open(this.stats))) {
			engine.inbound(this.link, from, kind, payload);
		} else if (kind === 'ask') {
			this.env.signal(this.env.me, this.kind, from, 'relay', {});
		}
	}

	refuse(reason) {
		this.drop();
		this.phase = REFUSED;
		this.error = reason;
	}

	drop() {
		if (this.link) engine.stop(this.link);
		this.link = 0;
		this.stats = null;
		this.behind.clear();
	}

	stop() {
		this.drop();
		this.phase = REFUSED;
	}
}

// Every stream of the room on this page. `env` is the room (room.js): {me, ice, mediaUrl,
// bandwidthSaver, requestTicket, signal, peerSignal, keysFor, repairKeys, waiting}.
export class Streams {
	constructor(env) {
		this.env = {...env, sharing: (sharer, kind) => this.on.has(streamKey(sharer, kind)),
			// The other members sharing a screen now, by id.
			screens: () => this.remote('screen').map((watcher) => watcher.sharer)};
		Object.defineProperties(this.env, {
			me: {get: () => env.me},
			ice: {get: () => env.ice},
			mediaUrl: {get: () => env.mediaUrl},
			bandwidthSaver: {get: () => !!env.bandwidthSaver},
		});
		// The streams the server says are shared now, and a watcher for each one seen.
		this.on = new Set();
		this.watchers = new Map();
		this.shares = new Map();
	}

	// The watcher for `sharer`'s `kind` stream, made on first use so the person's choices for
	// a stream outlive its links.
	watcher(sharer, kind) {
		const key = streamKey(sharer, kind);
		let watcher = this.watchers.get(key);
		if (!watcher) {
			watcher = new Watcher(this.env, sharer, kind);
			if (this.env.made) this.env.made(watcher);
			this.watchers.set(key, watcher);
		}
		return watcher;
	}

	// The server's list of shared streams, from a welcome, which also says who this page is:
	// the connections it shares with the other members are told.
	reset(list) {
		if (engine.peers.myId() !== this.env.me) engine.check.reset();
		engine.peers.configure({me: this.env.me, ice: this.env.ice,
			send: (to, signal, payload) => this.env.peerSignal(to, signal, payload),
			incoming: (from, label, channel) => this.attach(from, label, channel)});
		this.on = new Set();
		for (const {sharer, kind} of list) this.announce(sharer, kind, true);
	}

	// A channel member `from` opened on the connection it shares with this page, named for the
	// stream it carries: this page's share of it, or its watch, which passes it on. A label with
	// the engine's `soundLabel` after it is that stream's sound lane, and one with
	// `picturesLabel` after it its picture lane. One labelled `screensLabel` alone is another
	// sharer's page, to plan both screens with this page's own. False when nothing expects it.
	attach(from, label, channel) {
		const name = String(label);
		if (name === engine.screensLabel) {
			const mine = this.shares.get('screen');
			return !!mine && !!mine.link && engine.attachScreens(mine.link, from, channel);
		}
		if (name === engine.uploadLabel) return engine.check.answer(channel, from);
		const lane = [[engine.soundLabel, engine.attachSound],
			[engine.picturesLabel, engine.attachPictures]].find(([end]) => name.endsWith(end));
		const key = lane ? name.slice(0, -lane[0].length) : name;
		const [sharer, kind] = key.split(':');
		const mine = Number(sharer) === this.env.me;
		const held = mine ? this.shares.get(kind) : this.watchers.get(key);
		return !!held && !!held.link && (mine || held.direct)
			&& (lane ? lane[1] : engine.attach)(held.link, from, channel);
	}

	announce(sharer, kind, on) {
		const key = streamKey(sharer, kind);
		if (on) this.on.add(key);
		else this.on.delete(key);
		if (!on || sharer === this.env.me) return;
		this.watcher(sharer, kind);
		// Derived now, the stream's keys are ready when its watch starts on the next tick.
		this.env.keysFor(kind, sharer);
	}

	// A member left for good: its streams and the choices made for them go, and the connection
	// shared with it.
	memberLeft(id) {
		engine.peers.drop(id);
		for (const [key, watcher] of [...this.watchers]) {
			if (watcher.sharer !== id) continue;
			watcher.forget();
			this.watchers.delete(key);
			this.on.delete(key);
		}
	}

	// Every stream others share now, in the order they joined and started.
	remote(kind) {
		return [...this.watchers.values()].filter((watcher) => watcher.kind === kind
			&& this.on.has(streamKey(watcher.sharer, watcher.kind)));
	}

	share(kind, item, options) {
		this.unshare(kind);
		const share = new Share(this.env, kind, item, options || {quality: DEFAULT});
		this.shares.set(kind, share);
		return share;
	}

	unshare(kind) {
		const share = this.shares.get(kind);
		if (share) share.stop();
		this.shares.delete(kind);
	}

	onTicket(message) {
		const {sharer, kind, role, ticket, reason} = message;
		if (role === 'share') {
			const share = this.shares.get(kind);
			if (share && sharer === this.env.me) share.onTicket(ticket || '', reason || '');
			return;
		}
		const watcher = this.watchers.get(streamKey(sharer, kind));
		if (watcher) watcher.onTicket(ticket || '', reason || '');
	}

	// A `media_signal` from the server, as the engine's {signal, payload}.
	onSignal(message) {
		const {sharer, kind, from, signal} = message;
		const payload = message.via ? {via: message.via} : message.blind ? {blind: true} : {};
		if (sharer === this.env.me) {
			const share = this.shares.get(kind);
			if (share) share.onSignal(from, signal, payload);
			else if (signal === 'ask') this.env.signal(sharer, kind, from, 'relay', {});
			return;
		}
		const watcher = this.watchers.get(streamKey(sharer, kind));
		if (watcher) watcher.onSignal(from, signal, payload);
		else if (signal === 'ask') this.env.signal(sharer, kind, from, 'relay', {});
	}

	// A `peer_signal` from the server: the handshake of a connection shared with `from`.
	onPeerSignal(message) {
		const {from, signal, session} = message;
		const payload = {session, ...(message.description || message.candidate || {})};
		engine.peers.inbound(from, signal, payload);
	}

	// Finds out what this page's uplink carries before anyone's picture depends on it
	// (engine/upload-check.js), where that is due: with whoever is here as the picker for a screen
	// opens (`share`) and while a screen is shared, or while one is watched, when others may be put
	// under this page. A watch checks with its source first, whom it is connected to, or with its
	// sharer where it comes through the relay, and tells the sharers. With no screen in the room a
	// page checks with someone it is connected to already, as by a voice: it then knows before
	// there is one, and opens no connection for it.
	checkUplink(share = false) {
		if (!engine.check.due(share)) return;
		const mine = this.shares.get('screen'), here = this.env.here();
		if (share || (mine && mine.link)) return void engine.check.start(here);
		if (this.env.bandwidthSaver) return;
		const screens = this.remote('screen');
		if (!screens.length) {
			const near = new Set(engine.peers.connected());
			return void engine.check.start(here.filter((id) => near.has(id)));
		}
		const watched = screens.filter((one) => one.stats && one.stats.state === 'live'
			&& !one.stats.orphan);
		if (!watched.length) return;
		const sources = watched.map((one) => (one.direct && one.peer) || one.sharer);
		engine.check.start([...sources, ...here], watched.map((one) => one.sharer));
	}

	tick(now) {
		engine.peers.tick();
		this.checkUplink();
		engine.check.tick();
		for (const share of this.shares.values()) share.update(now);
		for (const watcher of this.watchers.values()) watcher.update(now);
	}

	// Draws every watch's due picture; call once a display frame. A screen in a window of its
	// own is drawn from that window's frames instead (ui/popouts.js).
	show() {
		for (const watcher of this.watchers.values()) if (!watcher.view) watcher.show();
	}

	// Ends everything, as when the member leaves or joins again as someone new.
	stop() {
		for (const kind of [...this.shares.keys()]) this.unshare(kind);
		for (const watcher of this.watchers.values()) watcher.forget();
		this.watchers.clear();
		this.on.clear();
		engine.peers.reset();
	}
}
