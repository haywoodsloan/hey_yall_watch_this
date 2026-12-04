// A strong room password, made in the browser for the owner to hand out.

import {randomBytes} from './keys.js';

// Lower-case letters and digits without the pairs that read alike (0 and o, 1 and l), so one
// is easy to read out or to type on a phone. There are 32, so five bits of a random byte pick
// one with nothing left over to favour any of them.
export const SYMBOLS = '23456789abcdefghijkmnpqrstuvwxyz';
const GROUPS = 4, GROUP_SIZE = 5;

// Twenty random symbols (100 bits) in groups: "k7m4q-x9p2w-hn3ct-b8vz6".
export const generatePassword = () => {
	const symbols = Array.from(randomBytes(GROUPS * GROUP_SIZE), (byte) => SYMBOLS[byte & 31]);
	const groups = [];
	for (let at = 0; at < symbols.length; at += GROUP_SIZE) {
		groups.push(symbols.slice(at, at + GROUP_SIZE).join(''));
	}
	return groups.join('-');
};
