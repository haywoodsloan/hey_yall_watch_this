// The stand-in for the Roku (`tv/roku/ref`) in a real room: stream-suite.cjs's tests.
// Run with `node --test tests/roku/stream.test.cjs`.
const {load} = require('./helpers.cjs');

let Room;
require('./stream-suite.cjs')(async (options) => {
	Room = Room || (await load('room.mjs')).Room;
	return new Room(options);
});
