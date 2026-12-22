// Two people sharing a screen in one room (web/js/engine/screens.js): their pages tell each other
// their plans on a channel of their own, for as long as both share, and plan alone where the
// other is from before that. What the plans then do is played in the unit tests' rooms
// (screens.test.mjs, screens-rooms.test.mjs). Run with `npm run test:e2e`.

const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {
	create, join, launch, person, pictured, room, sleep, startServer, watches, watching,
} = require('./helpers.cjs');

let server, browser;
const open = [];
const visit = async (options = {}) => {
	const visitor = await person(browser, (options.hash ? `${server.url}#${options.hash}`
		: server.url), options);
	open.push(visitor);
	return visitor;
};
const scene = (name, run) => test(name, async () => {
	try {
		await run();
	} finally {
		const errors = open.flatMap((visitor) => visitor.errors);
		await Promise.all(open.splice(0).map((visitor) => visitor.close()));
		assert.deepEqual(errors, [], 'no page threw');
	}
});

before(async () => {
	server = await startServer();
	browser = await launch();
});
after(async () => {
	if (browser) await browser.close();
	if (server) await server.stop();
});

// Waits until a page's screen share does (or does not) plan with another's.
const plans = (page, together) => page.waitForFunction((wanted) => {
	const share = window.__hywtTest.room().streams.shares.get('screen');
	return !!share && !!share.stats && share.stats.planned === wanted;
}, together);
// What a page has heard the others have each person send, in bits a second, by person's id.
const heard = (page) => room(page, async () => {
	const {links} = await import('/js/engine/state.js');
	const share = window.__hywtTest.room().streams.shares.get('screen');
	const {screens} = links.get(share.link);
	return [...screens].map(([id, other]) => [id, other.loads && Object.fromEntries(other.loads)]);
});
// Waits until more pictures of `name`'s screen have come. (Not a fixed second: three pages that
// encode two screens on a busy computer can go several without one, whoever plans them.)
const arriving = async (page, name) => {
	const {frames} = await watching(page, name);
	await page.waitForFunction(([who, then]) => {
		const {members, streams} = window.__hywtTest.room();
		const {id} = [...members.values()].find((member) => member.name === who);
		const watcher = streams.watchers.get(`${id}:screen`);
		return watcher.live && watcher.stats.frames > then + 5;
	}, [name, frames]);
};
const me = (page) => room(page, () => window.__hywtTest.room().me);

scene('two sharers\' pages plan together while both share, and alone again after', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await ana.page.click('#tool-screen');
	await watches(cy.page, 'Ana', 'screen', 'direct');
	await sleep(1500);
	await plans(ana.page, false);
	await ben.page.click('#tool-screen');
	await watches(cy.page, 'Ben', 'screen', 'direct');
	await plans(ana.page, true);
	await plans(ben.page, true);
	// Each says what itself sends: a picture to each of its two viewers.
	await sleep(1500);
	for (const [page, other] of [[ana.page, ben.page], [ben.page, ana.page]]) {
		const id = await me(other), found = await heard(page);
		assert.deepEqual(found.map(([from]) => from), [id]);
		assert.ok(found[0][1][id] > 500000, JSON.stringify(found));
	}
	// Ben stops, and shares again.
	await ben.page.click('#tool-screen');
	await plans(ana.page, false);
	assert.deepEqual(await heard(ana.page), []);
	await ben.page.click('#tool-screen');
	await plans(ana.page, true);
	await plans(ben.page, true);
	// Ben leaves: Ana's screen goes on alone.
	await ben.page.click('#room-leave');
	await plans(ana.page, false);
	await arriving(cy.page, 'Ana');
	assert.ok(await pictured(cy.page, 'Ana'));
});

scene('a sharer\'s page hears whom the other has pass its screen on', async () => {
	const limit = 'window.__hywtMediaDirectLimit = 1;';
	const ana = await visit({init: limit});
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code});
	await join(ben.page, 'Ben');
	await ana.page.click('#tool-screen');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await watches(cy.page, 'Ana', 'screen', 'forwarded');
	await cy.page.click('#tool-screen');
	await plans(cy.page, true);
	// Ana sends one viewer a copy, and so does Ben, for her.
	const [anaId, benId] = [await me(ana.page), await me(ben.page)];
	let said = {};
	// The two parts are counted alike only once the share's newest plan has reached them both.
	for (let at = 0; at < 60 && !(said[benId] && said[anaId] === said[benId]); at++) {
		await sleep(250);
		[[, said]] = await heard(cy.page);
	}
	assert.deepEqual(Object.keys(said).map(Number).sort(), [anaId, benId].sort());
	assert.equal(said[anaId], said[benId], JSON.stringify(said));
});

scene('a sharer\'s page from before that plans alone, and so does the other', async () => {
	const ana = await visit();
	const code = await create(ana.page, 'Ana');
	const ben = await visit({hash: code, init: 'window.__hywtMediaNoScreens = true;'});
	await join(ben.page, 'Ben');
	const cy = await visit({hash: code});
	await join(cy.page, 'Cy');
	await ana.page.click('#tool-screen');
	await ben.page.click('#tool-screen');
	for (const name of ['Ana', 'Ben']) await watches(cy.page, name, 'screen', 'direct');
	await watches(ana.page, 'Ben', 'screen', 'direct');
	await watches(ben.page, 'Ana', 'screen', 'direct');
	// Long enough for a few tries at the channel, which leave the connection they share be.
	await sleep(5000);
	await plans(ana.page, false);
	await plans(ben.page, false);
	for (const [page, name] of [[ana.page, 'Ben'], [ben.page, 'Ana'], [cy.page, 'Ana']]) {
		await arriving(page, name);
		assert.equal((await watching(page, name)).path, 'direct');
	}
	await cy.page.click('#room-leave');
	// A third sharer's page, as new as Ana's, plans with Ana's.
	const dee = await visit({hash: code});
	await join(dee.page, 'Dee');
	await dee.page.click('#tool-screen');
	await plans(ana.page, true);
	await plans(dee.page, true);
	await plans(ben.page, false);
});
