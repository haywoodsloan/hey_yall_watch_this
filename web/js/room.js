// One membership of one room: the signaling socket, the roster, the room's keys, the streams
// shared and watched, who each member is (`cards`), the room's messages (`chat`), and the marks on
// shared screens (`marks`). The pages in ui/ read it and call it; it calls `onChange` when what they show may have changed,
// `onNotice` with something to tell the person, `onChime` with a sound to play (chimes.js), and
// `onClosed` when the membership is over.
//
// What this person set for someone's screen or microphone (a watch's `level`, `muted`, and
// `videoOff`) is remembered by that someone's person ID (person-prefs.js), and applied to a
// watch as soon as both the watch and its sharer's card are here.

import {captureMic, captureScreen} from './capture.js';
import {Cards, serial} from './cards.js';
import {Chat, noExtras} from './chat.js';
import {ChatStore} from './chat-store.js';
import {Chimes} from './chimes.js';
import {comfort, tryAgain} from './comfort.js';
import {MEDIA_URL, SIGNAL_URL} from './config.js';
import {OPEN_KEX, newIdentity, passwordKeys} from './crypto/keys.js';
import {loadPerson} from './crypto/person.js';
import {Marks} from './marks.js';
// For its side effect too: the speakers remembered in Settings play the room from the start.
import './devices.js';
import {Duck} from './duck.js';
import {audioContext, duck, loudness, resumeAudio} from './engine/audio.js';
import {ADVANCED_SAY, loadAdvanced} from './engine/deepfilter.js';
import {canDenoise} from './engine/denoise.js';
import {GATE_FAILED} from './engine/mic-chain.js';
import {engine} from './engine/index.js';
import {focusMode} from './focus.js';
import {HandToasts} from './hand.js';
import {RUNGS, codecName} from './engine/ladder.js';
import {micWasOn, rememberMic} from './mic-memory.js';
import {namesYou} from './name-match.js';
import {noSignals} from './pad.js';
import {ASKED, PollSync} from './poll-sync.js';
import {HERE, cleanStatus, noteText, recallPrivate, recallStatus, rememberStatus} from './status.js';
import {StatusNote} from './status-note.js';
import {MutedTalk} from './muted-talk.js';
import {answerWords, ownerWords} from './report-words.js';
import {CHILD, RULES, Reports} from './reports.js';
import {VoiceCleanup, plan} from './voice-cleanup.js';
import {VoicePlaces} from './voice-places.js';
import {
	CHAT_ERRORS, ERROR_TEXT, KICKED, KICK_ERRORS, MARK_ERRORS, OWNER_ERRORS, RENAME_ERRORS,
	cleanName,
} from './net/protocol.js';
import {Signaling} from './net/signaling.js';
import {PersonPrefs} from './person-prefs.js';
import {HANDOVER_MS, RoomKeys, sameBytes} from './room-keys.js';
import {hushed, silence} from './self-check.js';
import {browserName, reportText, shareLines, watchLines} from './report.js';
import {keepSeat, seatIn, seatTaken} from './seat-memory.js';
import {settings, strongOn} from './settings.js';
import {Streams, streamKey} from './streams.js';
import {onTv} from './tv.js';

// What a returning owner sends again, or an answer that does not fit, goes at most this often.
const AGAIN_MS = 5000;
// With a server from before `again`: after a resume's welcome, messages that come this soon
// are its replay of the room's last ones, which make no sound.
const REPLAY_MS = 1000;
// How many ticks pass between looks at what this person changed on a watch (twice a second).
const PREFS_TICKS = 10;
const SHARE_TROUBLE = {
	unsupported: 'This browser cannot share here. Chrome or Edge on a computer works best.',
	codec: 'This browser could not encode the stream.',
	capacity: 'The server has no room for another stream right now. Trying again.',
};
// Said when this person talks with their microphone off (muted-talk.js), and for how long (ms).
export const MUTED_TALK = 'Your mic is off, so nobody can hear you.';
const MUTED_TALK_MS = 8000;
// How long what a report came to stays, for the person who made it and for the owner (ms).
const REPORT_SHOWN_MS = 15000;

export class Room {
	constructor() {
		this.net = new Signaling(SIGNAL_URL);
		this.keys = null;
		this.streams = null;
		this.identity = null;
		// This browser's person (crypto/person.js), who is who, and the room's messages: all
		// made in `join`.
		this.person = null;
		this.cards = null;
		this.chat = null;
		// Catching up on the polls in it.
		this.sync = null;
		this.marks = null;
		// Who this person reported to the room's owner, and who was reported to this person
		// (reports.js).
		this.reports = new Reports({
			owner: () => this.owner,
			has: (id) => this.members.has(id),
			name: (id) => this.nameOf(id),
			send: (to, fields) => this.cards.tell(to, fields)});
		this.reports.onAnswer = (id, heard) => this.reportAnswered(id, heard);
		this.store = new ChatStore();
		this.prefs = new PersonPrefs();
		// watch -> {person, level, muted, off}: what was last applied to it or saved for it.
		this.applied = new WeakMap();
		this.ticks = 0;
		// Whether the next welcome is of the room this page asked to create.
		this.creating = false;
		this.code = '';
		this.me = 0;
		this.owner = 0;
		// Whether this server lets the owner hand the room on (`setOwner`), and whether it has
		// been asked to and not answered yet.
		this.handsOver = false;
		this.handing = false;
		// Whether this server lets the owner kick someone (`kick`).
		this.kicks = false;
		// Whether this person wants to hear nothing of member `id` (a TV's block, ui/tv-people.js):
		// a notice that names one of them is not given.
		this.muted = () => false;
		// On a TV, called with each watch as it is made, to mark the ones left out there
		// (`Watcher.aside`) before anything of them shows or sounds (ui/tv-view.js).
		this.onWatcher = null;
		// Whether this server takes pasted pictures, and marks the messages it sends again.
		this.pictures = false;
		this.locked = false;
		this.ice = [];
		this.mediaUrl = MEDIA_URL;
		this.maxMembers = 0;
		// id -> {id, name, pub, away, no_av1, no_hevc, no_1440, tv}
		this.members = new Map();
		this.connection = 'idle';
		// For the connection report: when this page was first in the room (performance.now()),
		// and how many times its room connection went down since.
		this.since = null;
		this.drops = 0;
		this.wasConnected = false;
		// kind -> the capture being shared.
		this.captures = new Map();
		// The era (room-keys.js) the cards last said.
		this.era = '';
		// What this page sends about the password by itself. `ownedAtDrop` is whether the room
		// was this page's when its socket dropped, null once the steps that follow a resume are
		// done; `redo` when those steps are due, {boxes, password}; `unanswered` is {locked}
		// from the last `set_password`, until the server's `room` fits it; `again` when one
		// that did not fit goes out again.
		this.ownedAtDrop = null;
		this.redo = null;
		this.unanswered = null;
		this.again = 0;
		// Whether the room became this page's and it has yet to see that the server asks joiners
		// for its password.
		this.inherited = false;
		this.boxesSentAt = -Infinity;
		this.passwordSentAt = -Infinity;
		// The microphone while it is off: still open, sending nothing, so the page hears when
		// this person talks into it anyway (`micOff`). Null while it is on or closed.
		this.heldMic = null;
		// The one of those the self-check opened, to be closed when it has recorded (`lendMic`),
		// the opening of it under way, and whether `startMic` is waiting to take it.
		this.lent = null;
		this.lending = null;
		this.claiming = false;
		this.mutedTalk = new MutedTalk();
		this.talking = new Duck();
		// Where each friend's voice sits while voices are spread, and whose card has been asked
		// for a remembered place (member id -> person).
		this.places = new VoicePlaces();
		this.placed = new Map();
		// Friends' own cleanup settings (voice-cleanup.js), by member id.
		this.cleanup = new VoiceCleanup();
		// Which joins and screens make a sound (chimes.js).
		this.chimes = new Chimes();
		// The status waiting to be posted as a note, what the owner was told of raised hands,
		// and the `kex` the cards last knew.
		this.statusNote = new StatusNote();
		this.handToasts = new HandToasts();
		this.kexSeen = '';
		this.leftPending = false;
		this.rebuilding = false;
		this.joinedPending = [];
		this.rosterAt = 0;
		// Members who asked for keys while this owner waits for its stand-in's.
		this.asking = new Set();
		this.told = new Map();
		// The name asked of the server and not yet answered; null when none is.
		this.renaming = null;
		// Whether this browser can encode stronger compression (true until it is found not to),
		// and whether the computer's GPU does the encoding, which is what turns it on for someone
		// who has not chosen. Both are asked once, and a screen shared meanwhile follows the
		// answer. The shares already told that it broke.
		this.strongAvailable = true;
		this.strongHard = false;
		this.strongTold = new WeakSet();
		// The shares whose person has been told, by a toast or a badge, that a viewer cannot play
		// their codec.
		this.plainTold = new WeakSet();
		Promise.all([engine.strongSupported(), engine.strongHardware()]).then(([able, gpu]) => {
			this.strongAvailable = able;
			this.strongHard = able && gpu;
			const share = this.streams && this.streams.shares.get('screen');
			if (share) share.strong = this.strongWanted();
			// The quality menu says which, once known.
			this.onChange();
		});
		this.onChange = () => {};
		this.onNotice = () => {};
		// Someone else joined ('join'), started sharing a screen ('screen'), or wrote ('chat'):
		// a sound to play.
		this.onChime = () => {};
		// Until when (performance.now) messages arriving are the server's replay after a resume.
		this.replayUntil = 0;
		this.onClosed = () => {};
		// Whether the sharer's H.264 badge has a place on this person's screen now (the view's
		// to say): it says all the toast would.
		this.badgeInSight = () => false;
		// The server gave this person a name other than the one they had (`name`), or did not
		// take the one asked for (`reason`, of protocol.RENAME_ERRORS).
		this.onNamed = () => {};
		this.onRenameRefused = () => {};
	}

	// Creates a room (no `room`) or joins one. Resolves once in; rejects with an Error whose
	// message is a reason from protocol.ERROR_TEXT.
	async join({name, room, password}) {
		this.identity = await newIdentity();
		this.person = await loadPerson();
		const secret = room && password ? await passwordKeys(password, room) : null;
		const hello = {name, pub: this.identity.pub};
		if (room) hello.room = room;
		if (secret) hello.auth = secret.auth;
		// A reload back into this room names the place the page before held, which goes at once
		// (seat-memory.js).
		const replaces = room ? seatIn(room) : '';
		if (replaces) hello.replaces = replaces;
		// The roster tells a sharer who cannot play AV1, or HEVC (`plainFor`,
		// ui/plain-badge.js).
		if (!await engine.decodesStrong()) hello.noAv1 = true;
		if (!await engine.decodesHevc()) hello.noHevc = true;
		// And who plays nothing larger than 1080p, a stick in the TV app alone (`no1440`).
		if (engine.no1440) hello.no1440 = true;
		// A TV only watches, so nobody makes it the room's owner (ui/tv-view.js, ui/people.js).
		if (onTv) hello.tv = true;
		this.keys = new RoomKeys(this.identity, (message) => this.net.send(message));
		this.keys.onCut = () => engine.dropKeys(this.keys.cut);
		this.keys.onWaiting = (waiting) => this.waitingChanged(waiting);
		// A refusal (the error below) lets the next request for keys try again.
		this.keys.onHeir = (member) => this.setOwner(member.id);
		const self = this;
		this.streams = new Streams({
			get me() { return self.me; },
			made: (watcher) => {
				if (this.onWatcher) this.onWatcher(watcher);
			},
			get ice() { return self.ice; },
			get mediaUrl() { return self.mediaUrl; },
			// Whether every watch of this page is an end of the relay tree, read each tick. A
			// TV's always is: a stick has its hands full with playing the picture, and it's often on
			// the far end of a weak Wi-Fi.
			get bandwidthSaver() { return settings.get('bandwidthSaver') || onTv; },
			// The members here whose browsers cannot play AV1 (their join said `no_av1`), and
			// those that cannot play HEVC (`no_hevc`), by id: a screen share places them where
			// another viewer converts it for them.
			noAv1: () => this.others().filter((member) => !member.away && member.no_av1)
				.map((member) => member.id),
			noHevc: () => this.others().filter((member) => !member.away && member.no_hevc)
				.map((member) => member.id),
			// Those who play nothing larger than 1080p (`no_1440`), a viewer makes the picture smaller
			// for, or a screen goes out at that.
			no1440: () => this.others().filter((member) => member.no_1440).map((member) => member.id),
			// The members here, by id: a screen share waits for a converter only while it is
			// in the room (engine/cover.js's SPARE_MS). `away` is the server's word for a member
			// whose connection it holds open for a while, not a hidden page.
			here: () => this.others().filter((member) => !member.away).map((member) => member.id),
			// Whether the room's connection is up: what the streams send meanwhile goes nowhere.
			// Nor does what is sent to a member the server holds away (its connection dropped).
			online: () => this.net.connected,
			away: (id) => {
				const member = this.members.get(id);
				return !!member && !!member.away;
			},
			requestTicket: (sharer, kind, role) =>
				this.net.send({type: 'media_ticket', sharer, kind, role}),
			signal: (sharer, kind, to, signal, payload) =>
				this.signal(sharer, kind, to, signal, payload),
			peerSignal: (to, signal, payload) => this.peerSignal(to, signal, payload),
			keysFor: (kind, sharer) => this.keys.keysFor(kind, sharer),
			waiting: () => !!this.keys.waiting,
			repairKeys: (now, sharer) =>
				this.keys.repair(now, this.others(), this.cards.lacksProof(sharer)),
		});
		// One queue seals and opens cards and messages, so a card leaves before a message
		// written after it, and one that arrives is read before the messages behind it.
		const queue = serial();
		this.cards = new Cards({person: this.person, queue,
			get identity() { return self.identity; },
			get kex() { return self.keys.kex; },
			get owner() { return self.owner; },
			get connected() { return self.net.connected; },
			get era() { return self.keys.waiting ? '' : self.keys.era; },
			get removed() { return self.keys.removed; },
			get waiting() { return !!self.keys.waiting; },
			send: (message) => this.net.send(message)});
		this.cards.onChange = (id, person) => this.personKnown(id, person);
		this.cards.onStatus = () => this.onChange();
		this.cards.onReport = (from, about, why) => this.reportReceived(from, about, why);
		this.cards.onHeard = (from, about, why) => this.reports.heard(from, about, why);
		this.cards.onHand = () => this.onChange();
		this.cards.onRaise = (id, at) => this.raised(id, at);
		this.cards.onLowered = (id) => this.onNotice(`${this.nameOf(id)} lowered your hand.`);
		this.cards.onTopic = () => {
			this.nameTopic();
			this.onChange();
		};
		this.chat = new Chat({person: this.person, keys: this.keys, store: this.store, queue,
			get me() { return self.me; },
			get connected() { return self.net.connected; },
			send: (message) => this.net.send(message),
			member: (id) => this.members.get(id),
			members: () => [...this.members.values()],
			personOf: (id) => this.cards.personOf(id),
			get pictures() { return self.pictures; },
			get catchingUp() { return self.sync.catchingUp(Date.now()); },
			held: (poll) => this.sync.held(poll, Date.now())});
		this.sync = new PollSync({
			isCreator: (member, poll) => {
				const message = this.chat.pollOf(poll);
				return !!message && this.chat.whoOf(member) === message.who;
			},
			has: (poll) => !!this.chat.pollOf(poll),
			mine: (poll) => this.chat.mine(this.chat.pollOf(poll)),
			closed: (poll) => this.chat.pollOf(poll).poll.closed});
		this.cards.askPolls = (member) => this.sync.ask(member, Date.now());
		this.cards.pollAnswer = (poll) => this.chat.answerBox(poll);
		this.cards.onAskPolls = (member, polls) => this.sync.asked(member, polls, Date.now());
		this.cards.onPollAnswer = (member, value) => this.chat.answered(member, value,
			(poll, closed) => this.sync.answer(member, poll, closed, Date.now()));
		this.marks = new Marks({keys: this.keys,
			get me() { return self.me; },
			get code() { return self.code; },
			get owner() { return self.owner; },
			get connected() { return self.net.connected; },
			get storage() { return localStorage; },
			send: (message) => this.net.send(message),
			member: (id) => this.members.get(id),
			members: () => [...this.members.values()]});
		this.keys.onAnswer = (isNew) => this.marks.keyAnswered(isNew);
		this.keys.onChange = () => {
			this.chat.keysChanged();
			this.marks.keysChanged();
			if (this.keys.era !== this.era) {
				this.era = this.keys.era;
				this.cards.eraChanged(performance.now(), false);
			}
			const kex = String(this.keys.kex);
			if (kex === this.kexSeen) return;
			this.kexSeen = kex;
			this.cards.kexChanged();
		};
		this.chat.onHeard = (message) => {
			if (settings.get('chatSound')) {
				this.chimeFor('chat', '', true, this.namesMe(message));
			}
		};
		this.net.onMessage = (message) => this.receive(message);
		this.net.onState = (state, why) => this.netState(state, why);
		this.connection = 'joining';
		this.creating = !room;
		let welcome;
		try {
			welcome = await this.net.open(hello);
		} catch (e) {
			// The room is gone, so nothing can come back to it: what was kept for it goes.
			if (room && e.message === 'room_not_found') this.store.forget(room);
			throw e;
		}
		seatTaken();
		this.welcomed(welcome, secret ? secret.kex : null);
		if (!room && password) await this.setPassword(password);
		return welcome;
	}

	get isOwner() {
		return this.me !== 0 && this.owner === this.me;
	}

	// Whether this person can make someone else the owner now (`setOwner`).
	get canHandOver() {
		return this.isOwner && this.handsOver && !this.handing && this.connection === 'open';
	}

	// Whether this person can kick someone from the room now (`kick`).
	get canKick() {
		return this.isOwner && this.kicks && !this.handing && this.connection === 'open';
	}

	// Whether this page's own screen goes out as H.264 instead of its stronger codec now,
	// because someone watching needs it (engine/quality.js): the sharer's badge
	// (ui/plain-badge.js).
	get plainSent() {
		const screen = this.streams.shares.get('screen');
		return !!(screen && screen.stats && screen.stats.quality.plain);
	}

	// The stronger codec this page's screen would go out in but for that viewer, as people know
	// it: 'HEVC' where this computer's is that (engine/quality.js's `instead`), else 'AV1'.
	get plainCodec() {
		const screen = this.streams && this.streams.shares.get('screen');
		return codecName(screen && screen.stats && screen.stats.quality.instead) || 'AV1';
	}

	// Whether a member's browser cannot play that codec, as its join said (`no_hevc`,
	// `no_av1`).
	cannotPlay(member) {
		return !!(this.plainCodec === 'HEVC' ? member.no_hevc : member.no_av1);
	}

	// The ids of the viewers another viewer's computer converts this page's screen for (the
	// share's `covered`, engine/cover.js): they are not why it goes out in H.264.
	get covered() {
		const screen = this.streams && this.streams.shares.get('screen');
		const quality = screen && screen.stats && screen.stats.quality;
		return (quality && quality.covered) || [];
	}

	// The names of the other members here whose browsers cannot play this page's stronger
	// codec, in roster order, leaving out those `covered`: whom the badge's note names.
	get plainFor() {
		const covered = this.covered;
		return this.others().filter((member) => !member.away && this.cannotPlay(member)
			&& !covered.includes(member.id)).map((member) => member.name);
	}

	// The names of the other members here whose computers said lately that they cannot keep up
	// with that codec (a screen share's `behind`, streams.js), in roster order, leaving out
	// those `plainFor` names and those `covered`: the badge's note names them apart.
	get behindFor() {
		const screen = this.streams && this.streams.shares.get('screen');
		if (!screen) return [];
		const behind = screen.behindNow(), covered = this.covered;
		return this.others().filter((member) => !member.away && !this.cannotPlay(member)
			&& behind.includes(member.id) && !covered.includes(member.id))
			.map((member) => member.name);
	}

	// The names of the members whose TV plays nothing larger than 1080p, while this page's
	// screen goes out at that for them instead of the 1440p chosen here (`Share.top`): nobody here
	// makes it smaller for them alone.
	get heldFor() {
		const screen = this.streams && this.streams.shares.get('screen');
		if (!screen || screen.top === screen.choice) return [];
		return screen.sticks.map((id) => this.nameOf(id));
	}

	others() {
		return [...this.members.values()].filter((member) => member.id !== this.me);
	}

	nameOf(id) {
		const member = this.members.get(id);
		return member ? member.name : 'Someone';
	}

	// Member `id`'s status (status.js), Here while none is known: this person's own, or what the
	// member's card says.
	statusOf(id) {
		if (!this.cards) return HERE;
		return id === this.me ? this.cards.status : this.cards.statusOf(id);
	}

	// This person sets their status, picked from the list ('pick') or typed as a command
	// ('command'): the room's cards say it, a reload keeps it, and once it stays a while a chat
	// note says so, unless they pick with notes off.
	setStatus(status, source = 'pick') {
		status = cleanStatus(status);
		const was = this.cards.status;
		if (status === was) return;
		this.cards.setStatus(status);
		rememberStatus(this.code, status, this.cards.statusPrivate);
		if (!noSignals()) {
			this.statusNote.change(was, status, performance.now(),
				source === 'command' || settings.get('statusNotes'));
		}
		this.onChange();
	}

	// Whether this person's hand is up.
	get handUp() {
		return !!(this.cards && this.cards.hand);
	}

	// The speaker queue: [{id, n, at}], longest wait first.
	queue() {
		return this.cards ? this.cards.queueOf() : [];
	}

	raiseHand() {
		this.cards.raiseHand();
		this.onChange();
	}

	// Lowers member `id`'s hand: this person's own, or anyone's for the owner.
	lowerHand(id) {
		if (id === this.me) this.cards.lowerOwn();
		else if (this.canLower) this.cards.lowerHand(id);
		this.onChange();
	}

	// Whether this person can lower others' hands now.
	get canLower() {
		return this.isOwner && this.connection === 'open';
	}

	// A member raised their hand: the owner is told.
	raised(id, at) {
		if (this.isOwner && this.handToasts.due(id, at, performance.now())) {
			this.news(`\u270b ${this.nameOf(id)} raised a hand \u00b7 only the owner sees this`,
				[id]);
		}
	}

	// The topic this page holds ({rev, by, name, text}), or null.
	get topic() {
		return this.cards ? this.cards.topic : null;
	}

	saveTopic(text) {
		const changed = this.cards.saveTopic(text, this.nameOf(this.me));
		if (changed) this.onChange();
		return changed;
	}

	// The topic's writer goes by the name they have now, and keeps the last one once gone.
	nameTopic() {
		const member = this.topic && this.members.get(this.topic.by);
		if (member) this.cards.renamed(member.id, member.name);
	}

	// Whether member `id` shares `kind` now: what this page captures, or what the server says
	// of the others.
	sharing(id, kind) {
		if (id === this.me) return this.captures.has(kind);
		return !!this.streams && this.streams.on.has(streamKey(id, kind));
	}

	// How loud member `id`'s microphone is now: its RMS, 0 to 1 of full scale. This page's own
	// counts while its share is live, which is while the room is sent it; anyone else's as it
	// arrives here, before this person's volume for it. 0 for a microphone that is off, and for
	// one this person muted, which is not received.
	loudness(id) {
		if (!this.streams) return 0;
		if (id !== this.me) {
			const watcher = this.streams.watchers.get(streamKey(id, 'mic'));
			return watcher ? watcher.loudness : 0;
		}
		const capture = this.captures.get('mic'), share = this.streams.shares.get('mic');
		return capture && share && share.live ? loudness(capture.gauge) : 0;
	}

	// The link that invites someone to this room. One to a room with a password says so.
	get link() {
		const dash = this.keys && (this.hasPassword || this.keys.waiting) ? '-' : '';
		return `${location.origin}${location.pathname}#${dash}${this.code}`;
	}

	netState(state, why) {
		if (state === 'closed') {
			if (why === 'room_not_found' && this.code) this.store.forget(this.code);
			// As for someone who left: a microphone is off when they come back.
			if (why === KICKED) rememberMic('');
			this.connection = 'closed';
			this.shutdown();
			this.onClosed(why);
			return;
		}
		if (state === 'reconnecting' && this.ownedAtDrop === null) this.ownedAtDrop = this.isOwner;
		this.connection = state;
		// `heardAt` is on performance.now's clock, and a poll's times on Date.now's.
		if (state !== 'open' && this.chat) {
			this.chat.dropped(Date.now() - (performance.now() - this.net.heardAt));
		}
		this.onChange();
	}

	// A welcome: the first, a resume of this member's place, or a fresh start as a new member
	// after the place was lost.
	welcomed(welcome, kex) {
		const resumed = !!welcome.resumed && welcome.id === this.me && this.code === welcome.room;
		const before = new Set(this.members.keys()), old = this.members, owned = this.isOwner;
		const was = this.owner;
		this.code = welcome.room;
		this.me = welcome.id;
		this.owner = welcome.owner;
		if (this.owner !== this.me) this.inherited = false;
		else if (was && was !== this.me) this.inherited = true;
		this.handsOver = welcome.set_owner === true;
		this.kicks = welcome.kick === true;
		this.pictures = welcome.pictures === true && !noExtras();
		this.handing = false;
		this.locked = !!welcome.locked;
		this.ice = Array.isArray(welcome.ice) ? welcome.ice : [];
		this.maxMembers = welcome.max_members || 0;
		this.members = new Map(welcome.members.map((member) => [member.id, {...member}]));
		this.connection = 'open';
		if (!resumed) {
			// A new member: nothing shared or watched under the old id carries over, but what
			// this page captures is shared again.
			// The page draws no stage until the new list of streams is in (`ui/room-view.js`), so
			// that a screen in a window of its own stays there.
			this.rebuilding = true;
			this.places.clear();
			this.placed.clear();
			this.cleanup.clear();
			this.talking.reset();
			this.streams.stop();
			this.sync.reset();
			this.forgetPassword();
			this.keys.begin(this.code, this.me, this.owner, kex || (before.size ? this.keys.kex : null));
			this.cards.begin(this.code, this.me);
			this.reports.begin(this.me);
			// A reload into this room keeps what this person said they were doing.
			this.cards.status = recallStatus(this.code);
			this.handToasts.begin(performance.now());
			this.cards.statusPrivate = recallPrivate(this.code);
			this.chat.begin(this.code, this.creating);
			this.creating = false;
			this.streams.reset(welcome.streams || []);
			this.rebuilding = false;
			this.asking.clear();
			this.marks.welcomed(welcome, resumed);
			for (const [kind, capture] of this.captures) this.shareCapture(kind, capture);
			this.leftPending = false;
			this.joinedPending = [];
			this.syncKeys(this.others(), false);
		} else {
			if (this.isOwner && !owned) this.handToasts.begin(performance.now());
			const gone = [...before].filter((id) => !this.members.has(id));
			for (const id of gone) {
				this.streams.memberLeft(id);
				this.chat.left(old.get(id));
				this.reports.left(id);
			}
			this.places.keep(this.members.keys());
			this.cleanup.keep(this.members.keys());
			for (const id of gone) this.placed.delete(id);
			this.streams.reset(welcome.streams || []);
			this.marks.welcomed(welcome, resumed);
			this.joinedPending.push(...this.others().filter((member) => !before.has(member.id)));
			// The server sends the room's last messages again right behind this welcome.
			this.replayUntil = performance.now() + REPLAY_MS;
			if (gone.length) this.leftPending = true;
			if (this.owner === this.me) this.ownerBack();
		}
		if (resumed && this.owner !== this.me) {
			// Someone else owns the room now: their word is followed at once, and they are asked
			// for the keys, since the password may have changed while this page was away.
			this.rosterAt = 0;
			this.forgetPassword();
			this.syncKeys([], false);
			this.net.send({type: 'key_request'});
		}
		// Cards go to everyone here, who may have missed this page's, and messages still
		// waiting for their echo go again. The cards ask about the newest polls here.
		const others = this.others();
		this.sync.welcomed(Date.now(), {polls: noExtras() ? [] : this.chat.askable(ASKED),
			present: others.filter((member) => !member.away).map((member) => member.id),
			away: others.filter((member) => member.away).map((member) => member.id)});
		this.cards.welcomed(others, resumed);
		this.nameTopic();
		this.chat.welcomed();
		this.applyPrefs();
		// The roster's name for this person is the one that counts. A rename asked for as the
		// socket dropped may not have reached the server: one that did not is asked again.
		const me = this.members.get(this.me);
		if (me && me.name !== this.net.hello.name) this.named(me.name);
		if (me && this.renaming && this.renaming !== me.name) {
			this.net.send({type: 'rename', name: this.renaming});
		} else {
			this.renaming = null;
		}
		this.onChange();
	}

	// This page took its place back as the room's owner.
	ownerBack() {
		const now = performance.now();
		this.keys.resumed();
		// Whoever stood in as owner hands the secrets back first.
		this.rosterAt = now + HANDOVER_MS;
		// What an owner sent just before its socket dropped may never have arrived. A page that
		// only became the owner while it was away sends nothing again.
		if (!this.ownedAtDrop) {
			this.ownedAtDrop = null;
			return;
		}
		this.redo = {boxes: Math.max(this.rosterAt, this.boxesSentAt + AGAIN_MS),
			password: Math.max(now + HANDOVER_MS + AGAIN_MS, this.passwordSentAt + AGAIN_MS)};
	}

	// Nothing about the password is left to send: another is the owner, or this page waits.
	forgetPassword() {
		this.ownedAtDrop = null;
		this.redo = null;
		this.unanswered = null;
		this.again = 0;
	}

	// A new owner whose page has a password, where the server says the room has none, as after
	// a removal and an old link: once its first seconds are over, it has the server ask for it.
	assertPassword(now) {
		const returning = this.keys.returning;
		if (!this.inherited || !returning || now < returning.until || this.ownedAtDrop !== null
			|| !this.keys.ready || this.unanswered) return;
		this.inherited = false;
		if (!this.locked && this.hasPassword) this.sendPassword(this.currentAuth());
	}

	get hasPassword() {
		return !sameBytes(this.keys.kex, OPEN_KEX);
	}

	// What is due of a returning owner's steps, and of an answer that did not fit.
	sendAgain(now) {
		const redo = this.redo;
		if (redo && redo.boxes && now >= redo.boxes) {
			redo.boxes = 0;
			this.boxesSentAt = now;
			// Behind the boxes that came meanwhile, which may make this page wait.
			this.keys.queue(() => {
				if (!this.isOwner || this.keys.waiting) return;
				const removing = this.unanswered && !this.unanswered.locked;
				if (this.locked && !this.hasPassword && !removing) this.keys.wait(this.others());
				else this.keys.resend(this.others());
			});
		} else if (redo && !redo.boxes && now >= redo.password) {
			this.redo = null;
			this.ownedAtDrop = null;
			const removing = this.unanswered && !this.unanswered.locked;
			if (this.hasPassword || removing) this.sendPassword(this.currentAuth());
		}
		if (this.again && now >= this.again) {
			this.again = 0;
			if (this.unanswered) this.sendPassword(this.currentAuth());
		}
	}

	// What the server should ask a joiner for: the password this page uses, or none.
	currentAuth() {
		return this.hasPassword ? this.net.hello.auth || '' : null;
	}

	// The server's `room`, which answers a `set_password` where it fits what was sent.
	answered(message) {
		if (!this.unanswered) return;
		if (!!message.locked === this.unanswered.locked) {
			this.unanswered = null;
			this.again = 0;
		} else if (this.isOwner && !this.keys.waiting) {
			const returning = this.keys.returning;
			this.again = Math.max(performance.now(), this.passwordSentAt + AGAIN_MS,
				returning ? returning.until : 0);
		}
	}

	// The server's name for this person: the one a rejoin after a lost place uses, and the next
	// room.
	named(name) {
		this.net.hello.name = name;
		settings.set('name', name);
		if (this.renaming === name) this.renaming = null;
		this.onNamed(name);
	}

	// Tells the keys who is in the room now, once the server has named a present owner.
	syncKeys(joined, left) {
		this.joinedPending.push(...joined);
		if (left) this.leftPending = true;
		if (!this.members.has(this.owner) || this.rosterAt) return;
		const fresh = this.joinedPending.filter((member) => this.members.has(member.id));
		const anyLeft = this.leftPending;
		this.joinedPending = [];
		this.leftPending = false;
		this.keys.roster(this.owner, this.others(), fresh, anyLeft);
	}

	receive(message) {
		const type = message.type;
		if (type === 'welcome') {
			this.welcomed(message, null);
		} else if (type === 'member_joined' && message.member) {
			this.members.set(message.member.id, {...message.member});
			this.syncKeys([message.member], false);
			this.sync.forget(message.member.id);
			this.cards.joined(message.member);
			this.marks.joined(message.member);
			this.news(`${message.member.name} joined.`, [message.member.id]);
			// Someone whose page reloaded back into the room (`back`) makes no sound.
			if (!message.back) this.chimeFor('join', message.member.name, true);
			this.onChange();
		} else if (type === 'member_left') {
			const member = this.members.get(message.id);
			this.members.delete(message.id);
			this.streams.memberLeft(message.id);
			// While the card is still held: a message of theirs on its way is still theirs.
			this.chat.left(member);
			this.cards.left(message.id);
			this.reports.left(message.id);
			this.sync.forget(message.id);
			this.marks.left(message.id);
			this.places.drop(message.id);
			this.cleanup.drop(message.id);
			this.placed.delete(message.id);
			this.asking.delete(message.id);
			this.syncKeys([], true);
			if (member && message.kicked === true) {
				// Not a coming and going: the same name back makes a sound like anyone's join.
				if (message.by === this.me) {
					this.tell([message.id], `You kicked ${member.name} from the room.`);
				} else {
					this.news(`${this.nameOf(message.by)} kicked ${member.name} from the room.`,
						[message.id]);
				}
			} else if (member) {
				this.news(`${member.name} left.`, [message.id]);
				this.chimeFor('join', member.name, false);
			}
			this.onChange();
		} else if (type === 'member_renamed') {
			const member = this.members.get(message.id);
			if (!member || typeof message.name !== 'string') return;
			const old = member.name;
			member.name = message.name;
			if (message.id === this.me) {
				this.named(member.name);
			} else if (old !== member.name) {
				this.news(`${old} is now ${member.name}.`, [message.id]);
			}
			this.chat.namesChanged();
			this.nameTopic();
			this.onChange();
		} else if (type === 'error' && RENAME_ERRORS.includes(message.reason)) {
			// The name asked for was not taken: this person keeps the one they have.
			this.renaming = null;
			this.onRenameRefused(message.reason);
		} else if (type === 'error' && OWNER_ERRORS.includes(message.reason)) {
			this.handing = false;
			this.onNotice(ERROR_TEXT[message.reason]);
			this.onChange();
		} else if (type === 'error' && KICK_ERRORS.includes(message.reason)) {
			this.onNotice(ERROR_TEXT[message.reason]);
		} else if (type === 'error' && CHAT_ERRORS.includes(message.reason)) {
			this.chat.refused(message.reason);
		} else if (type === 'error' && MARK_ERRORS.includes(message.reason)) {
			this.marks.refused();
		} else if (type === 'mark') {
			this.marks.received(message.from, message.box);
		} else if (type === 'member_away') {
			const member = this.members.get(message.id);
			if (member) member.away = !!message.away;
			// Before the card, which asks about polls.
			if (!message.away) this.sync.back(message.id, Date.now());
			this.cards.away(message.id, !!message.away);
			this.marks.away(message.id, !!message.away);
			this.onChange();
		} else if (type === 'room') {
			const was = this.owner;
			this.owner = message.owner;
			this.locked = !!message.locked;
		if (this.owner === this.me && was !== this.me) this.inherited = true;
		if (this.owner !== this.me) {
			this.inherited = false;
			this.handing = false;
			// A delay for a stand-in ends: this page is not the one it stood in for.
			this.rosterAt = 0;
			this.forgetPassword();
		// Hands already up as this person takes over say nothing.
		} else if (was !== this.me) this.handToasts.begin(performance.now());
			this.syncKeys([], false);
			this.answered(message);
			if (message.given === true && this.owner !== was) this.handedOver(was);
			this.onChange();
		} else if (type === 'stream') {
			this.streams.announce(message.sharer, message.kind, !!message.on);
			this.marks.stream(message.sharer, message.kind, !!message.on);
			if (message.kind === 'screen' && message.sharer !== this.me) {
				this.chimeFor('screen', streamKey(message.sharer, message.kind), !!message.on);
			}
			this.applyPrefs();
			this.onChange();
		} else if (type === 'key') {
			this.keys.received(this.members.get(message.from), message.box, this.others());
		} else if (type === 'chat') {
			this.chat.received(message.from, message.box, message.again === true
				|| (!this.pictures && performance.now() < this.replayUntil));
		} else if (type === 'card') {
			this.cards.received(this.members.get(message.from), message.box);
		} else if (type === 'key_request') {
			// An owner just back answers once it has what its stand-in handed over.
			if (this.rosterAt) this.asking.add(message.from);
			else this.keys.requested(this.members.get(message.from));
		} else if (type === 'media_ticket') {
			this.streams.onTicket(message);
		} else if (type === 'media_signal') {
			this.streams.onSignal(message);
		} else if (type === 'peer_signal') {
			this.streams.onPeerSignal(message);
		}
	}

	// Someone else joined, or started sharing a screen (`on`), or left, or stopped (not `on`):
	// a sound for the first two, unless it is a return (chimes.js). Only what the server says as
	// it happens counts: whoever and whatever is here when this page joins makes no sound, nor
	// does a microphone, nor this person's own join or screen. Focus quiets them all, except for
	// a message that names this person (`named`).
	chimeFor(sound, key, on, named = false) {
		const now = performance.now();
		if (!on) this.chimes.ended(sound, key, now);
		else if (this.chimes.due(sound, key, now, focusMode.value.chimes && !named)) {
			this.onChime(sound);
		}
	}

	// News about other people, which Focus's Pop-up notices quiets. Every other notice goes
	// straight to `onNotice`, so a new one gets through. `about` are the members it names: news
	// of one this person hears nothing of is not given (`muted`).
	news(text, about = []) {
		if (!focusMode.value.notices) this.tell(about, text);
	}

	// Whether `message` is another person's and names this one, by the name the room has now
	// (name-match.js). Such a message gets past Focus.
	namesMe(message) {
		const me = this.members.get(this.me);
		return !!me && !message.note && !message.gap && !this.chat.mine(message)
			&& namesYou(me.name, message);
	}

	// One of the engine's signals about a stream, as the server takes it.
	signal(sharer, kind, to, signal, payload) {
		const message = {type: 'media_signal', sharer, kind, to, signal};
		if (signal === 'forward') message.via = payload.via;
		else if (signal === 'ask' && payload.blind) message.blind = true;
		this.net.send(message);
	}

	// One signal of the handshake for the connection shared with member `to`.
	peerSignal(to, signal, payload) {
		const message = {type: 'peer_signal', to, signal};
		if (signal !== 'call') message.session = payload.session;
		if (signal === 'offer' || signal === 'answer') {
			message.description = {type: signal, sdp: String(payload.sdp || '')};
		} else if (signal === 'candidate') {
			message.candidate = {media: String(payload.media), index: payload.index | 0,
				candidate: String(payload.candidate || '')};
		}
		this.net.send(message);
	}

	// Asks the server for another name in the room. False for a name that is empty once
	// cleaned, or while the socket is down; true once asked, or when it is the name already.
	// The name changes, here and for everyone, when the server says so (`member_renamed`), and
	// only then is it remembered for a rejoin and for the next room (`named`). A name the
	// server does not take reaches `onRenameRefused`, and nothing changes.
	rename(name) {
		const clean = cleanName(name);
		if (!clean) return false;
		const me = this.members.get(this.me);
		if (this.renaming === null && me && me.name === clean) {
			settings.set('name', clean);
			return true;
		}
		if (this.renaming === clean) return true;
		if (!this.net.send({type: 'rename', name: clean})) return false;
		this.renaming = clean;
		return true;
	}

	// Makes member `id` the room's owner in place of this person. False where that cannot be
	// asked for now; true once asked. It happens when the server says so (`room`), to everyone
	// at once. Asking waits its turn behind the keys this page still has to send, so the others
	// have them all while they still take them from it (room-keys.js).
	async setOwner(id) {
		const may = () => {
			const member = this.members.get(id);
			return this.canHandOver && !!member && !member.away && id !== this.me;
		};
		if (!may()) return false;
		await this.keys.queue(() => {
			if (may()) this.handing = this.net.send({type: 'set_owner', to: id});
		});
		return this.handing;
	}

	// Kicks member `id` from the room. False where that cannot be asked for now; true once
	// asked. The server sends them out at once and tells everyone else (`member_left`).
	kick(id) {
		const member = this.members.get(id);
		if (!this.canKick || !member || member.away || id === this.me) return false;
		return this.net.send({type: 'kick', to: id});
	}

	// Reports member `id` to the room's owner, for breaking the room rules or for a graver `why`
	// (reports.js). False where that cannot be done now; true once the report is on its way.
	// What comes of it is said with a notice (`reportAnswered`).
	reportPerson(id, why = RULES) {
		if (this.connection !== 'open' || !this.cards || !this.reports.report(id, why)) return false;
		this.onChange();
		return true;
	}

	// The owner's page answered this person's report of member `id`, or never did.
	reportAnswered(id, heard) {
		this.onNotice(answerWords(heard, this.nameOf(id), this.nameOf(this.owner)), REPORT_SHOWN_MS);
		this.onChange();
	}

	// Member `from` reported member `about` to this person, who owns the room, for `why`. A TV's
	// owner can't kick anyone (ui/tv-view.js), so it is only told.
	reportReceived(from, about, why) {
		if (!this.reports.received(from, about, why)) return;
		// The graver one says how to reach the authorities, so it stays long enough to write a
		// number down.
		this.tell([from, about], ownerWords(this.nameOf(from), this.nameOf(about), why, onTv),
			why === CHILD ? 4 * REPORT_SHOWN_MS : REPORT_SHOWN_MS);
		this.onChange();
	}

	// Gives a notice that names the members `about`, unless this person hears nothing of one.
	// `shown` is how long it stays, where that isn't the usual.
	tell(about, text, shown) {
		if (!about.some((id) => this.muted(id))) this.onNotice(text, shown);
	}

	// The owner, `was`, made someone else the owner: everyone is told, each in their own words.
	// Someone whose card shows no password didn't press anything: their page handed the room
	// on by itself, so nothing says they did.
	handedOver(was) {
		const from = this.nameOf(was), to = this.nameOf(this.owner);
		const did = was !== this.me && this.cards.proven(was);
		if (this.owner === this.me) {
			this.onNotice(did ? `${from} made you the room owner. You can set its password now.`
				: 'You\'re the room owner now.');
		} else if (was === this.me) this.onNotice(`${to} is the room owner now.`);
		else this.news(did ? `${from} made ${to} the room owner.` : `${to} is the room owner now.`);
	}

	// This page starts or stops waiting for its person to type the room's password. While it
	// waits nothing is shared, and what was captured stays open.
	waitingChanged(waiting) {
		if (waiting) {
			this.unanswered = null;
			this.again = 0;
			for (const kind of [...this.captures.keys()]) {
				this.told.delete(kind);
				this.streams.unshare(kind);
				if (kind === 'screen') this.marks.screenStopped();
			}
		} else {
			for (const [kind, capture] of this.captures) this.shareCapture(kind, capture);
			this.cards.eraChanged(performance.now(), true);
		}
		this.onChange();
	}

	// Tries a password the person typed on what the owner sent: true once it opened, which
	// ends the wait. Once more without the spaces at its ends, where there are any.
	async typePassword(text) {
		const box = this.keys.waiting && this.keys.waiting.box;
		if (!box) return false;
		for (const password of new Set([text, text.trim()])) {
			if (!password) continue;
			const secret = await passwordKeys(password, box.room);
			if (await this.keys.unlock(secret.kex, this.others())) {
				this.net.hello.auth = secret.auth;
				// The server asks joiners for the same one.
				if (this.isOwner) this.sendPassword(secret.auth);
				this.onChange();
				return true;
			}
			if (!this.keys.waiting) return false;
		}
		return false;
	}

	// `auth` is null for none. '' is a password whose `auth` this page lacks: nothing is sent,
	// as it must never remove one by itself.
	sendPassword(auth) {
		if (auth === '' || !this.isOwner || this.keys.waiting) return false;
		const before = this.unanswered;
		this.unanswered = {locked: !!auth};
		if (!this.net.send({type: 'set_password', auth: auth || null})) {
			this.unanswered = before;
			return false;
		}
		this.passwordSentAt = performance.now();
		return true;
	}

	// Sets the room's password, or with null or '' removes it. The owner's to do, and not while
	// the room is changing hands: a password the server no longer takes from this page would
	// change the keys all the same.
	async setPassword(password) {
		const may = () => this.isOwner && !this.handing;
		if (!may()) return false;
		const secret = password ? await passwordKeys(password, this.code) : null;
		if (!may() || !this.net.connected) return false;
		// First, so that nothing is sealed under an old secret once the server knows of it.
		this.keys.repassword(secret ? secret.kex : null, this.others());
		this.net.hello.auth = secret ? secret.auth : undefined;
		return this.sendPassword(secret && secret.auth);
	}

	// Shares a screen, window or tab: opens the browser's picker. Call it from a click.
	async startScreen() {
		await resumeAudio();
		// While the person picks what to share, the page finds out what its uplink carries.
		if (this.streams) this.streams.checkUplink(true);
		const capture = await captureScreen(settings.get('quality'));
		// The wait began while the person picked.
		if (this.keys && this.keys.waiting) {
			capture.stop();
			return null;
		}
		this.stopCapture('screen');
		this.captures.set('screen', capture);
		capture.onEnded = () => {
			if (this.captures.get('screen') !== capture) return;
			this.stopCapture('screen');
			this.onChange();
		};
		this.shareCapture('screen', capture);
		this.onChange();
		return capture;
	}

	// Opens the microphone, as Settings and the toolbar have it set. Resolves null where the
	// room ended while the browser was asked.
	async openMic() {
		const capture = await captureMic({on: settings.get('noiseCancel'),
			level: settings.get('noiseLevel'), onTrouble: (why) => this.noiseTrouble(why),
			onStageFail: () => this.onNotice(GATE_FAILED)},
		settings.get('micId'));
		if (this.connection !== 'closed') return capture;
		capture.stop();
		return null;
	}

	// Turns the microphone on: the one held open since it was turned off, at once, or else it is
	// opened. Call it from a click: opening may ask the browser's permission.
	async startMic() {
		await resumeAudio();
		// A microphone being opened for the self-check is taken once it is in, and one it has
		// open already is this person's from now on.
		this.claiming = true;
		try {
			if (this.lending) await this.lending.catch(() => {});
		} finally {
			this.claiming = false;
		}
		let capture = this.heldMic;
		const held = !!capture && !capture.stopped;
		this.heldMic = null;
		this.lent = null;
		if (!held) capture = await this.openMic();
		if (!capture) return null;
		// A microphone is not turned on while this page waits for the password.
		if (this.keys && this.keys.waiting) {
			if (held) this.heldMic = capture;
			else capture.stop();
			return null;
		}
		this.stopCapture('mic');
		this.captures.set('mic', capture);
		capture.onEnded = () => {
			if (this.captures.get('mic') !== capture) return;
			this.stopCapture('mic');
			this.onNotice('Your microphone stopped.');
			this.onChange();
		};
		// A self-check's playback may be running: none of it is sent.
		silence(capture);
		this.shareCapture('mic', capture);
		rememberMic(this.code);
		this.onChange();
		this.wantAdvanced();
		return capture;
	}

	// A microphone for the self-check (self-check.js): the one open, on or off, or else one opened
	// as Mic would and kept as if off, which `release` closes unless this person has taken it.
	// Resolves null where the room ended meanwhile.
	async lendMic() {
		if (this.mic) return {capture: this.mic, own: false};
		this.lending = this.openMic().then((capture) => {
			if (!capture) return null;
			this.heldMic = capture;
			this.lent = capture;
			capture.onEnded = () => {
				if (this.heldMic !== capture) return;
				this.heldMic = null;
				this.onChange();
			};
			return capture;
		}).finally(() => { this.lending = null; });
		const capture = await this.lending;
		return capture && {capture, own: true, release: () => this.returnMic(capture)};
	}

	returnMic(capture) {
		if (this.claiming || this.lent !== capture || this.heldMic !== capture) return;
		this.lent = null;
		this.heldMic = null;
		capture.stop();
		this.onChange();
	}

	// Turns the microphone off. The room is sent nothing from then on, but the microphone stays
	// open, noise cancelling and all, until the room ends: so the page can tell this person when
	// they talk into it anyway (muted-talk.js), and turning it on again takes no time. One that
	// ends meanwhile (unplugged) is just let go. A reload closes it (mic-memory.js).
	micOff() {
		const capture = this.captures.get('mic');
		if (!capture) return;
		this.captures.delete('mic');
		this.told.delete('mic');
		if (this.streams) this.streams.unshare('mic');
		rememberMic('');
		this.heldMic = capture;
		capture.onEnded = () => {
			if (this.heldMic !== capture) return;
			this.heldMic = null;
			this.onChange();
		};
		this.onChange();
	}

	// Whether the microphone was on in this room when the page reloaded (mic-memory.js).
	get micWasOn() {
		return micWasOn(this.code);
	}

	// Turns the microphone back on after a reload into the room it was on in, without a click.
	// Call it once the page's sound runs, which a share's sound needs. Rejects as `startMic`
	// does where it cannot be opened, and forgets it.
	async restoreMic() {
		if (!this.micWasOn || this.mic) return;
		try {
			await this.startMic();
		} catch (e) {
			rememberMic('');
			throw e;
		}
	}

	// The microphone open now, on or off; null when none is.
	get mic() {
		return this.captures.get('mic') || this.heldMic;
	}

	shareCapture(kind, capture) {
		if (this.keys && this.keys.waiting) return;
		if (kind === 'screen') this.marks.screenStarted();
		const share = this.streams.share(kind, capture, {quality: settings.get('quality'),
			muted: kind === 'screen' && !settings.get('streamAudio'),
			strong: kind === 'screen' && this.strongWanted()});
		share.auto.onLowered = (rung, cause) => {
			const id = RUNGS[rung].id;
			if (cause !== 'computer') {
				return this.onNotice(
					`Your connection could not keep up, so your screen is going out at ${id}.`);
			}
			const strong = !!share.stats && share.stats.quality.strong;
			this.onNotice(`This computer could not keep up${strong ? ' with stronger compression'
				: ''}, so your screen is going out at ${id}.`);
		};
	}

	// Whether a screen shared now should use stronger compression: possible here, and either
	// chosen or, with no choice made, encoded by the GPU (settings.js's `strongOn`).
	strongWanted() {
		return this.strongAvailable && strongOn(this.strongHard);
	}

	// Ends a capture for good; a microphone's closes, on or off.
	stopCapture(kind) {
		if (kind === 'mic') {
			if (this.heldMic) this.heldMic.stop();
			this.heldMic = null;
			rememberMic('');
		}
		const capture = this.captures.get(kind);
		if (!capture) return;
		this.captures.delete(kind);
		this.told.delete(kind);
		if (this.streams) this.streams.unshare(kind);
		if (kind === 'screen') this.marks.screenStopped();
		capture.stop();
		this.onChange();
	}

	// The microphone to use, by the browser's device id ('' for the system default);
	// remembered. A microphone open now, on or off, moves to it in place (capture.js's
	// `useDevice`).
	// Resolves false when that device could not be opened: the microphone stays as it was, and
	// so does the remembered one, so Settings never names a microphone other than the one in use.
	async setMic(deviceId) {
		const id = typeof deviceId === 'string' ? deviceId : '';
		const capture = this.mic;
		if (!capture) {
			settings.set('micId', id);
			return true;
		}
		try {
			await capture.useDevice(id);
			settings.set('micId', id);
			return true;
		} catch (e) {
			return false;
		} finally {
			this.onChange();
		}
	}

	// Whether this page passes the streams it watches on to other viewers; remembered. While
	// the saver is on, every watch is an end of the relay tree, and one already passing a
	// stream on lets its viewers go to another source (engine/index.js's `tick`).
	setBandwidthSaver(on) {
		settings.set('bandwidthSaver', !!on);
		this.onChange();
	}

	// Whether a shared screen's sound is sent with it; remembered.
	setStreamAudio(on) {
		settings.set('streamAudio', !!on);
		const share = this.streams && this.streams.shares.get('screen');
		if (share) share.muted = !on;
		this.onChange();
	}

	// Whether the microphone's noise is cancelled, and how hard (`level`, one of
	// engine/denoise.js's LEVELS); both remembered. A microphone open now, on or off, switches in
	// place, without a new share (capture.js's `denoise`).
	async setNoiseCancel(on, level = settings.get('noiseLevel')) {
		settings.set('noiseCancel', !!on);
		settings.set('noiseLevel', level);
		this.onChange();
		this.wantAdvanced();
		const capture = this.mic;
		if (capture) await capture.denoise(!!on, level, true);
		this.onChange();
	}

	// Advanced needs its files: downloaded the first time it is chosen, and read from the
	// browser's store after that (engine/deepfilter.js). Until they are in, the microphone keeps
	// Standard, and moves over once they are. Nothing is loaded while it is not chosen, and a
	// download that fails leaves Standard chosen.
	wantAdvanced() {
		const wanted = () => settings.get('noiseCancel') && settings.get('noiseLevel') === 'advanced';
		if (!wanted()) return;
		if (!canDenoise(audioContext())) {
			settings.set('noiseLevel', 'standard');
			this.onNotice('This browser cannot run Advanced noise cancelling.');
			this.onChange();
			return;
		}
		loadAdvanced().then(() => {
			const capture = this.mic;
			if (capture && wanted()) capture.denoise(true, 'advanced').then(() => this.onChange());
			this.onChange();
		}, () => {
			if (!wanted()) return;
			settings.set('noiseLevel', 'standard');
			this.onNotice(ADVANCED_SAY.download);
			this.onChange();
		});
	}

	// Advanced broke while running, or this computer could not keep up with it: the microphone
	// is already back on Standard, and Standard is what is remembered.
	noiseTrouble(why) {
		settings.set('noiseLevel', 'standard');
		this.onNotice(why === 'slow' ? ADVANCED_SAY.slow : ADVANCED_SAY.failed);
		this.onChange();
	}

	// The quality screens are shared at; remembered. A screen shared now moves to it: its
	// capture is held to the new size and rate (engine/share.js's `requalify`).
	setQuality(rung) {
		settings.set('quality', rung);
		const share = this.streams && this.streams.shares.get('screen');
		if (share) share.choice = settings.get('quality');
	}

	// Whether a shared screen's full layer goes out in a stronger codec at half the bits
	// (engine/ladder.js's `strong`); remembered as this person's choice. A screen shared now
	// switches at once.
	setStrongCompression(on) {
		settings.set('strongChoice', on ? 'on' : 'off');
		const share = this.streams && this.streams.shares.get('screen');
		if (share) share.strong = this.strongWanted();
		this.onChange();
	}

	// The connection report (report.js): how each stream this page shares or has watched went.
	// It may end up where anyone can read it (feedback.js), so it numbers people by their place
	// in the room, the same on everyone's page, and never names them.
	report(now = performance.now()) {
		const name = (id) => `Person ${id}`;
		const shares = [...this.streams.shares].filter(([, share]) => share.journal.since !== null)
			.map(([kind, share]) => shareLines(share.journal, {kind, now}));
		const watches = [...this.streams.watchers.values()]
			.filter((watcher) => watcher.journal.routes.size)
			.map((watcher) => watchLines(watcher.journal, {name: name(watcher.sharer),
				kind: watcher.kind, via: watcher.forwarded ? name(watcher.peer) : '', now}));
		return reportText({wall: Date.now(), browser: browserName(), since: this.since ?? now, now,
			drops: this.drops, upload: engine.uplink().upload}, shares, watches);
	}

	// What is owed to members asking about polls goes, and what others said of polls that
	// closed while this page was away is taken.
	catchUp() {
		const {answers, closes, ended} = this.sync.tick(Date.now());
		for (const {to, poll} of answers) this.cards.post(to, 'poll', {poll});
		for (const poll of closes) this.chat.closeHeard(poll);
		// The polls held meanwhile can be voted on.
		if (ended) this.chat.changed();
	}

	// Each tick: the signaling socket's keep-alive, the keys ask for what is missing, every link
	// runs its upkeep, and a share in trouble says so once.
	tick(now) {
		this.net.tick(now);
		if (this.connection !== 'open' && this.connection !== 'reconnecting') return;
		if (this.since === null) this.since = now;
		if (this.wasConnected && !this.net.connected) this.drops++;
		this.wasConnected = this.net.connected;
		if (this.rosterAt && now >= this.rosterAt && this.net.connected) {
			this.rosterAt = 0;
			this.syncKeys([], false);
			for (const id of this.asking) this.keys.requested(this.members.get(id));
			this.asking.clear();
		}
		if (this.net.connected) {
			this.sendAgain(now);
			this.assertPassword(now);
			this.keys.tick(now);
			this.cards.tick(now);
			this.reports.tick(now);
		}
		this.catchUp();
		this.chat.tick();
		this.marks.tick();
		const note = this.statusNote.tick(now, this.chat.ready);
		// Not a message typed under a password, once there is none.
		if (note && this.cards.sharedStatus === this.cards.status) {
			this.chat.send(noteText(note), {note: true});
		}
		this.placeVoices();
		this.cleanVoices();
		this.streams.tick(now);
		this.quietScreens(now);
		this.hearMutedTalk(now);
		if (++this.ticks % PREFS_TICKS === 0) this.savePrefs();
		for (const [kind, share] of this.streams.shares) {
			const trouble = share.error || share.trouble;
			if (trouble === (this.told.get(kind) || '')) continue;
			this.told.set(kind, trouble);
			if (share.error) {
				this.onNotice(SHARE_TROUBLE[share.error] || 'Sharing stopped.');
				this.stopCapture(kind);
				break;
			}
			if (SHARE_TROUBLE[trouble]) this.onNotice(SHARE_TROUBLE[trouble]);
		}
		const screen = this.streams.shares.get('screen');
		if (screen && screen.stats && screen.stats.quality.broken && !this.strongTold.has(screen)) {
			this.strongTold.add(screen);
			this.onNotice('Stronger compression stopped working, so your screen is going out '
				+ 'without it.');
		}
		if (this.plainSent && !this.plainTold.has(screen)) {
			this.plainTold.add(screen);
			// A toast only where no badge says it already (Sloan, 2026-12-24).
			if (!this.badgeInSight()) {
				this.onNotice(`Someone watching cannot play ${this.plainCodec} video, so they get `
					+ 'your screen in H.264 for now, which requires about twice as much bandwidth.');
			}
		}
	}

	// While a friend talks, shared screens are turned down (duck.js), if this person asked for it
	// in Settings. Only voices that can be heard count.
	quietScreens(now) {
		if (!settings.get('quietScreens')) {
			this.talking.reset();
			duck(false);
			return;
		}
		const voices = [...this.streams.watchers.values()]
			.filter((watcher) => watcher.voice && !watcher.muted && watcher.level > 0)
			.map((watcher) => ({id: watcher.sharer, loudness: watcher.loudness}));
		duck(this.talking.hear(voices, now));
	}

	// Tells this person, now and then, that they are talking with their microphone off: only
	// while the page shows, where the toast is seen (muted-talk.js).
	hearMutedTalk(now) {
		const capture = this.mic;
		if (!capture) return;
		const seen = typeof document === 'undefined' || document.visibilityState === 'visible';
		// What a self-check records and plays is not someone talking into a mic that is off.
		const level = performance.now() < hushed.until ? 0 : loudness(capture.gauge);
		if (this.mutedTalk.hear(level, now, capture === this.heldMic, seen)) {
			this.onNotice(MUTED_TALK, MUTED_TALK_MS);
		}
	}

	// Member `id`'s card arrived: its messages and name are the person's, and what this person
	// set for them applies to their streams.
	personKnown(id, person) {
		this.chat.known(id, person);
		this.sync.known();
		this.prefs.seen(person);
		this.applyPrefs();
		this.applyPlace(id, person);
		this.onChange();
	}

	// The first of member `id`'s cards that names `person`: the place remembered for them, unless
	// one was chosen here first, which is then remembered.
	applyPlace(id, person) {
		if (this.placed.get(id) === person) return;
		this.placed.set(id, person);
		const chosen = this.places.known(id, this.prefs.place(person));
		if (chosen !== undefined) this.prefs.setPlace(person, chosen);
		const own = this.cleanup.known(id, this.prefs.own(person));
		if (own !== undefined) this.prefs.setOwn(person, own);
		this.placeVoices();
		this.cleanVoices();
	}

	// The cleanup that applies to member `id`'s voice, {gate, denoise, own, limited}: its own
	// switches, or the usual ones.
	cleanupOf(id) {
		this.cleanVoices();
		const own = this.cleanup.own(id);
		const usual = comfort.value;
		const watcher = [...this.streams.watchers.values()]
			.find((each) => each.voice && each.sharer === id);
		return {gate: own ? own.gate : usual.gate.on, denoise: own ? own.denoise : usual.denoise.on,
			own: !!own, limited: !!watcher && watcher.limited};
	}

	// A switch on member `id`'s row: from now both are that voice's own, as they stood with
	// `name` turned over. Remembered for their person.
	switchCleanup(id, name) {
		const now = this.cleanupOf(id);
		const own = {gate: now.gate, denoise: now.denoise, [name]: !now[name]};
		if (own[name]) tryAgain(name);
		this.keepCleanup(id, own);
	}

	// "Use my usual settings" on member `id`'s row.
	usualCleanup(id) {
		this.keepCleanup(id, null);
	}

	keepCleanup(id, own) {
		this.cleanup.choose(id, own);
		const person = this.cards && this.cards.personOf(id);
		if (person) this.prefs.setOwn(person, own);
		this.cleanVoices();
	}

	// Sets each voice watch's cleanup (engine/comfort.js): the usual switches in Settings, or
	// settings of the voice's own, with noise cancelling for at most four (voice-cleanup.js).
	cleanVoices() {
		if (!this.streams) return;
		const {gate, denoise} = comfort.value;
		const voices = [...this.streams.watchers.values()].filter((watcher) => watcher.voice);
		const got = plan(voices.filter((watcher) => this.sharing(watcher.sharer, 'mic'))
			.map((watcher) => ({id: watcher.sharer, muted: watcher.muted, level: watcher.level,
				own: this.cleanup.own(watcher.sharer)})), {gate: gate.on, denoise: denoise.on});
		for (const watcher of voices) {
			const one = got.get(watcher.sharer);
			watcher.clean = one && (one.gate || one.denoise) ? {gate: one.gate, strictness: gate.step,
				denoise: one.denoise, strength: denoise.step} : null;
			watcher.limited = !!one && one.limited;
		}
	}

	// Sets each voice watch's place: every friend with a microphone on has one while voices are
	// spread (Settings), taken in the order they joined, and none while they are not.
	placeVoices() {
		if (!this.streams) return;
		const on = settings.get('spreadVoices');
		const voices = [...this.streams.watchers.values()]
			.filter((watcher) => watcher.voice && this.sharing(watcher.sharer, 'mic'))
			.sort((a, b) => a.sharer - b.sharer);
		for (const watcher of voices) {
			if (on) this.places.take(watcher.sharer);
			watcher.place = on ? this.places.at(watcher.sharer) : null;
			watcher.slide = this.places.slides(watcher.sharer);
		}
	}

	// Where member `id`'s voice is, as their slider shows it, and whether this person chose it.
	placeOf(id) {
		this.placeVoices();
		const at = this.places.at(id);
		return at === null ? 0 : at;
	}

	placeChosen(id) {
		return this.places.chose(id);
	}

	// The slider (a percent) or Auto (null) on member `id`'s row; remembered for their person.
	choosePlace(id, value) {
		this.places.choose(id, value);
		const person = this.cards && this.cards.personOf(id);
		if (person) this.prefs.setPlace(person, value);
		this.placeVoices();
	}

	// Spreads friends' voices left and right, or not; remembered.
	setSpreadVoices(on) {
		settings.set('spreadVoices', !!on);
		this.placeVoices();
		this.onChange();
	}

	// What a watch is set to now, as person-prefs.js keeps it.
	choiceOf(watcher) {
		return {level: watcher.level, muted: watcher.muted,
			off: !watcher.voice && watcher.videoOff};
	}

	// Gives each watch whose sharer's person is known, and that has not had it yet, what this
	// person set for that person. A watch whose sharer has no card is left alone.
	applyPrefs() {
		if (!this.streams || !this.cards) return;
		let changed = false;
		for (const watcher of this.streams.watchers.values()) {
			const person = this.cards.personOf(watcher.sharer);
			const last = this.applied.get(watcher);
			if (!person || (last && last.person === person)) continue;
			const choice = this.prefs.get(person, watcher.kind);
			if (this.prefs.has(person, watcher.kind)) {
				watcher.level = choice.level;
				watcher.muted = choice.muted;
				if (!watcher.voice) watcher.videoOff = choice.off;
				changed = true;
			}
			// Against what is remembered, so a change made before the card arrived is saved.
			this.applied.set(watcher, {person, level: choice.level, muted: choice.muted,
				off: !watcher.voice && choice.off});
		}
		if (changed) this.onChange();
	}

	// Saves what this person changed on a watch since it was applied or last saved. The
	// controls set a watch directly, so every control is covered without knowing of this.
	savePrefs() {
		for (const watcher of this.streams.watchers.values()) {
			const last = this.applied.get(watcher);
			if (!last) continue;
			const now = this.choiceOf(watcher);
			if (now.level === last.level && now.muted === last.muted
				&& now.off === last.off) continue;
			this.prefs.set(last.person, watcher.kind, now);
			this.applied.set(watcher, {person: last.person, ...now});
		}
	}

	// Draws every picture that is due; call once a display frame.
	show() {
		if (this.streams) this.streams.show();
	}

	// Leaves the room for good. The person choosing to (`chosen`) also forgets how their
	// microphone was here; a tab closing or reloading keeps it, and its place, for a reload into
	// the room (seat-memory.js), where the server takes a join naming that place.
	leave(chosen = false) {
		if (chosen) {
			rememberMic('');
			rememberStatus('', HERE);
		}
		const welcome = this.net.welcome;
		if (!chosen && welcome && welcome.replaces === true) keepSeat(welcome.room, welcome.resume);
		this.net.leave();
	}

	shutdown() {
		if (this.heldMic) this.heldMic.stop();
		this.heldMic = null;
		for (const kind of [...this.captures.keys()]) {
			const capture = this.captures.get(kind);
			this.captures.delete(kind);
			capture.stop();
		}
		if (this.streams) this.streams.stop();
		duck(false);
	}
}

export const supported = engine.supported;
export const errorText = (reason) => ERROR_TEXT[reason] || ERROR_TEXT.unreachable;
