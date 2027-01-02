// The TV view's own rules (ui/tv-view.js, ui/spatial.js): where the arrows go, which screen comes
// next, and the words of the menu. tests/web/e2e/tv.test.cjs drives the page itself.

import assert from 'node:assert/strict';
import {test} from 'node:test';

const {nextIn} = await import('../../../web/js/ui/spatial.js');
const {TvView, heir, listed, playing, turnTo} = await import('../../../web/js/ui/tv-view.js');
const {stageEmpty} = await import('../../../web/js/ui/stage-empty.js');

const box = (left, top, width, height) => ({left, top, right: left + width, bottom: top + height});

test('the arrows go down a form and back up it', () => {
	const code = box(0, 0, 400, 50), name = box(0, 80, 400, 50), enter = box(0, 160, 400, 50);
	assert.equal(nextIn(code, [name, enter], 'down'), 0);
	assert.equal(nextIn(name, [code, enter], 'down'), 1);
	assert.equal(nextIn(enter, [code, name], 'up'), 1);
	assert.equal(nextIn(code, [name, enter], 'up'), -1, 'nothing above the first');
	assert.equal(nextIn(code, [name, enter], 'left'), -1);
});

test('the arrows keep to a row where there is one', () => {
	const from = box(0, 100, 100, 50), beside = box(300, 100, 100, 50), near = box(60, 0, 100, 50);
	assert.equal(nextIn(from, [near, beside], 'right'), 1, 'straight on, though it is further');
	assert.equal(nextIn(from, [near, beside], 'up'), 0);
});

test('a button beside this one comes before a wide box in the next row', () => {
	// The front page: a box as wide as the card, and under it two buttons side by side.
	const name = box(0, 0, 460, 50), join = box(0, 62, 300, 50), rules = box(310, 62, 150, 50);
	assert.equal(nextIn(join, [name, rules], 'right'), 1);
	assert.equal(nextIn(rules, [name, join], 'left'), 1);
	assert.equal(nextIn(name, [join, rules], 'down'), 0, 'the first of a row under it');
	assert.equal(nextIn(rules, [name, join], 'up'), 0);
	assert.equal(nextIn(join, [name, rules], 'up'), 0);
	// With nothing in its row, the nearest that way still counts.
	assert.equal(nextIn(rules, [name, join], 'right'), -1);
	assert.equal(nextIn(join, [name], 'right'), 0);
});

test('left and right go through all the screens, then each alone, around the ends', () => {
	const choices = [0, 3, 7];
	assert.deepEqual([turnTo(choices, 0, 1), turnTo(choices, 3, 1), turnTo(choices, 7, 1)], [3, 7, 0]);
	assert.deepEqual([turnTo(choices, 0, -1), turnTo(choices, 3, -1)], [7, 0]);
	assert.equal(turnTo(choices, 9, 1), 3, 'one that has ended counts as all of them');
});

test('the menu says who is there and what plays, in plain words', () => {
	assert.equal(listed(['Ana']), 'Ana');
	assert.equal(listed(['Ana', 'Ben']), 'Ana and Ben');
	assert.equal(listed(['Ana', 'Ben', 'Cy']), 'Ana, Ben, and Cy');
	assert.equal(playing(null, null), 'Connecting…');
	assert.equal(playing({height: 0, codec: ''}, null), 'Connecting…');
	assert.equal(playing({height: 1440, codec: 'av01.0.13M.08'}, 59.6), '1440p, 60 fps, AV1');
	assert.equal(playing({height: 1080, codec: 'avc1.64002a'}, null), '1080p, H.264');
});

test('the empty stage on a TV points at nothing a remote cannot do', () => {
	assert.deepEqual(stageEmpty(false, 0, 0, true), {title: 'Nobody is sharing a screen yet',
		hint: 'It shows here as soon as someone in the room shares theirs.'});
});

test('a TV that is left with the room hands it to whoever else has been there longest', () => {
	const ann = {id: 5, name: 'Ann'}, bo = {id: 3, name: 'Bo'};
	assert.equal(heir([ann, bo]), bo);
	assert.equal(heir([ann, {...bo, away: true}]), ann, 'someone who dropped cannot take it');
	assert.equal(heir([ann, {id: 2, name: 'TV', tv: true}]), ann, 'never another TV');
	assert.equal(heir([{id: 2, name: 'TV', tv: true}]), undefined, 'alone with a TV, it keeps the room');
	assert.equal(heir([]), undefined);
});

test('a TV hands the room on only to someone who has shown the password, and not while it waits', () => {
	const ben = {id: 2, name: 'Ben'}, cy = {id: 3, name: 'Cy'};
	const handOn = (waiting, lacking) => {
		const given = [];
		TvView.prototype.handOn.call({handedAt: -Infinity, room: {canHandOver: true,
			keys: {waiting}, cards: {lacksProof: (id) => lacking.includes(id)},
			others: () => [ben, cy], setOwner: (id) => given.push(id)}}, 10000);
		return given;
	};
	assert.deepEqual(handOn(null, []), [2]);
	assert.deepEqual(handOn(null, [2]), [3]);
	assert.deepEqual(handOn(null, [2, 3]), []);
	assert.deepEqual(handOn({}, []), []);
});
