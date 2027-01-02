// What a page sends for marks, against the server's own count of its allowance.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {MarksSend, boxLength, charge} from '../../../web/js/marks-send.js';
import {MARKS_BURST, MARKS_PER_SECOND} from '../../../web/js/net/protocol.js';

const linePayload = (line, at, count, end) => ({k: 'line', s: 1, m: line.m, at, end,
	p: 'A'.repeat(Math.ceil(count * 16 / 3)), top: 16});
const send = () => new MarksSend(linePayload);
const FACTS = {connected: true, others: 15, me: 16};
const lineEntry = (line, to) => ({key: `line:${line.m}:${to ?? ''}`, type: 'line', to, line,
	alive: () => true});
const entry = (type, key, to, body = {k: type, top: 16}) => ({key, type, to, build: () => body,
	alive: () => true});
const newLine = (m, more = {}) => ({m, points: [], end: 'open', ...more});

test('a page draws for 5 minutes and never passes the server\'s count or 16 boxes a second', () => {
	const out = send();
	let now = 0, m = 0, line = null;
	let server = MARKS_BURST;
	const times = [];
	const lines = new Map();
	for (let tick = 0; tick < 6000; tick++) {
		now += 50;
		server = Math.min(MARKS_BURST, server + MARKS_PER_SECOND / 20);
		if (!out.blocked(now)) {
			if (!line) {
				line = newLine(++m);
				out.add(lineEntry(line));
			}
			line.points.push([1, 1]);
			if (line.points.length === 200) {
				line.end = 'done';
				line = null;
			}
		}
		for (const made of out.tick(now, FACTS)) {
			const cost = charge(boxLength(made.payload), FACTS.others, FACTS.me);
			server -= cost;
			assert.ok(server >= 0, `past the allowance at ${now}`);
			times.push(now);
			if (made.payload.end !== 'open') lines.set(made.payload.m, true);
		}
	}
	for (let at = 16; at < times.length; at++) assert.ok(times[at] - times[at - 16] >= 1000);
	assert.ok(lines.size > 5);
});

test('a growing line goes at most 5 times a second with 20 points, and whole when it ends', () => {
	const out = send();
	const line = newLine(1);
	out.add(lineEntry(line));
	line.points.push(...Array.from({length: 50}, () => [0, 0]));
	const first = out.tick(0, FACTS);
	assert.equal(first[0].payload.p.length, Math.ceil(20 * 16 / 3));
	assert.deepEqual(out.tick(500, FACTS), [], '20 points a second');
	assert.equal(out.tick(1100, FACTS).length, 1);
	line.end = 'done';
	const last = out.tick(1150, FACTS);
	assert.equal(last[0].payload.end, 'done');
	assert.equal(last[0].payload.at, 40);
	assert.deepEqual(out.tick(3000, FACTS), []);
});

test('with less than half the allowance left, a line goes once, when it ends', () => {
	const out = send();
	out.left = MARKS_BURST / 2 - 1;
	const line = newLine(1, {points: [[0, 0]]});
	out.add(lineEntry(line));
	assert.deepEqual(out.tick(0, FACTS), []);
	line.end = 'done';
	assert.equal(out.tick(50, FACTS).length, 1);
});

test('a finger\'s line waits out its hold', () => {
	const out = send();
	const line = newLine(1, {points: [[0, 0]], holdUntil: 300});
	out.add(lineEntry(line));
	assert.deepEqual(out.tick(100, FACTS), []);
	assert.equal(out.tick(300, FACTS).length, 1);
});

test('after a refusal it waits, sends again what still counts, and clears go first', () => {
	const out = send();
	const line = newLine(1, {points: [[0, 0]], end: 'done'});
	out.add(lineEntry(line));
	out.add(entry('ask', 'ask:2', 2));
	const gone = entry('point', 'point:1', undefined);
	let fresh = true;
	out.add({...gone, alive: () => fresh});
	assert.equal(out.tick(0, FACTS).length, 3);
	assert.deepEqual(out.refused(100), [{to: 2}]);
	assert.equal(out.share(100), 0);
	assert.equal(out.blocked(100), true);
	fresh = false;
	out.add(entry('clear', 'clear:1', undefined));
	assert.deepEqual(out.tick(200, FACTS), [], 'nothing is paid for yet');
	// The clear goes as soon as the count covers it, during the wait.
	const early = out.tick(3000, FACTS);
	assert.deepEqual(early.map((each) => each.type), ['clear']);
	assert.equal(out.blocked(4000), true);
	let now = 4000;
	const sent = [];
	while (out.blocked(now)) sent.push(...out.tick(now += 500, FACTS));
	sent.push(...out.tick(now += 50, FACTS));
	assert.ok(now >= 5100 && now < 60000, `${now}`);
	assert.deepEqual(sent.map((each) => each.type), ['line', 'ask'], 'each line once; no point');
	assert.equal(sent[0].payload.at, 0);
	assert.deepEqual(out.tick(now + 3000, FACTS), []);
});

test('boxes are numbered in the order they are sent, and nothing goes while down', () => {
	const out = send();
	out.add(entry('ask', 'ask:', undefined));
	assert.deepEqual(out.tick(0, {...FACTS, connected: false}), []);
	assert.deepEqual(out.tick(50, FACTS).map((each) => each.payload.n), [1]);
	out.add(entry('ask', 'ask:', undefined));
	assert.deepEqual(out.tick(100, FACTS).map((each) => each.payload.n), [2]);
});

test('points go at most 5 times a second, the newest taking the place of one waiting', () => {
	const out = send();
	let sent = 0;
	for (let now = 0; now < 2000; now += 50) {
		out.add(entry('point', 'point:1', undefined));
		sent += out.tick(now, FACTS).length;
	}
	assert.equal(sent, 10);
});

test('the largest line a page can send fits one box, and costs what the server counts', () => {
	const length = boxLength({n: 2 ** 31, top: 2147483647, k: 'line', s: 2147483647, c: 15,
		m: 2 ** 31, clears: 2 ** 31, keep: false, at: 199, p: 'A'.repeat(1067), end: 'open'});
	assert.ok(length <= 2048, `${length}`);
	assert.equal(charge(4, 2, 7), JSON.stringify({type: 'mark', box: 'xxxx'}).length
		+ 2 * JSON.stringify({type: 'mark', from: 7, box: 'xxxx'}).length);
});

test('a box asked for again keeps counting as one to send again', () => {
	const whole = newLine(1, {points: Array.from({length: 200}, () => [0, 0]), end: 'done'});
	const sends = [send(), send()];
	for (const out of sends) {
		out.add(lineEntry(whole));
		out.tick(0, FACTS);
		out.refused(100);
	}
	// A new point asks for the line's box again.
	sends[1].add(lineEntry(whole));
	for (let now = 2000; now < 60000; now += 100) {
		const [once, twice] = sends.map((out) => out.blocked(now));
		assert.equal(twice, once, `at ${now}`);
		if (!once) return;
	}
});

test('while lines wait to be sent again, new ones take 3 boxes a second of 5', () => {
	const out = send();
	const done = (m) => newLine(m, {points: [[0, 0]], end: 'done', keep: true});
	for (let m = 1; m <= 8; m++) out.add(lineEntry(done(m), 9));
	for (let m = 11; m <= 18; m++) out.add(lineEntry(newLine(m, {points: [[0, 0]], end: 'done'})));
	const first = out.tick(0, FACTS).map((each) => each.payload.m);
	assert.deepEqual(first, [11, 12, 13, 1, 2]);
});
