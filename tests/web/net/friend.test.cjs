// A friend who helps (engine/friend.js) loses their network: a viewer on the TURN server moves to
// them, and their network goes away. The viewer's picture comes back through TURN, without a
// reload. It needs what the other tests here need (net.cjs) and the coturn the virtual machine
// runs (`turnServer` in helpers.cjs). Run with `sudo -E env "PATH=$PATH" npm run test:net`.

const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {after, before, test} = require('node:test');
const {closeAll, create, fakeTabWithSound, join, person, room, startServer, turnServer, watches,
	watching} = require('../e2e/helpers.cjs');
const {everyoneElse, follow, home, stops, story} = require('./net.cjs');

const PORT = 34782;
const TURN = turnServer();
let server, others, house, turn;
const open = [];
before(async () => {
	if (TURN.skip) return;
	turn = spawn(TURN.program, ['-n', '--no-tls', '--lt-cred-mech',
		'--listening-ip=127.0.0.1', `--listening-port=${PORT}`, '--relay-ip=127.0.0.1',
		'--realm=hywt', '--user=hywt:hywt', '--allow-loopback-peers', '--log-file=stdout'],
	{stdio: 'ignore'});
	server = await startServer({HYWT_BIND_ADDRESS: '0.0.0.0'});
	house = await home(server.url);
	others = await everyoneElse();
});
after(async () => {
	await Promise.all(open.splice(0).map((visitor) => visitor.close()));
	await closeAll(...[house, others, server].filter(Boolean));
	if (turn) turn.kill();
});

// What the cut does to the picture is judged here, not by the recorder.
const rough = ['freeze'];
const visit = async (browser, url, init) => {
	const visitor = await person(browser, url, {init, rough});
	open.push(visitor);
	return visitor;
};

test('a friend\'s network goes away: the picture comes back without a reload', {skip: TURN.skip},
	async () => {
		const sam = await visit(others, server.url, fakeTabWithSound);
		const code = await create(sam.page, 'Sam');
		const jordan = await visit(house.browser, `${house.address}#${code}`);
		await join(jordan.page, 'Jordan');
		const you = await visit(others, `${server.url}#${code}`);
		await join(you.page, 'You');
		const ids = await Promise.all([sam, jordan, you].map((each) =>
			room(each.page, () => window.__hywtTest.room().me)));
		// Sam and You reach each other only through the TURN server.
		for (const [each, id] of [[sam, ids[2]], [you, ids[0]]]) {
			await each.page.evaluate(([member, port]) => {
				window.__hywtMediaTurnOnly = {members: [member], servers: [{
					urls: `turn:127.0.0.1:${port}?transport=udp`, username: 'hywt',
					credential: 'hywt'}]};
			}, [id, PORT]);
		}
		await sam.page.click('#tool-screen');
		await watches(jordan.page, 'Sam', 'screen', 'direct');
		await watches(you.page, 'Sam', 'screen', 'direct');
		await you.page.waitForFunction((name) => document.querySelector('.tile .tile-via')
			?.textContent === name, 'Via Jordan', {timeout: 60000});
		await follow(you.page, 'Sam');
		await you.page.waitForTimeout(3000);
		const from = Date.now();
		house.cut();
		await you.page.waitForFunction(([sharer]) => {
			const watcher = window.__hywtTest.room().streams.watchers.get(`${sharer}:screen`);
			return watcher.peer === sharer && watcher.live && watcher.relayed;
		}, [ids[0]], {timeout: 45000});
		await watches(you.page, 'Sam', 'screen', 'direct');
		await you.page.waitForTimeout(3000);
		const screen = await story(you.page, 'screen', from);
		// What was already on its way goes on showing for a moment, so the stop is what counts.
		const longest = Math.max(0, ...stops(screen, from, 0.2));
		console.log(`You: longest stop after the cut ${longest.toFixed(1)} s`);
		assert.ok(longest < 30, `pictures stood still for ${longest} s`);
		const then = await watching(you.page, 'Sam');
		await you.page.waitForTimeout(1500);
		assert.ok((await watching(you.page, 'Sam')).frames > then.frames, 'and they go on');
		assert.deepEqual([...sam.errors, ...you.errors], [], 'no page threw');
		house.mend();
	});
