// A viewer on the TURN server moves to a friend who reaches them directly. This is the try: the
// sharer names the friend (`try`), the viewer connects to them beside its stream, which goes on
// untouched, and says `reached` once the route between the two is direct. The sharer then moves
// it with an ordinary planned move.
// direct.js imports this module back, so what it exports is only ever read inside a function
// here.

import {outgoing} from './direct.js';
import * as peers from './peers.js';
import {links} from './state.js';

// A try's channel, which nothing takes: the friend closes it at once, and making it keeps a
// connection the two already share from being closed as idle during the test.
export const TRY_LABEL = 'hywt-try';
// A route may start on TURN and turn direct, so a test runs up to TEST_MS and looks every
// LOOK_EVERY_MS.
export const TEST_MS = 8000, LOOK_EVERY_MS = 1000;

// Each tick of a direct watch: the route to the friend under test, asked of the connection as it
// is now, and never dialed again here (a friend who left stays gone).
export const testTick = (link, now, net = peers) => {
	const test = link.test;
	if (!test) return;
	if (now - test.at >= TEST_MS) {
		link.test = null;
		return;
	}
	if (now - test.asked < LOOK_EVERY_MS) return;
	test.asked = now;
	net.route(test.friend).then((relayed) => {
		if (relayed !== false || link.test !== test || links.get(link.id) !== link
			|| performance.now() - test.at >= TEST_MS) return;
		link.test = null;
		outgoing(link, test.sharer, 'reached', {friend: test.friend});
	});
};
// The sharer, member `sharer`, asks this watch to try `friend`: not one it serves, directly or
// below, which could never be its source.
export const startTest = (link, sharer, friend, now, net = peers) => {
	link.test = null;
	for (const served of link.peers.values()) {
		if (served.id === friend || (served.tree || []).some((entry) => entry[0] === friend)) return;
	}
	if (!net.open(friend, TRY_LABEL)) return;
	link.test = {friend, sharer, at: now, asked: -Infinity};
	testTick(link, now, net);
};
