import assert from 'node:assert/strict';
import {test} from 'node:test';

import {relayHelp} from '../../../web/js/ui/relay-help.js';

test('the note names the person and the streams that are relayed', () => {
	const one = relayHelp('Ana', ['screen'], true);
	assert.equal(one.title, 'Relayed through the server');
	assert.match(one.means, /^Ana's screen is reaching you by way of this site's server/);
	assert.match(relayHelp('Ana', ['mic'], true).means, /^Ana's mic is reaching you/);
	assert.match(relayHelp('Ana', ['screen', 'mic'], true).means,
		/^Ana's screen and mic are reaching you/);
	// It is still private, which is the first thing someone reading "server" wonders.
	assert.match(one.means, /encrypted, so the server cannot watch or listen/);
});

test('a browser that could connect is told why it did not and what to try', () => {
	const help = relayHelp('Ana', ['screen'], true);
	assert.match(help.why, /could not connect to each other directly/);
	assert.match(help.why, /VPN/);
	assert.equal(help.tips.length, 4);
	assert.match(help.tips.join(' '), /VPN.*another network.*Chrome or Edge/);
	// Whose side to look at: everyone relayed points here, one person points there.
	assert.match(help.tips[3], /probably on your side.*ask Ana/);
	assert.match(help.after, /keeps looking for a direct way/);
});

test('a browser without WebRTC is told that instead, and to reload', () => {
	const help = relayHelp('Ana', ['screen'], false);
	assert.match(help.why, /WebRTC is turned off or missing/);
	assert.doesNotMatch(help.why, /VPN/);
	assert.match(help.tips.join(' '), /Turn WebRTC back on.*Chrome or Edge/);
	assert.match(help.after, /reload/);
});

test('for a screen the note says the page looks for a way through a friend too', () => {
	const line = 'The page keeps looking for a direct way, from Ana or through a friend, and this '
		+ 'badge goes away when it finds one.';
	assert.equal(relayHelp('Ana', ['screen'], true).after, line);
	assert.equal(relayHelp('Ana', ['screen', 'mic'], true).after, line);
	// A voice never goes through a friend, and without WebRTC there is no way to look for.
	assert.equal(relayHelp('Ana', ['mic'], true).after,
		'The page keeps trying to connect directly, and this badge goes away when it does.');
	assert.equal(relayHelp('Ana', ['screen'], false).after, 'Then reload this page.');
});
