// Reporting someone to the room's owner (reports.js), played between pages that pass each other
// what a card would carry. Cards themselves are in cards.test.mjs, and real pages in
// tests/web/e2e/rules.test.cjs.

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {CHILD, RETRY_MS, RULES, Reports, TRIES} from '../../../web/js/reports.js';
import {HELP, REASONS, TIPLINE, answerWords, ownerWords, reportWords}
	from '../../../web/js/report-words.js';

// A room of members {id: name}, owned by `owner`. Each has a page, and what a page sends is
// given to the page it is for, unless `lose` says it went missing.
const roomOf = (names, owner = 1) => {
	const room = {owner, clock: 1000, sent: [], lose: () => false, pages: new Map(),
		names: new Map(Object.entries(names).map(([id, name]) => [Number(id), name]))};
	for (const id of room.names.keys()) {
		const page = new Reports({
			owner: () => room.owner,
			has: (member) => room.names.has(member),
			name: (member) => room.names.get(member),
			clock: () => room.clock,
			send: (to, fields) => {
				const message = {from: id, to, ...fields};
				room.sent.push(message);
				const there = room.pages.get(to);
				if (room.lose(message) || !there || !room.names.has(to)) return;
				if ('report' in fields) {
					if (there.received(id, fields.report, fields.why)) {
						there.news.push('why' in fields ? [id, fields.report, fields.why] : [id, fields.report]);
					}
				} else {
					there.heard(id, fields.heard, fields.why);
				}
			}});
		page.begin(id);
		page.news = [];
		page.answers = [];
		page.onAnswer = (about, heard) => page.answers.push([about, heard]);
		room.pages.set(id, page);
	}
	room.tick = (ms) => {
		room.clock += ms;
		for (const [id, page] of room.pages) if (room.names.has(id)) page.tick(room.clock);
	};
	room.leave = (id) => {
		room.names.delete(id);
		for (const page of room.pages.values()) page.left(id);
	};
	return room;
};

test('a report reaches the owner alone, who answers, and the person who made it is told', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy'});
	const [ana, ben, cy] = [1, 2, 3].map((id) => room.pages.get(id));
	assert.equal(ben.state(3), '');
	assert.equal(ben.report(3), true);
	assert.deepEqual(room.sent, [{from: 2, to: 1, report: 3}, {from: 1, to: 2, heard: 3}]);
	assert.equal(ben.state(3), 'told');
	assert.deepEqual(ben.answers, [[3, true]]);
	assert.deepEqual(ana.news, [[2, 3]]);
	assert.deepEqual(ana.by(3), ['Ben']);
	// Nobody else knows of it: not the person reported, and not the one who made it.
	assert.deepEqual([cy.by(3), ben.by(3), cy.news, ben.news], [[], [], [], []]);
	// Told once: the owner already knows.
	assert.equal(ben.report(3), false);
	assert.equal(room.sent.length, 2);
});

test('nobody reports themselves or the owner, and the owner reports nobody', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy'});
	const [ana, ben] = [1, 2].map((id) => room.pages.get(id));
	assert.equal(ben.state(1), 'owner');
	assert.deepEqual([ben.report(1), ben.report(2), ben.report(9), ana.report(2)],
		[false, false, false, false]);
	assert.deepEqual(room.sent, []);
	// A room with no owner yet has nobody to tell.
	room.owner = 0;
	assert.equal(ben.report(3), false);
});

test('only the owner takes a report, and only a sound one', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy'});
	const [ana, ben] = [1, 2].map((id) => room.pages.get(id));
	// To someone who doesn't own the room: no answer, and nothing marked.
	assert.equal(ben.received(3, 1), false);
	// About the owner, about the one who sent it, about nobody here, from nobody here, and
	// about nothing a member ID can be.
	for (const [from, about] of [[2, 1], [2, 2], [2, 9], [9, 3], [2, '3'], [2, 3.5], [2, null]]) {
		assert.equal(ana.received(from, about), false, `${from} about ${about}`);
	}
	assert.deepEqual(room.sent, []);
	assert.deepEqual(ana.by(3), []);
});

test('a second report of someone by the same person is answered again and told once', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy', 4: 'Di'});
	const [ana, ben, , di] = [1, 2, 3, 4].map((id) => room.pages.get(id));
	// Ben's page never hears the answer, so it sends the report again.
	room.lose = (message) => 'heard' in message;
	ben.report(3);
	assert.equal(ben.state(3), 'sending');
	room.tick(RETRY_MS - 1);
	assert.equal(room.sent.filter((message) => message.report).length, 1, 'not before RETRY_MS');
	room.lose = () => false;
	room.tick(1);
	assert.equal(ben.state(3), 'told');
	assert.deepEqual(ana.news, [[2, 3]], 'the owner is told once');
	assert.equal(room.sent.filter((message) => message.heard).length, 2, 'and answers each');
	// Someone else reporting the same person is news, and so is Ben reporting someone else.
	di.report(3);
	ben.report(4);
	assert.deepEqual(ana.news, [[2, 3], [4, 3], [2, 4]]);
	assert.deepEqual([ana.by(3), ana.by(4)], [['Ben', 'Di'], ['Ben']]);
});

test('a report nobody answers is given up after a few tries, and can be made again', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy'});
	const ben = room.pages.get(2);
	room.lose = (message) => 'report' in message;
	ben.report(3);
	for (let tries = 1; tries < TRIES; tries++) {
		room.tick(RETRY_MS);
		assert.equal(ben.state(3), 'sending');
		assert.equal(room.sent.length, tries + 1);
	}
	assert.deepEqual(ben.answers, []);
	room.tick(RETRY_MS);
	assert.equal(ben.state(3), 'failed');
	assert.deepEqual(ben.answers, [[3, false]]);
	room.tick(RETRY_MS * 5);
	assert.equal(room.sent.length, TRIES, 'no more tries');
	assert.deepEqual(ben.answers, [[3, false]], 'said once');
	// Again, by hand.
	room.lose = () => false;
	assert.equal(ben.report(3), true);
	assert.equal(ben.state(3), 'told');
	assert.deepEqual(ben.answers, [[3, false], [3, true]]);
});

test('an answer that comes after the report was given up still counts', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy'});
	const ben = room.pages.get(2);
	room.lose = () => true;
	ben.report(3);
	for (let tries = 0; tries < TRIES; tries++) room.tick(RETRY_MS);
	assert.equal(ben.state(3), 'failed');
	ben.heard(1, 3);
	assert.equal(ben.state(3), 'told');
	assert.deepEqual(ben.answers, [[3, false], [3, true]]);
	// An answer from someone who isn't the owner it went to, or about a report never made, is
	// nothing.
	ben.heard(3, 3);
	ben.heard(1, 1);
	assert.deepEqual(ben.answers, [[3, false], [3, true]]);
});

test('a report that waits while the room changes hands goes to the new owner', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy', 4: 'Di'});
	const [, ben, , di] = [1, 2, 3, 4].map((id) => room.pages.get(id));
	room.lose = (message) => message.to === 1;
	ben.report(3);
	room.owner = 4;
	room.lose = () => false;
	room.tick(100);
	assert.deepEqual(room.sent.slice(-2), [{from: 2, to: 4, report: 3}, {from: 4, to: 2, heard: 3}]);
	assert.equal(ben.state(3), 'told');
	assert.deepEqual(di.by(3), ['Ben']);
});

test('a waiting report is dropped where the new owner is the one reported, or the reporter', () => {
	for (const owner of [3, 2]) {
		const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy'});
		const ben = room.pages.get(2);
		room.lose = () => true;
		ben.report(3);
		room.owner = owner;
		room.tick(RETRY_MS * TRIES);
		assert.equal(room.sent.length, 1, `owner ${owner}: nothing more is sent`);
		assert.deepEqual(ben.answers, [], 'and nothing is said');
		assert.equal(ben.state(3), owner === 3 ? 'owner' : '');
	}
});

test('a new owner can be told of someone the old owner already knew of', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy', 4: 'Di'});
	const [ana, ben, , di] = [1, 2, 3, 4].map((id) => room.pages.get(id));
	ben.report(3);
	room.owner = 4;
	assert.equal(ben.state(3), '', 'the owner there is now was not told');
	assert.deepEqual(ana.by(3), [], 'and the old owner marks nobody');
	assert.equal(ben.report(3), true);
	assert.deepEqual(di.by(3), ['Ben']);
	// The room comes back to the first owner, who still knows.
	room.owner = 1;
	assert.deepEqual(ana.by(3), ['Ben']);
	assert.equal(ben.state(3), '');
});

test('whoever was reported leaves and the mark goes, and a reporter who leaves stays named', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy', 4: 'Di'});
	const [ana, ben, , di] = [1, 2, 3, 4].map((id) => room.pages.get(id));
	ben.report(3);
	di.report(3);
	room.names.set(4, 'Dee');
	assert.deepEqual(ana.by(3), ['Ben', 'Dee'], 'under the name they have now');
	room.leave(4);
	assert.deepEqual(ana.by(3), ['Ben', 'Di'], 'or had when they reported');
	room.leave(3);
	assert.deepEqual(ana.by(3), []);
	assert.equal(ben.state(3), '');
	// A report of someone who left while it waited is not sent again, and nothing is said.
	const sent = room.sent.length;
	room.tick(RETRY_MS * TRIES);
	assert.equal(room.sent.length, sent);
	// A new membership starts with nothing.
	ben.report(1);
	ana.begin(1);
	assert.deepEqual(ana.by(2), []);
});

test('someone reported for breaking the rules can still be reported for child abuse material', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy'});
	const [ana, ben] = [1, 2].map((id) => room.pages.get(id));
	assert.equal(ben.report(3), true);
	assert.equal(ben.state(3, CHILD), '');
	assert.equal(ben.can(3, CHILD), true);
	room.sent.length = 0;
	assert.equal(ben.report(3, CHILD), true);
	// The card says why, and so does the owner's answer.
	assert.deepEqual(room.sent, [{from: 2, to: 1, report: 3, why: CHILD}, {from: 1, to: 2, heard: 3, why: CHILD}]);
	assert.equal(ben.state(3, CHILD), 'told');
	// The owner is told again for the graver reason, and the mark says the graver one.
	assert.deepEqual(ana.news, [[2, 3], [2, 3, CHILD]]);
	assert.equal(ana.worst(3), CHILD);
	assert.deepEqual(ana.by(3), ['Ben']);
	// The owner knows the worst of it, so there is nothing lesser left to report.
	assert.equal(ben.state(3), 'told');
	assert.equal(ben.report(3), false);
	assert.equal(ben.report(3, CHILD), false);
	// A lesser report that comes after, as a card sent again would, is no news and changes nothing.
	assert.equal(ana.received(2, 3), false);
	assert.equal(ana.worst(3), CHILD);
	// Anything else a card may say for `why` is a report for breaking the rules.
	for (const why of [2, -1, '1', true, null, {}]) {
		const other = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy'}), owner = other.pages.get(1);
		assert.equal(owner.received(2, 3, why), true);
		assert.equal(owner.worst(3), RULES);
		assert.deepEqual(other.sent, [{from: 1, to: 2, heard: 3}]);
	}
	assert.equal(ana.worst(2), RULES);
});

test('an answer to the lesser report does not say the graver one was heard', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy'});
	const [ana, ben] = [1, 2].map((id) => room.pages.get(id));
	// The owner's answers are lost: Ben reports Cy for the rules, then for child abuse material.
	room.lose = (message) => 'heard' in message || message.why === CHILD;
	ben.report(3);
	assert.equal(ben.report(3, CHILD), true);
	assert.equal(ben.state(3, CHILD), 'sending');
	// The answer to the first card arrives late. The graver report is still on its way.
	ben.heard(1, 3);
	assert.equal(ben.state(3, CHILD), 'sending');
	assert.deepEqual(ben.answers, []);
	assert.deepEqual(ana.news, [[2, 3]]);
	// It is sent again with its reason, and heard.
	room.lose = () => false;
	room.sent.length = 0;
	room.tick(RETRY_MS);
	assert.deepEqual(room.sent, [{from: 2, to: 1, report: 3, why: CHILD}, {from: 1, to: 2, heard: 3, why: CHILD}]);
	assert.equal(ben.state(3, CHILD), 'told');
	assert.deepEqual(ben.answers, [[3, true]]);
	assert.deepEqual(ana.news, [[2, 3], [2, 3, CHILD]]);
});

test('a graver report that waits while the room changes hands keeps its reason', () => {
	const room = roomOf({1: 'Ana', 2: 'Ben', 3: 'Cy', 4: 'Dee'});
	const [ben, dee] = [2, 4].map((id) => room.pages.get(id));
	room.lose = () => true;
	ben.report(3, CHILD);
	room.lose = () => false;
	room.owner = 4;
	room.sent.length = 0;
	room.tick(100);
	assert.deepEqual(room.sent[0], {from: 2, to: 4, report: 3, why: CHILD});
	assert.deepEqual(dee.news, [[2, 3, CHILD]]);
	assert.equal(ben.state(3, CHILD), 'told');
});

test('the words say what a report does, what came of it, and that nobody stands over the owner', () => {
	for (const tv of [false, true]) {
		const words = (state) => reportWords(state, 'Cy', 'Ana', tv);
		assert.deepEqual(['', 'failed', 'sending', 'told', 'owner'].map((state) => words(state).offers),
			[true, true, false, false, false]);
		assert.match(words('').text, /^This tells Ana, the room's owner, that you reported Cy /);
		assert.equal(words('sending').text, 'Sending your report to Ana, the room\'s owner…');
		// Only what the page knows: the owner's page answered, or it didn't. Not that the owner
		// read it, and not that it never arrived.
		assert.match(words('told').text, /^Your report of Cy reached Ana, the room's owner\. You can also /);
		assert.equal(words('failed').text,
			'Your report may not have reached Ana, the room\'s owner. Try again in a moment.');
		for (const state of ['', 'sending', 'told', 'failed']) {
			assert.doesNotMatch(words(state).text, /was told|will |authorit|police/);
		}
		assert.match(words('owner').text, /^Cy owns this room, so there is no one in it to report them to\. /);
		// What else the person can do is what their own screen has.
		for (const state of ['told', 'owner']) {
			assert.equal(/block Cy on this TV/.test(words(state).text), tv);
			assert.equal(/hide Cy's screen or mute them/.test(words(state).text), !tv);
		}
	}
});

test('child abuse material is said by name, with how to reach the authorities', () => {
	for (const tv of [false, true]) {
		const words = (state, why) => reportWords(state, 'Cy', 'Ana', tv, why);
		// Breaking the rules says nothing of the authorities, and everything else does: every
		// page about child abuse material, and the one page the room's owner has.
		for (const state of ['', 'failed', 'sending', 'told']) {
			assert.equal(words(state, RULES).help, false);
			assert.equal(words(state, CHILD).help, true);
		}
		assert.equal(words('owner', RULES).help, true);
		assert.equal(words('owner', CHILD).help, true);
		assert.deepEqual(['', 'failed', 'sending', 'told', 'owner'].map((state) => words(state, CHILD).offers),
			[true, true, false, false, false]);
		assert.equal(words('', CHILD).text, 'This tells Ana, the room\'s owner, that you reported Cy for '
			+ 'child abuse material. The owner can remove Cy from the room.');
		// Afterwards, the way to stop seeing it, by what this screen has.
		assert.equal(words('told', CHILD).text, 'Your report of Cy for child abuse material reached '
			+ `Ana, the room's owner. To stop seeing it, ${tv ? 'block Cy on this TV' : 'hide Cy\'s screen'} `
			+ 'or leave the room.');
		// Nobody in the room is told about its owner, whatever it is.
		assert.equal(words('owner', CHILD).text, words('owner', RULES).text);
	}
	// The help says the emergency number first, names the US tip line by its own address and
	// number and what it takes, sends the rest to the police, says the site can't see the room,
	// and says not to keep or pass on the material.
	const help = HELP.join('');
	assert.match(help, /^If a child is in danger right now, call 911 or your local emergency number\. /);
	assert.equal(HELP.length, 3);
	assert.equal(HELP[1], TIPLINE.address);
	assert.equal(new URL(TIPLINE.href).host, TIPLINE.address);
	assert.equal(new URL(TIPLINE.href).protocol, 'https:');
	assert.match(help, /National Center for Missing & Exploited Children/);
	assert.match(help, / takes reports of sexual abuse at report\.cybertip\.org or 1-800-843-5678\. /);
	assert.match(help, / For other abuse, or anywhere else, tell your local police\. /);
	assert.match(help, / This site can't see what is shared in a room, /);
	// The reason's name is wider than what the tip line takes, so the help never sends all of
	// it there.
	assert.doesNotMatch(help, /takes reports at/);
	assert.match(help, / so report child abuse material to the authorities yourself\. /);
	assert.match(help, / Do not save, record, or share what you saw, even to report it: that can be a crime\. /);
	assert.match(help, / Instead, write down the time and the names people used\.$/);
	// It never asks anyone to look again, to keep or send anything, or to delete anything (what
	// to do with a picture someone already has is for the authorities to say), and it promises
	// nothing on anyone's behalf.
	assert.doesNotMatch(help, /delete|destroy|screenshot|upload|attach|send |look again|watch again/i);
	assert.doesNotMatch(help, /we will|will be|must|anonymous|confidential/i);
	assert.equal(REASONS[CHILD].label, 'Child abuse material');
	assert.equal(REASONS[CHILD].named, 'child abuse material');
	// A TV's buttons say what is reported. Whom is the page's heading.
	assert.equal(REASONS[RULES].button, 'Report rule break');
	assert.equal(REASONS[CHILD].button, 'Report child abuse material');
	assert.deepEqual(Object.keys(REASONS), [String(RULES), String(CHILD)]);
});

test('the owner is told who reported whom and why, and the person what came of it', () => {
	assert.equal(ownerWords('Ben', 'Cy', RULES, false),
		'Ben reported Cy for breaking the room rules. You can kick Cy from the room in People.');
	// A TV that owns a room can't kick anyone.
	assert.equal(ownerWords('Ben', 'Cy', RULES, true), 'Ben reported Cy for breaking the room rules.');
	const grave = ownerWords('Ben', 'Cy', CHILD, false);
	// The owner gets the same help as the person who reported it, whole. The notice says what
	// was reported, never that it happened.
	assert.equal(grave, 'Ben reported Cy for child abuse material. You can kick Cy from the room in '
		+ `People. ${HELP.join('')}`);
	assert.equal(ownerWords('Ben', 'Cy', CHILD, true),
		`Ben reported Cy for child abuse material. ${HELP.join('')}`);
	// Anything else a card says for `why` reads as breaking the rules.
	assert.equal(ownerWords('Ben', 'Cy', 7, false), ownerWords('Ben', 'Cy', RULES, false));
	assert.equal(answerWords(true, 'Cy', 'Ana'), 'Your report of Cy reached Ana, the room\'s owner.');
	assert.equal(answerWords(false, 'Cy', 'Ana'),
		'Your report of Cy may not have reached Ana, the room\'s owner. Try again in a moment.');
});
