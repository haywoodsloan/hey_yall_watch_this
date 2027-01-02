// The Roku app's own place in a room (tv/roku/app/lib/room.brs and watch.brs, BrightScript)
// in the simulator, held from a test as the stand-in's `Room` is (tv/roku/ref/room.mjs). One
// script is one Roku. The test speaks to it over a WebSocket, so what this says of the room
// and its watches is a tenth of a second old at most.
const {start} = require('./brs.cjs');
const {addresses, listen} = require('./brs-peer.cjs');

// A Roku for a room at `url`. `spares` is how many handshakes' keys it makes before anything
// else, as the app does while it waits for a room. `home` puts it behind a router of its own
// (tests/roku/net/homes.cjs): the command to run it through, the address it has there, and
// the address it finds this test at. `seek: false` is a Roku that never asks a STUN server
// what its address is from outside, and `relay: false` one that takes no relay address on
// the room's TURN server. `hurry` is {renew, rebind}: how often, in milliseconds, it asks
// for its relay address again and binds a channel again. `lost` is {grace, gone}: how long
// after it lost the server it still asks for its place back, and how long until it gives
// the room up.
async function room({url, name, onStream = () => {}, onClosed = () => {}, plays = {},
	spares = 1, home = null, seek = true, relay = true, hurry = null, lost = null}) {
	const link = await listen(home ? '0.0.0.0' : '127.0.0.1');
	const run = start('room', {control: `ws://${home ? home.here : '127.0.0.1'}:${
		link.server.address().port}/`, addresses: home ? [home.address] : addresses(), spares,
	seek, relay, hurry}, home ? home.within : []);
	const held = {state: 'idle', me: 0, owner: 0, current: 0, members: new Map(), run,
		// How often the server welcomed it to a new place, and how often it lost the server.
		welcomes: 0, losses: 0,
		// Stamps the script read otherwise than their eight bytes say.
		misread: 0,
		// As of the last report: how each member is reached ('direct', 'relayed', or 'none'),
		// and this Roku's candidate lines for its relay address and its address from outside.
		ways: new Map(), relay: '', reflexive: ''};
	const watches = new Map(), numbered = new Map();
	let count = 0, pending = null, ready, reported = () => {};
	const opened = new Promise((resolve, reject) => {
		ready = resolve;
		run.done.then(() => reject(new Error('the script ended')), reject);
	});
	opened.catch(() => {});
	// A crash ends whatever waits on the script.
	run.done.catch((error) => {
		if (pending) pending.reject(error);
		pending = null;
	});
	const ask = (asked) => link.send(JSON.stringify(asked));
	// A stamp as the script read it, held to the bytes it read it from.
	const stamp = (told) => {
		const value = Number(told.stamp);
		if (Math.abs(Buffer.from(told.raw, 'hex').readDoubleLE(0) - value) >= 1) held.misread += 1;
		return value;
	};

	link.onText = (text) => {
		const told = JSON.parse(text);
		const watch = numbered.get(told.number);
		if (told.event === 'ready') ready();
		else if (told.event === 'room') {
			if (told.state === 'away' && held.state === 'open') held.losses += 1;
			Object.assign(held, {state: told.state, me: told.me, owner: told.owner,
				current: Number(told.current)});
			held.members = new Map(Object.values(told.members).map((member) => [member.id, member]));
		} else if (told.event === 'welcome') {
			held.welcomes += 1;
			held.welcome = told.welcome;
			if (pending) pending.resolve(told.welcome);
			pending = null;
		} else if (told.event === 'refused') {
			held.state = 'closed';
			if (pending) pending.reject(new Error(told.reason));
			pending = null;
		} else if (told.event === 'closed') {
			held.state = 'closed';
			onClosed(told.reason);
		} else if (told.event === 'stream') {
			// The room lets go of a watch whose stream ended.
			if (!told.on) watches.delete(`${told.sharer}:${told.kind}`);
			onStream(told.sharer, told.kind, told.on);
		} else if (told.event === 'watch') {
			watch.state = told.state;
			watch.source = told.source;
			watch.counts.unopened = told.unopened;
			watch.counts.bytes = told.bytes;
			if (told.feed) watch.feed = told.feed;
		} else if (told.event === 'program') {
			watch.programs.push({program: told.program, address: told.address, at: Date.now()});
		} else if (told.event === 'ways') {
			held.ways = new Map(Object.entries(told.ways).map(([id, way]) => [Number(id), way]));
			held.relay = told.relay;
			held.reflexive = told.reflexive;
		} else if (told.event === 'reported') {
			reported();
		} else if (told.event === 'config') {
			watch.onConfig(told.layer, JSON.parse(told.text));
		} else if (told.event === 'picture') {
			watch.counts.pictures += 1;
			watch.onPicture({layer: told.layer, key: told.key, stamp: stamp(told), size: told.size,
				data: told.data === undefined ? null : Buffer.from(told.data, 'base64')});
		} else if (told.event === 'sound') {
			watch.counts.sounds += 1;
			watch.onSound({stamp: stamp(told), size: told.size});
		}
	};
	await opened;

	// Joins room `code`: the server's welcome, or an error with its reason.
	held.join = (code, password = '') => new Promise((resolve, reject) => {
		pending = {resolve, reject};
		ask({op: 'join', url, name, code, password, plays, lost});
	});
	// Watches `sharer`'s `kind` stream, with the stand-in's handlers. With `play`, the script
	// also makes it a stream for a player: `programs` lists each one's address on this machine
	// as it begins, and `feed` is the feed's counts. Its pictures then come without their bytes.
	held.watch = (sharer, kind, {onConfig = () => {}, onPicture = () => {}, onSound = () => {},
		full = true, play = false} = {}) => {
		const key = `${sharer}:${kind}`;
		if (!watches.has(key)) {
			const watch = {state: 'idle', source: 0, onConfig, onPicture, onSound, programs: [],
				feed: null, counts: {pictures: 0, sounds: 0, unopened: 0, bytes: 0}};
			watches.set(key, watch);
			numbered.set(++count, watch);
			ask({op: 'watch', number: count, sharer, kind, full, play});
		}
		return watches.get(key);
	};
	// Settles once the script has told everything as it is now.
	held.report = () => new Promise((resolve) => {
		reported = resolve;
		ask({op: 'report'});
	});
	// Leaves the room and keeps the script, which can join another.
	held.depart = async () => {
		ask({op: 'leave'});
		for (let tries = 0; tries < 100 && held.state !== 'closed'; tries++) {
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		watches.clear();
	};
	// Leaves the room and ends the script. A script that crashed fails whoever leaves it.
	held.leave = async () => {
		if (!run.ended) {
			ask({op: 'leave'});
			ask({op: 'quit'});
		}
		const crashed = await Promise.race([run.done.then(() => null, (error) => error),
			new Promise((resolve) => setTimeout(resolve, 2000, null))]);
		await run.stop();
		link.server.close();
		if (link.socket) link.socket.destroy();
		if (crashed) throw crashed;
	};
	return held;
}

module.exports = {room};
