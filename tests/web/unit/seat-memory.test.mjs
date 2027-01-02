import assert from 'node:assert/strict';
import {test} from 'node:test';

import {FakeStorage} from './fake-storage.mjs';

const TOKEN = 'Abc_-0123456789xyzABCD';
let loads = 0;
// The module as a page loading in this tab finds it: a fresh copy, reading the tab's storage.
const load = () => import(`../../../web/js/seat-memory.js?load=${++loads}`);

test('a page leaving keeps its place for the next page in the tab, which takes it once', async () => {
	globalThis.sessionStorage = new FakeStorage();
	const before = await load();
	assert.equal(before.seatIn('HYWT22'), '', 'nothing kept yet');
	before.keepSeat('HYWT22', TOKEN);
	const next = await load();
	assert.equal(sessionStorage.getItem('hywt.seat'), null, 'taken out as the page loads');
	assert.equal(next.seatIn('hywt22'), TOKEN, 'for that room, as typed or linked');
	assert.equal(next.seatIn('HYWT33'), '', 'and no other');
	// A password asked for first: the next try still has it, until a room takes it.
	assert.equal(next.seatIn('HYWT22'), TOKEN);
	next.seatTaken();
	assert.equal(next.seatIn('HYWT22'), '');
	assert.equal((await load()).seatIn('HYWT22'), '', 'a later load finds nothing');
});

test('the ticket and the server\'s start go with the place, where there are any', async () => {
	globalThis.sessionStorage = new FakeStorage();
	const BOOT = 'Boot_-0123456789xyzABC';
	(await load()).keepSeat('HYWT22', TOKEN, 'signed.one', BOOT);
	const next = await load();
	assert.equal(sessionStorage.getItem('hywt.seat'), null);
	assert.equal(next.seatIn('HYWT22'), TOKEN);
	assert.deepEqual(next.ticketIn('hywt22'), {ticket: 'signed.one', boot: BOOT});
	assert.equal(next.ticketIn('HYWT33'), null);
	next.seatTaken();
	assert.equal(next.ticketIn('HYWT22'), null);
	// One without the other is worth nothing, and the place counts all the same.
	for (const [ticket, boot] of [['', BOOT], ['signed.one', ''], ['no dot', BOOT],
		['signed.one', 'short'], [`${'x'.repeat(1024)}.y`, BOOT], [undefined, undefined], [5, {}]]) {
		(await load()).keepSeat('HYWT22', TOKEN, ticket, boot);
		const page = await load();
		assert.equal(page.seatIn('HYWT22'), TOKEN);
		assert.equal(page.ticketIn('HYWT22'), null, `${ticket} ${boot}`);
	}
	// An hour-old one is no reload's.
	sessionStorage.setItem('hywt.seat', JSON.stringify({room: 'HYWT22', token: TOKEN,
		ticket: 'signed.one', boot: BOOT, at: Date.now() - 61000}));
	assert.equal((await load()).ticketIn('HYWT22'), null);
});

test('a seat kept long ago, or not a seat, is no reload', async () => {
	globalThis.sessionStorage = new FakeStorage();
	sessionStorage.setItem('hywt.seat', JSON.stringify({room: 'HYWT22', token: TOKEN,
		at: Date.now() - 61000}));
	assert.equal((await load()).seatIn('HYWT22'), '');
	for (const bad of ['{', '"text"', JSON.stringify({room: 'HYWT22', token: 'short', at: Date.now()}),
		JSON.stringify({room: 5, token: TOKEN, at: Date.now()})]) {
		sessionStorage.setItem('hywt.seat', bad);
		assert.equal((await load()).seatIn('HYWT22'), '');
		assert.equal(sessionStorage.getItem('hywt.seat'), null);
	}
	const page = await load();
	page.keepSeat('HYWT22', 'not a token');
	page.keepSeat('', TOKEN);
	assert.equal(sessionStorage.getItem('hywt.seat'), null, 'only a room and a token are kept');
});

test('a browser that refuses storage just joins as anyone does', async () => {
	globalThis.sessionStorage = new FakeStorage();
	sessionStorage.broken = true;
	const page = await load();
	assert.equal(page.seatIn('HYWT22'), '');
	assert.doesNotThrow(() => page.keepSeat('HYWT22', TOKEN));
});
