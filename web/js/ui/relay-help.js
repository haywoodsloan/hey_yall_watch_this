// What the "Relayed" badge's note tells the person it is shown to: what being relayed means,
// why it happens and what to try. Words only, so it can be tested without a page.
//
// `who` is the member whose streams are relayed, `kinds` which of them ('screen', 'mic'), and
// `canConnect` whether this browser can make direct connections at all.

const NAMES = {screen: 'screen', mic: 'mic'};

export const relayHelp = (who, kinds, canConnect) => {
	const streams = kinds.map((kind) => NAMES[kind] || kind).join(' and ');
	const means = `${who}'s ${streams} ${kinds.length > 1 ? 'are' : 'is'} reaching you by way `
		+ `of this site's server instead of straight from ${who}'s computer. It stays `
		+ 'encrypted, so the server cannot watch or listen, but it can lag more.';
	if (!canConnect) {
		return {
			title: 'Relayed through the server',
			means,
			why: 'This browser cannot make direct connections, because WebRTC is turned off or '
				+ 'missing.',
			tips: [
				'Turn WebRTC back on in the browser\'s settings, or turn off the extension that '
					+ 'blocks it.',
				'Or use a current Chrome or Edge.',
			],
			after: 'Then reload this page.',
		};
	}
	return {
		title: 'Relayed through the server',
		means,
		why: `Your browser and ${who}'s could not connect to each other directly. A network `
			+ 'that blocks such connections is the usual cause: a VPN, a work, school, or hotel '
			+ 'network, a strict firewall, or a phone\'s hotspot.',
		tips: [
			'Turn off any VPN or proxy.',
			'Switch to another network, such as home Wi-Fi in place of a work network or a '
				+ 'hotspot.',
			'Use a current Chrome or Edge, and turn off extensions that block WebRTC.',
			`If everyone you watch is relayed, the cause is probably on your side. If only ${who} `
				+ `is, ask ${who} to try these too.`,
		],
		after: kinds.includes('screen')
			? `The page keeps looking for a direct way, from ${who} or through a friend, and this `
				+ 'badge goes away when it finds one.'
			: 'The page keeps trying to connect directly, and this badge goes away when it does.',
	};
};
