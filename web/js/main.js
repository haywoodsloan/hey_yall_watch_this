// The page: the lobby until the person is in a room, then the room until they leave or the
// room is lost. Settings opens over either.

import {awakeTick, stayAwake} from './awake.js';
import {chime} from './chimes.js';
import {resumeAudio} from './engine/audio.js';
import {KICKED} from './net/protocol.js';
import {Room, errorText} from './room.js';
import {settings} from './settings.js';
import {onTv} from './tv.js';
import {$} from './ui/dom.js';
import {FeedbackDialog} from './ui/feedback-dialog.js';
import {Lobby} from './ui/lobby.js';
import {RoomView} from './ui/room-view.js';
import {RulesDialog} from './ui/rules-dialog.js';
import {SettingsDialog} from './ui/settings-dialog.js';
import {JOIN_SHOWN_MS, toast} from './ui/toast.js';
import {TvView} from './ui/tv-view.js';
import {remember, updated} from './version.js';

// How many 50 ms ticks pass between the page's own redraws.
const REFRESH_TICKS = 10;

let room = null, ticks = 0;
const view = new RoomView();
// On a TV the page is for a remote, and only watches (ui/tv-view.js).
const tv = onTv ? new TvView(view) : null;

const TITLE = document.title;
// What the lobby says once the page has reloaded to a new version, kept across the reload.
const NOTICE = 'hywt.notice';

// The lobby's message the page left for itself before it reloaded, read once.
const takeNotice = () => {
	try {
		const notice = sessionStorage.getItem(NOTICE) || '';
		sessionStorage.removeItem(NOTICE);
		return notice;
	} catch (e) {
		return '';
	}
};

const lobby = new Lobby(async ({name, room: code, password, straight}) => {
	// The click that submitted the form is what lets the browser play sound. A join straight
	// from a link has had no click, so the sound may wait for one ("Click to turn sound on").
	resumeAudio();
	const next = new Room();
	next.onNotice = (text, shown) => toast(text, false, shown);
	next.onChime = (sound) => {
		// The chat sound has a switch of its own (`chatSound`), which `Room` has looked at.
		if (sound === 'chat' || settings.get('roomSounds')) chime(sound);
	};
	next.onNamed = (named) => {
		lobby.rename(named);
		settingsDialog.named(named);
	};
	next.onRenameRefused = (reason) => settingsDialog.refused(reason);
	if (tv) tv.joining(next);
	await next.join({name, room: code, password});
	room = next;
	// In a room the computer and its screen stay awake, until the room ends (awake.js).
	stayAwake(true);
	next.onChange = () => view.render();
	next.onClosed = async (why) => {
		room = null;
		stayAwake(false);
		if (tv) tv.closed();
		view.close();
		document.title = TITLE;
		// Leaving on purpose, or being kicked, forgets the room; losing it keeps its code to join
		// again.
		if (why === 'left' || why === KICKED) {
			history.replaceState(null, '', location.pathname + location.search);
		}
		const message = why === 'left' ? '' : errorText(why);
		// Between rooms the page becomes the version now deployed, if there is a newer one. A
		// deployment that restarts the server ends every room, so this is usually why.
		if (await updated()) {
			try {
				sessionStorage.setItem(NOTICE, message);
			} catch (e) { /* the lobby just says nothing */ }
			location.reload();
			return;
		}
		lobby.show(message);
	};
	// The address is the invite link while in the room.
	history.replaceState(null, '', `#${next.code}`);
	document.title = `${next.code} · ${TITLE}`;
	lobby.hide();
	view.open(next);
	if (tv) return tv.opened(next);
	if (!code) toast('Room created. Copy the invite link to bring people in.', false, JOIN_SHOWN_MS);
	else if (straight) toast(`Joined as ${name} (can be changed in Settings).`, false, JOIN_SHOWN_MS);
	// The microphone as it was in this room before a reload, or a note that it is off.
	view.greetMic();
});

// Before their first room, a person agrees to the room rules, which say they must be 18 or
// older: on a TV in the front page's place (ui/tv-rules.js), and on a computer in the Rules
// dialog.
const rules = tv ? tv.rules : new RulesDialog();
lobby.gate = () => rules.ask();

// One Settings dialog for the lobby and the room: it acts on the room while there is one.
// It tells the lobby of a name changed outside a room; one changed in a room is the room's to
// tell, once the server has taken it (`onNamed`).
const settingsDialog = new SettingsDialog({room: () => room, renamed: (name) => lobby.rename(name)});
const feedbackDialog = new FeedbackDialog({room: () => room});
$('settings-feedback').addEventListener('click', () => feedbackDialog.open());
// The room rules, to read on a computer: from the front page, and from Settings, over it. A TV
// has a button of its own for them.
if (!tv) {
	for (const from of ['lobby-rules-link', 'settings-rules']) {
		$(from).addEventListener('click', () => rules.view());
	}
}
$('room-settings').addEventListener('click', () => settingsDialog.open());
$('lobby-settings').addEventListener('click', () => settingsDialog.open());

// A worker's timer keeps the room's upkeep running while the tab is hidden, where the page's
// own timers are slowed to once a second or worse: the sharer is usually looking elsewhere.
const upkeep = () => {
	if (!room) return;
	const now = performance.now();
	if (tv) tv.tick();
	room.tick(now);
	awakeTick(now);
	if (++ticks % REFRESH_TICKS === 0 && !document.hidden) {
		view.refresh();
		if (tv) tv.refresh(now);
	}
};
try {
	const ticker = new Worker(new URL('./ticker.worker.js', import.meta.url));
	ticker.onmessage = upkeep;
	ticker.onerror = () => setInterval(upkeep, 50);
} catch (e) {
	setInterval(upkeep, 50);
}

// The end-to-end tests read the room through this; nothing else sets it.
if (globalThis.__hywtTest) globalThis.__hywtTest.room = () => room;

const frame = (now) => {
	if (room) {
		room.show();
		view.frame(now);
	}
	requestAnimationFrame(frame);
};
requestAnimationFrame(frame);

// Closing the tab leaves the room at once rather than holding the place for a return.
window.addEventListener('pagehide', () => {
	if (room) room.leave();
});

remember();
// A page opened on an invite link may join it at once; one reloaded with a message from a room
// it lost or left shows the lobby with that message instead, so a failing room cannot loop.
const notice = takeNotice();
lobby.show(notice, !notice);
