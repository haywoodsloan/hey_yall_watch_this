// The page: the lobby until the person is in a room, then the room until they leave or the
// room is lost.

import {resumeAudio} from './engine/audio.js';
import {Room, errorText} from './room.js';
import {Lobby} from './ui/lobby.js';
import {RoomView} from './ui/room-view.js';
import {toast} from './ui/toast.js';

// How many 50 ms ticks pass between the page's own redraws.
const REFRESH_TICKS = 10;

let room = null, ticks = 0;
const view = new RoomView();

const TITLE = document.title;

const lobby = new Lobby(async ({name, room: code, password}) => {
	// The click that submitted the form is what lets the browser play sound.
	resumeAudio();
	const next = new Room();
	next.onNotice = (text) => toast(text);
	await next.join({name, room: code, password});
	room = next;
	next.onChange = () => view.render();
	next.onClosed = (why) => {
		room = null;
		view.close();
		document.title = TITLE;
		// Leaving on purpose forgets the room; losing it keeps its code to join again.
		if (why === 'left') history.replaceState(null, '', location.pathname + location.search);
		lobby.show(why === 'left' ? '' : errorText(why));
	};
	// The address is the invite link while in the room.
	history.replaceState(null, '', `#${next.code}`);
	document.title = `${next.code} · ${TITLE}`;
	lobby.hide();
	view.open(next);
	if (!code) toast('Room created. Copy the invite link to bring people in.');
});

// A worker's timer keeps the room's upkeep running while the tab is hidden, where the page's
// own timers are slowed to once a second or worse: the sharer is usually looking elsewhere.
const upkeep = () => {
	if (!room) return;
	room.tick(performance.now());
	if (++ticks % REFRESH_TICKS === 0 && !document.hidden) view.refresh();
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

lobby.show('');
