// Plays a room of `simulator.test.cjs` in the simulator the balancing tests and their random rooms
// run on (../unit/screens-sim.mjs), in a process of its own, since the simulator puts its own
// clock in place of the real one: node simulated.mjs <the room as JSON>. Writes, as JSON, what
// each viewer watches at each `look`, once for every order in which those in `together`, who lose
// their source at the same moment, may be answered.

import * as S from '../unit/room-sim.mjs';
import * as rooms from '../unit/screens-sim.mjs';

const scene = JSON.parse(process.argv[2]);
// The rung of the quality the sharer's page picks (720p at 60 a second), and what a page that
// converts with the browser's software coders says it can make.
const RUNG = 4, SOFT = {dec: S.AV1, enc: {[S.H264]: 0xff, [S.HEVC]: 0, [S.AV1]: 0xff}};
const orders = (list) => (list.length < 2 ? [list] : list.flatMap((first) =>
	orders(list.filter((one) => one !== first)).map((rest) => [first, ...rest])));

const play = (order) => {
	const person = (name) => {
		const {saver, converts, plain} = scene.people[name] || {};
		return {name, up: 1000, big: true, leaf: !!saver, plain: !!plain, takes: plain ? 0 : S.AV1,
			gpu: converts ? SOFT : null};
	};
	const w = rooms.world([person(scene.sharer)], {strong: !!scene.strong, codec: 'av01',
		width: 1280, height: 720, rung: RUNG});
	rooms.share(w, scene.sharer);
	const [room] = w.shares, place = (viewer) => (order.indexOf(viewer.name) + 1) || Infinity;
	room.order = (asking) => [...asking].sort((one, other) => place(one) - place(other) || 0);
	const find = (name) => [...room.viewers.values()].find((viewer) => viewer.name === name);
	const seen = [];
	for (const {after, act, name} of scene.steps) {
		rooms.run(w, after);
		if (act === 'join') rooms.joins(w, person(name));
		if (act === 'leave') rooms.leaves(w, name);
		if (act === 'relay') S.toRelay(room, find(name));
		if (act !== 'look') continue;
		seen.push(Object.fromEntries([...room.viewers.values()].map((viewer) => {
			const from = room.relayed.has(viewer.id) || viewer.parent < 0 ? 'relay'
				: viewer.parent ? room.viewers.get(viewer.parent).name : scene.sharer;
			const star = S.gets(room, viewer).layer === 'conv' ? '*' : '';
			return [viewer.name, `${from}: ${from === 'relay' ? '' : S.codecOf(room, viewer)}${star}`];
		})));
	}
	return seen;
};
process.stdout.write(JSON.stringify(orders(scene.together || []).map(play)));
