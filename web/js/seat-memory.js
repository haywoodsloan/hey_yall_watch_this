// A reload back into the room the tab was in is the same person back (Sloan, 2026-12-21: no
// second join sound, and the place the page before held goes at once). The page leaving keeps,
// for the next page in its tab, the room's code and the token that proves its place there (the
// welcome's `resume`), and the next page names that place when it joins the room again
// (`replaces`): the server takes it out at once, even where the goodbye was lost, and tells the
// room that whoever joined is back (rooms.py's `_replace`).
//
// It is kept in `sessionStorage` only from the page leaving (`pagehide`) to the next page's
// loading, which takes it out at once: a tab duplicated while in a room does not start with it,
// so it never takes the first tab's place. One entry, and only for a minute.
//
// With it goes the page's ticket, and the start of the server it was from (`boot`): where the
// server restarted meanwhile, the next page may bring the room back with them (net/signaling.js).
// That page has another key, so it still has to know the room's password.

import {cleanRoomCode} from './net/protocol.js';
import {validTicket} from './net/signaling.js';

const KEY = 'hywt.seat';
// A seat kept longer ago than this is not a reload (the server's RETURN_MS).
const FRESH_MS = 60000;
const TOKEN = /^[A-Za-z0-9_-]{22}$/;
// {ticket, boot}, or nothing unless both are as the server gives them.
const ticketOf = (ticket, boot) => (validTicket(ticket) && typeof boot === 'string'
	&& TOKEN.test(boot) ? {ticket, boot} : {});

// The seat the page before this one left, read once as the page loads.
let held = (() => {
	try {
		const raw = sessionStorage.getItem(KEY);
		sessionStorage.removeItem(KEY);
		const kept = JSON.parse(raw || 'null');
		const fresh = kept && typeof kept.at === 'number' && Math.abs(Date.now() - kept.at) < FRESH_MS;
		return fresh && typeof kept.room === 'string' && TOKEN.test(kept.token)
			? {room: kept.room, token: kept.token, ...ticketOf(kept.ticket, kept.boot)} : null;
	} catch (e) {
		return null;
	}
})();

// Keeps, for the next page in this tab, the place this one leaves in room `room`, and its ticket.
export const keepSeat = (room, token, ticket = '', boot = '') => {
	try {
		if (room && TOKEN.test(token)) {
			sessionStorage.setItem(KEY, JSON.stringify({room, token,
				...ticketOf(ticket, boot), at: Date.now()}));
		}
	} catch (e) { /* storage refused: the next page joins as anyone does */ }
};

// The token of the place the page before this one held in room `room`, or ''.
export const seatIn = (room) => (held && held.room === cleanRoomCode(room || '') ? held.token
	: '');

// The ticket of the page before this one for room `room`, {ticket, boot}, or null.
export const ticketIn = (room) => (seatIn(room) && held.ticket
	? {ticket: held.ticket, boot: held.boot} : null);

// This page is in a room now: the seat it came back to is spent.
export const seatTaken = () => {
	held = null;
};
